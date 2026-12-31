import type {
  Agent,
  AgentLog,
  APIKey,
  APIKeyCreated,
  APICollection,
  APICollectionItem,
  APICollectionRun,
  APIKafkaEvent,
  APIOrganization,
  LiveOverride,
  APIShare,
  APISnapshot,
  AuditEvent,
  CollectionMemberInfo,
  APITest,
  AuthResponse,
  CheckResult,
  CreateAgentRequest,
  EnrollmentToken,
  Installation,
  PayloadRequest,
  PayloadResponse,
  Profile,
  ProxyRequest,
  ProxyResponse,
  RefreshResponse,
  SaveAPITestRequest,
  SaveCollectionItemRequest,
  SystemMetric,
  UpdateProfileRequest,
  User,
} from "./types";

const API_BASE_URL = `${(process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8080").replace(/\/+$/, "")}/api/v1`;

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

let accessToken: string | null = null;
let refreshInFlight: Promise<string | null> | null = null;
let onUnauthorized: (() => Promise<boolean>) | null = null;

export function getAccessToken(): string | null {
  return accessToken;
}

export function setAccessToken(token: string | null): void {
  accessToken = token;
}

export function setUnauthorizedHandler(handler: (() => Promise<boolean>) | null): void {
  onUnauthorized = handler;
}

interface RequestOptions {
  method?: string;
  body?: unknown;
  auth?: boolean;
  signal?: AbortSignal;
}

