# PulseBoard Collaborative API Studio — Implementation Roadmap

> **Priority:** Collections + Save toggles (payload/response with timestamps) → Secure Share (with/without credentials) → Collaboration & Audit History. Remote-localhost calls, live streaming, and SSH/Claude RCA come after the collaboration core is solid.

---

## 1. Vision & Differentiation

A Chrome-native, collaborative API workspace where developers and testers can test **any API, on any reachable machine** — public deployments, private VPCs, their own `localhost`, or a teammate's online `localhost` — and turn results into **reproducible, shareable, auditable evidence**.

What existing tools (Postman, Insomnia, Bruno, curl) don't do well together:
1. **No CORS / browser-header wall** — real requests execute from a proper runtime, not restricted browser `fetch`.
2. **Reach into `localhost` and private networks without manual tunnel setup** — via PulseBoard agents and an optional Chrome extension bridge.
3. **Answer "who ran what, against which environment, with which result?"** — immutable run ledger, environments, and run provenance (origin IP, domain/VM, agent ID).
4. **Instant RCA** — share a failing run (with secrets auto-redacted) and let Claude correlate response + server logs over SSH.

---

## 2. Grounding in the Current Codebase

### What already exists
- **Frontend:** `pulseboard_monitoring/components/api-tester/` (`ApiWorkspace` in `index.tsx`, request/response builders, history sidebar with localStorage capped at 50 entries, `classifyTarget` in `helpers.ts` already classifies `local` / `private` / `public` / `metadata`).
- **Backend (`backend/internal/apitests/`):**
  - `POST /tools/proxy` (`proxy.go` `SendRequest`) proxies HTTP with timeouts, size caps, and cloud-metadata blocking. `APITEST_ALLOW_PRIVATE` (default `false`) allows private targets via env config.
  - `POST /tools/ai/payload` — AI payload generation hook (`handler.GeneratePayloads`) — **reuse this client/pattern for Claude log/RCA analysis later.**
  - Authenticated `/api-tests` CRUD (`RequireUser` JWT middleware) with a flat `api_tests` table (`user_id` owner-scoped, single last response stored).
- **Realtime precedent:** `backend/internal/metrics/hub.go` already runs an in-process pub/sub hub for live metrics — reuse this pattern for execution streaming.
- **Agent fleet:** `backend/internal/agents/` already handles agent registration, API keys, heartbeats, and online status — the natural discovery mechanism for routing calls to an online teammate's agent.

### Gaps & security bugs to fix first
1. **`POST /tools/proxy` is unauthenticated** (`ToolRoutes` mounted outside JWT middleware in `backend/cmd/api/main.go:158`). Opening it to private/localhost targets makes PulseBoard an open proxy into internal networks.
2. **SSRF allow flag is client-controllable:** `proxy.go` does `allowPrivate := s.config.AllowPrivate || req.AllowPrivate` — any caller can pass `AllowPrivate: true` to hit RFC1918 addresses (cloud metadata `169.254.169.254` is still blocked, but LAN services are exposed).
3. **`APITest` model is flat and owner-only:** no collections/folders, environments, multiple saved runs per test, RBAC sharing, or collaborator roles.
4. **Direct browser `fetch` is NOT the execution path** — browser requests to `localhost` or other origins fail CORS or mixed-content (HTTPS page → HTTP localhost) and cannot set `Cookie`, `Host`, etc. All execution must go through **execution runners** (backend runner, local runner, or agent runner).

---

## 3. Target Architecture: Three Execution Runners

To make Chrome feel like a terminal ("run from here, run from my laptop, run from a teammate's machine") while keeping security, introduce an explicit **Execution Target / Runner** selector next to Send:

