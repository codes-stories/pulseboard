import type { HTTPMethod } from "@/lib/types";
import type { KVRow, RequestState } from "./workspace-types";
import { emptyKV, parsePathParamsFromURL, parseQueryIntoParams } from "./helpers";

const KNOWN_METHODS: HTTPMethod[] = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

function tokenize(command: string): string[] {
  const cleaned = command.replace(/\\\r?\n/g, " ").replace(/\^\r?\n/g, " ");
  const tokens: string[] = [];
  let cur = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      else cur += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = null;
      else if (ch === "\\" && (cleaned[i + 1] === '"' || cleaned[i + 1] === "\\" || cleaned[i + 1] === "$")) cur += cleaned[++i];
      else cur += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === "\\" && cleaned[i + 1] !== "\n") {
      cur += cleaned[++i] ?? "";
      continue;
    }
    if (/\s/.test(ch)) {
      if (cur) tokens.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur) tokens.push(cur);
  return tokens;
}

export function parseCurl(input: string): RequestState | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const tokens = tokenize(trimmed);
  if (tokens[0] === "curl") tokens.shift();
  if (tokens.length === 0) return null;

  let method: HTTPMethod = "GET";
  let url = "";
  const headers: KVRow[] = [];
  const dataParts: string[] = [];
  let explicitMethod = false;
  let auth: RequestState["auth"] = { type: "none", bearerToken: "", basicUsername: "", basicPassword: "", apiKeyName: "", apiKeyValue: "", apiKeyIn: "header" };

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const next = tokens[i + 1];
    const flagWithValue = (names: string[]) =>
      names.some((n) => t === n) ? (i++, next) : t.startsWith(names[1] + "=") ? t.slice(names[1].length + 1) : undefined;

    const m = flagWithValue(["-X", "--request"]);
    if (m !== undefined) {
      if (KNOWN_METHODS.includes(m.toUpperCase() as HTTPMethod)) method = m.toUpperCase() as HTTPMethod;
      explicitMethod = true;
      continue;
    }
    const h = flagWithValue(["-H", "--header"]);
    if (h !== undefined) {
      const colon = h.indexOf(":");
      if (colon > 0) headers.push({ id: Math.random().toString(36).slice(2, 10), enabled: true, key: h.slice(0, colon).trim(), value: h.slice(colon + 1).trim() });
      continue;
    }
    const d = flagWithValue(["-d", "--data", "--data-raw", "--data-binary", "--data-ascii"]);
    if (d !== undefined) {
      dataParts.push(d);
      if (!explicitMethod) method = "POST";
      continue;
    }
    const b = flagWithValue(["-u", "--user"]);
    if (b !== undefined) {
      const sep = b.indexOf(":");
      auth = { ...auth, type: "basic", basicUsername: sep >= 0 ? b.slice(0, sep) : b, basicPassword: sep >= 0 ? b.slice(sep + 1) : "" };
      continue;
    }
    if (t === "-I" || t === "--head") {
      method = "HEAD";
      continue;
    }
    if (t === "-G" || t === "--get") {
      method = "GET";
      continue;
    }
    if (t === "--url" && next) {
      url = next;
      i++;
      continue;
    }
    if (!t.startsWith("-") && !url) url = t;
  }

  if (!url) return null;
  const rawBody = dataParts.join("&");
  let bodyType: RequestState["body"]["type"] = rawBody.trim() ? "text" : "none";
  if (rawBody.trim()) {
    try {
      JSON.parse(rawBody);
      bodyType = "json";
    } catch {
      bodyType = rawBody.includes("=") && !rawBody.trim().startsWith("{") ? "form" : "text";
    }
  }
  const contentType = headers.find((r) => r.key.toLowerCase() === "content-type")?.value.toLowerCase() ?? "";
  if (contentType.includes("application/json")) bodyType = "json";
  if (contentType.includes("application/x-www-form-urlencoded")) bodyType = "form";

  return {
    method,
    url,
    query: parseQueryIntoParams(url),
    pathParams: parsePathParamsFromURL(url, []),
    headers: [...headers, emptyKV(false)],
    auth,
    cookies: [],
    body: { type: bodyType === "none" ? "text" : bodyType, text: bodyType === "none" ? "" : rawBody },
  };
}

export function parseShellArgs(command: string): string[] {
  const t = tokenize(command.trim());
  if (t[0] === "curl") t.shift();
  return t;
}
