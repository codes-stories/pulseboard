package apitests

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"time"
)

type LiveOverride struct {
	CollectionID  string          `json:"collection_id"`
	ItemID        string          `json:"item_id"`
	Body          string          `json:"body"`
	Headers       json.RawMessage `json:"headers"`
	Method        string          `json:"method"`
	URL           string          `json:"url"`
	UpdatedBy     string          `json:"updated_by"`
	UpdatedByName string          `json:"updated_by_name"`
	Version       int64           `json:"version"`
	UpdatedAt     time.Time       `json:"updated_at"`
}

// In-process SSE fanout for low-latency multi-tab demo sync (backed by Postgres so refresh/rejoin is durable).
type liveRoomHub struct {
	mu    sync.Mutex
	rooms map[string]map[chan LiveOverride]bool
}

var globalLiveRooms = &liveRoomHub{rooms: make(map[string]map[chan LiveOverride]bool)}

func (h *liveRoomHub) subscribe(room string) chan LiveOverride {
	ch := make(chan LiveOverride, 32)
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.rooms[room] == nil {
		h.rooms[room] = make(map[chan LiveOverride]bool)
	}
	h.rooms[room][ch] = true
	return ch
}

func (h *liveRoomHub) unsubscribe(room string, ch chan LiveOverride) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.rooms[room] != nil {
		delete(h.rooms[room], ch)
		close(ch)
	}
}

func (h *liveRoomHub) broadcast(room string, ev LiveOverride) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for ch := range h.rooms[room] {
		select {
		case ch <- ev:
		default: // drop if a slow client is backed up rather than blocking everyone
		}
	}
}

func (s *Service) GetLiveOverride(ctx context.Context, userID, collectionID, itemID string) (*LiveOverride, error) {
	if _, err := s.requireRole(ctx, collectionID, userID, "viewer"); err != nil {
		return nil, err
	}
	row := s.repository.db.QueryRow(ctx, `SELECT collection_id, item_id, body, headers, method, url, updated_by, updated_by_name, version, updated_at FROM api_live_overrides WHERE collection_id=$1 AND item_id=$2`, collectionID, itemID)
	var lo LiveOverride
	if err := row.Scan(&lo.CollectionID, &lo.ItemID, &lo.Body, &lo.Headers, &lo.Method, &lo.URL, &lo.UpdatedBy, &lo.UpdatedByName, &lo.Version, &lo.UpdatedAt); err != nil {
		return nil, nil // no override — UI uses saved item
	}
	return &lo, nil
}

// PutLiveOverride updates the shared live draft used by the team during a demo.
// Anyone with at least viewer access (allowed users / public collection viewers) can tweak demo payloads live;
// changes are persisted in api_live_overrides and broadcast over SSE without overwriting saved request templates.
func (s *Service) PutLiveOverride(ctx context.Context, userID, collectionID, itemID string, body string, headers map[string]string, method, url string) (*LiveOverride, error) {
	if _, err := s.requireRole(ctx, collectionID, userID, "viewer"); err != nil {
		return nil, err
	}
	if method == "" {
		method = "GET"
	}
	var name string
	_ = s.repository.db.QueryRow(ctx, `SELECT name FROM auth_users WHERE id=$1`, userID).Scan(&name)
	if name == "" {
		name = "Team member"
	}
	hJSON, _ := json.Marshal(headers)
	var lo LiveOverride
	err := s.repository.db.QueryRow(ctx, `
		INSERT INTO api_live_overrides (collection_id, item_id, body, headers, method, url, updated_by, updated_by_name, version, updated_at)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,1,now())
		ON CONFLICT (collection_id, item_id) DO UPDATE
		SET body=EXCLUDED.body, headers=EXCLUDED.headers, method=EXCLUDED.method, url=EXCLUDED.url,
		    updated_by=EXCLUDED.updated_by, updated_by_name=EXCLUDED.updated_by_name,
		    version = api_live_overrides.version + 1, updated_at = now()
		RETURNING version, updated_at`,
		collectionID, itemID, body, hJSON, method, url, userID, name).Scan(&lo.Version, &lo.UpdatedAt)
	if err != nil {
		return nil, err
	}
	lo.CollectionID = collectionID
	lo.ItemID = itemID
	lo.Body = body
	lo.Headers = hJSON
	lo.Method = method
	lo.URL = url
	lo.UpdatedBy = userID
	lo.UpdatedByName = name

	// Broadcast to all open demo screens
	globalLiveRooms.broadcast(collectionID, lo)

	// Emit Kafka event asynchronously so consumers (e.g. event-driven services under test) react
	go s.EnqueueEvent(context.Background(), collectionID, "", defaultKafkaTopic, "api.payload.edited", itemID, map[string]any{
		"event": "api.payload.edited", "collection_id": collectionID, "item_id": itemID,
		"body": body, "method": method, "url": url, "version": lo.Version, "updated_by": name, "updated_at": lo.UpdatedAt,
	}, "live-demo")
	return &lo, nil
}

// CommitLiveOverride promotes a live demo draft into the persisted saved collection item (only editor+ can commit).
func (s *Service) CommitLiveOverride(ctx context.Context, userID, collectionID, itemID string) (*APICollectionItem, error) {
	if _, err := s.requireRole(ctx, collectionID, userID, "editor"); err != nil {
		return nil, err
	}
	lo, err := s.GetLiveOverride(ctx, userID, collectionID, itemID)
	if err != nil || lo == nil {
		return nil, errors.New("no live override to commit")
	}
	item, err := s.repository.GetItemAnyUser(ctx, itemID)
	if err != nil {
		// Live session with ad-hoc item key: cannot commit to non-saved item; return error clearly.
		return nil, ErrCollectionItemNotFound
	}
	item.Body = lo.Body
	var hdr map[string]string
	_ = json.Unmarshal(lo.Headers, &hdr)
	hj, _ := json.Marshal(hdr)
	item.Headers = hj
	if lo.URL != "" {
		item.URL = lo.URL
	}
	if lo.Method != "" {
		item.Method = lo.Method
	}
	if err := s.repository.UpdateItem(ctx, item); err != nil {
		return nil, err
	}
	s.LogAudit(ctx, collectionID, itemID, userID, "demo.commit", item.Method, item.URL, "", nil, nil, map[string]any{"version": lo.Version})
	s.EnqueueEvent(ctx, collectionID, "", defaultKafkaTopic, "collection.updated", itemID, map[string]any{
		"event": "collection.updated", "collection_id": collectionID, "item_id": itemID, "body": item.Body,
	}, "demo-commit")
	return item, nil
}

func (s *Service) ClearLiveOverride(ctx context.Context, userID, collectionID, itemID string) error {
	if _, err := s.requireRole(ctx, collectionID, userID, "viewer"); err != nil {
		return err
	}
	_, err := s.repository.db.Exec(ctx, `DELETE FROM api_live_overrides WHERE collection_id=$1 AND item_id=$2`, collectionID, itemID)
	return err
}
