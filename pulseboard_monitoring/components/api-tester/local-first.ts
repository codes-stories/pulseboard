// Local-first persistence and offline fallback execution for the API Studio.
// API testing must work even when PulseBoard's backend is unreachable; saved
// requests/collections live in localStorage and sync to the backend only when
// the user is signed in and explicitly saves/adds to a synced collection.

import type { HTTPMethod } from "@/lib/types";
import type { ProxyResponse } from "@/lib/types";
import type { RequestState } from "./workspace-types";
import { bodyForSend, cookieHeader, applyAuth, applyPathParams, headersObject } from "./helpers";

export interface LocalCollectionItem {
  id: string;
  collection_id: string;
  name: string;
  method: HTTPMethod;
  url: string;
  headers: Record<string, string>;
  body: string;
  save_payload: boolean;
  save_responses: boolean;
  last_response?: { status: number; body: string; duration_ms: number; at: number };
}

export interface LocalCollection {
  id: string;
  name: string;
  local: true;
  updated_at: string;
}

const LS_COLLECTIONS = "pb-studio-local-collections-v1";
const LS_ITEMS = "pb-studio-local-items-v1";

function readJSON<T>(key: string, fallback: T): T {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function loadLocalCollections(): LocalCollection[] {
  return readJSON<LocalCollection[]>(LS_COLLECTIONS, []);
}

export function saveLocalCollections(list: LocalCollection[]): void {
  try {
    window.localStorage.setItem(LS_COLLECTIONS, JSON.stringify(list));
  } catch {
    // storage quota; ignore
  }
}

export function loadLocalItems(): LocalCollectionItem[] {
  return readJSON<LocalCollectionItem[]>(LS_ITEMS, []);
}

export function saveLocalItems(items: LocalCollectionItem[]): void {
  try {
    window.localStorage.setItem(LS_ITEMS, JSON.stringify(items));
  } catch {
    // storage quota; ignore
  }
}

export function upsertLocalItem(item: LocalCollectionItem): LocalCollectionItem[] {
  const all = loadLocalItems();
  const idx = all.findIndex((i) => i.id === item.id);
  const next = idx >= 0 ? all.map((i) => (i.id === item.id ? item : i)) : [item, ...all];
  saveLocalItems(next);
  return next;
}

export function deleteLocalItem(id: string): LocalCollectionItem[] {
  const next = loadLocalItems().filter((i) => i.id !== id);
  saveLocalItems(next);
  return next;
}

export function deleteLocalCollection(id: string): void {
  saveLocalCollections(loadLocalCollections().filter((c) => c.id !== id));
  saveLocalItems(loadLocalItems().filter((i) => i.collection_id !== id));
}

// Direct browser fetch fallback — works for public/CORS-enabled APIs without
// any PulseBoard backend. Cookie header is forbidden in browser fetch and skipped.
export async function sendDirectBrowser(state: RequestState, signal?: AbortSignal): Promise<ProxyResponse> {
  const headers = headersObject(state.headers);
  delete headers.Cookie;
  delete headers.cookie;
  const { headers: authHeaders, url } = applyAuth(state.auth, applyPathParams(state.url, state.pathParams));
  Object.assign(headers, authHeaders);
  const cookie = cookieHeader(state.cookies);
  void cookie; // Browser forbids setting Cookie header programmatically.
  const { body, headers: bodyHeaders } = bodyForSend(state.body);
  Object.assign(headers, bodyHeaders);

  const start = performance.now();
  const response = await fetch(url, {
    method: state.method,
    headers,
    body: state.method === "GET" || state.method === "HEAD" ? undefined : body !== undefined ? (state.body.type === "binary" && typeof body === "string" ? (Uint8Array.from(atob(body), (c) => c.charCodeAt(0))) : typeof body === "string" ? body : JSON.stringify(body)) : undefined,
    signal,
  });
  const text = await response.text();
  const outHeaders: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    outHeaders[key] = value;
  });
  return {
    status: response.status,
    status_text: response.statusText,
    headers: outHeaders,
    body: text,
    duration_ms: Math.round(performance.now() - start),
  };
}