async function doFetch(path: string, options: RequestOptions, token: string | null): Promise<Response> {
  const { method = "GET", body, auth = true, signal } = options;
  return fetch(`${API_BASE_URL}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(auth && token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: "include",
    signal,
  });
}

async function parseError(response: Response): Promise<ApiError> {
  try {
    const payload = (await response.json()) as { error?: string };
    return new ApiError(response.status, payload.error ?? response.statusText);
  } catch {
    return new ApiError(response.status, response.statusText);
  }
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { auth = true } = options;
  let response = await doFetch(path, options, accessToken);

  if (response.status === 401 && auth && onUnauthorized) {
    const refreshed = await onUnauthorized();
    if (refreshed) {
      response = await doFetch(path, options, accessToken);
    }
  }

  if (!response.ok) {
    throw await parseError(response);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return (await response.json()) as T;
}

export async function refreshSession(): Promise<string | null> {
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = (async () => {
    try {
      const response = await fetch(`${API_BASE_URL}/auth/refresh`, {
        method: "POST",
        credentials: "include",
      });
      if (!response.ok) return null;
      const payload = (await response.json()) as RefreshResponse;
      setAccessToken(payload.access_token);
      return payload.access_token;
    } catch {
      return null;
    } finally {
      setTimeout(() => {
        refreshInFlight = null;
      }, 0);
    }
  })();

  return refreshInFlight;
}

// ---- Auth ----

export function register(name: string, email: string, password: string): Promise<AuthResponse> {
  return request<AuthResponse>("/auth/register", {
    method: "POST",
    auth: false,
    body: { name, email, password },
  });
}

export function login(email: string, password: string): Promise<AuthResponse> {
  return request<AuthResponse>("/auth/login", {
    method: "POST",
    auth: false,
    body: { email, password },
  });
}

export function logout(): Promise<void> {
  return request<void>("/auth/logout", { method: "POST", auth: false });
}

export function me(): Promise<User> {
  return request<User>("/auth/me");
}

// ---- Profile ----

export function getProfile(): Promise<Profile> {
  return request<Profile>("/profile");
}

export function updateProfile(payload: UpdateProfileRequest): Promise<Profile> {
  return request<Profile>("/profile", { method: "PATCH", body: payload });
}

// ---- Agents ----

export function listAgents(): Promise<Agent[]> {
  return request<Agent[]>("/agents");
}

export function createAgent(payload: CreateAgentRequest): Promise<Agent> {
  return request<Agent>("/agents", { method: "POST", body: payload });
}

export function deleteAgent(agentID: string): Promise<void> {
  return request<void>(`/agents/${encodeURIComponent(agentID)}`, { method: "DELETE" });
}

export function getInstallation(): Promise<Installation> {
  return request<Installation>("/agents/installation");
}

export function createEnrollmentToken(agentID: string): Promise<EnrollmentToken> {
  return request<EnrollmentToken>(`/agents/${encodeURIComponent(agentID)}/enrollment-token`, {
    method: "POST",
  });
}

export function listAPIKeys(agentID: string): Promise<APIKey[]> {
  return request<APIKey[]>(`/agents/${encodeURIComponent(agentID)}/api-keys`);
}

export function createAPIKey(agentID: string, name: string): Promise<APIKeyCreated> {
  return request<APIKeyCreated>(`/agents/${encodeURIComponent(agentID)}/api-keys`, {
    method: "POST",
    body: { name },
  });
}

export function revokeAPIKey(agentID: string, keyID: string): Promise<void> {
  return request<void>(`/agents/${encodeURIComponent(agentID)}/api-keys/${encodeURIComponent(keyID)}/revoke`, {
    method: "POST",
  });
}

export function rotateAPIKey(agentID: string, keyID: string): Promise<APIKeyCreated> {
  return request<APIKeyCreated>(`/agents/${encodeURIComponent(agentID)}/api-keys/${encodeURIComponent(keyID)}/rotate`, {
    method: "POST",
  });
}

export function listAgentLogs(agentID: string): Promise<{ logs: AgentLog[] }> {
  return request<{ logs: AgentLog[] }>(`/agents/${encodeURIComponent(agentID)}/logs`);
}

export function listAgentCheckResults(agentID: string): Promise<{ results: CheckResult[] }> {
  return request<{ results: CheckResult[] }>(`/agents/${encodeURIComponent(agentID)}/results`);
}

export function listAgentSystemMetrics(agentID: string): Promise<{ metrics: SystemMetric[] }> {
  return request<{ metrics: SystemMetric[] }>(`/agents/${encodeURIComponent(agentID)}/system-metrics`);
}

// ---- API Tester (public tools) ----

export function proxyRequest(payload: ProxyRequest, signal?: AbortSignal): Promise<ProxyResponse> {
  return request<ProxyResponse>("/tools/proxy", { method: "POST", auth: false, body: payload, signal });
}

export function generatePayloads(payload: PayloadRequest): Promise<PayloadResponse> {
  return request<PayloadResponse>("/tools/ai/payload", { method: "POST", auth: false, body: payload });
}

// ---- API Tester (saved tests, auth required) ----

export function listAPITests(): Promise<APITest[]> {
  return request<APITest[]>("/api-tests");
}

export function createAPITest(payload: SaveAPITestRequest): Promise<APITest> {
  return request<APITest>("/api-tests", { method: "POST", body: payload });
}

export function updateAPITest(testID: string, payload: SaveAPITestRequest): Promise<APITest> {
  return request<APITest>(`/api-tests/${encodeURIComponent(testID)}`, { method: "PUT", body: payload });
}

export function deleteAPITest(testID: string): Promise<void> {
  return request<void>(`/api-tests/${encodeURIComponent(testID)}`, { method: "DELETE" });
}

export function listCollections(): Promise<APICollection[]> {
  return request<APICollection[]>("/api-collections");
}

export function createCollection(name: string, description = ""): Promise<APICollection> {
  return request<APICollection>("/api-collections", { method: "POST", body: { name, description } });
}

export function deleteCollection(collectionID: string): Promise<void> {
  return request<void>(`/api-collections/${encodeURIComponent(collectionID)}`, { method: "DELETE" });
}

export function listCollectionItems(collectionID: string): Promise<APICollectionItem[]> {
  return request<APICollectionItem[]>(`/api-collections/${encodeURIComponent(collectionID)}/items`);
}

export function createCollectionItem(collectionID: string, payload: SaveCollectionItemRequest): Promise<APICollectionItem> {
  return request<APICollectionItem>(`/api-collections/${encodeURIComponent(collectionID)}/items`, { method: "POST", body: payload });
}

export function updateCollectionItem(itemID: string, payload: SaveCollectionItemRequest): Promise<APICollectionItem> {
  return request<APICollectionItem>(`/api-collections/items/${encodeURIComponent(itemID)}`, { method: "PUT", body: payload });
}

export function deleteCollectionItem(itemID: string): Promise<void> {
  return request<void>(`/api-collections/items/${encodeURIComponent(itemID)}`, { method: "DELETE" });
}

export function listCollectionItemRuns(itemID: string, limit = 20): Promise<APICollectionRun[]> {
  return request<APICollectionRun[]>(`/api-collections/items/${encodeURIComponent(itemID)}/runs?limit=${limit}`);
}

export function updateCollectionSharing(collectionID: string, payload: { visibility: "private" | "org_public" | "public"; org_id?: string | null; allowed_users?: Array<{ email: string; role: string }> }): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(`/api-collections/${encodeURIComponent(collectionID)}/sharing`, { method: "PUT", body: payload });
}

export function listOrganizations(): Promise<APIOrganization[]> {
  return request<APIOrganization[]>("/orgs");
}

export function createOrganization(name: string, teamName = ""): Promise<APIOrganization> {
  return request<APIOrganization>("/orgs", { method: "POST", body: { name, team_name: teamName } });
}

export function listOrgMembers(orgID: string): Promise<Array<{ user_id: string; name: string; email: string; role: string; team_name: string }>> {
  return request<Array<{ user_id: string; name: string; email: string; role: string; team_name: string }>>(`/orgs/${encodeURIComponent(orgID)}/members`);
}

export function addOrgMember(orgID: string, email: string, role: string, teamName = ""): Promise<void> {
  return request<void>(`/orgs/${encodeURIComponent(orgID)}/members`, { method: "POST", body: { email, role, team_name: teamName } });
}

export function putLiveOverride(collectionID: string, itemKey: string, payload: { body: string; headers: Record<string, string>; method: string; url: string }): Promise<LiveOverride> {
  return request<LiveOverride>(`/api-collections/${encodeURIComponent(collectionID)}/live/${encodeURIComponent(itemKey)}`, { method: "PUT", body: payload });
}

export function getLiveOverride(collectionID: string, itemKey: string): Promise<{ override: LiveOverride | null }> {
  return request<{ override: LiveOverride | null }>(`/api-collections/${encodeURIComponent(collectionID)}/live/${encodeURIComponent(itemKey)}`);
}

export function commitLiveOverride(collectionID: string, itemKey: string): Promise<APICollectionItem> {
  return request<APICollectionItem>(`/api-collections/${encodeURIComponent(collectionID)}/live/${encodeURIComponent(itemKey)}/commit`, { method: "POST" });
}

export function clearLiveOverride(collectionID: string, itemKey: string): Promise<void> {
  return request<void>(`/api-collections/${encodeURIComponent(collectionID)}/live/${encodeURIComponent(itemKey)}`, { method: "DELETE" });
}

export function publishKafkaEvent(payload: { collection_id?: string; topic: string; key: string; payload: unknown }): Promise<{ event: APIKafkaEvent; published: boolean; note: string }> {
  return request<{ event: APIKafkaEvent; published: boolean; note: string }>("/kafka-events/publish", { method: "POST", body: payload });
}

export function listKafkaEvents(collectionID?: string, limit = 30): Promise<APIKafkaEvent[]> {
  return request<APIKafkaEvent[]>(`/kafka-events?limit=${limit}${collectionID ? `&collection_id=${encodeURIComponent(collectionID)}` : ""}`);
}

export function listCollaborators(collectionID: string): Promise<CollectionMemberInfo[]> {
  return request<CollectionMemberInfo[]>(`/api-collections/${encodeURIComponent(collectionID)}/members`);
}

export function addCollaborator(collectionID: string, email: string, role: string): Promise<CollectionMemberInfo> {
  return request<CollectionMemberInfo>(`/api-collections/${encodeURIComponent(collectionID)}/members`, { method: "POST", body: { email, role } });
}

export function listAuditEvents(collectionID: string, limit = 50): Promise<AuditEvent[]> {
  return request<AuditEvent[]>(`/api-collections/${encodeURIComponent(collectionID)}/audit?limit=${limit}`);
}

export interface CreateSharePayload {
  collection_id?: string;
  method: string;
  url: string;
  headers?: Record<string, string>;
  body?: unknown;
  include_credentials: boolean;
  include_response: boolean;
  response?: ProxyResponse;
  expires_in_hours?: number;
}

export function createServerShare(payload: CreateSharePayload): Promise<APIShare> {
  return request<APIShare>("/shares", { method: "POST", body: payload });
}

export function getPublicShare(token: string): Promise<APIShare> {
  return request<APIShare>(`/shares/${encodeURIComponent(token)}`, { auth: false });
}

export interface CreateSnapshotInput {
  collection_id?: string;
  item_id?: string;
  method: string;
  url: string;
  headers?: Record<string, string>;
  request_body?: string;
  response_status?: number;
  response_time_ms?: number;
  response_body?: string;
  origin_ip?: string;
  environment?: string;
}

export function createSnapshot(input: CreateSnapshotInput): Promise<APISnapshot> {
  return request<APISnapshot>("/snapshots", { method: "POST", body: input });
}

export function listSnapshots(opts?: { collection_id?: string; item_id?: string; limit?: number }): Promise<APISnapshot[]> {
  const params = new URLSearchParams();
  if (opts?.collection_id) params.set("collection_id", opts.collection_id);
  if (opts?.item_id) params.set("item_id", opts.item_id);
  if (opts?.limit) params.set("limit", String(opts.limit));
  const qs = params.toString();
  return request<APISnapshot[]>(`/snapshots${qs ? `?${qs}` : ""}`);
}

export function recordCollectionRun(itemID: string, result: ProxyResponse): Promise<APICollectionRun | { saved: false }> {
  return request<APICollectionRun | { saved: false }>(`/api-collections/items/${encodeURIComponent(itemID)}/runs`, {
    method: "POST",
    body: { status: result.status, body: result.body, duration_ms: result.duration_ms },
  });
}