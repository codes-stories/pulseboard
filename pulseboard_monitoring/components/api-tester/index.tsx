"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Check, Copy, Link2, Loader2, Lock, PanelLeft, Play, Save, Share2, ShieldCheck, Sparkles, X } from "lucide-react";
import * as api from "@/lib/api";
import { ApiError } from "@/lib/api";
import type { APICollectionItem, APISnapshot, APITest, HTTPMethod, PayloadExample, ProxyResponse } from "@/lib/types";
import { useAuth } from "@/components/auth-provider";
import type { HistoryEntry, KVRow, RequestState } from "./workspace-types";
import {
  byteLength,
  defaultRequest,
  encodeBody,
  headersObject,
  isJSON,
  newID,
  objectToRows,
  parsePathParamsFromURL,
  parseQueryIntoParams,
  shortURL,
  buildProxyRequest,
  urlFromQuery,
} from "./helpers";
import { RequestBuilder, type RequestTab } from "./request-builder";
import { ResponseViewer } from "./response-viewer";
import { HistorySidebar } from "./history-sidebar";
import { TerminalPanel } from "./terminal-panel";
import { Dropdown } from "./dropdown";
import { applyEnvironmentToURL, DEFAULT_ENVIRONMENTS } from "./environment";
import { METHODS } from "./helpers";
import { PerformanceModal } from "./performance-modal";
import { ActivityRail } from "./activity-rail";
import { SnapshotModal } from "./snapshot-modal";
import { Camera } from "lucide-react";
import { CollabCenterModal } from "./collab-center-modal";
import { Users as UsersIcon } from "lucide-react";
import {
  deleteLocalCollection,
  deleteLocalItem,
  loadLocalCollections,
  loadLocalItems,
  saveLocalCollections,
  sendDirectBrowser,
  upsertLocalItem,
  type LocalCollection,
  type LocalCollectionItem,
} from "./local-first";

const MAX_HISTORY = 50;
const STORAGE_HISTORY = "pb-api-history";
const STORAGE_HISTORY_WIDTH = "pb-api-hw";
const STORAGE_RESPONSE_WIDTH = "pb-api-rw";
const STORAGE_HISTORY_OPEN = "pb-api-historyopen";

type ResponseTab = "body" | "headers" | "cookies" | "raw" | "preview";

function buildProxyRequestForShare(state: RequestState, includeCreds: boolean): Record<string, unknown> {
  const built = buildProxyRequest(state);
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(built.headers)) {
    if (!includeCreds && /^(authorization|cookie|x-api-key|proxy-authorization)$/i.test(key)) {
      headers[key] = "<redacted>";
    } else {
      headers[key] = value;
    }
  }
  return { method: built.method, url: built.url, headers, body: built.body };
}

function parseSharedSnapshot(): { request?: RequestState; response?: ProxyResponse } | null {
  if (typeof window === "undefined") return null;
  try {
    const shared = new URLSearchParams(window.location.search).get("shared");
    if (!shared) return null;
    const json = decodeURIComponent(escape(window.atob(shared.replace(/-/g, "+").replace(/_/g, "/"))));
    const decoded = JSON.parse(json) as {
      request?: { method?: HTTPMethod; url?: string; headers?: Record<string, string>; body?: unknown };
      response?: ProxyResponse;
    };
    const result: { request?: RequestState; response?: ProxyResponse } = {};
    if (decoded.request?.url) {
      result.request = {
        ...defaultRequest,
        method: decoded.request.method ?? defaultRequest.method,
        url: decoded.request.url,
        query: parseQueryIntoParams(decoded.request.url),
        headers: objectToRows(decoded.request.headers ?? {}),
        body: {
          type: typeof decoded.request.body === "string" ? "text" : "json",
          text: typeof decoded.request.body === "string" ? decoded.request.body : JSON.stringify(decoded.request.body ?? {}, null, 2),
        },
      };
    }
    if (decoded.response) result.response = decoded.response;
    return result;
  } catch {
    return null;
  }
}

function localItemToRemoteShape(item: LocalCollectionItem): APICollectionItem {
  return {
    id: item.id,
    collection_id: item.collection_id,
    user_id: "local",
    name: item.name,
    method: item.method,
    url: item.url,
    headers: item.headers,
    body: item.body,
    save_payload: item.save_payload,
    save_responses: item.save_responses,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    last_response: item.last_response,
  };
}

function localID(prefix: string): string {
  return `local-${prefix}-${Date.now()}`;
}

function nowMs(): number {
  return Date.now();
}

function createDefaultLocalCollection(): string {
  const existing = loadLocalCollections();
  if (existing[0]) return existing[0].id;
  const col: LocalCollection = { id: `local-col-${crypto.randomUUID()}`, name: "Local Collection", local: true, updated_at: new Date().toISOString() };
  saveLocalCollections([col, ...existing]);
  return col.id;
}

function message(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof TypeError) {
    return "Network error: could not reach the server. The server may be offline, or the request was blocked by the browser (CORS).";
  }
  return "Something went wrong. Please try again.";
}

