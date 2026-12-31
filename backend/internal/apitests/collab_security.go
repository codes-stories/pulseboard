package apitests

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

var (
	ErrForbidden         = errors.New("insufficient permissions on this collection")
	ErrShareUnavailable  = errors.New("share link is invalid, expired, or revoked")
	ErrMemberUserMissing = errors.New("user with that email is not registered on PulseBoard")
)

// RBAC role ranks: viewer < editor < admin < owner
var roleRank = map[string]int{"viewer": 1, "editor": 2, "admin": 3, "owner": 4}

func (s *Service) memberRole(ctx context.Context, collectionID, userID string) (string, error) {
	var role string
	err := s.repository.db.QueryRow(ctx,
		`SELECT role FROM api_collection_members WHERE collection_id=$1 AND user_id=$2`,
		collectionID, userID).Scan(&role)
	if errors.Is(err, pgx.ErrNoRows) {
		// Visibility rules: public -> anyone can view; org_public -> org members can view.
		var vis string
		_ = s.repository.db.QueryRow(ctx, `SELECT visibility FROM api_collections WHERE id=$1`, collectionID).Scan(&vis)
		if vis == "public" {
			return "viewer", nil
		}
		if vis == "org_public" && userID != "" {
			var member bool
			_ = s.repository.db.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM api_collections c JOIN api_organization_members om ON om.org_id=c.org_id WHERE c.id=$1 AND om.user_id=$2)`, collectionID, userID).Scan(&member)
			if member {
				return "viewer", nil
			}
		}
		// Owner fallback for collections created before RBAC migration.
		var owner string
		_ = s.repository.db.QueryRow(ctx, `SELECT user_id FROM api_collections WHERE id=$1`, collectionID).Scan(&owner)
		if owner != "" && owner == userID {
			return "owner", nil
		}
		return "", ErrForbidden
	}
	if err != nil {
		return "", err
	}
	return role, nil
}

func (s *Service) requireRole(ctx context.Context, collectionID, userID string, minRole string) (string, error) {
	role, err := s.memberRole(ctx, collectionID, userID)
	if err != nil {
		return "", err
	}
	if roleRank[role] < roleRank[minRole] {
		return "", ErrForbidden
	}
	return role, nil
}

func (s *Service) canAccessCollection(ctx context.Context, collectionID, userID string) bool {
	_, err := s.memberRole(ctx, collectionID, userID)
	return err == nil
}

// ---- Collaborators ----

type CollectionMemberInfo struct {
	UserID    string    `json:"user_id"`
	Name      string    `json:"name"`
	Email     string    `json:"email"`
	Role      string    `json:"role"`
	CreatedAt time.Time `json:"created_at"`
}

func (s *Service) ListCollaborators(ctx context.Context, userID, collectionID string) ([]CollectionMemberInfo, error) {
	if _, err := s.requireRole(ctx, collectionID, userID, "viewer"); err != nil {
		return nil, err
	}
	rows, err := s.repository.db.Query(ctx, `
		SELECT m.user_id, u.name, u.email, m.role, m.created_at
		FROM api_collection_members m JOIN auth_users u ON u.id = m.user_id
		WHERE m.collection_id = $1 ORDER BY m.created_at ASC`, collectionID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]CollectionMemberInfo, 0)
	for rows.Next() {
		var m CollectionMemberInfo
		if err := rows.Scan(&m.UserID, &m.Name, &m.Email, &m.Role, &m.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

func (s *Service) AddCollaboratorByEmail(ctx context.Context, actorID, collectionID, email, role string) (*CollectionMemberInfo, error) {
	if _, err := s.requireRole(ctx, collectionID, actorID, "admin"); err != nil {
		return nil, err
	}
	if role == "" {
		role = "editor"
	}
	if roleRank[role] == 0 || role == "owner" {
		return nil, ErrInvalidInput
	}
	email = strings.TrimSpace(strings.ToLower(email))
	var m CollectionMemberInfo
	err := s.repository.db.QueryRow(ctx, `
		SELECT u.id, u.name, u.email FROM auth_users u WHERE lower(u.email) = $1`, email).Scan(&m.UserID, &m.Name, &m.Email)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrMemberUserMissing
	}
	if err != nil {
		return nil, err
	}
	err = s.repository.db.QueryRow(ctx, `
		INSERT INTO api_collection_members (collection_id, user_id, role, granted_by, created_at)
		VALUES ($1, $2, $3, $4, now())
		ON CONFLICT (collection_id, user_id) DO UPDATE SET role = EXCLUDED.role
		RETURNING role, created_at`, collectionID, m.UserID, role, actorID).Scan(&m.Role, &m.CreatedAt)
	if err != nil {
		return nil, err
	}
	s.LogAudit(ctx, collectionID, "", actorID, "member.upsert", "POST", "/collaborators", "", nil, nil, map[string]string{"member_email": email, "role": role})
	return &m, nil
}

func (s *Service) RemoveCollaborator(ctx context.Context, actorID, collectionID, targetUserID string) error {
	if _, err := s.requireRole(ctx, collectionID, actorID, "admin"); err != nil {
		return err
	}
	_, err := s.repository.db.Exec(ctx, `DELETE FROM api_collection_members WHERE collection_id=$1 AND user_id=$2 AND role != 'owner'`,
		collectionID, targetUserID)
	if err == nil {
		s.LogAudit(ctx, collectionID, "", actorID, "member.remove", "DELETE", "/collaborators/"+targetUserID, "", nil, nil, nil)
	}
	return err
}

// ensureCollectionOwner inserts owner membership row for new collections.
func (s *Service) ensureCollectionOwner(ctx context.Context, collectionID, userID string) {
	_, _ = s.repository.db.Exec(ctx, `
		INSERT INTO api_collection_members (collection_id, user_id, role, granted_by)
		VALUES ($1, $2, 'owner', $2) ON CONFLICT (collection_id, user_id) DO NOTHING`, collectionID, userID)
}

// ---- Audit ledger (append-only) ----

type AuditEvent struct {
	ID           string    `json:"id"`
	CollectionID *string   `json:"collection_id,omitempty"`
	ItemID       string    `json:"item_id,omitempty"`
	ActorUserID  string    `json:"actor_user_id,omitempty"`
	ActorLabel   string    `json:"actor_label"`
	Action       string    `json:"action"`
	Method       string    `json:"method,omitempty"`
	TargetURL    string    `json:"target_url,omitempty"`
	TargetDomain string    `json:"target_domain,omitempty"`
	SourceIP     string    `json:"source_ip,omitempty"`
	StatusCode   *int      `json:"status_code,omitempty"`
	DurationMS   *int      `json:"duration_ms,omitempty"`
	CreatedAt    time.Time `json:"created_at"`
}

func (s *Service) LogAudit(ctx context.Context, collectionID, itemID, actorID, action, method, rawURL, sourceIP string, status, durationMS *int, meta any) {
	if s.repository.db == nil {
		return
	}
	domain := ""
	if u, err := url.Parse(rawURL); err == nil {
		domain = strings.ToLower(u.Hostname())
	}
	actorLabel := actorID
	if actorID != "" {
		var name, email string
		if err := s.repository.db.QueryRow(ctx, `SELECT name, email FROM auth_users WHERE id=$1`, actorID).Scan(&name, &email); err == nil {
			actorLabel = name
			if actorLabel == "" {
				actorLabel = email
			}
		}
	}
	redactedURL := RedactURLQuery(rawURL)
	metaJSON, _ := json.Marshal(meta)
	var colPtr *string
	if collectionID != "" {
		colPtr = &collectionID
	}
	_, _ = s.repository.db.Exec(ctx, `
		INSERT INTO api_audit_events (id, collection_id, item_id, actor_user_id, actor_label, action, method, target_url, target_domain, source_ip, status_code, duration_ms, metadata, created_at)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
		newID(), colPtr, itemID, actorID, actorLabel, action, method, redactedURL, domain, sourceIP, status, durationMS, metaJSON, time.Now().UTC())
}

