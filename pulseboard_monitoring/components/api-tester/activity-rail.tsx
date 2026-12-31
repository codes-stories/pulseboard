"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  Activity, Bell, ChevronLeft, ChevronRight, FolderKanban, History as HistoryIcon,
  Settings, ShieldCheck, SlidersHorizontal, UserCircle, Users,
} from "lucide-react";
import type { AuditEvent, CollectionMemberInfo, User } from "@/lib/types";
import * as api from "@/lib/api";

export interface OnlineMember {
  client_id: string;
  name: string;
  team: string;
  status: string;
  color: string;
}

export interface Collaborator {
  id: string;
  name: string;
  email: string;
  team: string;
  role: "owner" | "admin" | "editor" | "viewer";
}

export type RailSection = "overview" | "profile" | "collections" | "collaborators" | "settings" | "activity";

const SECTION_META: Array<{ id: RailSection; label: string; icon: ReactNode }> = [
  { id: "overview", label: "Live Room", icon: <Activity className="h-[18px] w-[18px]" /> },
  { id: "profile", label: "User Profile", icon: <UserCircle className="h-[18px] w-[18px]" /> },
  { id: "collections", label: "Collections", icon: <FolderKanban className="h-[18px] w-[18px]" /> },
  { id: "collaborators", label: "Collaborators", icon: <Users className="h-[18px] w-[18px]" /> },
  { id: "settings", label: "Settings", icon: <Settings className="h-[18px] w-[18px]" /> },
  { id: "activity", label: "Audit & History", icon: <HistoryIcon className="h-[18px] w-[18px]" /> },
];

const LS_COLLAB = "pb-collaborators-v1";
const LS_USER_TEAM = "pb-user-team";

const SEED_COLLABORATORS: Collaborator[] = [
  { id: "c-seed-1", name: "Riya Sharma", email: "riya@example.com", team: "Checkout Web", role: "editor" },
  { id: "c-seed-2", name: "Arjun Mehta", email: "arjun@example.com", team: "Payments Core", role: "editor" },
  { id: "c-seed-3", name: "Lena Hoff", email: "lena@example.com", team: "QA / Manual", role: "viewer" },
];

