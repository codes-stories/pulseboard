"use client";

import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { WandSparkles } from "lucide-react";
import { Braces, Check, Copy, Eraser, Eye, EyeOff, Plus, Share2, SquareTerminal, Terminal, Wand2, X } from "lucide-react";
import type { AuthState, BodyState, BodyType, KVRow, RequestState } from "./workspace-types";
import { BODY_MIME, COMMON_HEADERS, classifyTarget, emptyKV, prettyJSON, shortURL, targetLabel, targetTone } from "./helpers";
import { KeyValueTable } from "./key-value-table";
import { CookieEditor } from "./cookie-editor";
import { LineEditor } from "./line-editor";
import { Upload, File as FileIcon, Trash2 } from "lucide-react";
import { parseCurl } from "./curl-utils";

export type RequestTab = "params" | "query" | "headers" | "body" | "content-type" | "auth" | "cookies";

interface RequestBuilderProps {
  request: RequestState;
  update: (patch: Partial<RequestState>) => void;
  updateQuery: (rows: KVRow[]) => void;
  updatePathParams: (rows: KVRow[]) => void;
  tab: RequestTab;
  onTabChange: (tab: RequestTab) => void;
  sendError: string | null;
  onDismissError: () => void;
  onImportRequest: (req: RequestState) => void;
  terminalOpen: boolean;
  onToggleTerminal: () => void;
  onShare: () => void;
  onCopyCurl: () => void;
}

function activeCount(rows: KVRow[]): number {
  return rows.filter((row) => row.enabled && row.key.trim()).length;
}

