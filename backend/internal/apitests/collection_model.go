package apitests

import (
	"encoding/json"
	"time"
)

type APICollection struct {
	ID          string    `json:"id"`
	UserID      string    `json:"user_id"`
	Name        string    `json:"name"`
	Description string    `json:"description"`
	OrgID       *string   `json:"org_id,omitempty"`
	Visibility  string    `json:"visibility"`
	CreatedAt   time.Time `json:"created_at"`
	UpdatedAt   time.Time `json:"updated_at"`
}

type APICollectionItem struct {
	ID            string          `json:"id"`
	CollectionID  string          `json:"collection_id"`
	UserID        string          `json:"user_id"`
	Name          string          `json:"name"`
	Method        string          `json:"method"`
	URL           string          `json:"url"`
	Headers       json.RawMessage `json:"headers"`
	Body          string          `json:"body"`
	SavePayload   bool            `json:"save_payload"`
	SaveResponses bool            `json:"save_responses"`
	CreatedAt     time.Time       `json:"created_at"`
	UpdatedAt     time.Time       `json:"updated_at"`
}

type APICollectionRun struct {
	ID             string    `json:"id"`
	ItemID         string    `json:"item_id"`
	CollectionID   string    `json:"collection_id"`
	UserID         string    `json:"user_id"`
	Method         string    `json:"method"`
	URL            string    `json:"url"`
	ResponseStatus *int      `json:"response_status,omitempty"`
	ResponseBody   string    `json:"response_body"`
	ResponseTimeMS *int      `json:"response_time_ms,omitempty"`
	ExecutedAt     time.Time `json:"executed_at"`
}

type SaveCollectionRequest struct {
	Name        string `json:"name"`
	Description string `json:"description"`
}

type SaveCollectionItemRequest struct {
	Name          string          `json:"name"`
	Method        string          `json:"method"`
	URL           string          `json:"url"`
	Headers       json.RawMessage `json:"headers,omitempty"`
	Body          string          `json:"body"`
	SavePayload   *bool           `json:"save_payload,omitempty"`
	SaveResponses *bool           `json:"save_responses,omitempty"`
}
