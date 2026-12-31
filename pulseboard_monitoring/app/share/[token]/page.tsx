import Link from "next/link";
import { AppFrame, SiteHeader } from "@/components/site-shell";

export const dynamic = "force-dynamic";

const API_BASE = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8080").replace(/\/+$/, "");

interface PublicSharePayload {
  token: string;
  include_credentials: boolean;
  expires_at?: string;
  view_count: number;
  snapshot: {
    method: string;
    url: string;
    headers: Record<string, string>;
    body?: unknown;
    response?: { status: number; headers: Record<string, string>; body: string; duration_ms: number };
  };
  created_at: string;
}

async function fetchShare(token: string): Promise<PublicSharePayload | null> {
  try {
    const res = await fetch(`${API_BASE}/api/v1/shares/${encodeURIComponent(token)}`, { cache: "no-store" });
    if (!res.ok) return null;
    return (await res.json()) as PublicSharePayload;
  } catch {
    return null;
  }
}

export default async function SharedRequestPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const share = await fetchShare(token);

  return (
    <AppFrame>
      <SiteHeader />
      <main className="mx-auto w-full max-w-4xl px-4 py-10">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="font-mono text-xs font-bold uppercase tracking-widest text-amber-600">Shared API Evidence</p>
            <h1 className="mt-1 text-2xl font-bold text-[color:var(--text)]">Request &amp; Response Snapshot</h1>
          </div>
          <Link href="/tools/api" className="btn btn-primary text-sm">Open API Studio</Link>
        </div>

        {!share ? (
          <div className="rounded-xl border border-[color:var(--border)] bg-[color:var(--card)] p-8 text-center">
            <p className="text-lg font-bold">This share link is unavailable</p>
            <p className="mt-2 text-sm text-[color:var(--muted)]">It may have been revoked by its owner, expired, or reached its view limit.</p>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-3 text-xs text-[color:var(--muted)]">
              <span className="rounded-full border border-[color:var(--border)] px-2.5 py-0.5">Shared {new Date(share.created_at).toLocaleString()}</span>
              {share.expires_at ? <span className="rounded-full border border-[color:var(--border)] px-2.5 py-0.5">Expires {new Date(share.expires_at).toLocaleString()}</span> : null}
              <span className="rounded-full border border-[color:var(--border)] px-2.5 py-0.5">
                Credentials: {share.include_credentials ? "Included" : "Redacted"}
              </span>
            </div>

            <section className="rounded-xl border border-[color:var(--border)] bg-[color:var(--card)] p-5">
              <h2 className="mb-3 text-xs font-bold uppercase tracking-wider text-[color:var(--faint)]">Request</h2>
              <div className="rounded-lg bg-[color:var(--card-soft)] px-3 py-2.5 font-mono text-sm">
                <span className="mr-2 font-bold text-amber-600">{share.snapshot.method}</span>
                <span className="break-all">{share.snapshot.url}</span>
              </div>
              <pre className="mt-3 overflow-x-auto rounded-lg bg-[#0f1117] p-3 font-mono text-xs text-emerald-200">{JSON.stringify(share.snapshot.headers, null, 2)}</pre>
              {share.snapshot.body !== undefined ? (
                <pre className="mt-3 overflow-x-auto rounded-lg bg-[#0f1117] p-3 font-mono text-xs text-sky-200">
                  {typeof share.snapshot.body === "string" ? share.snapshot.body : JSON.stringify(share.snapshot.body, null, 2)}
                </pre>
              ) : null}
            </section>

            {share.snapshot.response ? (
              <section className="rounded-xl border border-[color:var(--border)] bg-[color:var(--card)] p-5">
                <div className="mb-3 flex items-center justify-between">
                  <h2 className="text-xs font-bold uppercase tracking-wider text-[color:var(--faint)]">Captured response</h2>
                  <span className="font-mono text-xs font-bold text-emerald-600">
                    {share.snapshot.response.status} · {share.snapshot.response.duration_ms} ms
                  </span>
                </div>
                <pre className="max-h-96 overflow-auto rounded-lg bg-[#0f1117] p-4 font-mono text-xs text-gray-100 whitespace-pre-wrap break-all">
                  {share.snapshot.response.body}
                </pre>
              </section>
            ) : null}
          </div>
        )}
      </main>
    </AppFrame>
  );
}
