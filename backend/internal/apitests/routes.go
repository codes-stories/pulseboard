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
