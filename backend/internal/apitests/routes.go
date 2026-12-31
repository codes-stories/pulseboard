package apitests

import (
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"

	authmw "github.com/gaurav/pulseboard/internal/auth/middleware"
)

// ToolRoutes returns the API-tester tool routes (proxy + AI payload generation).
//
// The proxy endpoint is rate-limited per IP (and per user when authenticated).
// Anonymous callers can only proxy public targets; private/LAN targets require a
// valid user token and never permit cloud metadata endpoints.
func (m *Module) ToolRoutes(jwtSecret string) http.Handler {
	r := chi.NewRouter()

	proxyLimiter := authmw.NewMemoryRateLimiter(30, time.Minute)
	proxyRateLimit := authmw.RateLimit(proxyLimiter, func(r *http.Request) string {
		if user, ok := authmw.UserFromContext(r.Context()); ok {
			return "user:" + user.ID
		}
		return "ip:" + authmw.ClientIP(r)
	})

	r.With(
		optionalAuth(jwtSecret),
		proxyRateLimit,
	).Post("/proxy", m.handler.Proxy)

	payloadLimiter := authmw.NewMemoryRateLimiter(20, time.Minute)
	r.With(authmw.RateLimit(payloadLimiter, nil)).Post("/ai/payload", m.handler.GeneratePayloads)
	termLimiter := authmw.NewMemoryRateLimiter(30, time.Minute)
	r.With(authmw.RateLimit(termLimiter, nil)).Post("/terminal", m.handler.RunTerminal)
	presenceLimiter := authmw.NewMemoryRateLimiter(60, time.Minute)
	r.With(authmw.RateLimit(presenceLimiter, nil)).Post("/presence", m.handler.PresenceHeartbeat)

	return r
}

func optionalAuth(jwtSecret string) authmw.Middleware {
	return authmw.OptionalUser(jwtSecret)
}

// CollectionRoutes returns authenticated collection/item/run endpoints.
func (m *Module) CollectionRoutes() http.Handler {
	r := chi.NewRouter()

	r.Get("/", m.handler.ListCollections)
	r.Post("/", m.handler.CreateCollection)

	r.Route("/{collectionID}", func(r chi.Router) {
		r.Put("/", m.handler.UpdateCollection)
		r.Delete("/", m.handler.DeleteCollection)
		r.Get("/items", m.handler.ListItems)
		r.Post("/items", m.handler.CreateItem)
	})

	r.Put("/items/{itemID}", m.handler.UpdateItem)
	r.Delete("/items/{itemID}", m.handler.DeleteItem)
	r.Get("/items/{itemID}/runs", m.handler.ListRuns)
	r.Post("/items/{itemID}/runs", m.handler.RecordRun)

	r.Get("/{collectionID}/members", m.handler.ListCollaborators)
	r.Post("/{collectionID}/members", m.handler.AddCollaborator)
	r.Delete("/{collectionID}/members/{memberUserID}", m.handler.RemoveCollaborator)
	r.Get("/{collectionID}/audit", m.handler.ListAuditEvents)
	r.Get("/{collectionID}/snapshots", m.handler.ListSnapshots)
	r.Put("/{collectionID}/sharing", m.handler.UpdateCollectionSharing)
	r.Get("/{collectionID}/live/{itemID}", m.handler.GetLiveOverride)
	r.Put("/{collectionID}/live/{itemID}", m.handler.PutLiveOverride)
	r.Post("/{collectionID}/live/{itemID}/commit", m.handler.CommitLiveOverride)
	r.Delete("/{collectionID}/live/{itemID}", m.handler.ClearLiveOverride)
	r.Get("/{collectionID}/live-stream", m.handler.StreamLiveRoom)

	return r
}

// Routes returns the authenticated saved-tests CRUD router. It is mounted by
// main under the user JWT middleware, so every handler here is owner-scoped.
func (m *Module) Routes() http.Handler {
	r := chi.NewRouter()

	r.Get("/", m.handler.ListTests)
	r.Post("/", m.handler.CreateTest)

	r.Route("/{testID}", func(r chi.Router) {
		r.Get("/", m.handler.GetTest)
		r.Put("/", m.handler.UpdateTest)
		r.Delete("/", m.handler.DeleteTest)
	})

	return r
}

// SharesRoutes exposes authenticated share creation/revocation and public share retrieval.
func (m *Module) SharesRoutes(jwtSecret string) http.Handler {
	r := chi.NewRouter()
	r.With(authmw.RequireUser(jwtSecret)).Post("/", m.handler.CreateShare)
	r.With(authmw.RequireUser(jwtSecret)).Delete("/{token}", m.handler.RevokeShare)
	r.Get("/{token}", m.handler.GetPublicShare)
	return r
}

func (m *Module) OrgRoutes() http.Handler {
	r := chi.NewRouter()
	r.Get("/", m.handler.ListOrganizations)
	r.Post("/", m.handler.CreateOrganization)
	r.Get("/{orgID}/members", m.handler.ListOrgMembers)
	r.Post("/{orgID}/members", m.handler.AddOrgMember)
	return r
}

func (m *Module) KafkaRoutes() http.Handler {
	r := chi.NewRouter()
	r.Get("/", m.handler.ListKafkaEvents)
	r.Post("/publish", m.handler.PublishKafkaEvent)
	return r
}

func (m *Module) SnapshotRoutes() http.Handler {
	r := chi.NewRouter()
	r.Get("/", m.handler.ListSnapshots)
	r.Post("/", m.handler.CreateSnapshot)
	r.Get("/{snapshotID}", m.handler.GetSnapshot)
	return r
}
