"use client";

import { useState } from "react";
import { Activity, Check, Gauge, Timer, X, Zap } from "lucide-react";
import type { HTTPMethod, ProxyResponse } from "@/lib/types";
import { formatBytes, methodTone, shortURL } from "./helpers";

interface Props {
  open: boolean;
  onClose: () => void;
  response: ProxyResponse | null;
  method: HTTPMethod;
  url: string;
  enabled: boolean;
  onToggleEnabled: (next: boolean) => void;
  onRunWithTiming: () => void;
  running: boolean;
}

const PHASES: Array<{ key: keyof NonNullable<ProxyResponse["timing"]>; label: string; color: string; desc: string }> = [
  { key: "dns_ms", label: "DNS Lookup", color: "#22c55e", desc: "Resolving the hostname to an IP address" },
  { key: "connect_ms", label: "TCP Handshake", color: "#f59e0b", desc: "Opening the TCP socket to the server" },
  { key: "tls_ms", label: "TLS Negotiation", color: "#a855f7", desc: "TLS/SSL certificate exchange and handshake" },
  { key: "ttfb_ms", label: "TTFB (Time to First Byte)", color: "#0ea5e9", desc: "Time until the server sends the first response byte" },
  { key: "download_ms", label: "Content Download", color: "#ef4444", desc: "Receiving the full response body" },
];

export function PerformanceModal({ open, onClose, response, method, url, enabled, onToggleEnabled, onRunWithTiming, running }: Readonly<Props>) {
  if (!open) return null;
  const timing = response?.timing;
  const maxMs = timing ? Math.max(1, ...PHASES.map((p) => timing[p.key])) : 1;
  const total = timing?.total_ms ?? response?.duration_ms ?? 0;

  return (
    <div className="fixed inset-0 z-[1000] flex items-center justify-center p-4">
      <div className="fixed inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Request performance breakdown"
        className="relative z-[1001] max-h-[88vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-[color:var(--border)] bg-[color:var(--card)] text-[color:var(--text)] shadow-2xl"
      >
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-[color:var(--border)] bg-[color:var(--card)] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <Gauge className="h-5 w-5 text-amber-500" />
            <div>
              <h2 className="text-sm font-bold">Performance &amp; Latency Breakdown</h2>
              <p className="text-xs text-[color:var(--muted)]">Chrome DevTools-style network timing phases</p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="rounded-md p-1.5 hover:bg-[color:var(--card-soft)]" aria-label="Close performance dialog">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[color:var(--border)] bg-[color:var(--card-soft)] px-4 py-3">
            <label className="flex cursor-pointer items-start gap-2.5">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => onToggleEnabled(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-amber-500"
              />
              <span>
                <span className="block text-xs font-bold">Collect performance metrics on Send</span>
                <span className="block text-[11px] text-[color:var(--muted)]">Off by default. When enabled, uses a fresh connection to measure real DNS, TCP and TLS phases.</span>
              </span>
            </label>
            <button
              type="button"
              disabled={running || !url}
              onClick={onRunWithTiming}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-2 text-xs font-bold text-gray-950 hover:bg-amber-400 disabled:opacity-50"
            >
              <Zap className="h-3.5 w-3.5" /> {running ? "Measuring…" : "Run & measure"}
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[color:var(--border)] px-3 py-2 font-mono text-xs">
            <span className="min-w-0 truncate">
              <span className={`mr-2 rounded px-1.5 py-0.5 text-[10px] font-bold ${methodTone[method]}`}>{method}</span>
              {shortURL(url)}
            </span>
            {response ? <span className="font-bold text-emerald-600">HTTP {response.status}</span> : <span className="text-[color:var(--faint)]">Not run yet</span>}
          </div>

          {timing ? (
            <>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <MetricCard label="Total Duration" value={`${total} ms`} accent="text-amber-500" />
                <MetricCard label="TTFB" value={`${timing.ttfb_ms} ms`} accent="text-sky-500" />
                <MetricCard label="TLS Handshake" value={`${timing.tls_ms} ms`} accent="text-purple-500" />
                <MetricCard label="Response Size" value={formatBytes(new TextEncoder().encode(response?.body ?? "").length)} accent="text-emerald-600" />
              </div>

              <div className="space-y-3 rounded-xl border border-[color:var(--border)] p-4">
                <p className="text-[11px] font-bold uppercase tracking-wider text-[color:var(--faint)]">Network phase waterfall</p>
                {PHASES.map((phase) => {
                  const val = timing[phase.key];
                  return (
                    <div key={phase.key} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="flex items-center gap-2 font-medium">
                          <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: phase.color }} />
                          {phase.label}
                        </span>
                        <span className="font-mono font-semibold">{val} ms <span className="text-[10px] text-[color:var(--faint)]">({total ? Math.round((val / total) * 100) : 0}%)</span></span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-[color:var(--card-soft)]">
                        <div className="h-full rounded-full transition-all" style={{ width: `${Math.max(val > 0 ? 2 : 0, (val / maxMs) * 100)}%`, backgroundColor: phase.color }} />
                      </div>
                    </div>
                  );
                })}
              </div>

              <p className="flex items-center gap-1.5 text-[11px] text-[color:var(--muted)]">
                <Timer className="h-3.5 w-3.5" /> Phases are measured at the PulseBoard server executing the request; browser-to-proxy overhead is excluded from phase bars.
              </p>
            </>
          ) : (
            <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-[color:var(--border)] py-10 text-center">
              <Activity className="h-8 w-8 text-[color:var(--faint)]" />
              <p className="text-sm font-semibold">No performance trace collected yet</p>
              <p className="max-w-sm text-xs text-[color:var(--muted)]">
                Click <strong>Run &amp; measure</strong> to send this request with detailed timing collection enabled and view DNS, TCP, TLS, TTFB and download timings.
              </p>
            </div>
          )}

          <PerfTips />
        </div>
      </div>
    </div>
  );
}

function MetricCard({ label, value, accent }: { label: string; value: string; accent: string }) {
  return (
    <div className="rounded-xl border border-[color:var(--border)] bg-[color:var(--card-soft)] p-3">
      <p className="text-[10px] font-bold uppercase tracking-wider text-[color:var(--faint)]">{label}</p>
      <p className={`mt-1 font-mono text-xl font-bold ${accent}`}>{value}</p>
    </div>
  );
}

function PerfTips() {
  const [ok] = useState(true);
  if (!ok) return null;
  return (
    <div className="flex flex-wrap gap-3 text-[11px] text-[color:var(--muted)]">
      <span className="inline-flex items-center gap-1"><Check className="h-3 w-3 text-emerald-600" /> High TTFB → backend query/compute latency</span>
      <span className="inline-flex items-center gap-1"><Check className="h-3 w-3 text-emerald-600" /> High TLS/TCP → network distance / keep-alive</span>
    </div>
  );
}
