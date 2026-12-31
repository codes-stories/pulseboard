"use client";

import { useEffect, useState } from "react";
import { Building2, Database, Globe, Lock, Radio, Send, Share2, Users, X, Zap } from "lucide-react";
import { toast } from "sonner";
import type { APIKafkaEvent, APIOrganization, APICollection } from "@/lib/types";
import * as api from "@/lib/api";
import { buildProxyRequest, headersObject } from "./helpers";
import type { RequestState } from "./workspace-types";

type Tab = "orgs" | "sharing" | "live" | "kafka";

export function CollabCenterModal({
  open,
  initialTab = "sharing",
  onClose,
  authenticated,
  collection,
  request,
  onLoadLiveBody,
  onLiveOverrideApplied,
  onPersistCollection,
  onPersistItem,
}: Readonly<{
  open: boolean;
  initialTab?: Tab;
  onClose: () => void;
  authenticated: boolean;
  collection: APICollection | undefined;
  request: RequestState;
  onLoadLiveBody: (body: string, method: string, url: string) => void;
  onLiveOverrideApplied: (version: number, byName: string) => void;
  onPersistCollection: () => Promise<void>;
  onPersistItem: () => Promise<void>;
}>) {
  const [tab, setTab] = useState<Tab>(initialTab);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[1000] flex items-center justify-center p-4">
      <div className="fixed inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div role="dialog" aria-modal="true" className="relative z-[1001] flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-[color:var(--border)] bg-[color:var(--card)] text-[color:var(--text)] shadow-2xl">
        <div className="flex shrink-0 items-center justify-between border-b border-[color:var(--border)] bg-[color:var(--card-soft)] px-4 py-3">
          <div className="flex items-center gap-2.5">
            <Users className="h-5 w-5 text-amber-500" />
            <h2 className="text-sm font-bold">Team Workspace, Sharing &amp; Events</h2>
          </div>
          <button type="button" onClick={onClose} className="rounded p-1 hover:bg-[color:var(--card)]"><X className="h-4 w-4" /></button>
        </div>

        <div className="flex gap-1 border-b border-[color:var(--border)] px-4 pt-2">
          {[
            { id: "orgs" as Tab, label: "Organisations", icon: <Building2 className="h-3.5 w-3.5" /> },
            { id: "sharing" as Tab, label: "Collection Sharing", icon: <Share2 className="h-3.5 w-3.5" /> },
            { id: "live" as Tab, label: "Live Demo Sync", icon: <Radio className="h-3.5 w-3.5" /> },
            { id: "kafka" as Tab, label: "Kafka Events", icon: <Zap className="h-3.5 w-3.5" /> },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`flex items-center gap-1.5 rounded-t-lg border-b-2 px-3 py-2 text-xs font-semibold ${
                tab === t.id ? "border-amber-500 bg-amber-500/8 text-amber-700" : "border-transparent text-[color:var(--muted)] hover:text-[color:var(--text)]"
              }`}
            >
              {t.icon} {t.label}
            </button>
          ))}
        </div>

        {!authenticated ? (
          <div className="p-8 text-center text-sm text-[color:var(--muted)]">
            <p className="font-bold text-[color:var(--text)]">Sign in to sync collections and collaborate on the server</p>
            <p className="mt-1 text-xs">You can still run requests and use local snapshots offline. Organisations, DB-persisted sharing, live demo sync and Kafka events use the PulseBoard server.</p>
            <a href="/login" className="btn btn-primary mt-4 inline-flex text-xs">Sign in / Create account</a>
          </div>
        ) : (
          <div className="thin-scroll min-h-0 flex-1 overflow-y-auto p-5">
            {tab === "orgs" ? <OrgsPanel /> : null}
            {tab === "sharing" ? (
              <SharingPanel
                collection={collection}
                onPersistCollection={onPersistCollection}
                onPersistItem={onPersistItem}
              />
            ) : null}
            {tab === "live" ? <LivePanel onLoadLiveBody={onLoadLiveBody} onLiveOverrideApplied={onLiveOverrideApplied} request={request} /> : null}
            {tab === "kafka" ? <KafkaPanel /> : null}
          </div>
        )}
      </div>
    </div>
  );
}

