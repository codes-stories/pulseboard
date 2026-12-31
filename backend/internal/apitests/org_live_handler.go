package apitests

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"time"

	authmw "github.com/gaurav/pulseboard/internal/auth/middleware"
	"github.com/go-chi/chi/v5"
)

func (h *Handler) ListOrganizations(w http.ResponseWriter, r *http.Request) {
	user, ok := authmw.UserFromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return
	}
	out, err := h.service.ListOrganizations(r.Context(), user.ID)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *Handler) CreateOrganization(w http.ResponseWriter, r *http.Request) {
	user, ok := authmw.UserFromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return
	}
	var req struct {
		Name     string `json:"name"`
		TeamName string `json:"team_name"`
	}
	if err := decodeJSON(r, &req); err != nil || req.Name == "" {
		writeError(w, http.StatusBadRequest, "organization name is required")
		return
	}
	org, err := h.service.CreateOrganization(r.Context(), user.ID, req.Name, req.TeamName)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, org)
}

func (h *Handler) ListOrgMembers(w http.ResponseWriter, r *http.Request) {
	user, ok := authmw.UserFromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return
	}
	out, err := h.service.ListOrgMembers(r.Context(), user.ID, chi.URLParam(r, "orgID"))
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *Handler) AddOrgMember(w http.ResponseWriter, r *http.Request) {
	user, ok := authmw.UserFromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return
	}
	var req struct {
		Email    string `json:"email"`
		Role     string `json:"role"`
		TeamName string `json:"team_name"`
	}
	if err := decodeJSON(r, &req); err != nil || req.Email == "" {
		writeError(w, http.StatusBadRequest, "email required")
		return
	}
	if err := h.service.AddOrgMember(r.Context(), user.ID, chi.URLParam(r, "orgID"), req.Email, req.Role, req.TeamName); err != nil {
		writeServiceError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) UpdateCollectionSharing(w http.ResponseWriter, r *http.Request) {
	user, ok := authmw.UserFromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return
	}
	var req struct {
		Visibility   string                         `json:"visibility"`
		OrgID        *string                        `json:"org_id"`
		AllowedUsers []struct{ Email, Role string } `json:"allowed_users"`
	}
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid sharing settings")
		return
	}
	if err := h.service.UpdateCollectionSharing(r.Context(), user.ID, chi.URLParam(r, "collectionID"), req.Visibility, req.OrgID, req.AllowedUsers); err != nil {
		writeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (h *Handler) GetLiveOverride(w http.ResponseWriter, r *http.Request) {
	user, ok := authmw.UserFromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return
	}
	lo, err := h.service.GetLiveOverride(r.Context(), user.ID, chi.URLParam(r, "collectionID"), chi.URLParam(r, "itemID"))
	if err != nil {
		writeServiceError(w, err)
		return
	}
	if lo == nil {
		writeJSON(w, http.StatusOK, map[string]any{"override": nil})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"override": lo})
}

func (h *Handler) PutLiveOverride(w http.ResponseWriter, r *http.Request) {
	user, ok := authmw.UserFromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return
	}
	var req struct {
		Body    string            `json:"body"`
		Headers map[string]string `json:"headers"`
		Method  string            `json:"method"`
		URL     string            `json:"url"`
	}
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid live payload")
		return
	}
	lo, err := h.service.PutLiveOverride(r.Context(), user.ID, chi.URLParam(r, "collectionID"), chi.URLParam(r, "itemID"), req.Body, req.Headers, req.Method, req.URL)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, lo)
}

func (h *Handler) CommitLiveOverride(w http.ResponseWriter, r *http.Request) {
	user, ok := authmw.UserFromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return
	}
	item, err := h.service.CommitLiveOverride(r.Context(), user.ID, chi.URLParam(r, "collectionID"), chi.URLParam(r, "itemID"))
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, item)
}

func (h *Handler) ClearLiveOverride(w http.ResponseWriter, r *http.Request) {
	user, ok := authmw.UserFromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return
	}
	if err := h.service.ClearLiveOverride(r.Context(), user.ID, chi.URLParam(r, "collectionID"), chi.URLParam(r, "itemID")); err != nil {
		writeServiceError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// StreamLiveRoom streams live payload changes to all team members watching the same collection (SSE).
func (h *Handler) StreamLiveRoom(w http.ResponseWriter, r *http.Request) {
	user, ok := authmw.UserFromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return
	}
	collectionID := chi.URLParam(r, "collectionID")
	if _, err := h.service.requireRole(r.Context(), collectionID, user.ID, "viewer"); err != nil {
		writeServiceError(w, err)
		return
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, http.StatusInternalServerError, "streaming unsupported")
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")

	ch := globalLiveRooms.subscribe(collectionID)
	defer globalLiveRooms.unsubscribe(collectionID, ch)

	_, _ = fmt.Fprintf(w, "event: connected\ndata: {\"room\":\"%s\"}\n\n", collectionID)
	flusher.Flush()

	heartbeat := time.NewTicker(20 * time.Second)
	defer heartbeat.Stop()

	for {
		select {
		case <-r.Context().Done():
			return
		case <-heartbeat.C:
			_, _ = fmt.Fprint(w, ": ping\n\n")
			flusher.Flush()
		case ev, open := <-ch:
			if !open {
				return
			}
			raw, _ := json.Marshal(ev)
			_, _ = fmt.Fprintf(w, "event: override\ndata: %s\n\n", raw)
			flusher.Flush()
		}
	}
}

func (h *Handler) PublishKafkaEvent(w http.ResponseWriter, r *http.Request) {
	user, ok := authmw.UserFromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return
	}
	var req struct {
		CollectionID string          `json:"collection_id,omitempty"`
		Topic        string          `json:"topic"`
		Key          string          `json:"key"`
		Payload      json.RawMessage `json:"payload"`
	}
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid kafka payload")
		return
	}
	ev, err := h.service.PublishEventManual(r.Context(), user.ID, req.CollectionID, req.Topic, req.Key, req.Payload)
	writeJSON(w, http.StatusOK, map[string]any{"event": ev, "published": err == nil && ev != nil && ev.Status == "published", "note": errString(err)})
}

func errString(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}

func (h *Handler) ListKafkaEvents(w http.ResponseWriter, r *http.Request) {
	user, ok := authmw.UserFromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return
	}
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	out, err := h.service.ListKafkaEvents(r.Context(), user.ID, r.URL.Query().Get("collection_id"), limit)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}