func (s *Service) ListAuditEvents(ctx context.Context, userID, collectionID string, limit int) ([]AuditEvent, error) {
	if collectionID != "" {
		if _, err := s.requireRole(ctx, collectionID, userID, "viewer"); err != nil {
			return nil, err
		}
	}
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	rows, err := s.repository.db.Query(ctx, `
		SELECT id, collection_id, COALESCE(item_id,''), COALESCE(actor_user_id,''), actor_label, action, method, target_url, target_domain, source_ip, status_code, duration_ms, created_at
		FROM api_audit_events
		WHERE ($1 = '' OR collection_id = $1)
		ORDER BY created_at DESC LIMIT $2`, collectionID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]AuditEvent, 0)
	for rows.Next() {
		var e AuditEvent
		if err := rows.Scan(&e.ID, &e.CollectionID, &e.ItemID, &e.ActorUserID, &e.ActorLabel, &e.Action, &e.Method, &e.TargetURL, &e.TargetDomain, &e.SourceIP, &e.StatusCode, &e.DurationMS, &e.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

// ---- Share links with server-side credential redaction ----

type APIShare struct {
	Token              string          `json:"token"`
	CreatedBy          string          `json:"created_by"`
	IncludeCredentials bool            `json:"include_credentials"`
	IncludeResponse    bool            `json:"include_response"`
	ExpiresAt          *time.Time      `json:"expires_at,omitempty"`
	RevokedAt          *time.Time      `json:"revoked_at,omitempty"`
	ViewCount          int             `json:"view_count"`
	MaxViews           *int            `json:"max_views,omitempty"`
	Snapshot           json.RawMessage `json:"snapshot,omitempty"`
	CreatedAt          time.Time       `json:"created_at"`
}

var sensitiveHeaderRe = regexp.MustCompile(`(?i)^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token)$`)
var sensitiveQueryRe = regexp.MustCompile(`(?i)(token|api_key|apikey|secret|password|signature)`)

func RedactURLQuery(rawURL string) string {
	u, err := url.Parse(rawURL)
	if err != nil {
		return rawURL
	}
	q := u.Query()
	for key := range q {
		if sensitiveQueryRe.MatchString(key) {
			q.Set(key, "<redacted>")
		}
	}
	u.RawQuery = q.Encode()
	return u.String()
}

func RedactHeaders(headers map[string]string) map[string]string {
	out := make(map[string]string, len(headers))
	for k, v := range headers {
		if sensitiveHeaderRe.MatchString(k) {
			out[k] = "<redacted>"
		} else {
			out[k] = v
		}
	}
	return out
}

type CreateShareRequest struct {
	CollectionID       string            `json:"collection_id,omitempty"`
	ItemID             string            `json:"item_id,omitempty"`
	Method             string            `json:"method"`
	URL                string            `json:"url"`
	Headers            map[string]string `json:"headers,omitempty"`
	Body               any               `json:"body,omitempty"`
	IncludeCredentials bool              `json:"include_credentials"`
	IncludeResponse    bool              `json:"include_response"`
	ExpiresInHours     int               `json:"expires_in_hours,omitempty"` // 0 = 7 days default; -1 = never
	MaxViews           *int              `json:"max_views,omitempty"`
	Response           *ProxyResponse    `json:"response,omitempty"`
}

func (s *Service) CreateShare(ctx context.Context, userID string, req CreateShareRequest) (*APIShare, error) {
	if req.ItemID != "" {
		item, err := s.repository.GetItem(ctx, req.ItemID, userID)
		if err != nil || !s.canAccessCollection(ctx, item.CollectionID, userID) {
			return nil, ErrForbidden
		}
	}
	headers := RedactHeaders(req.Headers)
	if req.IncludeCredentials {
		// Credentials may ONLY be shared with explicit opt-in on an authenticated share.
		headers = req.Headers
	}
	snap := map[string]any{
		"method": req.Method, "url": RedactURLQuery(req.URL), "headers": headers, "body": req.Body,
	}
	if req.IncludeResponse && req.Response != nil {
		snap["response"] = map[string]any{
			"status": req.Response.Status, "headers": RedactHeaders(req.Response.Headers), "body": req.Response.Body, "duration_ms": req.Response.DurationMS,
		}
	}
	rawSnap, _ := json.Marshal(snap)

	tokenBytes := make([]byte, 24)
	_, _ = rand.Read(tokenBytes)
	token := base64.RawURLEncoding.EncodeToString(tokenBytes)

	now := time.Now().UTC()
	var expires *time.Time
	if req.ExpiresInHours != -1 {
		hours := req.ExpiresInHours
		if hours <= 0 {
			hours = 168 // 7 days default
		}
		t := now.Add(time.Duration(hours) * time.Hour)
		expires = &t
	}
	if req.CollectionID != "" {
		if _, err := s.requireRole(ctx, req.CollectionID, userID, "editor"); err != nil {
			return nil, err
		}
	}
	colID := req.CollectionID
	share := &APIShare{
		Token: token, CreatedBy: userID, IncludeCredentials: req.IncludeCredentials,
		IncludeResponse: req.IncludeResponse, ExpiresAt: expires, MaxViews: req.MaxViews,
		Snapshot: rawSnap, CreatedAt: now,
	}
	_, err := s.repository.db.Exec(ctx, `
		INSERT INTO api_shares (token, collection_id, item_id, created_by, include_credentials, include_response, expires_at, max_views, snapshot, created_at)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
		share.Token, nullIfEmpty(colID), nullIfEmpty(req.ItemID), share.CreatedBy, share.IncludeCredentials, share.IncludeResponse, share.ExpiresAt, share.MaxViews, share.Snapshot, share.CreatedAt)
	if err != nil {
		return nil, err
	}
	s.LogAudit(ctx, colID, req.ItemID, userID, "share.create", req.Method, req.URL, "", nil, nil, map[string]any{"token_prefix": token[:8], "include_credentials": req.IncludeCredentials})
	return share, nil
}

func nullIfEmpty(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func (s *Service) GetSharePublic(ctx context.Context, token string) (*APIShare, error) {
	row := s.repository.db.QueryRow(ctx, `SELECT token, created_by, include_credentials, include_response, expires_at, revoked_at, view_count, max_views, snapshot, created_at FROM api_shares WHERE token=$1`, token)
	var sh APIShare
	if err := row.Scan(&sh.Token, &sh.CreatedBy, &sh.IncludeCredentials, &sh.IncludeResponse, &sh.ExpiresAt, &sh.RevokedAt, &sh.ViewCount, &sh.MaxViews, &sh.Snapshot, &sh.CreatedAt); err != nil {
		return nil, ErrShareUnavailable
	}
	if sh.RevokedAt != nil || (sh.ExpiresAt != nil && time.Now().UTC().After(*sh.ExpiresAt)) || (sh.MaxViews != nil && sh.ViewCount >= *sh.MaxViews) {
		return nil, ErrShareUnavailable
	}
	_, _ = s.repository.db.Exec(ctx, `UPDATE api_shares SET view_count = view_count + 1 WHERE token=$1`, token)
	return &sh, nil
}

func (s *Service) RevokeShare(ctx context.Context, userID, token string) error {
	res, err := s.repository.db.Exec(ctx, `UPDATE api_shares SET revoked_at=now() WHERE token=$1 AND created_by=$2 AND revoked_at IS NULL`, token, userID)
	if err != nil {
		return err
	}
	if res.RowsAffected() == 0 {
		return ErrShareUnavailable
	}
	s.LogAudit(ctx, "", "", userID, "share.revoke", "", token[:8], "", nil, nil, nil)
	return nil
}
