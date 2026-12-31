package apitests

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/url"
	"time"

	"github.com/jackc/pgx/v5"
)

// APISnapshot is a CI-style immutable proof record of an executed API call.
// Unlike api_collection_runs (which respects the save_responses toggle), a
// snapshot always records the request evidence + actor + timestamp so teams
// have audit proof during integration and manual testing.
type APISnapshot struct {
	ID                  string            `json:"id"`
	Digest              string            `json:"digest"`
	CollectionID        *string           `json:"collection_id,omitempty"`
	ItemID              string            `json:"item_id,omitempty"`
	UserID              string            `json:"user_id,omitempty"`
	UserLabel           string            `json:"user_label"`
	Method              string            `json:"method"`
	URL                 string            `json:"url"`
	QueryParams         map[string]string `json:"query_params"`
	Headers             map[string]string `json:"headers"`
	RequestBody         string            `json:"request_body"`
	ResponseStatus      *int              `json:"response_status,omitempty"`
	ResponseTimeMS      *int              `json:"response_time_ms,omitempty"`
	ResponseBodyPreview string            `json:"response_body_preview"`
	ResponseSaved       bool              `json:"response_saved"`
	OriginIP            string            `json:"origin_ip,omitempty"`
	ClientIP            string            `json:"client_ip,omitempty"`
	Environment         string            `json:"environment,omitempty"`
	CreatedAt           time.Time         `json:"created_at"`
}

type CreateSnapshotRequest struct {
	CollectionID   string            `json:"collection_id,omitempty"`
	ItemID         string            `json:"item_id,omitempty"`
	Method         string            `json:"method"`
	URL            string            `json:"url"`
	Headers        map[string]string `json:"headers,omitempty"`
	RequestBody    string            `json:"request_body,omitempty"`
	ResponseStatus *int              `json:"response_status,omitempty"`
	ResponseTimeMS *int              `json:"response_time_ms,omitempty"`
	ResponseBody   string            `json:"response_body,omitempty"`
	OriginIP       string            `json:"origin_ip,omitempty"`
	Environment    string            `json:"environment,omitempty"`
}

const snapshotColumns = `id, digest, collection_id, COALESCE(item_id,''), COALESCE(user_id,''), user_label, method, url, query_params, headers, request_body, response_status, response_time_ms, response_body_preview, response_saved, origin_ip, client_ip, environment, created_at`