```
Browser UI (Chrome)
   │  HTTPS (REST + WebSocket/SSE stream)
   ▼
Go API (orchestrator, auth, RBAC, audit, storage)
   ├── Runner A: Server Runner    — executes from PulseBoard backend (deployed/public/VPC URLs; fixed CIDR egress)
   ├── Runner B: Local Bridge     — executes from user's own machine:
   │      • Option 1 (recommended, cross-platform): `pulseboard-runner` tiny local daemon / Go agent on 127.0.0.1
   │      • Option 2 (zero-install bonus): Chrome Extension (Manifest V3, nativeMessaging or offscreen fetch)
   └── Runner C: Remote Peer Agent — executes on a teammate's machine via their connected agent (must be online)
```

### Which runner for which URL (auto-routing + manual override)
| Target URL | Default runner | Why |
|---|---|---|
| `https://api.prod.example.com` | Server Runner (or auto-select fastest healthy) | No CORS issues, works even when client laptop is offline/asleep, auditable server egress IP |
| `http://localhost:3000`, `127.0.0.1`, LAN IP (`10.x`, `192.168.x`) | Local Bridge (user's own machine) | "localhost" means *the user's laptop*, NOT the PulseBoard server |
| Teammate's `localhost` (`target_user_id` selected) | Remote Peer Agent on that user's online agent | Teammate explicitly opts in & must be online |

**Key rule:** never guess that `localhost` means the backend server. Always bind `localhost` requests to an explicit `origin` runner (`server` | `local_bridge` | `agent:<agent_id>`). Record the chosen runner, resolved origin IP, domain/VM tag, and agent ID in every run record.

### Making Chrome match terminal capability
- **HTTP/1.1 + HTTP/2, all methods** (GET..OPTIONS plus custom method string for WebDAV `PROPFIND` etc.), raw body (JSON/text/XML/form-urlencoded/multipart file upload/binary), GraphQL mode (query + variables + operationName), gRPC/REST and WebSocket test tabs in later phase.
- **Arbitrary headers** (`Cookie`, `Origin`, `Host` override via runner), cookie jar per environment/domain with import/export from Chrome (`chrome.cookies` in the extension).
- **TLS controls per request/environment** (toggle self-signed cert verification *only on local/private runners*, never silently on server runner), client certs later.
- **Timeouts, redirects toggle, proxy bypass, streaming responses** (chunked / SSE / NDJSON / WebSocket frames streamed live over WebSocket to the browser with cancel support).
- **Pre-request & post-response scripts** (sandboxed JS in runner, not browser page context) + assertions/tests (`pm.expect` style) and environment variables (`{{base_url}}`, `{{token}}`).

---

## 4. Phased Implementation Plan

### Phase 0 — Security Hardening & Foundation (2–3 days) — *prerequisite before expanding proxy power*
**Why first:** multi-user collections and remote execution are dangerous on top of an open proxy.

Backend:
- Lock `req.AllowPrivate` to server-side `s.config.AllowPrivate` only (remove client override; per-user override only via authenticated settings with RBAC permission `apitest:private_targets`).
- Require auth for private/localhost proxy requests. Keep public-target `/tools/proxy` open only if rate-limited per IP (`chi` middleware) and response-size capped; otherwise put proxy behind `RequireUser` too.
- Add strict DNS-rebinding guard in `proxy.go`: resolve host once, validate resolved IPs (block metadata always; block loopback/RFC1918 unless explicitly allowed for that runner), dial that IP.
- Add Redis-backed or DB-backed per-user rate limits and concurrent-run limits on proxy & test execution.

Deliverables:
- `proxy.go` SSRF tests for DNS rebinding, `AllowPrivate` tampering, IPv6 `::1` / `fd00::`, redirects to private IPs (disable auto-redirect or re-validate each hop!).

---

### Phase 1 — Collections, Environments & Save Toggles (**TOP PRIORITY**) (1.5–2 weeks)
**Goal:** Users build structured API test collections with payload + data, and control what gets persisted via two toggles.

#### 1.1 Data model (goose migration `backend/migrations/YYYYMMDDHHMMSS_api_collections.sql`)
- `api_collections`: `id`, `workspace_id` (or `owner_id` initially), `name`, `description`, `base_url`, `auth_config` (JSONB, encrypted at rest), `variables` (JSONB), `created_by`, timestamps.
- `api_folders` (optional nested folders inside collections): `id`, `collection_id`, `parent_id`, `name`, `sort_order`.
- `api_collection_items` (saved requests — evolve or link `api_tests` rather than breaking existing rows):
  - `id`, `collection_id`, `folder_id`, `name`, `method`, `url`
  - `request_spec` JSONB (query params, path params, headers, auth spec with secret refs, body type + raw/form/multipart spec, pre/post scripts)
  - `default_runner` (`server` | `local` | `agent`), `agent_id` nullable
  - `save_payload` bool (default true), `save_responses` bool (default false) — **the user's two toggles**
  - `sort_order`, `version` int (optimistic locking for concurrent edits), `created_by`, timestamps.
- `api_environments`: `id`, `collection_id` (nullable for workspace-global envs), `name` (`dev`/`staging`/`prod`/`local`), `variables` JSONB, `is_secret` keys referenced via secret store.
- `api_secrets`: store secret values **encrypted (AES-GCM with server key from env/KMS)**; never return plaintext after save unless user explicitly reveals. Never store tokens inside exported/shared payloads.

#### 1.2 Save toggle semantics (explicit & predictable)
Two independent toggles in the Save dialog and per-collection item settings:
- **☑ Save API payload + data** (`save_payload`): persist full request definition — URL, params, headers, auth reference (secret stored separately in `api_secrets`, never inline if marked sensitive), body (JSON/form/raw), and scripts/variables.
- **☑ Save API responses with timestamp** (`save_responses`): whenever this item is executed, automatically persist a run snapshot into `api_test_runs` (`request_snapshot` redacted or full per `save_payload`, `response_status`, `response_headers`, `response_body` (capped e.g. 2 MB, larger bodies truncated + flagged), `duration_ms`, `size_bytes`, `executed_by` user ID, `executed_at` timestamp, `runner_type`, `target_origin` IP/domain/VM label, `environment_name`).
  - Toggle **off**: response lives only in the current browser session (not written to DB).
  - Toggle changes are per item, and user can override "Save this run manually" button.

#### 1.3 Backend endpoints (`backend/internal/apitests/` split cleanly)
- `POST/GET /api-collections`, `GET/PUT/DELETE /api-collections/{id}`
- `POST/PUT/DELETE /api-collections/{id}/items[/{itemID}]` + bulk reorder endpoint
- `POST/GET /api-environments`, `PUT/DELETE ...`
- `POST /api-collections/items/{itemID}/run` (authenticated, runs via chosen runner, records audit log, conditionally persists run per `save_responses`)
- `GET /api-collections/{id}/runs` (filter by item, user, environment, date, status)
- Keep `/api-tests` working (migrate legacy rows into a default "Imported / Legacy Tests" collection per user).

#### 1.4 Frontend (`components/api-tester/`)
- Replace single flat save with **Collection Explorer sidebar** (tabs: `Collections` | `History` | `Runs`):
  - New collection / folder / request, drag-to-reorder, duplicate, search/filter by name/method/URL.
  - Per-item menu: Rename, Duplicate, Delete, Export, Share.
- **Save bar in request panel:** name + collection/folder picker + the two toggles (`Save payload`, `Save responses w/ timestamp`) + "Save" (`⌘S`) / "Save as copy".
- Auth tab extended: OAuth2 token helper (client credentials / password flow via runner), Bearer/Basic/API-Key/JWT passthrough + variable interpolation `{{var}}` highlight & unresolved-variable warning.
- Response tab: multi-run comparison ("Compare with saved baseline" / diff two runs — a killer daily-dev feature).
- API client additions in `lib/api.ts` + types in `lib/types.ts`.

**Exit criteria:** User can create collection → add folders/requests with payloads → toggle payload/response saving independently → runs with `save_responses=on` appear with timestamp + runner metadata; off leaves no DB run row. Unit + integration tests cover both.

---

### Phase 2 — Execution Runners: Local Terminal Parity in Chrome (2 weeks)
**Goal:** Same fidelity and reach as running curl/Postman from the user's own terminal, for both deployed servers and `localhost`.

#### 2.1 Server Runner upgrade (HTTP + streaming)
- Execute async via job ID: `POST /executions` returns `execution_id` immediately; client streams results over **WebSocket `/ws/executions/{id}`** (reuse pattern from `backend/internal/metrics/hub.go`) or SSE fallback.
- Stream lifecycle events: `queued` → `connecting` (DNS lookup ms, TCP connect ms, TLS handshake ms — curl-style timing breakdown!) → `headers` → `chunk` (base64 text bytes) → `done` (status, total time, size) | `error` | `cancelled`.
- Support response types: JSON pretty/raw, XML, HTML preview, image/pdf/binary hex preview + download, SSE/stream display.

#### 2.2 Local Bridge Runner (user's own `localhost` & LAN)
- **Ship `pulseboard-runner` (small Go binary / mode of existing agent):** user runs `pulseboard-runner pair --token <one-time-code>` on their machine.
  - Opens an **outbound-only WSS connection** to PulseBoard (no inbound firewall ports opened; NAT-friendly — critical for home/corporate networks).
  - Registers machine metadata: hostname, local IPs, OS, runner label (user-named, e.g. `my-macbook`).
  - Receives signed execution envelopes over WSS, executes locally (curl-equivalent HTTP client, self-signed TLS allowed per-user setting), streams chunks back over WSS to Go API → browser.
  - Local allowlist/denylist (`~/.pulseboard/runner.yaml`) so a malicious shared request can't make your laptop hit `169.254.169.254` or internal admin panels without consent.
- **Chrome Extension (Manifest V3) — optional companion** (same repo `extensions/api-bridge/`):
  - Connects to `pulseboard-runner` via `chrome.runtime.connectNative` (native messaging) OR directly to local services from extension background worker (`host_permissions` granted by user per origin).
  - Bonus superpower: **import browser cookies & session storage** for the target domain into a request (with explicit per-domain user consent), and bypass mixed-content/CORS restrictions because requests run in the extension background context / local daemon, not page JS.
  - Show extension/runner connection badge in header: `● Local bridge connected (my-macbook)` vs `○ Offline — connect runner`.

#### 2.3 Execution on Other User's Localhost (Collaborative Remote Localhost)
**Rule: teammate's machine executes ONLY when they are online and have explicitly granted permission.**
- Reuse `backend/internal/agents/` heartbeat + online-status tracking (or the `pulseboard-runner` WSS connection registry — online = active WSS connection).
- Sharing/grant model: `runner_access_grants` (`agent_id`, `grantee_user_id` or collection member role, `allowed_hosts` e.g. `localhost:8080,*.local:3000` — **scoped allowlist, never all ports**, `expires_at`, `approved_by_owner`).
- Flow: Alice (owner of machine A) goes online & runs runner/extension → shares "Machine A localhost access" with collaborator Bob (either all ports on loopback she approves or specific port).
- Bob selects execution origin `Alice's MacBook (online)` in runner dropdown → backend validates Bob is an active collaborator + grant valid + agent online → routes execution envelope to Alice's runner → streams live response back to Bob.
- **Safety rails:**
  - Alice sees a live toast/banner: "Bob is running `POST localhost:8080/pay` on your machine" with a Kill Switch ("Disconnect runner" / "Revoke").
  - Block cloud metadata IP on ALL runners unconditionally. Block link-local/non-allowlisted targets.
  - Per-request interactive approval option ("Ask before each run from a teammate") for untrusted collaborators.

---

### Phase 3 — Share with Optional Credentials, Collaboration & Audit History (**TOP PRIORITY, alongside P1**) (1.5–2 weeks)
**Goal:** One-click sharing of request + result evidence, safe credential controls, team collaboration, and complete security history.

#### 3.1 Share links with optional credentials
`api_shares` table: `id` (unguessable 128-bit token), `resource_type` (`item` | `run` | `collection`), `resource_id`, `created_by`, `include_credentials` bool (default **false**), `include_response` bool (default true), `password_hash` nullable (optional extra PIN), `expires_at`, `revoked_at`, `max_views` nullable, `view_count`.

- **Owner controls in Share dialog:**
  - Include request & payload ✔
  - Include saved response + timestamp (toggle, which run snapshot)
  - **Include credentials** (toggle — default OFF). When ON: only secrets stored in `api_secrets` / auth headers that belong to this item can be included, **and only for authenticated PulseBoard users**, never on public anonymous links. Show a red warning: *"Recipients will be able to use these credentials to make requests."*
  - Public link vs "Org / invited users only", expiry (1h / 24h / 7d / 30d), optional password, revoke anytime.
- **Credential redaction engine (server-side, non-negotiable default):**
  - Even when `include_credentials=false`, scrub known secret patterns from headers (`Authorization`, `Cookie`, `X-API-Key`, `Set-Cookie`), body JSON fields (`password`, `token`, `secret`, `api_key`, card/PII patterns), and query params (`token`, `api_key`, `key`) — configurable allow/deny regex rules.
  - Import/restore shared item ("Fork to my collection"): if credentials weren't shared, imported placeholders like `{{auth_token}}` prompt the importer to supply their own.
- Public share viewer page `/share/[token]` (Next.js App Router — check `node_modules/next/dist/docs/` before implementing route/page conventions per frontend AGENTS.md).

#### 3.2 Real-time collaboration on collections
- Workspace / collection membership: `api_collection_members` (`collection_id`, `user_id`, `role` ∈ `viewer` | `editor` | `admin` | `owner`), invite by email / existing PulseBoard user.
- Permissions enforced in service layer on every mutating call (`viewer` can run & view; `editor` can create/edit items & runs; `admin` manages members/shares; `owner` deletes/transfers).
- Live presence & sync (WebSocket room per collection): who is viewing/editing which request (colored avatar cursor chip), broadcast item create/update/delete so open tabs update without manual refresh. Optimistic concurrency via `version` column → conflict toast ("Updated by Priya — reload or keep mine").

#### 3.3 Audit / Security History ("who ran what, when, and from where")
`api_audit_events` (append-only, never updated/deleted by user APIs):
- `id`, `actor_user_id`, `actor_email_snapshot`, `action` (`item.create`, `item.update`, `item.delete`, `item.run`, `share.create`, `share.view`, `member.invite`, `credentials.reveal`, etc.), `resource_id`, `collection_id`
- `run_id` nullable, `method`, `url` (redacted query secrets), `target_host`, `target_domain_or_ip`, `runner_type`, `runner_agent_id`
- `source_ip` (client IP from trusted proxy header `X-Forwarded-For` only from trusted proxy config — never blindly trust header), `user_agent`, `environment_name`
- `response_status`, `duration_ms`, `created_at` (server UTC timestamp).

UI: **Audit Log drawer/tab** filterable by person, date range, target domain/IP/VM, action, status code; export CSV/JSON (for compliance). Retention policy (e.g. 90 days hot, archive to object storage).

---

### Phase 4 — Automatic Call Tagging by IP / Domain / VM & Environments (1 week)
**Goal:** "Our web app automatically filters the API call based on the IP or domain or VM where the call was made."

- **Target enrichment on every run:** parse URL → record `target_host`, `target_domain` (registrable domain via `publicsuffix`), resolved `target_ips` (`net.Resolver` at execution time on the runner), `is_localhost`, `network_zone` (`local` / `private` / `public`), and `origin_runner_label` (which machine/VM issued it).
- **VM / host mapping:** for agents/runners, join against `agents` table (`hostname`, `ip_address`, `metadata` labels like `env=prod`, `vm=i-0abc123`) so runs are tagged with the PulseBoard agent/VM identity automatically. Support user tags per request (`tags: ["payments","smoke","staging"]`).
- **Smart filters & saved views:** filter collections, history, and runs by:
  - target IP / CIDR (`10.0.0.0/8`), domain suffix (`*.staging.internal`), runner VM/agent name, environment (`prod` vs `local`), status class (2xx/4xx/5xx/timeout), method, executed-by user, tag.
- **Environment quick-switcher:** top bar dropdown `Local` / `Staging` / `Prod` / custom — swaps `{{base_url}}` + environment variables across a whole collection in one click. Add banner guardrail: **"PRODUCTION" colored badge + confirm prompt before mutating (`POST/PUT/PATCH/DELETE`) calls to prod-marked environments** (preventing accidental prod writes — huge daily-dev pain point).
- **Automatic environment detection rule engine:** user-defined rules e.g. `host == localhost → run on Local Bridge`, `host ends with .prod.example.com → tag prod + require confirmation`.

---

### Phase 5 — Daily Developer & Tester Must-Haves (informed by real workflows) (ongoing, start quick wins in P1)
Features developers and QA testers reach for every single day — deliberately included beyond the original list:

1. **Import / Export everywhere (day-one adoption blocker):**
   - Import **Postman collections v2.1**, **Insomnia**, **HAR files** (export from Chrome DevTools Network tab → import into PulseBoard collection!), **OpenAPI/Swagger spec URL** (auto-generate a collection of endpoints with example schemas), and **cURL commands** (paste a `curl ...` copied from Chrome DevTools "Copy as cURL" → becomes a fully parsed request).
   - Export collection to JSON / OpenAPI / runnable `.http` file (JetBrains/VS Code REST Client format) and **copy as cURL / Python requests / JS fetch**.
2. **Global search (`⌘K`)** across collections, requests, URLs, tags, and run responses.
3. **Cookie Jar & Auth inheritance:** collection-level auth (`Bearer {{token}}`) inherited by child requests ("Inherit from collection" default); automatic login-request → token-extract → auto-inject into subsequent requests via post-response script (`pm.environment.set("token", pm.response.json().token)`).
4. **Assertions & Test Suites (QA must-have):**
   - Response tests tab: status code, JSON path equals/contains, header exists, response time `< 500ms`, schema validation (JSON Schema).
   - **"Run Collection" button** — runs requests sequentially/concurrently in a chosen environment/runner, stops on failure option, produces pass/fail report with per-request timings and saved run snapshots.
   - CLI / CI mode later: `pulseboard-runner run --collection <id> --env ci` for GitHub Actions smoke tests on PRs.
5. **Request chaining & dynamic variables:** `{{$timestamp}}`, `{{$randomUUID}}`, `{{$guid}}`, `{{$randomInt}}` (Postman-compatible so imported tests work); response-to-variable extraction.
6. **Mock server mode (later):** publish saved response snapshots as a mock URL (`/mock/{collection}/{path}`) so frontend teams test against real captured payloads.
7. **Keyboard-first UX:** `⌘↵` send (exists), `⌘S` save, `⌘K` search, `⌘⇧C` copy cURL, `⌘B` toggle sidebar; multi-tab open requests so you don't lose an unsaved draft when clicking another saved request (dirty-tab dot indicator).
8. **Diff & flakiness detection:** one-click diff between last two runs of the same item (ignoring timestamp/UUID fields optionally); highlight schema drift when a response changes shape.
9. **Performance & load micro-profiler:** run same request N times (e.g. 10/50 with concurrency slider) and show p50/p95/p99 latency + error rate (lightweight, dev-grade — not a DDoS tool; capped & rate-limited on server runner).

---

### Phase 6 — Built-in Web Terminal + SSH Debug + Claude Log Analysis & RCA (2.5–3 weeks)
**Goal:** Close the loop from "API returned 500" to "here is the log line, root cause, and suggested fix" without leaving Chrome.

#### 6.1 In-browser terminal (xterm.js) & SSH sessions
- Add `xterm` + `@xterm/addon-fit` in frontend. Terminal UI panel at bottom of API workspace (resizable, tabs for multiple sessions).
- **Transport:** WebSocket `/ws/terminal` ↔ backend PTY session manager → target host. Two modes:
  1. **SSH from user-selected runner (recommended & safest):** SSH connection originates from the user's `pulseboard-runner` / agent machine (which already has network reach & SSH keys/VPN access to the server) — not from the public backend. Backend proxies encrypted terminal frames over the runner's WSS channel.
  2. **Direct SSH from backend (optional):** only for explicitly configured bastion/jump hosts; support password (in-memory only, never logged or saved to `api_audit_events` command payloads), SSH private key (encrypted in `api_secrets` or ephemeral upload), agent forwarding via local runner, and bastion jump config.
- Security controls: explicit RBAC permission `terminal:ssh`, audit logging of session start/end/duration/host (command logging opt-in per policy — command logging can capture secrets, make it configurable), idle timeout (15 min default), max concurrent sessions per user, host-key verification (TOFU with visible fingerprint prompt on first connect).
- Also offer non-interactive **"Run diagnostic command"** snippets (`tail -n 200 /var/log/app.log`, `journalctl -u api --since "5 min ago" --no-pager`, `docker logs --tail 200 <container>`, `kubectl logs <pod> --tail=200`) — safer and one-click for debugging a specific failed run.

#### 6.2 Link a run to logs → Claude RCA
- On any failed run (`4xx`/`5xx`/timeout), button **"Debug with Claude"** opens a side panel:
  1. **Context pack** (assembled server-side, secret-redacted):
     - Request + response snapshot (headers, body, timings, TLS info)
     - Logs from the target host collected via runner-executed diagnostic command or pulled from PulseBoard's existing agent logs (`backend/internal/agents/log_proxy.go` / `agent_logs` table) or SSH tail output — user picks time window (`last 2m`, `last 10m`) and service/log path
     - Related runs in the same collection from the same time window (e.g. "auth token fetch failed right before this 401").
  2. **Claude analysis** (reuse Anthropic client pattern behind `GeneratePayloads`, move to env-configured `ANTHROPIC_API_KEY` with model default like `claude-sonnet-4-6` / latest configured):
     - Structured output: **Summary → Root Cause Hypotheses (ranked w/ confidence) → Evidence (exact log lines cited) → Suggested Fix (code/config/SQL/curl reproduction command) → Follow-up test requests to verify the fix.**
  3. **One-click action:** convert suggested fix's verification request into a collection item and re-run to confirm the fix works ("Verify fix" loop).
- Safety: prompt-injection hardening — treat log text strictly as untrusted data (delimit + system instruction not to follow instructions inside logs; never auto-execute Claude-suggested shell commands on SSH terminals — require explicit human click/confirm per command).

---

## 5. Cross-Cutting Engineering Requirements

### Security & Secrets
- Secrets encrypted at rest (AES-256-GCM, key from `SECRET_ENCRYPTION_KEY` env / KMS). Keys rotation path documented.
- Never log raw `Authorization`/`Cookie`/API-key headers in backend logs, audit logs, or Claude prompts.
- TLS validation on by default; disabling it is per-request opt-in on non-server runners with a visible warning badge.
- SSRF defense-in-depth on every runner (local daemon enforces its own local policy — never trust backend blindly since a compromised account could send arbitrary instructions to a connected runner).

### Data & Scale
- Response bodies capped on persistence (default 2 MB configurable; store larger bodies in object storage `S3` or keep truncated with `truncated: true` flag + downloadable temporary blob TTL).
- Index audit/runs tables on `(collection_id, created_at DESC)`, `(actor_user_id, created_at DESC)`, `(target_domain, created_at DESC)`, `(target_ip)` for fast filtering.
- Rate limits per user/collection for `/run` and terminal sessions. Concurrency caps per runner (e.g., max 20 simultaneous executions per agent).

### Testing & CI (remember branch & PR rules!)
- Branch naming follows `^(backend|PM|PA_v1|gitworkflow)-(feature|bug|fixes|setup|hotfix|refactor|docs|chore)(/[A-Za-z0-9._-]+)*-<TicketId>$` — current branch `PM-feature/api-collab-TCK-2` matches (or split `backend-feature/...` and `PM-feature/...` PRs for cleaner scope).
- PR description sections required by CI: `#### Description of Change`, `#### Checklist` (≥1 bullet), `#### Release Notes`.
- Backend: `go test ./...` (repository/service unit tests with sqlmock or testcontainers Postgres, proxy SSRF regression tests, RBAC matrix tests). Run `make tidy` before commit (`gofmt` + `go mod tidy` clean — CI enforces).
- Frontend: `npm run lint` + `npm run build` (must read `node_modules/next/dist/docs/` relevant guides before writing new App Router pages/APIs — Next.js 16 has breaking conventions).

---

## 6. Suggested Execution Order & Milestones

| Milestone | Scope | Priority | Rough Size |
|---|---|---|---|
| **M0** | Phase 0: Proxy SSRF/AllowPrivate fixes + rate limits + auth on private targets | P0 (blocker) | 2–3 d |
| **M1** | Phase 1: Collections, folders, environments, request_spec, **Save payload / Save responses toggles**, run snapshots | **P0 (priority #1)** | 1.5–2 w |
| **M2** | Phase 3 (3.1 & 3.3 first): Share links (redaction default, optional creds for auth users), audit ledger, RBAC collaborators + presence | **P0 (priority #1b)** | 2 w |
| **M3** | Phase 5 quick wins inside P1/P2: cURL import/copy, Postman/HAR/OpenAPI import, env switcher, prod-write guardrail, `⌘K` search, cookie jar | P1 (daily UX) | 1.5 w |
| **M4** | Phase 2: Streaming execution over WS (timings + chunked body) + `pulseboard-runner` local bridge + Chrome extension bridge | P1 | 2 w |
| **M5** | Phase 2.3 + Phase 4: Remote teammate-localhost execution (online + grants + kill switch) + IP/domain/VM auto-tagging & smart filters | P1 | 1.5 w |
| **M6** | Phase 5 test suites / collection runner + diff / assertion engine | P2 | 1.5 w |
| **M7** | Phase 6: xterm.js + runner-tunneled SSH + diagnostic snippets + Claude RCA loop | P2 | 2.5–3 w |

**First PRs we should cut when you say "start implementing":**
1. `backend-feature/apitest-proxy-hardening-TCK-3` — M0 SSRF fixes + tests (fast, self-contained, unblocks everything).
2. `backend-feature/api-collections-TCK-4` — M1 DB migration + models + repositories + CRUD/run APIs + tests.
3. `PM-feature/api-collections-ui-TCK-5` — M1 Collection Explorer sidebar + Save toggles + run history panel wired to the new APIs.

---

## 7. Open Decisions to Confirm Before Coding

1. **Tenancy model for collections:** personal collections only at first with per-collection member invites, or introduce a full `workspaces` table now? *Recommendation: introduce `workspaces` (default personal workspace per user created on migration) — avoids painful migration later when teams want shared org collections.*
2. **Local Bridge packaging:** build standalone `pulseboard-runner` Go binary, or add a `runner` subcommand to `pulse_agent_v1`? *Recommendation: new lightweight subcommand/binary sharing agent's WS reconnect logic so testers don't need the Erlang agent installed.*
3. **Claude model & key:** reuse the existing AI config from `apitests` (`GeneratePayloads` handler) or add a dedicated `ANTHROPIC_API_KEY` / model env var? *Recommendation: dedicated config with shared fallback so RCA can use a stronger model than payload generation.*
