package apitests

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"
)

func normalizeCollectionName(name string) (string, error) {
	trimmed := strings.TrimSpace(name)
	if trimmed == "" {
		return "", ErrInvalidInput
	}
	if len(trimmed) > 120 {
		trimmed = trimmed[:120]
	}
	return trimmed, nil
}

func (s *Service) SaveCollection(ctx context.Context, userID string, req SaveCollectionRequest) (*APICollection, error) {
	name, err := normalizeCollectionName(req.Name)
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	c := &APICollection{
		ID: newID(), UserID: userID, Name: name,
		Description: strings.TrimSpace(req.Description), Visibility: "private", CreatedAt: now, UpdatedAt: now,
	}
	if err := s.repository.CreateCollection(ctx, c); err != nil {
		return nil, err
	}
	s.ensureCollectionOwner(ctx, c.ID, userID)
	s.LogAudit(ctx, c.ID, "", userID, "collection.create", "POST", "/api-collections", "", nil, nil, map[string]string{"name": c.Name})
	s.EnqueueEvent(ctx, c.ID, "", defaultKafkaTopic, "collection.saved", c.ID, map[string]any{"event": "collection.saved", "collection_id": c.ID, "name": c.Name}, "collection")
	return c, nil
}

func (s *Service) ListCollections(ctx context.Context, userID string) ([]APICollection, error) {
	rows, err := s.repository.db.Query(ctx, `
		SELECT DISTINCT c.id, c.user_id, c.name, c.description, c.org_id, c.visibility, c.created_at, c.updated_at
		FROM api_collections c
		LEFT JOIN api_collection_members m ON m.collection_id = c.id
		LEFT JOIN api_organization_members om ON om.org_id = c.org_id
		WHERE c.user_id = $1 OR m.user_id = $1
		   OR (c.visibility = 'org_public' AND om.user_id = $1)
		   OR (c.visibility = 'public' AND c.user_id = $1)
		ORDER BY c.updated_at DESC`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]APICollection, 0)
	for rows.Next() {
		var c APICollection
		if err := rows.Scan(&c.ID, &c.UserID, &c.Name, &c.Description, &c.OrgID, &c.Visibility, &c.CreatedAt, &c.UpdatedAt); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

func (s *Service) UpdateCollection(ctx context.Context, userID, id string, req SaveCollectionRequest) (*APICollection, error) {
	existing, err := s.repository.GetCollection(ctx, id, userID)
	if err != nil {
		return nil, err
	}
	name, err := normalizeCollectionName(req.Name)
	if err != nil {
		return nil, err
	}
	existing.Name = name
	existing.Description = strings.TrimSpace(req.Description)
	existing.UpdatedAt = time.Now().UTC()
	if err := s.repository.UpdateCollection(ctx, existing); err != nil {
		return nil, err
	}
	return existing, nil
}

func (s *Service) DeleteCollection(ctx context.Context, userID, id string) error {
	return s.repository.DeleteCollection(ctx, id, userID)
}

func (s *Service) SaveItem(ctx context.Context, userID, collectionID string, req SaveCollectionItemRequest) (*APICollectionItem, error) {
	if _, err := s.requireRole(ctx, collectionID, userID, "editor"); err != nil {
		return nil, err
	}
	name, err := normalizeCollectionName(req.Name)
	if err != nil {
		return nil, err
	}
	method := strings.ToUpper(strings.TrimSpace(req.Method))
	if method == "" {
		method = "GET"
	}
	if !validMethods[method] {
		return nil, ErrInvalidInput
	}
	target := strings.TrimSpace(req.URL)
	if target == "" {
		return nil, ErrInvalidInput
	}
	headers, err := normalizeHeaders(req.Headers)
	if err != nil {
		return nil, err
	}
	savePayload, saveResponses := true, true
	if req.SavePayload != nil {
		savePayload = *req.SavePayload
	}
	if req.SaveResponses != nil {
		saveResponses = *req.SaveResponses
	}

	item := &APICollectionItem{
		ID: newID(), CollectionID: collectionID, UserID: userID,
		Name: name, Method: method, URL: target, Headers: headers, Body: req.Body,
		SavePayload: savePayload, SaveResponses: saveResponses,
		CreatedAt: time.Now().UTC(), UpdatedAt: time.Now().UTC(),
	}
	if !savePayload {
		// Without "save payload", only minimal metadata (name/method/url) is retained.
		item.Headers = json.RawMessage(`{}`)
		item.Body = ""
	}
	if err := s.repository.CreateItem(ctx, item); err != nil {
		return nil, err
	}
	s.LogAudit(ctx, collectionID, item.ID, userID, "item.create", method, target, "", nil, nil, nil)
	s.EnqueueEvent(ctx, collectionID, "", defaultKafkaTopic, "item.saved", item.ID, map[string]any{"event": "item.saved", "collection_id": collectionID, "item_id": item.ID, "method": method, "url": target}, "collection")
	return item, nil
}

func (s *Service) ListItems(ctx context.Context, userID, collectionID string) ([]APICollectionItem, error) {
	if _, err := s.requireRole(ctx, collectionID, userID, "viewer"); err != nil {
		return nil, err
	}
	return s.repository.ListItemsAnyUser(ctx, collectionID)
}

func (s *Service) GetItem(ctx context.Context, userID, itemID string) (*APICollectionItem, error) {
	return s.repository.GetItem(ctx, itemID, userID)
}

func (s *Service) UpdateItem(ctx context.Context, userID, itemID string, req SaveCollectionItemRequest) (*APICollectionItem, error) {
	existing, err := s.repository.GetItemAnyUser(ctx, itemID)
	if err != nil {
		return nil, err
	}
	if _, err := s.requireRole(ctx, existing.CollectionID, userID, "editor"); err != nil {
		return nil, err
	}
	name, err := normalizeCollectionName(req.Name)
	if err != nil {
		return nil, err
	}
	method := strings.ToUpper(strings.TrimSpace(req.Method))
	if method == "" {
		method = existing.Method
	}
	if !validMethods[method] {
		return nil, ErrInvalidInput
	}
	headers, err := normalizeHeaders(req.Headers)
	if err != nil {
		return nil, err
	}
	savePayload, saveResponses := existing.SavePayload, existing.SaveResponses
	if req.SavePayload != nil {
		savePayload = *req.SavePayload
	}
	if req.SaveResponses != nil {
		saveResponses = *req.SaveResponses
	}

	existing.Name = name
	existing.Method = method
	if strings.TrimSpace(req.URL) != "" {
		existing.URL = strings.TrimSpace(req.URL)
	}
	existing.SavePayload = savePayload
	existing.SaveResponses = saveResponses
	existing.Headers = headers
	existing.Body = req.Body
	if !savePayload {
		existing.Headers = json.RawMessage(`{}`)
		existing.Body = ""
	}
	existing.UpdatedAt = time.Now().UTC()
	if err := s.repository.UpdateItem(ctx, existing); err != nil {
		return nil, err
	}
	s.LogAudit(ctx, existing.CollectionID, existing.ID, userID, "item.update", existing.Method, existing.URL, "", nil, nil, nil)
	s.EnqueueEvent(ctx, existing.CollectionID, "", defaultKafkaTopic, "item.saved", existing.ID, map[string]any{"event": "item.updated", "collection_id": existing.CollectionID, "item_id": existing.ID, "method": existing.Method, "url": existing.URL, "body": existing.Body}, "collection")
	return existing, nil
}

func (s *Service) DeleteItem(ctx context.Context, userID, itemID string) error {
	existing, err := s.repository.GetItemAnyUser(ctx, itemID)
	if err != nil {
		return err
	}
	if _, err := s.requireRole(ctx, existing.CollectionID, userID, "editor"); err != nil {
		return err
	}
	if err := s.repository.DeleteItem(ctx, itemID, existing.UserID); err != nil {
		return err
	}
	s.LogAudit(ctx, existing.CollectionID, itemID, userID, "item.delete", existing.Method, existing.URL, "", nil, nil, nil)
	return nil
}

// RecordRun stores a run snapshot with server-side timestamp ONLY when the
// item's save_responses toggle is enabled. Returns (run, true, nil) when saved
// and (nil, false, nil) when persistence was disabled by the toggle.
func (s *Service) RecordRun(ctx context.Context, userID, itemID string, result *ProxyResponse) (*APICollectionRun, bool, error) {
	item, err := s.repository.GetItemAnyUser(ctx, itemID)
	if err != nil {
		return nil, false, err
	}
	if _, err := s.requireRole(ctx, item.CollectionID, userID, "viewer"); err != nil {
		return nil, false, err
	}
	s.LogAudit(ctx, item.CollectionID, item.ID, userID, "item.run", item.Method, item.URL, "", &result.Status, intPtr(int(result.DurationMS)), nil)
	if !item.SaveResponses {
		return nil, false, nil
	}
	maxBody := int(s.config.MaxBodyBytes)
	if maxBody <= 0 {
		maxBody = 1 << 20
	}
	body := result.Body
	if len(body) > maxBody {
		body = body[:maxBody]
	}
	run := &APICollectionRun{
		ID:             newID(),
		ItemID:         item.ID,
		CollectionID:   item.CollectionID,
		UserID:         userID,
		Method:         item.Method,
		URL:            item.URL,
		ResponseStatus: &result.Status,
		ResponseBody:   body,
		ResponseTimeMS: intPtr(int(result.DurationMS)),
		ExecutedAt:     time.Now().UTC(),
	}
	if err := s.repository.CreateRun(ctx, run); err != nil {
		return nil, false, err
	}
	return run, true, nil
}

func (s *Service) ListRuns(ctx context.Context, userID, itemID string, limit int) ([]APICollectionRun, error) {
	item, err := s.repository.GetItemAnyUser(ctx, itemID)
	if err != nil {
		if errors.Is(err, ErrCollectionItemNotFound) {
			return nil, ErrCollectionItemNotFound
		}
		return nil, err
	}
	if _, err := s.requireRole(ctx, item.CollectionID, userID, "viewer"); err != nil {
		return nil, err
	}
	return s.repository.ListRuns(ctx, itemID, userID, limit)
}

func intPtr(v int) *int { return &v }
