package apitests

import (
	"context"
	"errors"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

var ErrOrgForbidden = errors.New("not permitted in this organization")

type APIOrganization struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	Slug      string    `json:"slug"`
	Role      string    `json:"role,omitempty"`
	CreatedAt time.Time `json:"created_at"`
}

type OrgMemberInfo struct {
	UserID    string    `json:"user_id"`
	Name      string    `json:"name"`
	Email     string    `json:"email"`
	Role      string    `json:"role"`
	TeamName  string    `json:"team_name"`
	CreatedAt time.Time `json:"created_at"`
}

var slugRe = regexp.MustCompile(`[^a-z0-9-]+`)

func slugify(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	s = strings.ReplaceAll(s, " ", "-")
	s = slugRe.ReplaceAllString(s, "")
	s = strings.Trim(s, "-")
	if s == "" {
		s = "org"
	}
	return s
}

func (s *Service) orgRole(ctx context.Context, orgID, userID string) (string, error) {
	var role string
	err := s.repository.db.QueryRow(ctx, `SELECT role FROM api_organization_members WHERE org_id=$1 AND user_id=$2`, orgID, userID).Scan(&role)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrOrgForbidden
	}
	if err != nil {
		return "", err
	}
	return role, nil
}

func (s *Service) CreateOrganization(ctx context.Context, userID, name, teamName string) (*APIOrganization, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return nil, ErrInvalidInput
	}
	baseSlug := slugify(name)
	slug := baseSlug
	for i := 1; i <= 20; i++ {
		var exists bool
		_ = s.repository.db.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM api_organizations WHERE slug=$1)`, slug).Scan(&exists)
		if !exists {
			break
		}
		slug = baseSlug + "-" + time.Now().UTC().Format("150405")
	}
	now := time.Now().UTC()
	org := &APIOrganization{ID: newID(), Name: name, Slug: slug, Role: "owner", CreatedAt: now}
	tx, err := s.repository.db.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `INSERT INTO api_organizations (id, name, slug, created_by, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$5)`, org.ID, org.Name, org.Slug, userID, now); err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO api_organization_members (org_id, user_id, role, team_name) VALUES ($1,$2,'owner',$3)`, org.ID, userID, teamName); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return org, nil
}

func (s *Service) ListOrganizations(ctx context.Context, userID string) ([]APIOrganization, error) {
	rows, err := s.repository.db.Query(ctx, `
		SELECT o.id, o.name, o.slug, m.role, o.created_at
		FROM api_organizations o JOIN api_organization_members m ON m.org_id=o.id
		WHERE m.user_id=$1 ORDER BY o.created_at ASC`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]APIOrganization, 0)
	for rows.Next() {
		var o APIOrganization
		if err := rows.Scan(&o.ID, &o.Name, &o.Slug, &o.Role, &o.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, o)
	}
	return out, rows.Err()
}

func (s *Service) ListOrgMembers(ctx context.Context, userID, orgID string) ([]OrgMemberInfo, error) {
	if _, err := s.orgRole(ctx, orgID, userID); err != nil {
		return nil, err
	}
	rows, err := s.repository.db.Query(ctx, `
		SELECT u.id, u.name, u.email, m.role, m.team_name, m.created_at
		FROM api_organization_members m JOIN auth_users u ON u.id=m.user_id
		WHERE m.org_id=$1 ORDER BY m.created_at ASC`, orgID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]OrgMemberInfo, 0)
	for rows.Next() {
		var m OrgMemberInfo
		if err := rows.Scan(&m.UserID, &m.Name, &m.Email, &m.Role, &m.TeamName, &m.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

func (s *Service) AddOrgMember(ctx context.Context, actorID, orgID, email, role, teamName string) error {
	r, err := s.orgRole(ctx, orgID, actorID)
	if err != nil || (r != "owner" && r != "admin") {
		return ErrOrgForbidden
	}
	if role == "" {
		role = "member"
	}
	if role != "admin" && role != "member" && role != "viewer" {
		return ErrInvalidInput
	}
	res, err := s.repository.db.Exec(ctx, `
		INSERT INTO api_organization_members (org_id, user_id, role, team_name)
		SELECT $1, u.id, $3, $4 FROM auth_users u WHERE lower(u.email)=$2
		ON CONFLICT (org_id, user_id) DO UPDATE SET role=EXCLUDED.role, team_name=EXCLUDED.team_name`,
		orgID, strings.ToLower(strings.TrimSpace(email)), role, teamName)
	if err != nil {
		return err
	}
	if res.RowsAffected() == 0 {
		return ErrMemberUserMissing
	}
	return nil
}

// UpdateCollectionSharing updates visibility, org_id, and explicit allowed users (viewer/editor role).
func (s *Service) UpdateCollectionSharing(ctx context.Context, actorID, collectionID, visibility string, orgID *string, allowedUsers []struct{ Email, Role string }) error {
	if _, err := s.requireRole(ctx, collectionID, actorID, "owner"); err != nil {
		// admin also allowed
		if _, err2 := s.requireRole(ctx, collectionID, actorID, "admin"); err2 != nil {
			return ErrForbidden
		}
	}
	if visibility != "private" && visibility != "org_public" && visibility != "public" {
		return ErrInvalidInput
	}
	if visibility == "org_public" && (orgID == nil || *orgID == "") {
		return errors.New("org_public visibility requires selecting an organization")
	}
	if orgID != nil && *orgID != "" {
		if _, err := s.orgRole(ctx, *orgID, actorID); err != nil {
			return ErrOrgForbidden
		}
	}
	_, err := s.repository.db.Exec(ctx, `UPDATE api_collections SET visibility=$3, org_id=$4, updated_at=now() WHERE id=$1 AND user_id=$2`,
		collectionID, actorID, visibility, orgID)
	if err != nil {
		return err
	}
	for _, au := range allowedUsers {
		r := au.Role
		if r != "editor" {
			r = "viewer"
		}
		_, _ = s.repository.db.Exec(ctx, `
			INSERT INTO api_collection_members (collection_id, user_id, role, granted_by)
			SELECT $1, u.id, $3, $4 FROM auth_users u WHERE lower(u.email)=$2 AND u.id != $4
			ON CONFLICT (collection_id, user_id) DO UPDATE SET role=EXCLUDED.role`,
			collectionID, strings.ToLower(strings.TrimSpace(au.Email)), r, actorID)
	}
	s.LogAudit(ctx, collectionID, "", actorID, "collection.share", "PUT", visibility, "", nil, nil, map[string]any{"visibility": visibility, "org_id": orgID})
	return nil
}