export function RequestBuilder({
  request,
  update,
  updateQuery,
  updatePathParams,
  tab,
  onTabChange,
  sendError,
  onDismissError,
  onImportRequest,
  terminalOpen,
  onToggleTerminal,
  onShare,
  onCopyCurl,
}: Readonly<RequestBuilderProps>) {
  const [showToken, setShowToken] = useState(false);
  const [showBasicPassword, setShowBasicPassword] = useState(false);
  const [showAPIKey, setShowAPIKey] = useState(false);
  const targetType = useMemo(() => classifyTarget(request.url), [request.url]);
  const [curlModal, setCurlModal] = useState(false);
  const [curlText, setCurlText] = useState("");

  const pathParamCount = activeCount(request.pathParams);
  const queryCount = activeCount(request.query);
  const headerCount = activeCount(request.headers);
  const cookieCount = activeCount(request.cookies);
  const authActive = request.auth.type !== "none";

  return (
    <div className="flex h-full min-h-0 flex-col bg-[color:var(--bg)]">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[color:var(--border)] bg-[color:var(--card)] px-2.5 py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className={`inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase ${targetTone[targetType]}`}>
            {targetLabel[targetType]}
          </span>
          <span className="truncate font-mono text-[11px] text-[color:var(--muted)]" title={request.url}>
            {shortURL(request.url) || "No endpoint"}
          </span>
        </div>
        <div className="flex items-center gap-0.5">
          <button type="button" onClick={() => { setCurlText(""); setCurlModal(true); }} className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium text-[color:var(--muted)] hover:bg-[color:var(--card-soft)] hover:text-[color:var(--text)]" title="Import a curl command">
            <WandSparkles className="h-3.5 w-3.5 text-amber-600" /> Import cURL
          </button>
          <button type="button" onClick={onCopyCurl} className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium text-[color:var(--muted)] hover:bg-[color:var(--card-soft)] hover:text-[color:var(--text)]" title="Copy as curl">
            <Terminal className="h-3.5 w-3.5" /> Copy cURL
          </button>
          <button type="button" onClick={onToggleTerminal} className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-semibold ${terminalOpen ? "bg-amber-500/15 text-amber-600" : "text-[color:var(--muted)] hover:bg-[color:var(--card-soft)]"}`}>
            <SquareTerminal className="h-3.5 w-3.5" /> Terminal
          </button>
          <button type="button" onClick={onShare} className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium text-[color:var(--muted)] hover:bg-[color:var(--card-soft)]">
            <Share2 className="h-3.5 w-3.5" /> Share
          </button>
        </div>
      </div>

      {curlModal ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="fixed inset-0 bg-black/50" onClick={() => setCurlModal(false)} />
          <div className="relative z-10 w-full max-w-xl rounded-xl border border-[color:var(--border)] bg-[color:var(--card)] p-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <p className="text-sm font-bold">Import from cURL</p>
              <button type="button" className="rounded p-1 hover:bg-[color:var(--card-soft)]" onClick={() => setCurlModal(false)}><X className="h-4 w-4" /></button>
            </div>
            <p className="mt-1 text-xs text-[color:var(--muted)]">Paste a curl command copied from Chrome DevTools, Postman or a terminal — it converts into method, URL, headers, auth and body.</p>
            <textarea
              className="mt-3 h-40 w-full rounded-md border border-[color:var(--border)] bg-[color:var(--card-soft)] p-3 font-mono text-xs text-[color:var(--text)] outline-none focus:border-amber-500"
              placeholder={'curl -X POST "https://api.example.com/v1/orders" -H "Content-Type: application/json" -d \'{"sku":"ABC"}\''}
              value={curlText}
              onChange={(e) => setCurlText(e.target.value)}
              autoFocus
            />
            <div className="mt-3 flex justify-end gap-2">
              <button type="button" className="rounded-md border border-[color:var(--border)] px-3 py-1.5 text-xs font-semibold" onClick={() => setCurlModal(false)}>Cancel</button>
              <button
                type="button"
                className="rounded-md bg-amber-500 px-3 py-1.5 text-xs font-bold text-gray-950 hover:bg-amber-400"
                onClick={() => {
                  const parsed = parseCurl(curlText);
                  if (!parsed) {
                    toast.error("Could not parse that curl command — make sure it includes a URL");
                    return;
                  }
                  onImportRequest(parsed);
                  setCurlModal(false);
                  toast.success("cURL converted into request builder");
                }}
              >
                Convert &amp; fill request
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {sendError ? (
        <div className="flex items-start justify-between gap-2 border-b border-[color:var(--border)] bg-[color:var(--danger)]/10 px-3 py-2">
          <p className="font-mono text-[0.78rem] text-[color:var(--danger)]">{sendError}</p>
          <button className="icon-btn shrink-0 text-[color:var(--danger)]" type="button" title="Dismiss" onClick={onDismissError}>
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}

      <div className="workspace-tabs thin-scroll flex-nowrap overflow-x-auto" role="tablist" aria-label="Request configuration">
        <Tab label="Params" count={pathParamCount} active={tab === "params"} onClick={() => onTabChange("params")} />
        <Sep />
        <Tab label="Query" count={queryCount} active={tab === "query"} onClick={() => onTabChange("query")} />
        <Sep />
        <Tab label="Headers" count={headerCount} active={tab === "headers"} onClick={() => onTabChange("headers")} />
        <Sep />
        <Tab label="Body" active={tab === "body"} onClick={() => onTabChange("body")} />
        <Sep />
        <Tab label="Content-Type" active={tab === "content-type"} onClick={() => onTabChange("content-type")} />
        <Sep />
        <Tab label="Authorization" dot={authActive} active={tab === "auth"} onClick={() => onTabChange("auth")} />
        <Sep />
        <Tab label="Cookies" count={cookieCount} active={tab === "cookies"} onClick={() => onTabChange("cookies")} />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto thin-scroll p-2.5">
        {tab === "params" ? (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[0.72rem] text-[color:var(--faint)]">
                Path parameters replace <span className="font-mono">:key</span> or <span className="font-mono">{`{key}`}</span> placeholders in the URL.
              </p>
              <button className="btn btn-ghost text-sm" type="button" onClick={() => updatePathParams([...request.pathParams, emptyKV()])}>
                <Plus className="h-3.5 w-3.5" /> Add parameter
              </button>
            </div>
            <KeyValueTable rows={request.pathParams} onChange={updatePathParams} accent="path" keyPlaceholder=":parameter" valuePlaceholder="value" />
          </div>
        ) : null}

        {tab === "query" ? (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[0.72rem] text-[color:var(--faint)]">Query parameters are appended to the URL as a query string.</p>
              <button className="btn btn-ghost text-sm" type="button" onClick={() => updateQuery([...request.query, emptyKV()])}>
                <Plus className="h-3.5 w-3.5" /> Add parameter
              </button>
            </div>
            <KeyValueTable rows={request.query} onChange={updateQuery} accent="query" keyPlaceholder="parameter" valuePlaceholder="value" />
          </div>
        ) : null}

        {tab === "headers" ? (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[0.72rem] text-[color:var(--faint)]">Standard header names autocomplete as you type.</p>
              <button className="btn btn-ghost text-sm" type="button" onClick={() => update({ headers: [...request.headers, emptyKV()] })}>
                <Plus className="h-3.5 w-3.5" /> Add header
              </button>
            </div>
            <KeyValueTable
              rows={request.headers}
              onChange={(rows) => update({ headers: rows })}
              accent="headers"
              autocomplete={COMMON_HEADERS}
              keyPlaceholder="Header"
              valuePlaceholder="Value"
            />
          </div>
        ) : null}

        {tab === "content-type" ? (
          <ContentTypePanel body={request.body} onChange={(body) => update({ body })} onGoToBody={() => onTabChange("body")} />
        ) : null}

        {tab === "auth" ? (
          <AuthEditor
            auth={request.auth}
            showToken={showToken}
            showBasicPassword={showBasicPassword}
            showAPIKey={showAPIKey}
            setShowToken={setShowToken}
            setShowBasicPassword={setShowBasicPassword}
            setShowAPIKey={setShowAPIKey}
            onChange={(auth) => update({ auth })}
          />
        ) : null}

        {tab === "cookies" ? <CookieEditor rows={request.cookies} onChange={(cookies) => update({ cookies })} /> : null}

        {tab === "body" ? <BodyEditor body={request.body} onChange={(body) => update({ body })} /> : null}
      </div>
    </div>
  );
}

function Tab({ label, count, dot, active, onClick }: Readonly<{ label: string; count?: number; dot?: boolean; active: boolean; onClick: () => void }>) {
  return (
    <button className="workspace-tab" type="button" role="tab" aria-selected={active} onClick={onClick}>
      {label}
      {dot ? <span className="h-1.5 w-1.5 rounded-full bg-[color:var(--primary)]" aria-label="active" /> : null}
      {typeof count === "number" && count > 0 ? <span className="tab-count">{count}</span> : null}
    </button>
  );
}

function Sep() {
  return <span className="tab-sep" aria-hidden="true" />;
}

export const BODY_EDITOR_TYPES: Array<{ value: BodyType; label: string; header: string | null; hint: string }> = [
  { value: "json", label: "JSON", header: "application/json", hint: "Structured JSON with Format & validation." },
  { value: "text", label: "Text", header: "text/plain", hint: "Plain text payload verbatim." },
  { value: "xml", label: "XML", header: "application/xml", hint: "XML documents / SOAP payloads." },
  { value: "html", label: "HTML", header: "text/html", hint: "Raw HTML markup body." },
  { value: "form", label: "Form", header: "application/x-www-form-urlencoded", hint: "key=value pairs, one per line." },
  { value: "graphql", label: "GraphQL", header: "application/json", hint: "GraphQL query (wrapped into {query}) or {query, variables} JSON." },
  { value: "binary", label: "Binary", header: "application/octet-stream", hint: "Upload a file — sent as raw bytes." },
  { value: "none", label: "None", header: null, hint: "No request body." },
];

function ContentTypePanel({ body, onChange, onGoToBody }: Readonly<{ body: BodyState; onChange: (body: BodyState) => void; onGoToBody: () => void }>) {
  return (
    <div className="space-y-4">
      <div>
        <p className="mb-2 text-[0.72rem] font-bold uppercase tracking-wider text-[color:var(--faint)]">Request body editor</p>
        <div className="grid gap-2 sm:grid-cols-2">
          {BODY_EDITOR_TYPES.map((type) => (
            <button key={type.value} className="content-type-option" type="button" aria-pressed={body.type === type.value} onClick={() => onChange({ ...body, type: type.value })}>
              <span>{type.label}</span>
              {type.header ? <code>{type.header}</code> : null}
              <span className="mt-0.5 text-[0.68rem] font-normal text-[color:var(--muted)]">{type.hint}</span>
            </button>
          ))}
        </div>
      </div>
      <p className="text-[0.74rem] text-[color:var(--muted)]">
        Also switchable directly inside the{" "}
        <button className="nav-link font-semibold" type="button" onClick={onGoToBody}>Body</button> tab.
      </p>
    </div>
  );
}

function AuthEditor({
  auth,
  showToken,
  showBasicPassword,
  showAPIKey,
  setShowToken,
  setShowBasicPassword,
  setShowAPIKey,
  onChange,
}: Readonly<{
  auth: AuthState;
  showToken: boolean;
  showBasicPassword: boolean;
  showAPIKey: boolean;
  setShowToken: (value: boolean) => void;
  setShowBasicPassword: (value: boolean) => void;
  setShowAPIKey: (value: boolean) => void;
  onChange: (auth: AuthState) => void;
}>) {
  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <label className="text-[0.72rem] font-bold uppercase tracking-wider text-[color:var(--faint)]" htmlFor="auth-type">Authorization type</label>
        <select id="auth-type" className="select-field w-full" value={auth.type} onChange={(event) => onChange({ ...auth, type: event.target.value as AuthState["type"] })}>
          <option value="none">No authorization</option>
          <option value="bearer">Bearer token</option>
          <option value="basic">Basic auth</option>
          <option value="apikey">API key</option>
        </select>
      </div>

      {auth.type === "bearer" ? (
        <SecretField
          label="Token"
          value={auth.bearerToken}
          placeholder="Bearer token…"
          show={showToken}
          onToggle={() => setShowToken(!showToken)}
          onChange={(bearerToken) => onChange({ ...auth, bearerToken })}
        />
      ) : null}

      {auth.type === "basic" ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label className="text-[0.72rem] font-bold uppercase tracking-wider text-[color:var(--faint)]" htmlFor="basic-user">Username</label>
            <input id="basic-user" className="input-field font-mono text-[0.82rem]" value={auth.basicUsername} onChange={(event) => onChange({ ...auth, basicUsername: event.target.value })} spellCheck={false} />
          </div>
          <SecretField
            label="Password"
            value={auth.basicPassword}
            placeholder="••••••••"
            show={showBasicPassword}
            onToggle={() => setShowBasicPassword(!showBasicPassword)}
            onChange={(basicPassword) => onChange({ ...auth, basicPassword })}
          />
        </div>
      ) : null}

      {auth.type === "apikey" ? (
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label className="text-[0.72rem] font-bold uppercase tracking-wider text-[color:var(--faint)]" htmlFor="apikey-name">Key name</label>
              <input id="apikey-name" className="input-field font-mono text-[0.82rem]" value={auth.apiKeyName} placeholder="X-API-Key" onChange={(event) => onChange({ ...auth, apiKeyName: event.target.value })} spellCheck={false} />
            </div>
            <div className="space-y-1.5">
              <label className="text-[0.72rem] font-bold uppercase tracking-wider text-[color:var(--faint)]" htmlFor="apikey-in">Send as</label>
              <select id="apikey-in" className="select-field w-full" value={auth.apiKeyIn} onChange={(event) => onChange({ ...auth, apiKeyIn: event.target.value as AuthState["apiKeyIn"] })}>
                <option value="header">Header</option>
                <option value="query">Query parameter</option>
              </select>
            </div>
          </div>
          <SecretField
            label="API key value"
            value={auth.apiKeyValue}
            placeholder="secret…"
            show={showAPIKey}
            onToggle={() => setShowAPIKey(!showAPIKey)}
            onChange={(apiKeyValue) => onChange({ ...auth, apiKeyValue })}
          />
        </div>
      ) : null}

      {auth.type === "none" ? (
        <p className="rounded-md border border-dashed border-[color:var(--border)] p-4 text-center text-[0.8rem] text-[color:var(--faint)]">
          This request is sent without authentication.
        </p>
      ) : null}
    </div>
  );
}

function SecretField({
  label,
  value,
  placeholder,
  show,
  onToggle,
  onChange,
}: Readonly<{ label: string; value: string; placeholder: string; show: boolean; onToggle: () => void; onChange: (value: string) => void }>) {
  return (
    <div className="space-y-1.5">
      <label className="text-[0.72rem] font-bold uppercase tracking-wider text-[color:var(--faint)]">{label}</label>
      <div className="relative">
        <input
          className="input-field pr-10 font-mono text-[0.82rem]"
          type={show ? "text" : "password"}
          value={value}
          placeholder={placeholder}
          onChange={(event) => onChange(event.target.value)}
          spellCheck={false}
        />
        <button className="icon-btn absolute right-1 top-1/2 -translate-y-1/2" type="button" title={show ? "Hide" : "Show"} onClick={onToggle}>
          {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
        </button>
      </div>
    </div>
  );
}

function BodyEditor({ body, onChange }: Readonly<{ body: BodyState; onChange: (body: BodyState) => void }>) {
  const [copied, setCopied] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  function copy() {
    navigator.clipboard.writeText(body.type === "binary" ? body.binary?.dataBase64 ?? "" : body.text).then(
      () => {
        setCopied(true);
        toast.success("Body copied to clipboard");
        window.setTimeout(() => setCopied(false), 1400);
      },
      () => toast.error("Failed to copy"),
    );
  }

  const isStructuredText = body.type === "json" || body.type === "xml" || body.type === "html" || body.type === "graphql";

  function handleFile(file: File | undefined) {
    if (!file) return;
    if (file.size > 4 * 1024 * 1024) {
      toast.error("Binary body limit is 4 MB");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result ?? "");
      const base64 = res.includes(",") ? res.slice(res.indexOf(",") + 1) : res;
      onChange({ type: "binary", text: "", binary: { dataBase64: base64, fileName: file.name, size: file.size } });
    };
    reader.readAsDataURL(file);
  }

  const formRows: KVRow[] = body.text
    .split("\n")
    .filter((l) => l.length > 0)
    .map((line) => {
      const eq = line.indexOf("=");
      return { id: String(eq) + line, enabled: true, key: eq >= 0 ? line.slice(0, eq) : line, value: eq >= 0 ? line.slice(eq + 1) : "" };
    });

  return (
    <div className="flex h-full min-h-0 flex-col gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1 rounded-lg bg-[color:var(--card-soft)] p-0.5">
          {BODY_EDITOR_TYPES.map((t) => {
            const active = body.type === t.value || (body.type === "none" && t.value === "none");
            return (
              <button
                key={t.value}
                type="button"
                onClick={() => onChange({ ...body, type: t.value })}
                className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                  active ? "bg-[color:var(--card)] text-[color:var(--text)] shadow-sm ring-1 ring-[color:var(--border)]" : "text-[color:var(--muted)] hover:text-[color:var(--text)]"
                }`}
                title={t.hint}
              >
                {t.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5">
          {body.type !== "none" && body.type !== "binary" ? (
            <span className="hidden rounded bg-[color:var(--card-soft)] px-2 py-0.5 font-mono text-[10px] text-[color:var(--faint)] md:inline">
              {BODY_MIME[body.type]}
            </span>
          ) : null}
          {body.type === "json" ? (
            <button className="btn btn-ghost text-xs" type="button" title="Format JSON" disabled={!body.text.trim()} onClick={() => onChange({ ...body, text: prettyJSON(body.text) })}>
              <Wand2 className="h-3.5 w-3.5" /> Format
            </button>
          ) : null}
          {body.type !== "none" && body.type !== "binary" ? (
            <>
              <button className="icon-btn" type="button" title="Copy body" disabled={!body.text} onClick={copy}>
                {copied ? <Check className="h-4 w-4 text-emerald-600" /> : <Copy className="h-4 w-4" />}
              </button>
              <button className="btn btn-ghost text-xs" type="button" disabled={!body.text} onClick={() => onChange({ ...body, text: "" })}>
                <Eraser className="h-3.5 w-3.5" /> Clear
              </button>
            </>
          ) : null}
        </div>
      </div>

      {body.type === "none" ? (
        <div className="kv-empty min-h-36">
          <Braces className="h-5 w-5" />
          <span>No body for this request — pick JSON, Text, XML, Form or Binary above.</span>
        </div>
      ) : null}

      {isStructuredText ? (
        <div className="min-h-0 flex-1">
          <LineEditor
            value={body.text}
            onChange={(text) => onChange({ ...body, text })}
            placeholder={
              body.type === "xml"
                ? "<root>\n  <item>value</item>\n</root>"
                : body.type === "html"
                  ? "<section><h1>Hello</h1></section>"
                  : body.type === "graphql"
                    ? "{\n  query { viewer { id name } }\n}"
                    : '{ "key": "value" }'
            }
          />
        </div>
      ) : null}

      {body.type === "text" ? (
        <textarea
          className="min-h-0 flex-1 resize-none rounded-md border border-[color:var(--border)] bg-[color:var(--card)] p-3 font-mono text-xs leading-relaxed text-[color:var(--text)] outline-none focus:border-amber-500"
          value={body.text}
          onChange={(e) => onChange({ ...body, text: e.target.value })}
          placeholder="Type plain text body…"
          spellCheck={false}
        />
      ) : null}

      {body.type === "form" ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <KeyValueTable
            rows={formRows}
            onChange={(rows) => onChange({ ...body, text: rows.filter((r) => r.enabled && r.key.trim()).map((r) => `${r.key}=${r.value}`).join("\n") })}
            accent="query"
            keyPlaceholder="field"
            valuePlaceholder="value"
          />
        </div>
      ) : null}

      {body.type === "binary" ? (
        <div
          className="flex flex-1 flex-col items-center justify-center gap-3 rounded-lg border-2 border-dashed border-[color:var(--border)] bg-[color:var(--card-soft)] p-6 text-center transition hover:border-amber-500/60"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            handleFile(e.dataTransfer.files?.[0]);
          }}
        >
          <input
            ref={fileRef}
            type="file"
            className="hidden"
            onChange={(e) => handleFile(e.target.files?.[0])}
          />
          {body.binary ? (
            <>
              <FileIcon className="h-8 w-8 text-amber-500" />
              <div>
                <p className="font-mono text-xs font-bold">{body.binary.fileName}</p>
                <p className="text-[11px] text-[color:var(--muted)]">{(body.binary.size / 1024).toFixed(1)} KB · sent as application/octet-stream</p>
              </div>
              <div className="flex gap-2">
                <button type="button" className="btn btn-secondary text-xs" onClick={() => fileRef.current?.click()}><Upload className="h-3.5 w-3.5" /> Replace</button>
                <button type="button" className="btn btn-ghost text-xs text-red-500" onClick={() => onChange({ type: "binary", text: "" })}><Trash2 className="h-3.5 w-3.5" /> Remove</button>
              </div>
            </>
          ) : (
            <>
              <Upload className="h-8 w-8 text-[color:var(--faint)]" />
              <div>
                <p className="text-sm font-bold">Drop a file here or choose one</p>
                <p className="mt-0.5 text-xs text-[color:var(--muted)]">Sent as raw bytes (images, PDFs, payloads — max 4 MB)</p>
              </div>
              <button type="button" className="btn btn-secondary text-xs" onClick={() => fileRef.current?.click()}>
                Choose file
              </button>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
