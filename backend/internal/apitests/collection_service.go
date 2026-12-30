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
		Description: strings.TrimSpace(req.Description), CreatedAt: now, UpdatedAt: now,
	}
	if err := s.repository.CreateCollection(ctx, c); err != nil {
		return nil, err
	}
	return c, nil
}

func (s *Service) ListCollections(ctx context.Context, userID string) ([]APICollection, error) {
	return s.repository.ListCollections(ctx, userID)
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
	if _, err := s.repository.GetCollection(ctx, collectionID, userID); err != nil {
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
	return item, nil
}

func (s *Service) ListItems(ctx context.Context, userID, collectionID string) ([]APICollectionItem, error) {
	return s.repository.ListItems(ctx, collectionID, userID)
}

func (s *Service) GetItem(ctx context.Context, userID, itemID string) (*APICollectionItem, error) {
	return s.repository.GetItem(ctx, itemID, userID)
}

func (s *Service) UpdateItem(ctx context.Context, userID, itemID string, req SaveCollectionItemRequest) (*APICollectionItem, error) {
	existing, err := s.repository.GetItem(ctx, itemID, userID)
	if err != nil {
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
	return existing, nil
}

func (s *Service) DeleteItem(ctx context.Context, userID, itemID string) error {
	return s.repository.DeleteItem(ctx, itemID, userID)
}

// RecordRun stores a run snapshot with server-side timestamp ONLY when the
// item's save_responses toggle is enabled. Returns (run, true, nil) when saved
// and (nil, false, nil) when persistence was disabled by the toggle.
func (s *Service) RecordRun(ctx context.Context, userID, itemID string, result *ProxyResponse) (*APICollectionRun, bool, error) {
	item, err := s.repository.GetItem(ctx, itemID, userID)
	if err != nil {
		return nil, false, err
	}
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
	if _, err := s.repository.GetItem(ctx, itemID, userID); err != nil {
		if errors.Is(err, ErrCollectionItemNotFound) {
			return nil, ErrCollectionItemNotFound
		}
		return nil, err
	}
	return s.repository.ListRuns(ctx, itemID, userID, limit)
}

func intPtr(v int) *int { return &v }