export function ActivityRail({
  roomId,
  collectionName,
  collectionNames,
  selectedCollectionID,
  onSelectCollection,
  user,
  authenticated,
  onLogout,
  onSignIn,
  apiBaseUrl,
  currentStatusLabel,
  saveResponses,
  savePayload,
  onToggleSavePayload,
  onToggleSaveResponses,
  historyCount,
}: Readonly<{
  roomId: string;
  collectionName: string;
  collectionNames: Array<{ id: string; name: string }>;
  selectedCollectionID: string;
  onSelectCollection: (id: string) => void;
  user: User | null;
  authenticated: boolean;
  onLogout: () => void;
  onSignIn: () => void;
  apiBaseUrl: string;
  currentStatusLabel: string;
  saveResponses: boolean;
  savePayload: boolean;
  onToggleSavePayload: (v: boolean) => void;
  onToggleSaveResponses: (v: boolean) => void;
  historyCount: number;
}>) {
  const [section, setSection] = useState<RailSection>("overview");
  const [flyoutOpen, setFlyoutOpen] = useState(false);

  // Identity defaults from logged-in user or localStorage display name/team
  const [displayName, setDisplayName] = useState("");
  const [team, setTeam] = useState("Core SDE-1");
  const teamHydratedRef = useRef(false);
  const [online, setOnline] = useState<OnlineMember[]>([]);
  const [demoPeers, setDemoPeers] = useState(false);
  const [serverMembers, setServerMembers] = useState<CollectionMemberInfo[]>([]);
  const [auditEvents, setAuditEvents] = useState<AuditEvent[]>([]);
  const [inviteMsg, setInviteMsg] = useState("");
  const isRemoteCollection = Boolean(selectedCollectionID && !selectedCollectionID.startsWith("local-col-"));
  const useServerData = authenticated && isRemoteCollection;

  useEffect(() => {
    if (!useServerData || !flyoutOpen) return;
    if (section === "collaborators") {
      api.listCollaborators(selectedCollectionID).then(setServerMembers).catch(() => setServerMembers([]));
    }
    if (section === "activity" || section === "overview") {
      api.listAuditEvents(selectedCollectionID, 30).then(setAuditEvents).catch(() => setAuditEvents([]));
    }
  }, [useServerData, flyoutOpen, section, selectedCollectionID]);

  const [collaborators, setCollaborators] = useState<Collaborator[]>(() => {
    try {
      const raw = window.localStorage.getItem(LS_COLLAB);
      return raw ? (JSON.parse(raw) as Collaborator[]) : SEED_COLLABORATORS;
    } catch {
      return SEED_COLLABORATORS;
    }
  });
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteTeam, setInviteTeam] = useState("");
  const [inviteRole, setInviteRole] = useState<Collaborator["role"]>("editor");
  const [clientId] = useState(() => `cli-${Math.random().toString(36).slice(2, 11)}`);

  const effectiveDisplayName = displayName || user?.name || "";

  // Heartbeat presence into the current collection room
  const beat = useCallback(async () => {
    const name = (user?.name || effectiveDisplayName || "You").trim();
    try {
      const res = await fetch(`${apiBaseUrl}/api/v1/tools/presence`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          room: roomId || "default-room",
          client_id: clientId,
          name,
          team: team.trim() || "Team",
          status: currentStatusLabel,
        }),
        signal: AbortSignal.timeout(3000),
      });
      if (res.ok) {
        const data = (await res.json()) as { online: OnlineMember[] };
        setOnline(data.online ?? []);
        return;
      }
    } catch {
      // Backend offline -> show local self presence
    }
    setOnline([{ client_id: clientId, name, team: team || "Local", status: currentStatusLabel, color: "#f59e0b" }]);
  }, [apiBaseUrl, roomId, currentStatusLabel, user?.name, effectiveDisplayName, team, clientId]);

  useEffect(() => {
    if (!teamHydratedRef.current) {
      teamHydratedRef.current = true;
      try {
        const stored = window.localStorage.getItem(LS_USER_TEAM);
        if (stored) window.setTimeout(() => setTeam(stored), 0);
      } catch { /* ignore */ }
    }
    const initial = window.setTimeout(() => void beat(), 50);
    const t = window.setInterval(() => void beat(), 10000);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(t);
    };
  }, [beat]);

  // Persist collaborators locally when edited
  useEffect(() => {
    try {
      window.localStorage.setItem(LS_COLLAB, JSON.stringify(collaborators));
    } catch {
      // ignore quota
    }
  }, [collaborators]);

  function openOrToggle(id: RailSection) {
    if (flyoutOpen && section === id) {
      setFlyoutOpen(false);
      return;
    }
    setSection(id);
    setFlyoutOpen(true);
  }

  // Combine real presence with optional cross-team integration peers for scenario walkthrough
  const visiblePeers = [
    ...online.map((m, i) => ({ ...m, isSelf: i === 0 && m.client_id === clientId })),
    ...(demoPeers
      ? [
          { client_id: "peer-1", name: "Riya Sharma", team: "Checkout Web", status: "Editing POST /checkout/orders", color: "#10b981", isSelf: false },
          { client_id: "peer-2", name: "Arjun Mehta", team: "Payments Core", status: "Testing POST /payments/refund", color: "#8b5cf6", isSelf: false },
          { client_id: "peer-3", name: "Lena Hoff", team: "Manual QA", status: "Running collection on Staging", color: "#3b82f6", isSelf: false },
        ]
      : []),
  ];

  const initials = (name: string) =>
    name.split(" ").filter(Boolean).map((w) => w[0]).slice(0, 2).join("").toUpperCase() || "U";

  return (
    <div className="relative z-40 flex h-full shrink-0">
      {/* Collapsed icon rail (always visible, 52px wide, overlays nothing and shifts nothing) */}
      <div className="relative flex h-full w-[52px] shrink-0 flex-col items-center justify-between border-r border-[color:var(--border)] bg-[color:var(--card)] py-2.5">
        <div className="flex flex-col items-center gap-1.5">
          {SECTION_META.map((s) => {
            const active = flyoutOpen && section === s.id;
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => openOrToggle(s.id)}
                title={s.label}
                aria-label={s.label}
                aria-pressed={active}
                className={`group relative flex h-10 w-10 items-center justify-center rounded-xl transition ${
                  active ? "bg-amber-500/15 text-amber-600 shadow-sm" : "text-[color:var(--muted)] hover:bg-[color:var(--card-soft)] hover:text-[color:var(--text)]"
                }`}
              >
                {s.icon}
                {s.id === "overview" && visiblePeers.length > 0 ? (
                  <span className="absolute right-1 top-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-emerald-500 px-0.5 text-[8px] font-bold text-white">
                    {visiblePeers.length}
                  </span>
                ) : null}
                {/* Expand-on-hover label tooltip for the icon-only rail */}
                <span className="pointer-events-none invisible absolute left-12 z-[500] whitespace-nowrap rounded-md bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-white opacity-0 shadow-lg transition group-hover:visible group-hover:opacity-100">
                  {s.label}
                </span>
              </button>
            );
          })}
        </div>

        {/* Online avatars mini-stack + profile icon at bottom of rail */}
        <div className="flex flex-col items-center gap-2">
          <button
            type="button"
            onClick={() => openOrToggle("overview")}
            className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-[10px] font-bold text-emerald-600 hover:bg-emerald-500/20"
            title={`${visiblePeers.length} online on this collection`}
          >
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
            {visiblePeers.length}
          </button>
          <button
            type="button"
            onClick={() => openOrToggle("profile")}
            title={user?.name || displayName || "Profile"}
            className="flex h-8 w-8 items-center justify-center rounded-full bg-gradient-to-br from-amber-400 to-orange-500 text-xs font-bold text-gray-950"
          >
            {initials(user?.name || displayName || "You")}
          </button>
        </div>
      </div>

      {/* Floating Flyout Panel — z-index 300+, position absolute over History/Saved/Collection sidebar */}
      {flyoutOpen ? (
        <div className="absolute bottom-0 left-full top-0 z-[300] flex w-80 flex-col border-r border-[color:var(--border)] bg-[color:var(--card)] text-[color:var(--text)] shadow-2xl">
          <div className="flex shrink-0 items-center justify-between border-b border-[color:var(--border)] bg-[color:var(--card-soft)] px-4 py-3">
            <div>
              <p className="text-sm font-bold">{SECTION_META.find((s) => s.id === section)?.label}</p>
              <p className="text-[11px] text-[color:var(--muted)]">Scope: {collectionName}</p>
            </div>
            <button type="button" onClick={() => setFlyoutOpen(false)} className="rounded-md p-1 hover:bg-[color:var(--card)]" title="Collapse panel">
              <ChevronLeft className="h-4 w-4" />
            </button>
          </div>

          <div className="thin-scroll min-h-0 flex-1 overflow-y-auto p-4">
            {section === "overview" ? (
              <div className="space-y-4">
                <div className="flex items-center justify-between rounded-lg border border-emerald-500/25 bg-emerald-500/8 px-3 py-2.5">
                  <div>
                    <p className="text-xs font-bold text-emerald-700">{visiblePeers.length} engineer{visiblePeers.length === 1 ? "" : "s"} online</p>
                    <p className="text-[11px] text-emerald-700/80">Live on this collection room</p>
                  </div>
                  <span className="relative flex h-2.5 w-2.5">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                    <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-emerald-500" />
                  </span>
                </div>

                <div className="space-y-2">
                  {visiblePeers.map((m) => (
                    <div key={m.client_id} className="flex items-start gap-2.5 rounded-lg border border-[color:var(--border)] p-2.5">
                      <span className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white" style={{ backgroundColor: m.color }}>
                        {initials(m.name)}
                        <span className="absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-[color:var(--card)] bg-emerald-500" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs font-bold">
                          {m.name} {m.isSelf ? <span className="font-normal text-amber-600">(you)</span> : null}
                        </p>
                        <p className="text-[10px] font-semibold text-[color:var(--link)]">{m.team}</p>
                        <p className="mt-0.5 truncate font-mono text-[10px] text-[color:var(--muted)]" title={m.status}>{m.status}</p>
                      </div>
                    </div>
                  ))}
                </div>

                <label className="flex cursor-pointer items-center gap-2 rounded-md bg-[color:var(--card-soft)] p-2 text-[11px] text-[color:var(--muted)]">
                  <input type="checkbox" checked={demoPeers} onChange={(e) => setDemoPeers(e.target.checked)} className="accent-amber-500" />
                  Simulate cross-team integration peers (preview)
                </label>

                <div className="rounded-lg border border-[color:var(--border)] bg-[color:var(--card-soft)] p-3 text-[11px] leading-relaxed text-[color:var(--muted)]">
                  <p className="mb-1 font-bold text-[color:var(--text)]">Your live status on this room</p>
                  <p className="font-mono text-[10px]">{currentStatusLabel}</p>
                  <p className="mt-2">Teammates in different squads see when you join, which endpoint you are editing, and your environment context.</p>
                </div>
              </div>
            ) : null}

            {section === "profile" ? (
              <div className="space-y-4">
                <div className="flex items-center gap-3 rounded-xl border border-[color:var(--border)] bg-[color:var(--card-soft)] p-3">
                  <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-amber-400 to-orange-500 text-base font-bold text-gray-950">
                    {initials(user?.name || displayName || "Guest")}
                  </div>
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold">{user?.name || effectiveDisplayName || "Guest Tester"}</p>
                    <p className="truncate text-xs text-[color:var(--muted)]">{user?.email || "Not signed in — local mode"}</p>
                    <span className={`mt-1 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${authenticated ? "bg-emerald-500/10 text-emerald-700" : "bg-amber-500/10 text-amber-700"}`}>
                      {authenticated ? "Cloud sync enabled" : "Local profile only"}
                    </span>
                  </div>
                </div>

                <div className="space-y-2.5">
                  <label className="block text-[11px] font-semibold text-[color:var(--faint)]">Display name (shown in Live Room)</label>
                  <input className="input-field text-xs" value={effectiveDisplayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="Your name" />
                  <label className="block text-[11px] font-semibold text-[color:var(--faint)]">Squad / Team</label>
                  <input
                    className="input-field text-xs"
                    value={team}
                    onChange={(e) => {
                      setTeam(e.target.value);
                      try { window.localStorage.setItem(LS_USER_TEAM, e.target.value); } catch { /* ignore */ }
                    }}
                    placeholder="e.g. Payments Core"
                  />
                  <p className="text-[11px] text-[color:var(--muted)]">Teammates see this team tag next to you — helps 5+ engineers know who owns which service.</p>
                </div>

                <div className="pt-1">
                  {authenticated ? (
                    <button type="button" onClick={onLogout} className="btn btn-secondary w-full justify-center text-xs">Sign out</button>
                  ) : (
                    <button type="button" onClick={onSignIn} className="btn btn-primary w-full justify-center text-xs">Sign in to sync profile</button>
                  )}
                </div>
              </div>
            ) : null}

            {section === "collections" ? (
              <div className="space-y-4">
                <p className="text-xs text-[color:var(--muted)]">Switch active collection for this room. Presence and online teammates are tracked per collection.</p>
                <div className="space-y-1.5">
                  {collectionNames.map((c) => {
                    const active = c.id === selectedCollectionID;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => onSelectCollection(c.id)}
                        className={`flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left text-xs ${
                          active ? "border-amber-500/50 bg-amber-500/10 font-bold" : "border-[color:var(--border)] hover:bg-[color:var(--card-soft)]"
                        }`}
                      >
                        <span className="truncate">{c.name}</span>
                        {active ? <ChevronRight className="h-3.5 w-3.5 text-amber-500" /> : null}
                      </button>
                    );
                  })}
                </div>
                {useServerData && auditEvents.length > 0 ? (
                  <div className="space-y-1.5">
                    <p className="text-xs font-bold">Server audit trail ({auditEvents.length})</p>
                    {auditEvents.slice(0, 15).map((ev) => (
                      <div key={ev.id} className="rounded-md border border-[color:var(--border)] px-2.5 py-1.5 text-[11px]">
                        <p className="font-semibold">{ev.actor_label} <span className="font-mono font-normal text-amber-600">· {ev.action}</span></p>
                        {ev.target_url ? <p className="truncate font-mono text-[10px] text-[color:var(--muted)]">{ev.method} {ev.target_url}</p> : null}
                        <p className="text-[10px] text-[color:var(--faint)]">{new Date(ev.created_at).toLocaleString()} {ev.status_code ? `· ${ev.status_code}` : ""}</p>
                      </div>
                    ))}
                  </div>
                ) : null}
                <div className="rounded-lg border border-[color:var(--border)] p-3 text-[11px] text-[color:var(--muted)]">
                  <p className="mb-2 font-bold text-[color:var(--text)]">Collection policy</p>
                  <div className="space-y-1.5">
                    <label className="flex items-center justify-between">
                      <span>Save payload by default</span>
                      <input type="checkbox" checked={savePayload} onChange={(e) => onToggleSavePayload(e.target.checked)} className="accent-amber-500" />
                    </label>
                    <label className="flex items-center justify-between">
                      <span>Auto-record runs w/ timestamp</span>
                      <input type="checkbox" checked={saveResponses} onChange={(e) => onToggleSaveResponses(e.target.checked)} className="accent-amber-500" />
                    </label>
                  </div>
                </div>
              </div>
            ) : null}

            {section === "collaborators" ? (
              <div className="space-y-4">
                <div className="space-y-1.5">
                  <p className="text-xs font-bold">Team members ({useServerData ? serverMembers.length : collaborators.length})</p>
                  {useServerData && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/8 p-2.5">
                        <div className="min-w-0">
                          <p className="truncate text-xs font-bold">{user?.name || "You"}</p>
                          <p className="truncate text-[10px] text-[color:var(--muted)]">Collection owner</p>
                        </div>
                        <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-700">Owner</span>
                      </div>
                      {serverMembers.filter((m) => m.user_id !== user?.id && m.role !== "owner").map((m) => (
                        <div key={m.user_id} className="flex items-center justify-between gap-2 rounded-lg border border-[color:var(--border)] p-2.5">
                          <div className="min-w-0">
                            <p className="truncate text-xs font-bold">{m.name}</p>
                            <p className="truncate text-[10px] text-[color:var(--muted)]">{m.email}</p>
                          </div>
                          <span className="rounded bg-[color:var(--card-soft)] px-2 py-0.5 text-[10px] font-semibold capitalize">{m.role}</span>
                        </div>
                      ))}
                    </div>
                  )}
                  {!useServerData && collaborators.map((m) => (
                    <div key={m.id} className="flex items-center justify-between gap-2 rounded-lg border border-[color:var(--border)] p-2.5">
                      <div className="min-w-0">
                        <p className="truncate text-xs font-bold">{m.name}</p>
                        <p className="truncate text-[10px] text-[color:var(--muted)]">{m.team} · {m.email}</p>
                      </div>
                      <select
                        value={m.role}
                        onChange={(e) => setCollaborators((prev) => prev.map((x) => (x.id === m.id ? { ...x, role: e.target.value as Collaborator["role"] } : x)))}
                        className="rounded border border-[color:var(--border)] bg-[color:var(--card-soft)] px-1.5 py-0.5 text-[10px] font-semibold"
                      >
                        <option value="owner">Owner</option>
                        <option value="admin">Admin</option>
                        <option value="editor">Editor</option>
                        <option value="viewer">Viewer</option>
                      </select>
                    </div>
                  ))}
                </div>

                <div className="rounded-lg border border-[color:var(--border)] bg-[color:var(--card-soft)] p-3">
                  <p className="mb-2 text-xs font-bold">Invite cross-team collaborator</p>
                  <div className="space-y-2">
                    <input className="input-field py-1.5! text-xs" placeholder="teammate@company.com" value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} />
                    <input className="input-field py-1.5! text-xs" placeholder="Their team (e.g. Search Services)" value={inviteTeam} onChange={(e) => setInviteTeam(e.target.value)} />
                    <select className="select-field py-1.5! text-xs" value={inviteRole} onChange={(e) => setInviteRole(e.target.value as Collaborator["role"])}>
                      <option value="viewer">Viewer — view & run</option>
                      <option value="editor">Editor — edit & run</option>
                      <option value="admin">Admin — manage members</option>
                    </select>
                    <button
                      type="button"
                      className="btn btn-primary w-full justify-center text-xs"
                      disabled={!inviteEmail.includes("@")}
                      onClick={() => {
                        if (useServerData) {
                          setInviteMsg("Inviting…");
                          api.addCollaborator(selectedCollectionID, inviteEmail.trim(), inviteRole)
                            .then(() => api.listCollaborators(selectedCollectionID))
                            .then((list) => {
                              setServerMembers(list);
                              setInviteMsg("Collaborator added on server.");
                              setInviteEmail("");
                              setInviteTeam("");
                            })
                            .catch((err: unknown) => {
                              setInviteMsg(err instanceof Error ? err.message : "Invite failed (must be an existing registered user; admin role required).");
                            });
                          return;
                        }
                        setCollaborators((prev) => [
                          ...prev,
                          { id: `c-${Date.now()}`, name: inviteEmail.split("@")[0], email: inviteEmail.trim(), team: inviteTeam.trim() || "Cross-team", role: inviteRole },
                        ]);
                        setInviteEmail("");
                        setInviteTeam("");
                      }}
                    >
                      Add to collection
                    </button>
                  </div>
                  {inviteMsg ? <p className="mt-2 text-[10px] font-semibold text-amber-600">{inviteMsg}</p> : null}
                  {!useServerData ? <p className="mt-2 text-[10px] text-[color:var(--faint)]">Member roles stored locally (sign in & select a cloud collection to invite registered users with server RBAC).</p> : null}
                </div>
              </div>
            ) : null}

            {section === "settings" ? (
              <div className="space-y-4">
                <div className="space-y-2.5">
                  <p className="text-xs font-bold">Workspace preferences</p>
                  <label className="flex items-center justify-between rounded-lg border border-[color:var(--border)] p-3 text-xs">
                    <span>Save payload on collection items</span>
                    <input type="checkbox" checked={savePayload} onChange={(e) => onToggleSavePayload(e.target.checked)} className="accent-amber-500" />
                  </label>
                  <label className="flex items-center justify-between rounded-lg border border-[color:var(--border)] p-3 text-xs">
                    <span>Save responses with timestamp</span>
                    <input type="checkbox" checked={saveResponses} onChange={(e) => onToggleSaveResponses(e.target.checked)} className="accent-amber-500" />
                  </label>
                </div>
                <div className="rounded-lg border border-[color:var(--border)] p-3 text-xs">
                  <p className="font-bold">Safety guardrails</p>
                  <p className="mt-1 text-[11px] text-[color:var(--muted)]">Credentials are redacted on shared links unless explicitly toggled on. Production write confirmation is planned with environment rules.</p>
                </div>
              </div>
            ) : null}

            {section === "activity" ? (
              <div className="space-y-3">
                <div className="rounded-lg border border-[color:var(--border)] bg-[color:var(--card-soft)] p-3 text-xs">
                  <p className="font-bold">Session audit summary</p>
                  <p className="mt-1 text-[color:var(--muted)]">Local history entries: <span className="font-mono font-semibold">{historyCount}</span></p>
                  <p className="text-[color:var(--muted)]">Online collaborators in room: <span className="font-mono font-semibold">{visiblePeers.length}</span></p>
                </div>
                <div className="rounded-lg border border-[color:var(--border)] p-3 text-[11px] text-[color:var(--muted)]">
                  <div className="mb-2 flex items-center gap-1.5 font-bold text-[color:var(--text)]"><ShieldCheck className="h-3.5 w-3.5 text-emerald-600" /> Security traceability</div>
                  Per-user server audit logs (who ran which endpoint, from which IP/domain, and when) persist automatically for saved collection items with Save Responses enabled, and globally with the Phase 3 audit ledger.
                </div>
              </div>
            ) : null}
          </div>

          <div className="flex items-center justify-between border-t border-[color:var(--border)] px-4 py-2 text-[10px] text-[color:var(--faint)]">
            <span className="inline-flex items-center gap-1"><SlidersHorizontal className="h-3 w-3" /> Team workspace</span>
            <span className="inline-flex items-center gap-1"><Bell className="h-3 w-3" /> Live sync</span>
          </div>
        </div>
      ) : null}
    </div>
  );
}