func (s *Service) CreateSnapshot(ctx context.Context, userID, clientIP string, req CreateSnapshotRequest) (*APISnapshot, error) {
	if req.Method == "" || req.URL == "" {
		return nil, ErrInvalidInput
	}
	collectionID := req.CollectionID
	if req.ItemID != "" {
		if item, err := s.repository.GetItemAnyUser(ctx, req.ItemID); err == nil {
			if _, rErr := s.requireRole(ctx, item.CollectionID, userID, "viewer"); rErr != nil {
				return nil, ErrForbidden
			}
			collectionID = item.CollectionID
		}
	} else if collectionID != "" {
		if _, rErr := s.requireRole(ctx, collectionID, userID, "viewer"); rErr != nil {
			return nil, ErrForbidden
		}
	}

	queryParams := map[string]string{}
	if u, err := url.Parse(req.URL); err == nil {
		for k, vals := range u.Query() {
			if len(vals) > 0 {
				queryParams[k] = vals[0]
			}
		}
	}
	headers := req.Headers
	if headers == nil {
		headers = map[string]string{}
	}

	userLabel := userID
	var labelRow string
	if err := s.repository.db.QueryRow(ctx, `SELECT name FROM auth_users WHERE id=$1`, userID).Scan(&labelRow); err == nil && labelRow != "" {
		userLabel = labelRow
	}

	// Evidence keeps request proof, response_saved flag tracks if full response went into runs.
	responseSaved := false
	if req.ItemID != "" {
		if item, err := s.repository.GetItemAnyUser(ctx, req.ItemID); err == nil {
			responseSaved = item.SaveResponses
		}
	}

	preview := req.ResponseBody
	if !responseSaved {
		// Do not retain response bodies when toggle is off; keep request evidence as proof.
		preview = ""
	} else if len(preview) > 8192 {
		preview = preview[:8192]
	}
	reqBody := req.RequestBody
	if len(reqBody) > 64*1024 {
		reqBody = reqBody[:64*1024]
	}

	now := time.Now().UTC()
	snap := &APISnapshot{
		ID: newID(), CollectionID: nullIfEmpty(collectionID), ItemID: req.ItemID,
		UserID: userID, UserLabel: userLabel, Method: req.Method, URL: req.URL,
		QueryParams: queryParams, Headers: headers, RequestBody: reqBody,
		ResponseStatus: req.ResponseStatus, ResponseTimeMS: req.ResponseTimeMS,
		ResponseBodyPreview: preview, ResponseSaved: responseSaved,
		OriginIP: req.OriginIP, ClientIP: clientIP, Environment: req.Environment, CreatedAt: now,
	}

	// Content digest over canonical evidence fields (tamper-evidence like CI logs).
	canonical, _ := json.Marshal(struct {
		Method  string            `json:"method"`
		URL     string            `json:"url"`
		Headers map[string]string `json:"headers"`
		Body    string            `json:"body"`
		Status  *int              `json:"status"`
		User    string            `json:"user"`
		Time    int64             `json:"time"`
	}{snap.Method, snap.URL, snap.Headers, snap.RequestBody, snap.ResponseStatus, snap.UserID, now.UnixMilli()})
	sum := sha256.Sum256(canonical)
	snap.Digest = "sha256:" + hex.EncodeToString(sum[:])

	qJSON, _ := json.Marshal(snap.QueryParams)
	hJSON, _ := json.Marshal(snap.Headers)
	_, err := s.repository.db.Exec(ctx, `
		INSERT INTO api_snapshots (id, digest, collection_id, item_id, user_id, user_label, method, url, query_params, headers, request_body, response_status, response_time_ms, response_body_preview, response_saved, origin_ip, client_ip, environment, created_at)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
		snap.ID, snap.Digest, snap.CollectionID, snap.ItemID, snap.UserID, snap.UserLabel, snap.Method, snap.URL,
		qJSON, hJSON, snap.RequestBody, snap.ResponseStatus, snap.ResponseTimeMS, snap.ResponseBodyPreview,
		snap.ResponseSaved, snap.OriginIP, snap.ClientIP, snap.Environment, snap.CreatedAt)
	if err != nil {
		return nil, err
	}
	s.LogAudit(ctx, collectionID, req.ItemID, userID, "snapshot.capture", req.Method, req.URL, clientIP, req.ResponseStatus, req.ResponseTimeMS, map[string]string{"digest": snap.Digest})
	return snap, nil
}

func (s *Service) ListSnapshots(ctx context.Context, userID, collectionID, itemID string, limit int) ([]APISnapshot, error) {
	if limit <= 0 || limit > 100 {
		limit = 50
	}
	var rows pgx.Rows
	var err error
	if collectionID != "" {
		if _, err = s.requireRole(ctx, collectionID, userID, "viewer"); err != nil {
			return nil, err
		}
		rows, err = s.repository.db.Query(ctx, `SELECT `+snapshotColumns+` FROM api_snapshots WHERE collection_id=$1 ORDER BY created_at DESC LIMIT $2`, collectionID, limit)
	} else if itemID != "" {
		item, errItem := s.repository.GetItemAnyUser(ctx, itemID)
		if errItem != nil {
			return nil, errItem
		}
		if _, err = s.requireRole(ctx, item.CollectionID, userID, "viewer"); err != nil {
			return nil, err
		}
		rows, err = s.repository.db.Query(ctx, `SELECT `+snapshotColumns+` FROM api_snapshots WHERE item_id=$1 ORDER BY created_at DESC LIMIT $2`, itemID, limit)
	} else {
		// User's own snapshots across collections (personal proof log).
		rows, err = s.repository.db.Query(ctx, `SELECT `+snapshotColumns+` FROM api_snapshots WHERE user_id=$1 ORDER BY created_at DESC LIMIT $2`, userID, limit)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]APISnapshot, 0)
	for rows.Next() {
		snap, scanErr := scanSnapshot(rows)
		if scanErr != nil {
			return nil, scanErr
		}
		out = append(out, *snap)
	}
	return out, rows.Err()
}

func (s *Service) GetSnapshot(ctx context.Context, userID, id string) (*APISnapshot, error) {
	row := s.repository.db.QueryRow(ctx, `SELECT `+snapshotColumns+` FROM api_snapshots WHERE id=$1`, id)
	snap, err := scanSnapshot(row)
	if err != nil {
		return nil, err
	}
	if snap.CollectionID != nil && *snap.CollectionID != "" {
		if _, err := s.requireRole(ctx, *snap.CollectionID, userID, "viewer"); err != nil {
			return nil, ErrForbidden
		}
		return snap, nil
	}
	if snap.UserID != userID {
		return nil, ErrForbidden
	}
	return snap, nil
}

func scanSnapshot(row pgx.Row) (*APISnapshot, error) {
	var s APISnapshot
	var qBytes, hBytes []byte
	if err := row.Scan(&s.ID, &s.Digest, &s.CollectionID, &s.ItemID, &s.UserID, &s.UserLabel, &s.Method, &s.URL,
		&qBytes, &hBytes, &s.RequestBody, &s.ResponseStatus, &s.ResponseTimeMS, &s.ResponseBodyPreview,
		&s.ResponseSaved, &s.OriginIP, &s.ClientIP, &s.Environment, &s.CreatedAt); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrTestNotFound
		}
		return nil, err
	}
	_ = json.Unmarshal(qBytes, &s.QueryParams)
	_ = json.Unmarshal(hBytes, &s.Headers)
	if s.QueryParams == nil {
		s.QueryParams = map[string]string{}
	}
	if s.Headers == nil {
		s.Headers = map[string]string{}
	}
	return &s, nil
}