function OrgsPanel() {
  const [orgs, setOrgs] = useState<APIOrganization[]>([]);
  const [name, setName] = useState("");
  const [team, setTeam] = useState("");
  const [selectedOrg, setSelectedOrg] = useState("");
  const [members, setMembers] = useState<Array<{ user_id: string; name: string; email: string; role: string; team_name: string }>>([]);
  const [memberEmail, setMemberEmail] = useState("");
  const [memberRole, setMemberRole] = useState("member");
  const [memberTeam, setMemberTeam] = useState("");

  const load = async () => {
    const list = await api.listOrganizations();
    setOrgs(list);
    if (list.length > 0 && !selectedOrg) setSelectedOrg(list[0].id);
  };

  useEffect(() => {
    const timer = window.setTimeout(() => { void load().catch(() => {}); }, 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (selectedOrg) {
        api.listOrgMembers(selectedOrg).then((m) => setMembers(m)).catch(() => setMembers([]));
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [selectedOrg]);

  return (
    <div className="grid gap-6 md:grid-cols-2">
      <div className="space-y-3">
        <h3 className="text-xs font-bold uppercase tracking-wider text-[color:var(--faint)]">Your Organisations (Jira-like workspaces)</h3>
        <div className="space-y-1.5">
          {orgs.map((o) => (
            <button
              key={o.id}
              type="button"
              onClick={() => setSelectedOrg(o.id)}
              className={`flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left text-xs ${selectedOrg === o.id ? "border-amber-500/50 bg-amber-500/10 font-bold" : "border-[color:var(--border)]"}`}
            >
              <span>{o.name}</span>
              <span className="rounded bg-[color:var(--card-soft)] px-1.5 py-0.5 text-[10px] capitalize">{o.role}</span>
            </button>
          ))}
          {orgs.length === 0 ? <p className="text-xs text-[color:var(--muted)]">No organisations yet — create one for your company/team.</p> : null}
        </div>
        <div className="rounded-lg border border-[color:var(--border)] bg-[color:var(--card-soft)] p-3">
          <p className="mb-2 text-xs font-bold">Create new organisation</p>
          <input className="input-field mb-2 text-xs" placeholder="Organisation name (e.g. Acme Payments)" value={name} onChange={(e) => setName(e.target.value)} />
          <input className="input-field mb-2 text-xs" placeholder="Your squad / team (e.g. Checkout Platform)" value={team} onChange={(e) => setTeam(e.target.value)} />
          <button
            type="button"
            className="btn btn-primary w-full justify-center text-xs"
            disabled={!name.trim()}
            onClick={async () => {
              try {
                const created = await api.createOrganization(name.trim(), team.trim());
                setName("");
                setTeam("");
                setSelectedOrg(created.id);
                await load();
                toast.success(`Organisation "${created.name}" created`);
              } catch (e) {
                toast.error(e instanceof Error ? e.message : "Failed to create organisation");
              }
            }}
          >
            Create organisation
          </button>
        </div>
      </div>

      <div className="space-y-3">
        <h3 className="text-xs font-bold uppercase tracking-wider text-[color:var(--faint)]">Members & Teams in Selected Org</h3>
        <div className="space-y-1.5">
          {members.map((m) => (
            <div key={m.user_id} className="flex items-center justify-between rounded-md border border-[color:var(--border)] px-3 py-2 text-xs">
              <div>
                <p className="font-semibold">{m.name}</p>
                <p className="text-[10px] text-[color:var(--muted)]">{m.email} · {m.team_name || "General"}</p>
              </div>
              <span className="rounded bg-[color:var(--card-soft)] px-1.5 py-0.5 text-[10px] capitalize">{m.role}</span>
            </div>
          ))}
          {!selectedOrg ? <p className="text-xs text-[color:var(--muted)]">Select an organisation to view members.</p> : null}
        </div>
        {selectedOrg ? (
          <div className="rounded-lg border border-[color:var(--border)] p-3">
            <p className="mb-2 text-xs font-bold">Invite teammate into organisation</p>
            <input className="input-field mb-1.5 text-xs" placeholder="registered email" value={memberEmail} onChange={(e) => setMemberEmail(e.target.value)} />
            <div className="flex gap-1.5">
              <input className="input-field text-xs" placeholder="Team name" value={memberTeam} onChange={(e) => setMemberTeam(e.target.value)} />
              <select className="select-field w-24 text-xs" value={memberRole} onChange={(e) => setMemberRole(e.target.value)}>
                <option value="member">Member</option>
                <option value="viewer">Viewer</option>
                <option value="admin">Admin</option>
              </select>
            </div>
            <button
              type="button"
              className="btn btn-secondary mt-2 w-full justify-center text-xs"
              disabled={!memberEmail.includes("@")}
              onClick={async () => {
                try {
                  await api.addOrgMember(selectedOrg, memberEmail.trim(), memberRole, memberTeam.trim());
                  setMemberEmail("");
                  setMemberTeam("");
                  setMembers(await api.listOrgMembers(selectedOrg));
                  toast.success("Added to organisation");
                } catch (e) {
                  toast.error(e instanceof Error ? e.message : "Could not add member");
                }
              }}
            >
              Add member
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function SharingPanel({ collection, onPersistCollection, onPersistItem }: { collection?: APICollection; onPersistCollection: () => Promise<void>; onPersistItem: () => Promise<void> }) {
  const [visibility, setVisibility] = useState<"private" | "org_public" | "public">(collection?.visibility ?? "private");
  const [orgs, setOrgs] = useState<APIOrganization[]>([]);
  const [orgID, setOrgID] = useState(collection?.org_id ?? "");
  const [allowEmail, setAllowEmail] = useState("");
  const [allowRole, setAllowRole] = useState("editor");
  const [saving, setSaving] = useState(false);


  useEffect(() => {
    api.listOrganizations().then(setOrgs).catch(() => setOrgs([]));
  }, []);

  const cid = collection?.id ?? "";
  const isLocal = !cid || cid.startsWith("local-col-");

  return (
    <div className="space-y-5">
      <div className="rounded-lg border border-[color:var(--border)] bg-[color:var(--card-soft)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-sm font-bold">{collection?.name ?? "Default (not yet synced)"}</p>
            <p className="text-xs text-[color:var(--muted)]">
              {isLocal ? "This collection only exists locally right now — persist it to Postgres so it can be shared." : "Persisted in Postgres — sharing below is enforced by server RBAC."}
            </p>
          </div>
          <div className="flex gap-2">
            <button type="button" className="btn btn-secondary text-xs" onClick={() => void onPersistCollection()} title="Save collection and all items to PostgreSQL DB">
              <Database className="h-3.5 w-3.5" /> Persist to DB
            </button>
            <button type="button" className="btn btn-secondary text-xs" onClick={() => void onPersistItem()}>
              Save current request to DB
            </button>
          </div>
        </div>
      </div>

      {isLocal ? <p className="text-xs text-amber-600 font-semibold">Click “Persist to DB” first (requires backend running) to enable DB sharing.</p> : null}

      <div className="grid gap-3 sm:grid-cols-3">
        {[
          { id: "private" as const, label: "Private", icon: <Lock className="h-4 w-4" />, desc: "Only you and specific allowed users listed below." },
          { id: "org_public" as const, label: "Organisation", icon: <Building2 className="h-4 w-4" />, desc: "Anyone inside the selected organisation can view & run." },
          { id: "public" as const, label: "Public", icon: <Globe className="h-4 w-4" />, desc: "Any logged-in user with access can view & run (link). " },
        ].map((opt) => (
          <button
            key={opt.id}
            type="button"
            onClick={() => setVisibility(opt.id)}
            className={`rounded-xl border p-3 text-left transition ${visibility === opt.id ? "border-amber-500 bg-amber-500/10 ring-2 ring-amber-500/20" : "border-[color:var(--border)] hover:border-amber-500/40"}`}
          >
            <div className="flex items-center gap-1.5 text-xs font-bold">{opt.icon} {opt.label}</div>
            <p className="mt-1 text-[11px] text-[color:var(--muted)]">{opt.desc}</p>
          </button>
        ))}
      </div>

      {visibility === "org_public" ? (
        <div>
          <label className="text-xs font-semibold">Select organisation</label>
          <select className="select-field mt-1 text-xs" value={orgID} onChange={(e) => setOrgID(e.target.value)}>
            <option value="">Choose organisation…</option>
            {orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
        </div>
      ) : null}

      <div className="rounded-lg border border-[color:var(--border)] p-3">
        <p className="mb-2 text-xs font-bold">Allowed users (specific people can edit demo payloads)</p>
        <div className="flex flex-wrap gap-2">
          <input className="input-field min-w-0 flex-1 text-xs" placeholder="teammate@company.com" value={allowEmail} onChange={(e) => setAllowEmail(e.target.value)} />
          <select className="select-field w-36 text-xs" value={allowRole} onChange={(e) => setAllowRole(e.target.value)}>
            <option value="viewer">Can run & edit live demo</option>
            <option value="editor">Editor (also commit to DB)</option>
          </select>
        </div>
      </div>

      <div className="flex justify-end">
        <button
          type="button"
          disabled={isLocal || saving || (visibility === "org_public" && !orgID)}
          className="btn btn-primary text-xs"
          onClick={async () => {
            setSaving(true);
            try {
              await api.updateCollectionSharing(cid, {
                visibility,
                org_id: orgID || undefined,
                allowed_users: allowEmail.trim() ? [{ email: allowEmail.trim(), role: allowRole }] : [],
              });
              toast.success("Sharing settings saved to server");
              setAllowEmail("");
            } catch (e) {
              toast.error(e instanceof Error ? e.message : "Failed to update sharing");
            } finally {
              setSaving(false);
            }
          }}
        >
          {saving ? "Saving…" : "Apply sharing"}
        </button>
      </div>
    </div>
  );
}

function LivePanel({
  onLoadLiveBody,
  onLiveOverrideApplied,
  request,
}: {
  onLoadLiveBody: (body: string, method: string, url: string) => void;
  onLiveOverrideApplied: (version: number, byName: string) => void;
  request: RequestState;
}) {
  const [room, setRoom] = useState("");
  const [status, setStatus] = useState("");

  // SSE stream via authenticated fetch (EventSource cannot set Authorization header)
  useEffect(() => {
    if (!room) return;
    const controller = new AbortController();
    const token = api.getAccessToken();
    queueMicrotask(() => setStatus("Connecting to live demo room…"));
    fetch(`${process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8080"}/api/v1/api-collections/${encodeURIComponent(room)}/live-stream`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      signal: controller.signal,
    }).then(async (res) => {
      if (!res.ok || !res.body) {
        setStatus(`Could not join live room (HTTP ${res.status}) — make sure you are a member of that collection.`);
        return;
      }
      setStatus("Connected — live payload changes from teammates appear immediately.");
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const events = buf.split("\n\n");
        buf = events.pop() ?? "";
        for (const block of events) {
          const line = block.split("\n").find((l) => l.startsWith("data:"));
          if (!line) continue;
          try {
            const data = JSON.parse(line.slice(5).trim()) as { body?: string; method?: string; url?: string; updated_by_name?: string; version?: number; item_id?: string };
            if (typeof data.body === "string" && data.method) {
              onLoadLiveBody(data.body, data.method, data.url ?? "");
              onLiveOverrideApplied(data.version ?? 1, data.updated_by_name ?? "Teammate");
            }
          } catch {
            // ignore malformed event
          }
        }
      }
    }).catch(() => {
      if (!controller.signal.aborted) setStatus("Live stream disconnected.");
    });
    return () => controller.abort();
  }, [room, onLoadLiveBody, onLiveOverrideApplied]);

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/8 p-4 text-xs leading-relaxed text-[color:var(--text)]">
        <p className="font-bold text-emerald-700">How Live Demo Sync works (no overwriting saved templates during a demo)</p>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-[color:var(--muted)]">
          <li>Paste or type the <strong>collection ID</strong> you are demoing below and click <strong>Join live room</strong>.</li>
          <li>Everyone in the room receives every teammates’ live body/method/url edit within ~1 second over server-sent events.</li>
          <li>Teammates can edit payloads in the Body tab while you present — <strong>nothing overwrites the saved DB template</strong> until someone clicks Commit (or Save).</li>
          <li>Click <strong>Push my current body to room</strong> to broadcast your edits (also emits a Kafka <code>api.payload.edited</code> event).</li>
        </ol>
      </div>

      <div className="flex gap-2">
        <input className="input-field font-mono text-xs" placeholder="Collection ID (from collection item / URL or DB)" value={room} onChange={(e) => setRoom(e.target.value)} />
        <button type="button" className="btn btn-primary shrink-0 text-xs" disabled={!room.trim()} onClick={() => setRoom(room.trim())}>Join live room</button>
      </div>
      {status ? <p className="text-xs font-medium text-emerald-700">{status}</p> : null}

      <button
        type="button"
        disabled={!room.trim()}
        className="btn btn-secondary text-xs"
        onClick={async () => {
          const built = buildProxyRequest(request);
          try {
            const res = await api.putLiveOverride(room.trim(), `req-${encodeURIComponent(request.method)}`, {
              body: typeof built.body === "string" ? built.body : JSON.stringify(built.body ?? {}),
              headers: headersObject(request.headers),
              method: request.method,
              url: built.url,
            });
            toast.success(`Broadcast live override v${res.version} to room`);
          } catch (e) {
            toast.error(e instanceof Error ? e.message : "Failed to push live override");
          }
        }}
      >
        Push my current body to room
      </button>
    </div>
  );
}

function KafkaPanel() {
  const [topic, setTopic] = useState("pulseboard-api-events");
  const [key, setKey] = useState("order-1");
  const [payload, setPayload] = useState('{\n  "order_id": "ord_123",\n  "status": "created",\n  "amount": 250\n}');
  const [events, setEvents] = useState<APIKafkaEvent[]>([]);
  const [sending, setSending] = useState(false);

  const refresh = () => {
    api.listKafkaEvents(undefined, 25).then(setEvents).catch(() => {});
  };

  useEffect(() => {
    refresh();
    const t = window.setInterval(refresh, 8000);
    return () => window.clearInterval(t);
  }, []);

  return (
    <div className="grid gap-5 md:grid-cols-2">
      <div className="space-y-3">
        <h3 className="text-xs font-bold uppercase tracking-wider text-[color:var(--faint)]">Publish test event to Kafka topic</h3>
        <p className="text-xs text-[color:var(--muted)]">Use this to emit real Kafka events that your deployed/local services consume during integration testing. Needs <code>KAFKA_BROKERS</code> set on the PulseBoard backend.</p>
        <label className="block text-xs font-semibold">Topic</label>
        <input className="input-field font-mono text-xs" value={topic} onChange={(e) => setTopic(e.target.value)} />
        <label className="block text-xs font-semibold">Partition Key</label>
        <input className="input-field font-mono text-xs" value={key} onChange={(e) => setKey(e.target.value)} />
        <label className="block text-xs font-semibold">JSON Event Payload</label>
        <textarea className="h-36 w-full rounded-md border border-[color:var(--border)] bg-[color:var(--card-soft)] p-2.5 font-mono text-xs outline-none focus:border-amber-500" value={payload} onChange={(e) => setPayload(e.target.value)} />
        <button
          type="button"
          disabled={sending || !topic.trim()}
          className="btn btn-primary w-full justify-center text-xs"
          onClick={async () => {
            setSending(true);
            try {
              const parsed = JSON.parse(payload);
              const res = await api.publishKafkaEvent({ topic: topic.trim(), key, payload: parsed });
              if (res.published) toast.success("Published to Kafka broker!");
              else toast.warning(`Queued in outbox (status: ${res.event?.status}) — ${res.note || "broker unreachable right now"}`);
              refresh();
            } catch (e) {
              toast.error(e instanceof SyntaxError ? "Payload must be valid JSON" : e instanceof Error ? e.message : "Publish failed");
            } finally {
              setSending(false);
            }
          }}
        >
          <Send className="h-3.5 w-3.5" /> {sending ? "Publishing…" : "Publish Kafka event"}
        </button>
      </div>

      <div>
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-xs font-bold uppercase tracking-wider text-[color:var(--faint)]">Event Outbox Log</h3>
          <button type="button" className="text-xs text-amber-600 font-semibold hover:underline" onClick={refresh}>Refresh</button>
        </div>
        <div className="thin-scroll max-h-80 space-y-1.5 overflow-y-auto">
          {events.map((e) => (
            <div key={e.id} className="rounded-md border border-[color:var(--border)] p-2 text-[11px]">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono font-bold">{e.topic}</span>
                <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${e.status === "published" ? "bg-emerald-500/15 text-emerald-700" : "bg-amber-500/15 text-amber-700"}`}>{e.status}</span>
              </div>
              <p className="text-[10px] text-[color:var(--muted)]">{e.event_type} · key={e.key || "—"} · {new Date(e.created_at).toLocaleTimeString()}</p>
              {e.last_error ? <p className="mt-0.5 truncate font-mono text-[10px] text-red-500" title={e.last_error}>{e.last_error}</p> : null}
            </div>
          ))}
          {events.length === 0 ? <p className="text-xs text-[color:var(--muted)]">No events yet — saving collections or editing live payloads also emits events automatically.</p> : null}
        </div>
      </div>
    </div>
  );
}
