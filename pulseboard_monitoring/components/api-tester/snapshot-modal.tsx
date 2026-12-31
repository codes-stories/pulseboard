"use client";

import { useState } from "react";
import { Check, ChevronDown, ChevronRight, Clock, Copy, Download, Fingerprint, Globe, ShieldCheck, Terminal, User, X } from "lucide-react";
import { toast } from "sonner";
import type { APISnapshot } from "@/lib/types";
import { methodTone } from "./helpers";

export function SnapshotModal({
  snapshots,
  loading,
  initialSelectedID,
  onClose,
}: Readonly<{
  snapshots: APISnapshot[];
  loading: boolean;
  initialSelectedID?: string | null;
  onClose: () => void;
}>) {
  const [selectedID, setSelectedID] = useState<string | null>(initialSelectedID ?? snapshots[0]?.id ?? null);
  const active = snapshots.find((s) => s.id === selectedID) ?? snapshots[0] ?? null;

  function exportJSON(s: APISnapshot) {
    const blob = new Blob([JSON.stringify(s, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `snapshot-${s.digest.slice(7, 19)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success("Snapshot proof exported as JSON");
  }

  return (
    <div className="fixed inset-0 z-[1000] flex items-center justify-center p-3 sm:p-6">
      <div className="fixed inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div role="dialog" aria-modal="true" className="relative z-[1001] flex h-[88vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-[color:var(--border)] bg-[color:var(--card)] text-[color:var(--text)] shadow-2xl">
        {/* Header — GitHub Actions log style */}
        <div className="flex shrink-0 items-center justify-between border-b border-[color:var(--border)] bg-[color:var(--card-soft)] px-4 py-3">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="h-5 w-5 text-emerald-600" />
            <div>
              <h2 className="text-sm font-bold">Execution Snapshots — Integration Proof Log</h2>
              <p className="text-[11px] text-[color:var(--muted)]">Immutable evidence like CI run logs: actor, timestamp, request evidence, target VM, and SHA-256 integrity digest</p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="rounded-md p-1.5 hover:bg-[color:var(--card)]" title="Close">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          {/* Left: run list */}
          <div className="thin-scroll max-h-52 w-full shrink-0 overflow-y-auto border-b border-[color:var(--border)] md:max-h-none md:w-72 md:border-b-0 md:border-r">
            {loading ? (
              <div className="space-y-2 p-3">{Array.from({ length: 4 }, (_, i) => <div key={i} className="skeleton h-14 rounded-md" />)}</div>
            ) : snapshots.length === 0 ? (
              <div className="p-6 text-center text-xs text-[color:var(--muted)]">
                No snapshots captured yet. Enable <strong>Auto-snapshot</strong> or press the camera/Snapshot button after running a request.
              </div>
            ) : (
              snapshots.map((s) => {
                const isActive = active?.id === s.id;
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => setSelectedID(s.id)}
                    className={`flex w-full flex-col gap-1 border-b border-[color:var(--border)] px-3 py-2.5 text-left transition ${
                      isActive ? "bg-amber-500/10" : "hover:bg-[color:var(--card-soft)]"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className={`font-mono text-[11px] font-bold ${s.response_status && s.response_status < 400 ? "text-emerald-600" : "text-red-500"}`}>
                        {s.response_status ?? "ERR"}
                      </span>
                      <span className="font-mono text-[10px] text-[color:var(--faint)]">{new Date(s.created_at).toLocaleTimeString()}</span>
                    </div>
                    <p className="truncate font-mono text-[11px] font-semibold">{s.method} {s.url.replace(/^https?:\/\//, "")}</p>
                    <p className="truncate text-[10px] text-[color:var(--muted)]">{s.user_label} · {s.response_time_ms ?? "—"} ms</p>
                  </button>
                );
              })
            )}
          </div>

          {/* Right: CI log detail */}
          <div className="thin-scroll min-h-0 flex-1 overflow-y-auto p-4">
            {active ? <SnapshotDetail snap={active} onExport={() => exportJSON(active)} /> : (
              <p className="py-16 text-center text-sm text-[color:var(--muted)]">Select a snapshot to view its full evidence log.</p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function SnapshotDetail({ snap, onExport }: Readonly<{ snap: APISnapshot; onExport: () => void }>) {
  const [copiedDigest, setCopiedDigest] = useState(false);

  return (
    <div className="space-y-4">
      {/* Top summary banner like GitHub check summary */}
      <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/8 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className={`rounded px-2 py-0.5 font-mono text-xs font-bold ${methodTone[snap.method]}`}>{snap.method}</span>
              <span className={`font-mono text-sm font-bold ${snap.response_status && snap.response_status < 400 ? "text-emerald-600" : "text-red-500"}`}>Status {snap.response_status ?? "ERR"}</span>
              {snap.response_time_ms !== undefined ? <span className="text-xs text-[color:var(--muted)]">in {snap.response_time_ms} ms</span> : null}
            </div>
            <p className="mt-1.5 break-all font-mono text-xs font-semibold">{snap.url}</p>
          </div>
          <div className="flex gap-1.5">
            <button type="button" onClick={onExport} className="inline-flex items-center gap-1 rounded-md border border-[color:var(--border)] bg-[color:var(--card)] px-2.5 py-1.5 text-xs font-semibold hover:bg-[color:var(--card-soft)]">
              <Download className="h-3.5 w-3.5" /> Export JSON
            </button>
          </div>
        </div>

        <div className="mt-3 grid grid-cols-1 gap-2 text-[11px] sm:grid-cols-2">
          <div className="flex items-center gap-1.5"><User className="h-3.5 w-3.5 text-[color:var(--faint)]" /> <span className="font-semibold">Called by:</span> {snap.user_label}</div>
          <div className="flex items-center gap-1.5"><Clock className="h-3.5 w-3.5 text-[color:var(--faint)]" /> <span className="font-semibold">Timestamp (UTC/local):</span> {new Date(snap.created_at).toLocaleString()} ({new Date(snap.created_at).toISOString()})</div>
          <div className="flex items-center gap-1.5"><Globe className="h-3.5 w-3.5 text-[color:var(--faint)]" /> <span className="font-semibold">Origin VM IP:</span> {snap.origin_ip || "—"} <span className="text-[color:var(--faint)]">(client: {snap.client_ip || "—"})</span></div>
          <div className="flex items-center gap-1.5"><Terminal className="h-3.5 w-3.5 text-[color:var(--faint)]" /> <span className="font-semibold">Env:</span> {snap.environment || "default"} · response body stored: {snap.response_saved ? "yes" : "no (proof only)"}</div>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-[color:var(--border)] bg-[color:var(--card)] px-2.5 py-1.5 font-mono text-[10px]">
          <span className="inline-flex items-center gap-1.5 break-all text-[color:var(--muted)]"><Fingerprint className="h-3 w-3 text-emerald-600" /> {snap.digest}</span>
          <button
            type="button"
            className="inline-flex items-center gap-1 text-amber-600 hover:underline"
            onClick={() => {
              navigator.clipboard.writeText(snap.digest);
              setCopiedDigest(true);
              window.setTimeout(() => setCopiedDigest(false), 1200);
            }}
          >
            {copiedDigest ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />} Copy digest
          </button>
        </div>
      </div>

      <LogSection title="Query / Path Parameters" content={Object.keys(snap.query_params ?? {}).length ? JSON.stringify(snap.query_params, null, 2) : "(none)"} />
      <LogSection title="Request Headers (as sent)" content={JSON.stringify(snap.headers ?? {}, null, 2)} />
      <LogSection title="Request Payload / Body" content={snap.request_body || "(no body sent)"} />
      {snap.response_saved ? (
        <LogSection title="Response Preview (evidence)" content={snap.response_body_preview || "(empty body)"} />
      ) : null}
    </div>
  );
}

function LogSection({ title, content }: { title: string; content: string }) {
  const [open, setOpen] = useState(true);
  return (
    <div className="overflow-hidden rounded-lg border border-[color:var(--border)]">
      <button type="button" onClick={() => setOpen((o) => !o)} className="flex w-full items-center justify-between bg-[color:var(--card-soft)] px-3 py-2 text-left text-xs font-bold hover:bg-[color:var(--bg-elevated)]">
        <span className="flex items-center gap-1.5">
          {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          {title}
        </span>
        <span className="font-mono text-[10px] font-normal text-[color:var(--faint)]">{content.length} chars</span>
      </button>
      {open ? (
        <pre className="max-h-72 overflow-auto bg-[#0f1117] p-3 font-mono text-xs leading-relaxed text-emerald-100/90">{content}</pre>
      ) : null}
    </div>
  );
}