function loadJSON<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw) return JSON.parse(raw) as T;
  } catch {
    // ignore corrupt storage
  }
  return fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function ApiWorkspace() {
  const { status: authStatus, user, logout } = useAuth();
  const authenticated = authStatus === "authenticated";
  const queryClient = useQueryClient();

  const [initialShared] = useState(parseSharedSnapshot);
  const [request, setRequest] = useState<RequestState>(initialShared?.request ?? defaultRequest);
  const [response, setResponse] = useState<ProxyResponse | null>(initialShared?.response ?? null);
  const [receivedAt, setReceivedAt] = useState<number | null>(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [requestTab, setRequestTab] = useState<RequestTab>("params");
  const [responseTab, setResponseTab] = useState<ResponseTab>("body");
  const [lastExample, setLastExample] = useState<unknown | undefined>(undefined);
  const controllerRef = useRef<AbortController | null>(null);

  const [history, setHistory] = useState<HistoryEntry[]>(() => loadJSON<HistoryEntry[]>(STORAGE_HISTORY, []));
  const [activeHistoryId, setActiveHistoryId] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState<boolean>(() => loadJSON<boolean>(STORAGE_HISTORY_OPEN, true));
  const [historyWidth, setHistoryWidth] = useState<number>(() => loadJSON<number>(STORAGE_HISTORY_WIDTH, 300));
  const [responseWidth, setResponseWidth] = useState<number>(() => loadJSON<number>(STORAGE_RESPONSE_WIDTH, 480));
  const [dragging, setDragging] = useState<null | "history" | "response">(null);
  const [isWide, setIsWide] = useState(false);

  const [saveOpen, setSaveOpen] = useState(false);
  const [testName, setTestName] = useState("");
  const [savePayload, setSavePayload] = useState(true);
  const [saveResponses, setSaveResponses] = useState(true);
  const [selectedCollectionID, setSelectedCollectionID] = useState("");
  const [activeItem, setActiveItem] = useState<APICollectionItem | null>(null);
  const [collectionItems, setCollectionItems] = useState<Record<string, APICollectionItem[]>>({});
  const [backendReachable, setBackendReachable] = useState(true);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [envPreset, setEnvPreset] = useState("");
  const [collectTiming, setCollectTiming] = useState(false);
  const [perfModalOpen, setPerfModalOpen] = useState(false);
  const [autoSnapshot, setAutoSnapshot] = useState<boolean>(() => loadJSON<boolean>("pb-auto-snapshot", true));
  const [snapModalOpen, setSnapModalOpen] = useState(false);
  const [snapshots, setSnapshots] = useState<APISnapshot[]>(() => loadJSON<APISnapshot[]>("pb-local-snapshots", []));
  const [collabCenterOpen, setCollabCenterOpen] = useState(false);
  const [collabTab, setCollabTab] = useState<"orgs" | "sharing" | "live" | "kafka">("sharing");
  const [liveOverrideInfo, setLiveOverrideInfo] = useState<{ version: number; by: string } | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [shareIncludeCreds, setShareIncludeCreds] = useState(false);
  const [shareIncludeResp, setShareIncludeResp] = useState(true);
  const [shareLink, setShareLink] = useState("");
  const [copiedShare, setCopiedShare] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiResult, setAIResult] = useState<{ provider: string; examples: PayloadExample[] } | null>(null);

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const update = () => setIsWide(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    try { window.localStorage.setItem("pb-auto-snapshot", JSON.stringify(autoSnapshot)); } catch { /* ignore */ }
  }, [autoSnapshot]);

  useEffect(() => {
    try { window.localStorage.setItem("pb-local-snapshots", JSON.stringify(snapshots.slice(0, 30))); } catch { /* ignore */ }
  }, [snapshots]);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_HISTORY, JSON.stringify(history));
    } catch {
      // storage may be full; ignore
    }
  }, [history]);

  useEffect(() => {
    window.localStorage.setItem(STORAGE_HISTORY_WIDTH, String(historyWidth));
    window.localStorage.setItem(STORAGE_RESPONSE_WIDTH, String(responseWidth));
    window.localStorage.setItem(STORAGE_HISTORY_OPEN, String(historyOpen));
  }, [historyWidth, responseWidth, historyOpen]);

  const update = useCallback((patch: Partial<RequestState>) => {
    setRequest((previous) => ({ ...previous, ...patch }));
    setActiveHistoryId(null);
  }, []);

  const setURL = useCallback((url: string) => {
    setRequest((previous) => ({
      ...previous,
      url,
      query: parseQueryIntoParams(url),
      pathParams: parsePathParamsFromURL(url, previous.pathParams),
    }));
    setActiveHistoryId(null);
  }, []);

  const updateQuery = useCallback((rows: KVRow[]) => {
    setRequest((previous) => ({ ...previous, query: rows, url: urlFromQuery(previous.url, rows) }));
    setActiveHistoryId(null);
  }, []);

  const updatePathParams = useCallback((rows: KVRow[]) => {
    setRequest((previous) => ({ ...previous, pathParams: rows }));
    setActiveHistoryId(null);
  }, []);

  const requestRef = useRef(request);
  useEffect(() => {
    requestRef.current = request;
  }, [request]);

  const pushHistory = useCallback((entry: Omit<HistoryEntry, "id" | "timestamp" | "request">, snapshot: RequestState) => {
    setHistory((previous) => {
      const next: HistoryEntry = {
        ...entry,
        id: newID(),
        timestamp: Date.now(),
        request: structuredClone(snapshot),
      };
      return [next, ...previous].slice(0, MAX_HISTORY);
    });
  }, []);

  const captureSnapshot = useCallback(async (snapshotReq: RequestState, result: ProxyResponse | null, silent = false) => {
    const built = buildProxyRequest(snapshotReq);
    const localPreview: APISnapshot = {
      id: `local-snap-${Date.now()}`,
      digest: `sha256:local-${Math.random().toString(16).slice(2)}${Math.random().toString(16).slice(2)}`,
      user_label: user?.name || "You (local)",
      method: built.method,
      url: built.url,
      query_params: Object.fromEntries(parseQueryIntoParams(built.url).map((r) => [r.key, r.value])),
      headers: built.headers,
      request_body: snapshotReq.body.type === "binary" ? "<binary file>" : snapshotReq.body.text,
      response_status: result?.status,
      response_time_ms: result ? Number(result.duration_ms) : undefined,
      response_body_preview: snapshotReq.body.type === "none" && !saveResponses ? "" : result?.body?.slice(0, 4000) ?? "",
      response_saved: saveResponses,
      origin_ip: result?.origin_ip,
      environment: envPreset || "default",
      created_at: new Date().toISOString(),
    };
    if (authenticated && backendReachable) {
      try {
        const serverSnap = await api.createSnapshot({
          collection_id: selectedCollectionID && !selectedCollectionID.startsWith("local-col-") ? selectedCollectionID : undefined,
          item_id: activeItem && !activeItem.id.startsWith("local-item-") ? activeItem.id : undefined,
          method: built.method,
          url: built.url,
          headers: built.headers,
          request_body: snapshotReq.body.type === "binary" ? "<binary file>" : snapshotReq.body.text,
          response_status: result?.status,
          response_time_ms: result ? Number(result.duration_ms) : undefined,
          response_body: result?.body,
          origin_ip: result?.origin_ip,
          environment: envPreset || "default",
        });
        setSnapshots((prev) => [serverSnap, ...prev.filter((s) => s.id !== serverSnap.id)].slice(0, 50));
        if (!silent) toast.success("Snapshot captured on server (proof logged)");
        return serverSnap;
      } catch {
        // fall through to local proof storage
      }
    }
    setSnapshots((prev) => [localPreview, ...prev].slice(0, 50));
    if (!silent) toast.success("Snapshot saved locally (sign in for server evidence log)");
    return localPreview;
  }, [user?.name, saveResponses, authenticated, backendReachable, selectedCollectionID, activeItem, envPreset]);

  const sendWith = useCallback(
    async (override: RequestState | null, forceTiming?: boolean) => {
      const current = override ?? requestRef.current;
      if (!current.url.trim()) {
        setSendError("Enter a URL to test.");
        return;
      }
      setSendError(null);
      setSending(true);
      setActiveHistoryId(null);
      const controller = new AbortController();
      controllerRef.current = controller;
      const withTiming = forceTiming ?? collectTiming;
      const built = buildProxyRequest(current, { collectTiming: withTiming });
      try {
        let result: ProxyResponse;
        let usedDirect = false;
        try {
          result = await api.proxyRequest(built, controller.signal);
          setBackendReachable(true);
        } catch (proxyErr) {
          // Local-first: if PulseBoard backend is unreachable, try direct browser fetch
          // (works whenever target API allows CORS). Never fail silently.
          if (controller.signal.aborted) throw proxyErr;
          try {
            result = await sendDirectBrowser(current, controller.signal);
            usedDirect = true;
            setBackendReachable(false);
          } catch {
            throw proxyErr;
          }
        }
        if (usedDirect) toast.info("Proxy offline — executed directly from browser");
        setResponse(result);
        setReceivedAt(Date.now());
        setLastExample(encodeBody(current.body.text));
        pushHistory(
          { method: built.method, url: built.url, status: result.status, duration_ms: result.duration_ms, size: byteLength(result.body) },
          current,
        );
        if (autoSnapshot) {
          void captureSnapshot(current, result, true);
        }
        if (activeItem) {
          api.recordCollectionRun(activeItem.id, result)
            .then(() => {
              if (activeItem.save_responses || saveResponses) {
                queryClient.invalidateQueries({ queryKey: ["collection-runs", activeItem.id] });
              }
            })
            .catch(() => {
              // Run recording is best-effort and never blocks the response UI.
            });
        }
      } catch (error) {
        if (controller.signal.aborted) {
          setSendError("Request cancelled.");
        } else {
          setResponse(null);
          setReceivedAt(null);
          setSendError(message(error));
        }
        pushHistory({ method: built.method, url: built.url }, current);
      } finally {
        setSending(false);
        controllerRef.current = null;
      }
    },
    [pushHistory, activeItem, saveResponses, queryClient, collectTiming, autoSnapshot, captureSnapshot],
  );

  const send = useCallback(() => {
    void sendWith(null);
  }, [sendWith]);

  const cancel = useCallback(() => {
    controllerRef.current?.abort();
  }, []);

  const buildCurl = useCallback((state: RequestState, includeSecrets = true): string => {
    const built = buildProxyRequest(state);
    const parts = [`curl -i -X ${built.method} '${built.url.replace(/'/g, "'\\''")}'`];
    for (const [key, value] of Object.entries(built.headers)) {
      const isSecret = /^(authorization|cookie|x-api-key|proxy-authorization)$/i.test(key);
      if (!includeSecrets && isSecret) {
        parts.push(`  -H '${key}: <redacted>'`);
      } else {
        parts.push(`  -H '${key}: ${value.replace(/'/g, "'\\''")}'`);
      }
    }
    if (built.body !== undefined) {
      const raw = typeof built.body === "string" ? built.body : JSON.stringify(built.body);
      if (raw) parts.push(`  -d '${raw.replace(/'/g, "'\\''")}'`);
    }
    return parts.join(" \\\n");
  }, []);

  const copyText = useCallback((text: string, label: string) => {
    navigator.clipboard.writeText(text).then(
      () => toast.success(`${label} copied to clipboard`),
      () => toast.error("Failed to copy"),
    );
  }, []);

  const openShare = useCallback(() => {
    setShareIncludeResp(Boolean(response));
    setShareLink("");
    setCopiedShare(false);
    setShareOpen(true);
  }, [response]);

  function selectHistory(entry: HistoryEntry) {
    setRequest(structuredClone(entry.request));
    setActiveHistoryId(entry.id);
    setResponse(null);
    setReceivedAt(null);
    setSendError(null);
    if (!isWide) setHistoryOpen(false);
  }

  function clearHistory() {
    if (window.confirm("Clear all request history?")) {
      setHistory([]);
      toast.success("History cleared");
    }
  }

  function startResize(which: "history" | "response") {
    return (event: React.PointerEvent) => {
      event.preventDefault();
      const startX = event.clientX;
      const startWidth = which === "history" ? historyWidth : responseWidth;
      setDragging(which);

      const onMove = (moveEvent: PointerEvent) => {
        const delta = moveEvent.clientX - startX;
        if (which === "history") {
          setHistoryWidth(clamp(startWidth + delta, 220, 420));
        } else {
          setResponseWidth(clamp(startWidth - delta, 360, 1000));
        }
      };
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        setDragging(null);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    };
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        event.preventDefault();
        void send();
      }
      if (event.key === "Escape") {
        setAiOpen(false);
        setSaveOpen(false);
        setShareOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [send]);

  const activeItemRunsQuery = useQuery({
    queryKey: ["collection-runs", activeItem?.id],
    queryFn: () => api.listCollectionItemRuns(activeItem!.id, 10),
    enabled: Boolean(activeItem?.id),
  });

  // Local-first collections/items are always available (even logged out or offline).
  const [localCollections, setLocalCollections] = useState<LocalCollection[]>(() => loadLocalCollections());
  const [localItems, setLocalItems] = useState<LocalCollectionItem[]>(() => loadLocalItems());

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 2500);
    fetch(`${process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8080"}/health`, { signal: controller.signal })
      .then((r) => {
        window.clearTimeout(timer);
        setBackendReachable(r.ok);
      })
      .catch(() => {
        window.clearTimeout(timer);
        setBackendReachable(false);
      });
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, []);

  // Remote collections are fetched for background sync only; local state drives UI
  // offline and remote items merge into it when available.
  const remoteCollectionsQuery = useQuery({
    queryKey: ["api-collections"],
    queryFn: api.listCollections,
    enabled: authenticated && backendReachable,
    retry: false,
  });

  const collectionsQuery = {
    isLoading: remoteCollectionsQuery.isLoading && localCollections.length === 0,
    data: [
      ...localCollections.map((c) => ({ id: c.id, user_id: "local", name: c.name, description: "", created_at: c.updated_at, updated_at: c.updated_at })),
      ...(remoteCollectionsQuery.data ?? []).filter((rc) => !localCollections.some((lc) => lc.id === rc.id)),
    ],
  };

  void Object.values(collectionItems); // initialized lazily
  const createCollectionMutation = useMutation({
    mutationFn: async (name: string) => {
      if (authenticated && backendReachable) {
        try {
          const remote = await api.createCollection(name);
          void loadCollectionItems(remote.id);
          return remote;
        } catch {
          // fall through to local storage
        }
      }
      const local: LocalCollection = { id: `local-col-${crypto.randomUUID()}`, name, local: true, updated_at: new Date().toISOString() };
      const next = [local, ...localCollections];
      saveLocalCollections(next);
      setLocalCollections(next);
      return { id: local.id, user_id: "local", name: local.name, description: "", created_at: local.updated_at, updated_at: local.updated_at };
    },
    onSuccess: (c) => {
      toast.success(`Collection "${c.name}" created`);
      queryClient.invalidateQueries({ queryKey: ["api-collections"] });
      setSelectedCollectionID(c.id);
    },
    onError: (error) => toast.error(message(error)),
  });

  const deleteCollectionMutation = useMutation({
    mutationFn: async (id: string) => {
      if (id.startsWith("local-col-")) {
        deleteLocalCollection(id);
        setLocalCollections(loadLocalCollections());
        setLocalItems(loadLocalItems());
        return;
      }
      return api.deleteCollection(id);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["api-collections"] });
      toast.success("Collection deleted");
    },
    onError: (error) => toast.error(message(error)),
  });

  const deleteCollectionItemMutation = useMutation({
    mutationFn: async (itemID: string) => {
      if (itemID.startsWith("local-item-")) {
        setLocalItems(deleteLocalItem(itemID));
        return;
      }
      return api.deleteCollectionItem(itemID);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["api-collections"] });
      queryClient.refetchQueries({ queryKey: ["api-collection-items-all"] });
      setCollectionItems({});
      setActiveItem(null);
      toast.success("Request removed from collection");
    },
    onError: (error) => toast.error(message(error)),
  });

  const loadCollectionItems = useCallback(async (collectionID: string) => {
    if (collectionID.startsWith("local-col-")) {
      setCollectionItems((prev) => ({ ...prev, [collectionID]: [] }));
      return;
    }
    try {
      const items = await api.listCollectionItems(collectionID);
      setCollectionItems((prev) => ({ ...prev, [collectionID]: items }));
    } catch (error) {
      toast.error(message(error));
    }
  }, []);

  const savedQuery = useQuery({
    queryKey: ["api-tests"],
    queryFn: api.listAPITests,
    enabled: authenticated,
  });

  const saveMutation = useMutation({
    mutationFn: async ({ name, updateExisting }: { name: string; updateExisting?: boolean }) => {
      let colID = selectedCollectionID;
      const targetIsRemote = colID && !colID.startsWith("local-col-");
      const canSyncRemote = authenticated && backendReachable;

      // Sync to remote collection when logged in + reachable and target is remote (or none selected).
      if (canSyncRemote && (!colID || targetIsRemote)) {
        try {
          const payload = {
            name,
            method: request.method,
            url: request.url,
            headers: savePayload ? headersObject(request.headers) : {},
            body: savePayload ? request.body.text : "",
            save_payload: savePayload,
            save_responses: saveResponses,
          };
          if (updateExisting && activeItem && !activeItem.id.startsWith("local-item-")) {
            return { item: await api.updateCollectionItem(activeItem.id, payload), local: false as const };
          }
          if (!colID) {
            const existing = collectionsQuery.data[0];
            if (existing && !existing.id.startsWith("local-col-")) {
              colID = existing.id;
            } else {
              const created = await api.createCollection("My API Tests", "Default collection");
              colID = created.id;
            }
          }
          const created = await api.createCollectionItem(colID, payload);
          return { item: created as APICollectionItem, local: false as const };
        } catch {
          // Backend sync failed — persist locally below so nothing is lost.
          setBackendReachable(false);
        }
      }

      // Local save (always available — no login or backend required).
      const id = updateExisting && activeItem ? activeItem.id : localID("item");
      const item: LocalCollectionItem = {
        id,
        collection_id: colID || (localCollections[0]?.id ?? createDefaultLocalCollection()),
        name,
        method: request.method,
        url: request.url,
        headers: savePayload ? headersObject(request.headers) : {},
        body: savePayload ? request.body.text : "",
        save_payload: savePayload,
        save_responses: saveResponses,
        last_response: saveResponses && response ? { status: response.status, body: response.body, duration_ms: Number(response.duration_ms), at: nowMs() } : undefined,
      };
      setLocalItems(upsertLocalItem(item));
      return { item: localItemToRemoteShape(item), local: true as const };
    },
    onSuccess: (result) => {
      toast.success(result.local ? "Saved locally on this device" : "Saved & synced to collection");
      setSaveOpen(false);
      setActiveItem(result.item as APICollectionItem);
      queryClient.invalidateQueries({ queryKey: ["api-collections"] });
      const cid = result.item.collection_id;
      if (cid) {
        setSelectedCollectionID(cid);
        if (!result.local) void loadCollectionItems(cid);
      }
    },
    onError: (error) => toast.error(message(error)),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.deleteAPITest(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["api-tests"] });
      toast.success("API test deleted");
    },
    onError: (error) => toast.error(message(error)),
  });

  function loadCollectionItem(item: APICollectionItem) {
    setRequest((previous) => ({
      ...previous,
      method: item.method,
      url: item.url,
      query: parseQueryIntoParams(item.url),
      pathParams: parsePathParamsFromURL(item.url, previous.pathParams),
      headers: objectToRows(item.headers),
      body: { type: isJSON(item.body) ? "json" : "text", text: item.body },
    }));
    setActiveItem(item);
    setSavePayload(item.save_payload);
    setSaveResponses(item.save_responses);
    setSelectedCollectionID(item.collection_id);
    setActiveHistoryId(null);
    setRequestTab("body");
    setResponseTab("body");
    setSendError(null);
    if (item.last_response) {
      setResponse({ status: item.last_response.status, status_text: String(item.last_response.status), headers: {}, body: item.last_response.body, duration_ms: item.last_response.duration_ms });
    }
  }

  function loadSaved(test: APITest) {
    setRequest((previous) => ({
      ...previous,
      method: test.method,
      url: test.url,
      query: parseQueryIntoParams(test.url),
      pathParams: parsePathParamsFromURL(test.url, previous.pathParams),
      headers: objectToRows(test.headers),
      body: { type: isJSON(test.body) ? "json" : "text", text: test.body },
    }));
    setActiveHistoryId(null);
    setRequestTab("body");
    setResponseTab("body");
    setSendError(null);
    if (test.response_status) {
      setResponse({
        status: test.response_status,
        status_text: String(test.response_status),
        headers: {},
        body: test.response_body,
        duration_ms: test.response_time_ms ?? 0,
      });
      setReceivedAt(Date.now());
    } else {
      setResponse(null);
      setReceivedAt(null);
    }
  }

  async function generate() {
    setAiLoading(true);
    setAiError(null);
    setAiOpen(true);
    try {
      const result = await api.generatePayloads({
        method: request.method,
        url: request.url,
        example: lastExample ?? encodeBody(request.body.text),
        count: 3,
      });
      setAIResult(result);
    } catch (error) {
      setAiError(message(error));
    } finally {
      setAiLoading(false);
    }
  }

  function applyExample(example: PayloadExample) {
    setRequest((previous) => ({
      ...previous,
      body: {
        type: "json",
        text: typeof example.payload === "string" ? example.payload : JSON.stringify(example.payload, null, 2),
      },
    }));
    setRequestTab("body");
  }

  async function sendExample(example: PayloadExample) {
    applyExample(example);
    setAiOpen(false);
    const nextRequest: RequestState = {
      ...requestRef.current,
      body: {
        type: "json",
        text: typeof example.payload === "string" ? example.payload : JSON.stringify(example.payload, null, 2),
      },
    };
    void sendWith(nextRequest);
  }

  const activeCollectionName = collectionsQuery.data.find((c) => c.id === selectedCollectionID)?.name ?? "Default";
  const currentStatusLabel = `Viewing ${request.method} ${shortURL(request.url).slice(0, 44) || "/"}`;

  const sidebarCollectionItems = (() => {
    const out: Record<string, APICollectionItem[]> = {};
    const colIDs = new Set([...collectionsQuery.data.map((c) => c.id), ...Object.keys(collectionItems), ...localItems.map((i) => i.collection_id)]);
    for (const cid of colIDs) {
      const locals = localItems.filter((i) => i.collection_id === cid).map(localItemToRemoteShape);
      const remote = (collectionItems[cid] ?? []).filter((r) => !locals.some((l) => l.id === r.id));
      out[cid] = [...locals, ...remote];
    }
    return out;
  })();

  const toggleRows = (
    <div className="mt-3 space-y-2 rounded-md border border-[color:var(--border)] bg-[color:var(--card-soft)] p-2.5">
      <label className="studio-toggle-row">
        <input type="checkbox" checked={savePayload} onChange={(event) => setSavePayload(event.target.checked)} />
        <span>
          <span className="block text-[0.78rem] font-semibold">Save API payload + data</span>
          <span className="block text-[0.68rem] text-[color:var(--faint)]">URL, headers and body</span>
        </span>
      </label>
      <label className="studio-toggle-row">
        <input type="checkbox" checked={saveResponses} onChange={(event) => setSaveResponses(event.target.checked)} />
        <span>
          <span className="block text-[0.78rem] font-semibold">Save API response</span>
          <span className="block text-[0.68rem] text-[color:var(--faint)]">Last response + status &amp; time</span>
        </span>
      </label>
    </div>
  );

  const applyLiveOverrideBody = useCallback((body: string, method: string, url: string) => {
    setRequest((prev) => ({
      ...prev,
      body: { ...prev.body, text: body },
      method: (method || prev.method) as RequestState["method"],
      url: url || prev.url,
    }));
  }, []);

  const handleLiveOverrideMeta = useCallback((version: number, byName: string) => {
    setLiveOverrideInfo({ version, by: byName });
  }, []);

  async function persistCollectionToDB() {
    try {
      const existingRemote = collectionsQuery.data.find((c) => c.id === selectedCollectionID && !c.id.startsWith("local-col-"));
      let colID = existingRemote?.id;
      if (!colID) {
        const created = await api.createCollection(activeCollectionName || "Shared Collection");
        colID = created.id;
      }
      setSelectedCollectionID(colID);
      const localOnly = localItems.filter((i) => i.collection_id === (selectedCollectionID || ""));
      for (const li of localOnly) {
        await api.createCollectionItem(colID!, {
          name: li.name, method: li.method, url: li.url, headers: li.headers, body: li.body,
          save_payload: li.save_payload, save_responses: li.save_responses,
        });
      }
      await loadCollectionItems(colID!);
      queryClient.invalidateQueries({ queryKey: ["api-collections"] });
      toast.success("Collection persisted to PostgreSQL DB");
    } catch (e) {
      toast.error(message(e));
    }
  }

  async function persistItemToDB() {
    if (!authenticated) {
      toast.error("Sign in first to persist requests to the DB");
      return;
    }
    try {
      if (activeItem && !activeItem.id.startsWith("local-item-")) {
        await api.updateCollectionItem(activeItem.id, {
          name: activeItem.name, method: request.method, url: request.url,
          headers: headersObject(request.headers), body: request.body.text,
          save_payload: savePayload, save_responses: saveResponses,
        });
      } else {
        await persistCollectionToDB();
        const colID = collectionsQuery.data.find((c) => !c.id.startsWith("local-col-"))?.id ?? selectedCollectionID;
        if (colID) {
          await api.createCollectionItem(colID, {
            name: testName || `API ${request.method}`, method: request.method, url: request.url,
            headers: headersObject(request.headers), body: request.body.text,
            save_payload: savePayload, save_responses: saveResponses,
          });
          await loadCollectionItems(colID);
        }
      }
      queryClient.invalidateQueries({ queryKey: ["api-collections"] });
      toast.success("Request saved to PostgreSQL DB");
    } catch (e) {
      toast.error(message(e));
    }
  }

  async function openSnapshots() {
    setSnapModalOpen(true);
    if (authenticated && backendReachable) {
      try {
        const remote = await api.listSnapshots({ limit: 50 });
        setSnapshots(remote);
      } catch {
        // keep local snapshots
      }
    }
  }

  const saveControl = (
    <div className="relative">
      <button
        className="flex shrink-0 items-center gap-1.5 border-0 border-l border-[color:var(--border)] bg-transparent px-2.5 text-xs font-semibold text-[color:var(--text)] hover:bg-[color:var(--bg-elevated)] sm:px-3"
        type="button"
        title={authenticated ? "Save to cloud collection (or locally when offline)" : "Save locally in this browser"}
        onClick={() => {
          if (!saveOpen) setTestName(request.url ? `Request to ${shortURL(request.url).slice(0, 32)}` : "");
          setSaveOpen((value) => !value);
        }}
      >
        <Save className="h-3.5 w-3.5" />
        <span className="hidden sm:inline">Save</span>
      </button>

      {saveOpen ? (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setSaveOpen(false)} />
          <div className="absolute right-0 top-full z-50 mt-2 w-80">
            <div className="workspace-panel relative p-3 shadow-xl">
              <div className="flex items-center justify-between">
                <p className="text-sm font-bold">{authenticated ? "Save to collection" : "Save locally"}</p>
                <button className="icon-btn" type="button" onClick={() => setSaveOpen(false)} title="Close">
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <p className="mt-0.5 text-[0.74rem] text-[color:var(--muted)]">
                {authenticated ? "Syncs to your account when the server is reachable; otherwise stored locally on this device." : "Stored in this browser — works offline without an account."}
              </p>
              
              {toggleRows}

              {authenticated ? (
                <>
                  <label className="mt-3 block text-[0.7rem] font-semibold uppercase tracking-wider text-[color:var(--faint)]">Target collection</label>
                  <select className="select-field mt-1 py-1.5! text-[0.8rem]" value={selectedCollectionID} onChange={(event) => setSelectedCollectionID(event.target.value)}>
                    <option value="">Auto (default / new collection)</option>
                    {collectionsQuery.data.map((c) => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                </>
              ) : null}

              <div className="mt-3 flex gap-2">
                <input
                  className="input-field min-w-0 flex-1 text-[0.82rem]"
                  value={testName}
                  placeholder="Name, e.g. create order"
                  onChange={(event) => setTestName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && testName.trim()) saveMutation.mutate({ name: testName.trim() });
                  }}
                />
                <button className="btn btn-primary shrink-0 text-sm" type="button" disabled={saveMutation.isPending || !testName.trim()} onClick={() => saveMutation.mutate({ name: testName.trim() })}>
                  {saveMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                  Save
                </button>
              </div>
              {activeItem ? (
                <button type="button" className="btn btn-secondary mt-2 w-full justify-center text-xs" disabled={saveMutation.isPending} onClick={() => saveMutation.mutate({ name: activeItem.name, updateExisting: true })}>
                  Update “{activeItem.name}”
                </button>
              ) : null}
              {saveMutation.isError ? <p className="mt-2 text-[0.74rem] text-[color:var(--danger)]">{message(saveMutation.error)}</p> : null}
            </div>
          </div>
        </>
      ) : null}
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-[color:var(--bg)]">
      <div className="z-30 flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[color:var(--border)] bg-[color:var(--card-soft)] px-2.5 py-2 shadow-sm">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          {/* Sidebar toggle */}
          <button
            className="icon-btn shrink-0"
            type="button"
            title={historyOpen ? "Hide sidebar" : "Show sidebar"}
            aria-pressed={historyOpen}
            onClick={() => setHistoryOpen((value) => !value)}
          >
            <PanelLeft className="h-4 w-4" />
          </button>

          {/* Collection dropdown */}
          <Dropdown
            value={selectedCollectionID}
            onChange={(v) => setSelectedCollectionID(v)}
            options={[
              { value: "", label: "Default", hint: "Auto-pick or create on save" },
              ...collectionsQuery.data.map((c) => ({ value: c.id, label: c.name, hint: "Collection" })),
            ]}
            prefix="Collection:"
            title="Select target collection"
          />

          {/* Environment dropdown */}
          <Dropdown
            value={envPreset}
            onChange={(val) => {
              setEnvPreset(val);
              if (val === "custom") {
                const custom = window.prompt("Environment base URL (IP or domain):", "http://192.168.1.100:8080");
                if (custom && custom.trim()) setURL(applyEnvironmentToURL(request.url, custom.trim()));
                setEnvPreset("");
                return;
              }
              const env = DEFAULT_ENVIRONMENTS.find((e) => e.id === val);
              if (env) setURL(applyEnvironmentToURL(request.url, env.baseUrl));
            }}
            options={[
              ...DEFAULT_ENVIRONMENTS.map((e) => ({
                value: e.id,
                label: e.label,
                hint: e.baseUrl,
                dotClass: e.tone === "green" ? "bg-emerald-500" : e.tone === "amber" ? "bg-amber-500" : "bg-sky-500",
              })),
              { value: "custom", label: "Custom IP / URL…", hint: "Enter any host or IP", dotClass: "bg-slate-400" },
            ]}
            prefix="Env:"
            title="Environment — auto-fills URL base"
          />

          {/* Method dropdown */}
          <Dropdown
            value={request.method}
            onChange={(m) => update({ method: m })}
            options={METHODS.map((m) => ({ value: m, label: m }))}
            title="HTTP method"
          />

          {/* URL field flexes to fill all remaining horizontal space */}
          <input
            className="min-w-[180px] flex-1 rounded-lg border border-[color:var(--border)] bg-[color:var(--card)] px-3 py-1.5 font-mono text-xs text-[color:var(--text)] outline-none transition focus:border-amber-500 focus:ring-2 focus:ring-amber-500/20"
            value={request.url}
            onChange={(event) => setURL(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void send();
            }}
            placeholder="https://api.example.com/v1/resource  or  http://localhost:8080/health"
            spellCheck={false}
            aria-label="Request endpoint URL"
          />

          {/* Save + Send */}
          {saveControl}

          {sending ? (
            <button
              type="button"
              onClick={cancel}
              className="inline-flex h-9 shrink-0 items-center gap-1 rounded-lg border border-red-500/40 bg-red-500/10 px-3 text-xs font-semibold text-red-500 hover:bg-red-500/20"
            >
              Cancel
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => void send()}
            disabled={sending}
            title="Send request (⌘/Ctrl + Enter)"
            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-gradient-to-r from-amber-400 to-orange-500 px-4 text-xs font-bold text-gray-950 shadow-sm transition hover:brightness-105 disabled:opacity-60"
          >
            {sending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5 fill-current" />}
            Send
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <span
            className={`hidden whitespace-nowrap items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold xl:inline-flex ${backendReachable ? "bg-emerald-500/10 text-emerald-700" : "bg-amber-500/10 text-amber-700"}`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${backendReachable ? "bg-emerald-500" : "bg-amber-500"}`} />
            {backendReachable ? "Proxy online" : "Local mode"}
          </span>
          <button
            className={`btn text-xs ${autoSnapshot ? "btn-secondary" : "btn-ghost"}`}
            type="button"
            title="Snapshot proof log — auto-capture every run's full evidence with timestamp & digest"
            onClick={() => void openSnapshots()}
          >
            <Camera className="h-3.5 w-3.5" />
            <span className="hidden xl:inline">Snapshots</span>
            <label
              className="ml-1 hidden cursor-pointer items-center gap-1 border-l border-[color:var(--border)] pl-2 text-[10px] font-semibold text-emerald-600 sm:flex"
              onClick={(e) => e.stopPropagation()}
              title="Auto-snapshot every request (proof is recorded even when response saving is off)"
            >
              <input type="checkbox" checked={autoSnapshot} onChange={(e) => setAutoSnapshot(e.target.checked)} className="accent-emerald-600" />
              Auto
            </label>
          </button>
          <button
            className="btn btn-secondary text-xs"
            type="button"
            title="Organisations, sharing (public/private/allowed users), Live Demo Sync & Kafka events"
            onClick={() => {
              setCollabTab("sharing");
              setCollabCenterOpen(true);
            }}
          >
            <UsersIcon className="h-3.5 w-3.5" /> Team &amp; Share
          </button>
          <button className="btn btn-ghost text-xs" type="button" title="Generate similar payloads" onClick={() => void generate()} disabled={aiLoading}>
            {aiLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
            <span className="hidden 2xl:inline">AI examples</span>
          </button>
        </div>
      </div>

      {liveOverrideInfo ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/25 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-800 dark:text-amber-200">
          <span>Live demo edit received from <strong>{liveOverrideInfo.by}</strong> (v{liveOverrideInfo.version}) — your Body is updated in the editor only; saved DB template is unchanged until you Save.</span>
          <div className="flex gap-1.5">
            <button type="button" className="rounded bg-amber-500 px-2 py-0.5 text-[10px] font-bold text-gray-950 hover:bg-amber-400" onClick={() => void persistItemToDB()}>Commit to DB</button>
            <button type="button" className="rounded border border-amber-500/30 px-2 py-0.5 text-[10px] font-semibold" onClick={() => setLiveOverrideInfo(null)}>Dismiss</button>
          </div>
        </div>
      ) : null}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto lg:flex-row lg:overflow-hidden">
        <div className="hidden h-full shrink-0 lg:block">
          <ActivityRail
            roomId={selectedCollectionID || "default"}
            collectionName={activeCollectionName}
            collectionNames={collectionsQuery.data.map((c) => ({ id: c.id, name: c.name }))}
            selectedCollectionID={selectedCollectionID}
            onSelectCollection={setSelectedCollectionID}
            user={user}
            authenticated={authenticated}
            onLogout={() => void logout()}
            onSignIn={() => { window.location.href = "/login"; }}
            apiBaseUrl={(process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8080").replace(/\/+$/, "")}
            currentStatusLabel={currentStatusLabel}
            saveResponses={saveResponses}
            savePayload={savePayload}
            onToggleSavePayload={setSavePayload}
            onToggleSaveResponses={setSaveResponses}
            historyCount={history.length}
          />
        </div>
        {historyOpen && isWide ? (
          <>
            <div className="hidden min-h-0 shrink-0 border-r border-[color:var(--border)] lg:block" style={{ width: historyWidth }}>
              <HistorySidebar
                history={history}
                activeId={activeHistoryId}
                onSelect={selectHistory}
                authenticated={authenticated}
                savedTests={savedQuery.data ?? []}
                savedLoading={savedQuery.isLoading}
                onLoadSaved={loadSaved}
                onDeleteSaved={(id) => void deleteMutation.mutate(id)}
                onClearHistory={clearHistory}
                onCloseMobile={() => setHistoryOpen(false)}
                collections={collectionsQuery.data ?? []}
                collectionsLoading={collectionsQuery.isLoading}
                collectionItems={sidebarCollectionItems}
                onCreateCollection={(name) => createCollectionMutation.mutate(name)}
                onLoadCollectionItems={(id) => void loadCollectionItems(id)}
                onLoadCollectionItem={loadCollectionItem}
                onDeleteCollection={(id) => deleteCollectionMutation.mutate(id)}
                onDeleteCollectionItem={(itemID) => deleteCollectionItemMutation.mutate(itemID)}
              />
            </div>
            <div
              className="resizer hidden lg:block"
              data-active={dragging === "history" || undefined}
              onPointerDown={startResize("history")}
            />
          </>
        ) : null}

        {historyOpen && !isWide ? (
          <>
            <div className="drawer-backdrop lg:hidden" onClick={() => setHistoryOpen(false)} />
            <aside className="fixed inset-y-0 left-0 z-40 w-72 p-2 pt-[4.5rem] lg:hidden">
              <HistorySidebar
                history={history}
                activeId={activeHistoryId}
                onSelect={selectHistory}
                authenticated={authenticated}
                savedTests={savedQuery.data ?? []}
                savedLoading={savedQuery.isLoading}
                onLoadSaved={loadSaved}
                onDeleteSaved={(id) => void deleteMutation.mutate(id)}
                onClearHistory={clearHistory}
                onCloseMobile={() => setHistoryOpen(false)}
                collections={collectionsQuery.data ?? []}
                collectionsLoading={collectionsQuery.isLoading}
                collectionItems={sidebarCollectionItems}
                onCreateCollection={(name) => createCollectionMutation.mutate(name)}
                onLoadCollectionItems={(id) => void loadCollectionItems(id)}
                onLoadCollectionItem={loadCollectionItem}
                onDeleteCollection={(id) => deleteCollectionMutation.mutate(id)}
                onDeleteCollectionItem={(itemID) => deleteCollectionItemMutation.mutate(itemID)}
              />
            </aside>
          </>
        ) : null}

        <div className="flex min-h-0 min-w-0 flex-1 flex-col max-lg:h-[560px] max-lg:min-h-[560px]">
          <RequestBuilder
            request={request}
            update={update}
            updateQuery={updateQuery}
            updatePathParams={updatePathParams}
            tab={requestTab}
            onTabChange={setRequestTab}
            sendError={sendError}
            onDismissError={() => setSendError(null)}
            onImportRequest={(req) => {
              setRequest({ ...req });
              setActiveItem(null);
              setRequestTab(req.body.text ? "body" : "params");
            }}
            terminalOpen={terminalOpen}
            onToggleTerminal={() => setTerminalOpen((v) => !v)}
            onShare={openShare}
            onCopyCurl={() => copyText(buildCurl(request), "cURL command")}
          />
        </div>

        {isWide ? (
          <div className="resizer hidden lg:block" data-active={dragging === "response" || undefined} onPointerDown={startResize("response")} />
        ) : null}

        <div className="flex min-h-0 min-w-0 flex-1 flex-col border-l border-[color:var(--border)] max-lg:h-[480px] max-lg:min-h-[480px] max-lg:border-l-0 max-lg:border-t">
          {activeItem && activeItem.save_responses ? (
            <div className="flex max-h-28 shrink-0 flex-col border-b border-[color:var(--border)] bg-[color:var(--card-soft)]">
              <p className="px-2.5 pt-1.5 text-[0.65rem] font-bold uppercase tracking-wider text-[color:var(--faint)]">
                Saved runs (with timestamp) — {activeItem.name}
              </p>
              <div className="thin-scroll flex gap-1.5 overflow-x-auto px-2.5 py-1.5">
                {(activeItemRunsQuery.data ?? []).map((run) => (
                  <button
                    key={run.id}
                    type="button"
                    className="shrink-0 rounded-md border border-[color:var(--border)] bg-[color:var(--card)] px-2 py-1 text-left font-mono text-[0.68rem] hover:border-[color:var(--primary)]"
                    title="Load this saved run response"
                    onClick={() => {
                      setResponse({
                        status: run.response_status ?? 200,
                        status_text: `Saved run ${run.response_status ?? 200}`,
                        headers: {},
                        body: run.response_body,
                        duration_ms: run.response_time_ms ?? 0,
                      });
                    }}
                  >
                    <span className={`font-bold ${run.response_status && run.response_status < 400 ? "text-emerald-600" : "text-amber-600"}`}>{run.response_status ?? "?"}</span>
                    <span className="ml-1.5 text-[color:var(--muted)]">{new Date(run.executed_at).toLocaleTimeString()}</span>
                    <span className="ml-1 text-[color:var(--faint)]">{run.response_time_ms ?? 0}ms</span>
                  </button>
                ))}
                {(activeItemRunsQuery.data ?? []).length === 0 ? (
                  <span className="text-[0.68rem] text-[color:var(--faint)]">Runs recorded automatically after each Send</span>
                ) : null}
              </div>
            </div>
          ) : null}
          <ResponseViewer
            response={response}
            sending={sending}
            requestMethod={request.method}
            requestURL={request.url}
            receivedAt={receivedAt}
            tab={responseTab}
            onTabChange={setResponseTab}
            collectTiming={collectTiming}
            onOpenPerformance={() => setPerfModalOpen(true)}
          />
        </div>
      </div>

      <CollabCenterModal
        key={`${String(collabCenterOpen)}-${collabTab}`}
        open={collabCenterOpen}
        initialTab={collabTab}
        onClose={() => setCollabCenterOpen(false)}
        authenticated={authenticated}
        collection={collectionsQuery.data.find((c) => c.id === selectedCollectionID)}
        request={request}
        onLoadLiveBody={applyLiveOverrideBody}
        onLiveOverrideApplied={handleLiveOverrideMeta}
        onPersistCollection={persistCollectionToDB}
        onPersistItem={persistItemToDB}
      />

      {snapModalOpen ? (
        <SnapshotModal
          snapshots={snapshots}
          loading={false}
          onClose={() => setSnapModalOpen(false)}
        />
      ) : null}

      <PerformanceModal
        open={perfModalOpen}
        onClose={() => setPerfModalOpen(false)}
        response={response}
        method={request.method}
        url={request.url}
        enabled={collectTiming}
        onToggleEnabled={setCollectTiming}
        onRunWithTiming={() => {
          setCollectTiming(true);
          void sendWith(null, true);
        }}
        running={sending}
      />

      {terminalOpen ? (
        <TerminalPanel
          apiBaseUrl={(process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8080").replace(/\/+$/, "")}
          currentRequest={request}
          onLoadCurl={(req) => {
            setRequest({ ...req });
            setRequestTab("body");
            toast.success("Request loaded from terminal into builder");
          }}
          onClose={() => setTerminalOpen(false)}
        />
      ) : null}
      </div>

      {shareOpen ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="drawer-backdrop" onClick={() => setShareOpen(false)} />
          <div className="workspace-panel relative z-10 w-full max-w-lg shadow-2xl">
            <div className="workspace-panel-header">
              <div className="flex items-center gap-2">
                <Share2 className="h-4 w-4 text-[color:var(--primary)]" />
                <p className="font-mono text-[0.72rem] font-bold uppercase tracking-wider text-[color:var(--faint)]">Share API request & evidence</p>
              </div>
              <button className="icon-btn" type="button" title="Close" onClick={() => setShareOpen(false)}>
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3 p-4">
              <div className="rounded-md border border-[color:var(--border)] bg-[color:var(--card-soft)] px-3 py-2 font-mono text-[0.78rem]">
                <span className={`font-bold ${request.method === "GET" ? "text-emerald-600" : "text-amber-600"}`}>{request.method}</span>{" "}
                <span className="break-all">{request.url}</span>
              </div>

              <label className="studio-toggle-row rounded-md border border-[color:var(--border)] p-3">
                <input type="checkbox" checked={shareIncludeResp} onChange={(event) => setShareIncludeResp(event.target.checked)} />
                <span>
                  <span className="block text-[0.82rem] font-semibold">Include response snapshot</span>
                  <span className="block text-[0.72rem] text-[color:var(--muted)]">
                    {response ? `Status ${response.status} · ${Number(response.duration_ms).toFixed(0)} ms · captured now` : "Run a request first to attach its response"}
                  </span>
                </span>
              </label>

              <label className="studio-toggle-row rounded-md border border-[color:var(--border)] p-3">
                <input type="checkbox" checked={shareIncludeCreds} onChange={(event) => setShareIncludeCreds(event.target.checked)} />
                <span>
                  <span className="flex items-center gap-1.5 text-[0.82rem] font-semibold">
                    <Lock className="h-3.5 w-3.5 text-[color:var(--warning)]" /> Share credentials too
                  </span>
                  <span className="block text-[0.72rem] text-[color:var(--muted)]">
                    {shareIncludeCreds
                      ? "WARNING: Authorization, cookies and API keys WILL be included in what you share."
                      : "Recommended OFF — secrets and tokens are replaced with <redacted>."}
                  </span>
                </span>
              </label>

              {shareLink ? (
                <div className="rounded-md border border-emerald-500/30 bg-emerald-500/10 p-2.5">
                  <p className="mb-1.5 flex items-center gap-1 text-[0.72rem] font-semibold text-emerald-700">
                    <ShieldCheck className="h-3.5 w-3.5" /> {shareLink.includes('/share/') && !shareLink.includes('?shared=') ? 'Revocable server share link ready (7-day expiry)' : 'Self-contained snapshot link ready (works offline)'}
                  </p>
                  <div className="flex gap-2">
                    <input readOnly className="input-field font-mono text-[0.72rem]" value={shareLink} onFocus={(e) => e.currentTarget.select()} />
                    <button
                      type="button"
                      className="btn btn-primary shrink-0 text-sm"
                      onClick={() => {
                        navigator.clipboard.writeText(shareLink);
                        setCopiedShare(true);
                        toast.success("Share link copied");
                      }}
                    >
                      {copiedShare ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                    </button>
                  </div>
                </div>
              ) : null}

              <div className="flex flex-wrap justify-end gap-2 border-t border-[color:var(--border)] pt-3">
                <button
                  type="button"
                  className="btn btn-secondary text-sm"
                  onClick={() => copyText(buildCurl(request, shareIncludeCreds), "cURL command")}
                >
                  <Copy className="h-3.5 w-3.5" /> Copy cURL {shareIncludeCreds ? "(with creds)" : "(redacted)"}
                </button>
                <button
                  type="button"
                  className="btn btn-primary text-sm"
                  onClick={() => {
                    void (async () => {
                      const built = buildProxyRequest(request);
                      if (authenticated && backendReachable) {
                        try {
                          const share = await api.createServerShare({
                            collection_id: selectedCollectionID && !selectedCollectionID.startsWith("local-col-") ? selectedCollectionID : undefined,
                            method: built.method,
                            url: built.url,
                            headers: built.headers,
                            body: built.body,
                            include_credentials: shareIncludeCreds,
                            include_response: shareIncludeResp,
                            response: response ?? undefined,
                            expires_in_hours: 168,
                          });
                          const serverUrl = `${window.location.origin}/share/${share.token}`;
                          setShareLink(serverUrl);
                          copyText(serverUrl, "Server share link");
                          return;
                        } catch (err) {
                          toast.warning("Server share failed — generated self-contained link instead", { description: message(err) });
                        }
                      }
                      const payload = {
                        v: 1,
                        request: buildProxyRequestForShare(request, shareIncludeCreds),
                        response: shareIncludeResp && response ? response : undefined,
                      };
                      const encoded = window.btoa(unescape(encodeURIComponent(JSON.stringify(payload)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
                      const url = `${window.location.origin}/tools/api?shared=${encoded}`;
                      setShareLink(url);
                      copyText(url, "Share link");
                    })();
                  }}
                >
                  <Link2 className="h-3.5 w-3.5" /> Generate & copy link
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {aiOpen ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="drawer-backdrop" onClick={() => setAiOpen(false)} />
          <div className="workspace-panel relative z-10 max-h-[82vh] w-full max-w-xl">
            <div className="workspace-panel-header">
              <p className="font-mono text-[0.72rem] font-bold uppercase tracking-wider text-[color:var(--faint)]">Generate similar payloads</p>
              <button className="icon-btn" type="button" title="Close" onClick={() => setAiOpen(false)}>
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="thin-scroll overflow-y-auto p-3">
              {aiLoading ? (
                <div className="space-y-2">
                  {Array.from({ length: 3 }, (_, index) => (
                    <div key={index} className="skeleton h-24 rounded-md" />
                  ))}
                </div>
              ) : aiError ? (
                <div className="rounded-md border border-[color:var(--danger)]/30 bg-[color:var(--danger)]/10 px-4 py-3 text-sm text-[color:var(--danger)]">
                  {aiError}
                </div>
              ) : aiResult ? (
                <>
                  <p className="mb-3 text-[0.68rem] font-bold uppercase tracking-wider text-[color:var(--faint)]">
                    {aiResult.provider === "ai" ? "Generated by AI" : "Generated locally"} · {aiResult.examples.length} examples
                  </p>
                  <div className="space-y-2">
                    {aiResult.examples.map((example, index) => (
                      <div key={`${example.name}-${index}`} className="rounded-md border border-[color:var(--border)] p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="text-sm font-bold">{example.name}</p>
                          <div className="flex gap-1.5">
                            <button className="btn btn-ghost text-sm" type="button" title="Copy example into the request body" onClick={() => applyExample(example)}>
                              Use
                            </button>
                            <button className="btn btn-secondary text-sm" type="button" title="Use and send" onClick={() => void sendExample(example)}>
                              <Play className="h-3.5 w-3.5" /> Send
                            </button>
                          </div>
                        </div>
                        <pre className="thin-scroll mt-3 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-md border border-white/5 bg-[color:var(--code-bg)] px-3 py-2 font-mono text-[0.72rem] text-[color:var(--nav-text)]">
                          {typeof example.payload === "string" ? example.payload : JSON.stringify(example.payload, null, 2)}
                        </pre>
                      </div>
                    ))}
                  </div>
                </>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
