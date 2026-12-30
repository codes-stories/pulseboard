"use client";

import { useRef, useState } from "react";
import { Play, SquareTerminal, Trash2, Upload, X } from "lucide-react";
import { buildProxyRequest } from "./helpers";
import { parseCurl, parseShellArgs } from "./curl-utils";
import { sendDirectBrowser } from "./local-first";
import type { RequestState } from "./workspace-types";
import type { ProxyResponse } from "@/lib/types";

interface TerminalLine {
  id: string;
  kind: "cmd" | "out" | "err";
  text: string;
}

export function TerminalPanel({
  apiBaseUrl,
  currentRequest,
  onLoadCurl,
  onClose,
}: Readonly<{
  apiBaseUrl: string;
  currentRequest: RequestState;
  onLoadCurl: (req: RequestState) => void;
  onClose: () => void;
}>) {
  const [command, setCommand] = useState("curl -i http://localhost:8080/health");
  const [lines, setLines] = useState<TerminalLine[]>([
    { id: "welcome", kind: "out", text: "PulseBoard Web Terminal — runs real curl on the server, or executes locally from browser if server is offline." },
    { id: "tip", kind: "out", text: "Commands: curl <args...>  |  clear" },
  ]);
  const [busy, setBusy] = useState(false);
  const lastCurlRef = useRef("");
  const inputRef = useRef<HTMLInputElement>(null);
  const outputRef = useRef<HTMLDivElement>(null);
  const followRef = useRef(false);

  // Only auto-scroll when running a command AND user is near bottom with no active text selection.
  function maybeScrollBottom() {
    const el = outputRef.current;
    if (!el) return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed) return;
    if (followRef.current) {
      el.scrollTop = el.scrollHeight;
      followRef.current = false;
    }
  }

  function push(kind: TerminalLine["kind"], text: string) {
    setLines((prev) => [...prev.slice(-200), { id: Math.random().toString(36).slice(2, 10), kind, text }]);
  }

  async function run() {
    const cmd = command.trim();
    if (!cmd || busy) return;
    const el = outputRef.current;
    if (el) {
      followRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      if (!followRef.current) followRef.current = true; // follow the command you just sent
    }
    push("cmd", `$ ${cmd}`);
    setCommand("");
    if (cmd === "clear") {
      setLines([]);
      return;
    }
    if (!/^curl(\s|$)/.test(cmd)) {
      push("err", "Only curl commands are supported here. Example: curl -X POST https://api.example.com/data -H 'Content-Type: application/json' -d '{\"a\":1}'");
      return;
    }
    setBusy(true);
    try {
      // Try backend terminal execution first (real curl binary, supports all flags).
      const res = await fetch(`${apiBaseUrl}/api/v1/tools/terminal`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ args: parseShellArgs(cmd) }),
        signal: AbortSignal.timeout(30000),
      });
      if (res.ok) {
        const data = (await res.json()) as { ok: boolean; output: string; error?: string };
        push(data.ok ? "out" : "err", data.output || "(empty response)");
        lastCurlRef.current = cmd;
      } else {
        throw new Error(`server status ${res.status}`);
      }
    } catch {
      // Offline fallback: convert curl into a RequestState and execute via proxy/direct fetch.
      const parsed = parseCurl(cmd);
      if (!parsed) {
        push("err", "Server terminal unreachable and could not parse curl command for local execution.");
        setBusy(false);
        return;
      }
      try {
        const result: ProxyResponse = await sendDirectBrowser(parsed);
        const headerBlock = Object.entries(result.headers)
          .map(([k, v]) => `${k}: ${v}`)
          .join("\n");
        push("out", `HTTP/1.1 ${result.status} (executed locally in browser)\n${headerBlock}\n\n${result.body}`);
        lastCurlRef.current = cmd;
      } catch {
        push("err", "Request failed (target unreachable from browser — may be blocked by CORS). Start PulseBoard API on :8080 for full curl.");
      }
    } finally {
      setBusy(false);
      window.setTimeout(maybeScrollBottom, 20);
    }
  }

  return (
    <div className="flex h-56 shrink-0 flex-col border-t border-[color:var(--border)] bg-[#0d1117] text-gray-100">
      <div className="flex shrink-0 items-center justify-between border-b border-white/10 bg-[#161b22] px-3 py-1.5">
        <div className="flex items-center gap-2 text-xs font-semibold text-gray-200">
          <SquareTerminal className="h-4 w-4 text-amber-400" />
          Terminal
          <span className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[10px] font-normal text-gray-300">curl</span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            className="inline-flex items-center gap-1 rounded border border-white/15 px-2 py-0.5 text-[11px] text-gray-300 hover:bg-white/10"
            title="Load the last curl command into the request builder"
            onClick={() => {
              const parsed = parseCurl(lastCurlRef.current || command || currentRequest.url);
              if (parsed) onLoadCurl(parsed);
            }}
          >
            <Upload className="h-3 w-3" /> Load into builder
          </button>
          <button type="button" className="rounded p-1 text-gray-400 hover:bg-white/10 hover:text-white" onClick={() => setLines([])} title="Clear terminal">
            <Trash2 className="h-3.5 w-3.5" />
          </button>
          <button type="button" className="rounded p-1 text-gray-400 hover:bg-white/10 hover:text-white" onClick={onClose} title="Close terminal">
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div
        ref={outputRef}
        className="thin-scroll flex min-h-0 flex-1 flex-col overflow-y-auto p-3 font-mono text-xs leading-relaxed"
        onClick={() => inputRef.current?.focus()}
        onWheel={(e) => {
          // Scrolling up disengages follow mode so reading/copying history is never disturbed.
          if (e.deltaY < 0) followRef.current = false;
        }}
      >
        {lines.map((l) => (
          <pre key={l.id} className={`whitespace-pre-wrap break-all ${l.kind === "cmd" ? "mt-1 font-bold text-amber-300" : l.kind === "err" ? "text-red-400" : "text-emerald-100/90"}`}>
            {l.text}
          </pre>
        ))}
        <div className="mt-1 flex items-center gap-2">
          <span className="font-bold text-amber-400">$</span>
          <input
            ref={inputRef}
            className="flex-1 bg-transparent font-mono text-xs text-white outline-none placeholder:text-gray-500"
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void run();
            }}
            placeholder="curl -i https://example.com/api"
            spellCheck={false}
            autoComplete="off"
          />
          <button
            type="button"
            onClick={() => void run()}
            disabled={busy}
            className="inline-flex items-center gap-1 rounded bg-amber-400 px-2 py-0.5 text-[11px] font-bold text-gray-900 hover:bg-amber-300 disabled:opacity-50"
          >
            <Play className="h-3 w-3" /> {busy ? "Running…" : "Run"}
          </button>
        </div>
      </div>
      <div className="flex gap-3 border-t border-white/10 bg-[#161b22] px-3 py-1 font-mono text-[10px] text-gray-400">
        <span className="cursor-pointer hover:text-amber-300" onClick={() => setCommand("curl -i http://localhost:8080/health")}>Try localhost health</span>
        <span className="cursor-pointer hover:text-amber-300" onClick={() => setCommand("curl https://jsonplaceholder.typicode.com/posts/1")}>GET jsonplaceholder</span>
        <span className="ml-auto hidden sm:inline">current: {buildProxyRequest(currentRequest).method} {currentRequest.url.slice(0, 48)}</span>
      </div>
    </div>
  );
}
