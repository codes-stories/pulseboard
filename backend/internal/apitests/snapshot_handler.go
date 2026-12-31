package apitests

import (
	"net/http"
	"strconv"

	authmw "github.com/gaurav/pulseboard/internal/auth/middleware"
	"github.com/go-chi/chi/v5"
)

func (h *Handler) CreateSnapshot(w http.ResponseWriter, r *http.Request) {
	user, ok := authmw.UserFromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return
	}
	var req CreateSnapshotRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid snapshot payload")
		return
	}
	snap, err := h.service.CreateSnapshot(r.Context(), user.ID, authmw.ClientIP(r), req)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, snap)
}

func (h *Handler) ListSnapshots(w http.ResponseWriter, r *http.Request) {
	user, ok := authmw.UserFromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return
	}
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	snaps, err := h.service.ListSnapshots(r.Context(), user.ID, r.URL.Query().Get("collection_id"), r.URL.Query().Get("item_id"), limit)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, snaps)
}

func (h *Handler) GetSnapshot(w http.ResponseWriter, r *http.Request) {
	user, ok := authmw.UserFromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return
	}
	snap, err := h.service.GetSnapshot(r.Context(), user.ID, chi.URLParam(r, "snapshotID"))
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, snap)
}
