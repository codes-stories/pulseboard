package apitests

import (
	"encoding/json"
	"net/http"
	"strings"
	"sync"
	"time"
)

type presenceMember struct {
	ClientID string `json:"client_id"`
	UserID   string `json:"user_id,omitempty"`
	Name     string `json:"name"`
	Team     string `json:"team"`
	Status   string `json:"status"` // e.g. "viewing POST /orders"
	Color    string `json:"color"`
	LastSeen int64  `json:"last_seen"`
}

type presenceHub struct {
	mu    sync.Mutex
	rooms map[string]map[string]presenceMember // roomKey -> clientID -> member
}

var globalPresence = &presenceHub{rooms: make(map[string]map[string]presenceMember)}

const presenceTTL = 35 * time.Second

func (h *presenceHub) beat(room string, m presenceMember) []presenceMember {
	m.LastSeen = time.Now().UnixMilli()
	m.ClientID = strings.TrimSpace(m.ClientID)
	if m.ClientID == "" || len(m.ClientID) > 64 {
		return nil
	}
	if m.Name == "" {
		m.Name = "Guest"
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	members := h.rooms[room]
	if members == nil {
		members = make(map[string]presenceMember)
		h.rooms[room] = members
	}
	members[m.ClientID] = m
	cutoff := time.Now().Add(-presenceTTL).UnixMilli()
	out := make([]presenceMember, 0, len(members))
	for id, entry := range members {
		if entry.LastSeen < cutoff {
			delete(members, id)
			continue
		}
		out = append(out, entry)
	}
	return out
}

// PresenceHeartbeat lets clients in the same collection room discover who is
// currently online. No authentication required (supports guest collaboration);
// names/teams are display-only and never grant authorization.
func (h *Handler) PresenceHeartbeat(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Room     string `json:"room"`
		ClientID string `json:"client_id"`
		Name     string `json:"name"`
		Team     string `json:"team"`
		Status   string `json:"status"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Room == "" {
		writeError(w, http.StatusBadRequest, "room and client_id are required")
		return
	}
	if len(req.Name) > 80 {
		req.Name = req.Name[:80]
	}
	if len(req.Team) > 60 {
		req.Team = req.Team[:60]
	}
	if len(req.Status) > 120 {
		req.Status = req.Status[:120]
	}
	online := globalPresence.beat(req.Room, presenceMember{
		ClientID: req.ClientID, Name: req.Name, Team: req.Team, Status: req.Status, Color: colorFor(req.ClientID),
	})
	writeJSON(w, http.StatusOK, map[string]any{"online": online, "count": len(online)})
}

func colorFor(seed string) string {
	palette := []string{"#f59e0b", "#10b981", "#3b82f6", "#8b5cf6", "#ec4899", "#06b6d4", "#ef4444"}
	var h uint32
	for i := 0; i < len(seed); i++ {
		h = h*31 + uint32(seed[i])
	}
	return palette[int(h)%len(palette)]
}
