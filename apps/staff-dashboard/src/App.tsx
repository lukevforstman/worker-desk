import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  Lock,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  Terminal,
  UserCheck,
} from "lucide-react";
import { copy } from "./i18n";
import type { CaseQueue, Locale, WorkspacePayload } from "./types";

type ModeFilter = "all" | "unassigned" | "mine" | "waiting" | "resolved" | "human" | "auto";
type QueueFilter = "all" | CaseQueue;
type MobileTab = "inbox" | "chat" | "inspector";
type ComposerMode = "reply" | "note";

export function App() {
  const [locale, setLocale] = useState<Locale>("en");
  const [actor, setActor] = useState<string>("staff-joost");
  const [workspace, setWorkspace] = useState<WorkspacePayload | null>(null);
  const [selectedConvId, setSelectedConvId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [modeFilter, setModeFilter] = useState<ModeFilter>("all");
  const [queueFilter, setQueueFilter] = useState<QueueFilter>("all");
  const [mobileTab, setMobileTab] = useState<MobileTab>("inbox");
  const [devOpen, setDevOpen] = useState(false);
  const [composerMode, setComposerMode] = useState<ComposerMode>("reply");
  const [replyDraft, setReplyDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ text: string; isErr?: boolean } | null>(null);

  const t = copy[locale];

  const api = useCallback(
    async <T,>(path: string, method: "GET" | "POST" = "GET", body?: unknown): Promise<T> => {
      const res = await fetch(path, {
        method,
        headers: {
          "x-staff-actor": actor,
          ...(body ? { "content-type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = (await res.json()) as T & { error?: string; message?: string };
      if (!res.ok) {
        throw new Error(data.message || data.error || `HTTP ${res.status}`);
      }
      return data;
    },
    [actor],
  );

  const refresh = useCallback(async () => {
    const data = await api<WorkspacePayload>("/api/workspace");
    setWorkspace(data);
    setSelectedConvId((prev) => {
      if (prev && data.conversations.some((c) => c.conversation_id === prev)) return prev;
      // Default to conversation with open cases first for immediate operational visibility
      const withOpen = data.conversations.find((c) => c.cases.some((k) => k.state !== "resolved"));
      return withOpen?.conversation_id ?? data.conversations[0]?.conversation_id ?? null;
    });
  }, [api]);

  useEffect(() => {
    void refresh().catch((err: unknown) => {
      setToast({ text: err instanceof Error ? err.message : "Failed to load workspace", isErr: true });
    });
  }, [refresh]);

  const filteredConversations = useMemo(() => {
    if (!workspace) return [];
    const q = search.trim().toLowerCase();
    return workspace.conversations.filter((conv) => {
      if (modeFilter === "unassigned" && !conv.cases.some((c) => c.state === "open" && !c.assignee)) return false;
      if (modeFilter === "mine" && !conv.cases.some((c) => c.assignee === actor && c.state !== "resolved")) return false;
      if (modeFilter === "waiting" && !conv.cases.some((c) => c.state === "waiting")) return false;
      if (modeFilter === "resolved" && !conv.cases.some((c) => c.state === "resolved")) return false;
      if (modeFilter === "human" && conv.automation_state !== "human") return false;
      if (modeFilter === "auto" && conv.automation_state !== "auto") return false;
      if (queueFilter !== "all" && !conv.cases.some((c) => c.queue === queueFilter)) return false;
      if (q) {
        const hay = [
          conv.worker.name,
          conv.worker.site,
          conv.conversation_id,
          ...conv.cases.map((c) => `${c.sup_id} ${c.queue} ${c.case_id}`),
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [workspace, search, modeFilter, queueFilter]);

  const selectedConv = useMemo(
    () => workspace?.conversations.find((c) => c.conversation_id === selectedConvId) ?? null,
    [workspace, selectedConvId],
  );

  const runAction = async (fn: () => Promise<string>) => {
    setBusy(true);
    try {
      const msg = await fn();
      setToast({ text: msg });
      await refresh();
    } catch (err) {
      setToast({ text: err instanceof Error ? err.message : "Action failed", isErr: true });
    } finally {
      setBusy(false);
    }
  };

  const handleSendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedConv || !replyDraft.trim()) return;
    await runAction(async () => {
      await api(`/api/conversations/${encodeURIComponent(selectedConv.conversation_id)}/staff-reply`, "POST", {
        text: replyDraft.trim(),
        kind: composerMode,
      });
      setReplyDraft("");
      if (composerMode === "note") {
        return locale === "nl"
          ? "Interne teamnotitie opgeslagen (niet zichtbaar voor medewerker)."
          : "Internal staff note saved (never sent to worker).";
      }
      return locale === "nl"
        ? "Gesimuleerd medewerkerbericht toegevoegd aan tijdlijn."
        : "Simulated staff reply recorded in conversation timeline.";
    });
  };

  const workspaceClass = [
    "workspace",
    mobileTab === "inspector" ? "show-inspector mobile-inspector" : mobileTab === "chat" ? "mobile-chat" : "mobile-inbox",
  ].join(" ");

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-left">
          <div className="brand-mark">fj</div>
          <span className="brand-title">{t.appTitle}</span>
          <span className="pill teal hide-mobile">{t.syntheticPill}</span>
          {workspace && (
            <span className={`pill ${workspace.automation_control.automation_enabled ? "auto" : "suppressed"}`}>
              {workspace.automation_control.automation_enabled ? t.killSwitchOn : t.killSwitchOff}
            </span>
          )}
        </div>

        <div className="topbar-right">
          {workspace && (
            <select
              aria-label="Staff role"
              className="persona-select"
              value={actor}
              onChange={(e) => setActor(e.target.value)}
            >
              {workspace.personas.map((p) => (
                <option key={p.actor} value={p.actor}>
                  {p.name} · {locale === "nl" ? p.role_nl : p.role_en}
                </option>
              ))}
            </select>
          )}

          <div className="lang-toggle" role="group" aria-label="Language">
            <button type="button" className={locale === "en" ? "active" : ""} onClick={() => setLocale("en")}>
              EN
            </button>
            <button type="button" className={locale === "nl" ? "active" : ""} onClick={() => setLocale("nl")}>
              NL
            </button>
          </div>

          <button type="button" className="btn hide-mobile" onClick={() => setDevOpen((v) => !v)}>
            <Terminal size={14} />
            {t.devTools}
            {workspace && workspace.stats.replies_pending > 0 && (
              <span className="pill teal">{workspace.stats.replies_pending}</span>
            )}
          </button>
        </div>
      </header>

      <nav className="mobile-tabs" aria-label="Workspace panels">
        <button
          type="button"
          className={`tab-inbox-only ${mobileTab === "inbox" ? "active" : ""}`}
          onClick={() => setMobileTab("inbox")}
        >
          {t.tabInbox}
        </button>
        <button
          type="button"
          className={mobileTab === "chat" ? "active" : ""}
          onClick={() => setMobileTab("chat")}
        >
          {t.tabChat}
        </button>
        <button
          type="button"
          className={mobileTab === "inspector" ? "active" : ""}
          onClick={() => setMobileTab("inspector")}
        >
          {t.tabCase}
        </button>
      </nav>

      {toast && (
        <div className={`toast-bar ${toast.isErr ? "err" : ""}`} role="status">
          <span>{toast.text}</span>
          <button
            type="button"
            className="btn"
            style={{ height: 24, padding: "0 8px" }}
            onClick={() => setToast(null)}
          >
            ×
          </button>
        </div>
      )}

      <div className={workspaceClass}>
        {/* LEFT PANE: Searchable Inbox, Filters & Department Queues */}
        <aside className="pane pane-inbox">
          <div className="inbox-controls">
            <div className="search-box">
              <Search size={14} />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t.searchPlaceholder}
              />
            </div>

            <div className="chip-row">
              {(
                [
                  ["all", t.filterAll],
                  ["unassigned", t.filterUnassigned],
                  ["mine", t.filterMine],
                  ["waiting", t.filterWaiting],
                  ["resolved", t.filterResolved],
                  ["human", t.filterHuman],
                  ["auto", t.filterAuto],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={`chip ${modeFilter === key ? "active" : ""}`}
                  onClick={() => setModeFilter(key)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="queue-section">
            <div className="section-label">{t.queuesTitle}</div>
            <div className="chip-row">
              {(
                [
                  ["all", t.queueAll],
                  ["payroll", t.queuePayroll],
                  ["safety", t.queueSafety],
                  ["operations", t.queueOperations],
                  ["intake", t.queueIntake],
                ] as const
              ).map(([qKey, label]) => (
                <button
                  key={qKey}
                  type="button"
                  className={`chip ${queueFilter === qKey ? "active" : ""}`}
                  onClick={() => setQueueFilter(qKey)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="pane-scroll">
            {filteredConversations.length === 0 ? (
              <div style={{ padding: 16, color: "var(--muted)", fontSize: 13 }}>{t.inboxEmpty}</div>
            ) : (
              filteredConversations.map((conv) => {
                const topCase = conv.cases[0];
                const lastItem = conv.timeline[conv.timeline.length - 1];
                return (
                  <button
                    key={conv.conversation_id}
                    type="button"
                    className={`conv-item ${conv.conversation_id === selectedConvId ? "selected" : ""}`}
                    onClick={() => {
                      setSelectedConvId(conv.conversation_id);
                      setMobileTab("chat");
                    }}
                  >
                    <div className="conv-row">
                      <span className="conv-name">{conv.worker.name}</span>
                      <span className={`pill ${conv.automation_state}`}>
                        {conv.automation_state === "human" ? t.humanMode : t.autoMode}
                      </span>
                    </div>
                    <div className="conv-sub">{lastItem?.body ?? conv.worker.site}</div>
                    <div className="conv-row" style={{ marginTop: 2 }}>
                      <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                        {topCase && (
                          <span className={`pill ${topCase.severity === "urgent" ? "urgent" : ""}`}>
                            {topCase.sup_id} · {topCase.state}
                          </span>
                        )}
                        {conv.hidden_restricted_cases > 0 && (
                          <span className="pill human">
                            <Lock size={10} /> {t.restrictedBadge}
                          </span>
                        )}
                      </div>
                      {conv.pending_replies_count > 0 && (
                        <span className="pill teal">
                          {conv.pending_replies_count} {t.pendingReplies}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* CENTRE PANE: Conversation Timeline & Reply Composer */}
        <main className="pane pane-chat">
          {!selectedConv ? (
            <div style={{ padding: 24, color: "var(--muted)" }}>{t.selectConversation}</div>
          ) : (
            <>
              <div className="chat-header">
                <div>
                  <div style={{ fontWeight: 600, fontSize: 15 }}>{selectedConv.worker.name}</div>
                  <div style={{ fontSize: 12, color: "var(--muted)" }}>
                    {selectedConv.worker.site} · <span className="mono">{selectedConv.conversation_id.slice(0, 18)}</span>
                  </div>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span className={`pill ${selectedConv.automation_state}`}>
                    {selectedConv.automation_state === "human" ? t.humanMode : t.autoMode} · {t.versionLabel}{" "}
                    {selectedConv.automation_version}
                  </span>
                  {selectedConv.automation_state === "human" && (
                    <button
                      type="button"
                      className="btn primary"
                      disabled={busy}
                      onClick={() =>
                        void runAction(async () => {
                          await api(
                            `/api/conversations/${encodeURIComponent(selectedConv.conversation_id)}/handback`,
                            "POST",
                            { expected_automation_version: selectedConv.automation_version },
                          );
                          return locale === "nl"
                            ? "Gesprek expliciet teruggegeven aan automatische modus."
                            : "Conversation explicitly handed back to AUTO mode.";
                        })
                      }
                    >
                      {t.handbackAuto}
                    </button>
                  )}
                </div>
              </div>

              <div className="pane-scroll timeline">
                {selectedConv.timeline.map((item) =>
                  item.type === "audit" ? (
                    <div key={item.id} className="msg audit">
                      <strong>{item.title}</strong> · {item.body} ·{" "}
                      {new Date(item.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                    </div>
                  ) : (
                    <div
                      key={item.id}
                      className={`msg ${item.type} ${item.badge === "suppressed" ? "suppressed" : ""}`}
                    >
                      <div className="msg-head">
                        <span>{item.title}</span>
                        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                          {item.badge && <span className={`pill ${item.badge}`}>{item.badge.toUpperCase()}</span>}
                          <span>{new Date(item.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
                        </div>
                      </div>
                      <div className={`msg-body ${item.redacted ? "redacted" : ""}`}>{item.body}</div>
                    </div>
                  ),
                )}
              </div>

              <form className="composer" onSubmit={handleSendReply}>
                <div className="chip-row">
                  <button
                    type="button"
                    className={`chip ${composerMode === "reply" ? "active" : ""}`}
                    onClick={() => setComposerMode("reply")}
                  >
                    {t.composerModeReply}
                  </button>
                  <button
                    type="button"
                    className={`chip ${composerMode === "note" ? "active" : ""}`}
                    onClick={() => setComposerMode("note")}
                  >
                    {t.composerModeNote}
                  </button>
                </div>
                <div className="composer-row">
                  <input
                    type="text"
                    value={replyDraft}
                    onChange={(e) => setReplyDraft(e.target.value)}
                    disabled={
                      busy ||
                      (composerMode === "reply" &&
                        (selectedConv.automation_state !== "human" || !selectedConv.within_24h_window))
                    }
                    placeholder={
                      composerMode === "note"
                        ? t.composerPlaceholderNote
                        : !selectedConv.within_24h_window
                          ? t.composerWindowExpired
                          : selectedConv.automation_state === "human"
                            ? t.composerPlaceholderHuman
                            : t.composerPlaceholderAuto
                    }
                  />
                  <button
                    type="submit"
                    className={`btn ${composerMode === "note" ? "warn" : "primary"}`}
                    disabled={
                      busy ||
                      !replyDraft.trim() ||
                      (composerMode === "reply" &&
                        (selectedConv.automation_state !== "human" || !selectedConv.within_24h_window))
                    }
                  >
                    <Send size={13} />
                    {composerMode === "note" ? t.saveNote : t.sendReply}
                  </button>
                </div>
                <div className="composer-note">
                  <span className="pill simulated">{t.devSimulatedTag}</span>
                  <span>{t.simulatedNote}</span>
                </div>
              </form>
            </>
          )}
        </main>

        {/* RIGHT PANE: Worker Profile, Case Details & Lifecycle Actions */}
        <aside className="pane pane-inspector">
          {!selectedConv ? (
            <div style={{ padding: 16, color: "var(--muted)" }}>{t.selectConversation}</div>
          ) : (
            <div className="pane-scroll">
              <div className="inspector-section">
                <div className="section-label">{t.workerProfile}</div>
                <div style={{ fontWeight: 600, fontSize: 14 }}>{selectedConv.worker.name}</div>
                <div className="kv-grid">
                  <span className="kv-key">{t.siteLabel}</span>
                  <span className="kv-val">{selectedConv.worker.site}</span>
                  <span className="kv-key">{t.shiftLabel}</span>
                  <span className="kv-val">{selectedConv.worker.shift}</span>
                  <span className="kv-key">{t.windowLabel}</span>
                  <span className="kv-val">
                    <span className={`pill ${selectedConv.within_24h_window ? "auto" : "suppressed"}`}>
                      {selectedConv.within_24h_window ? t.windowOpen : t.windowClosed}
                    </span>
                  </span>
                  <span className="kv-key">{t.firstContactLabel}</span>
                  <span className="kv-val">
                    <span className={`pill ${selectedConv.first_contact_disclosed_at ? "teal" : ""}`}>
                      {selectedConv.first_contact_disclosed_at ? t.disclosedYes : t.disclosedNo}
                    </span>
                  </span>
                  <span className="kv-key">{t.lastInbound}</span>
                  <span className="kv-val">
                    {selectedConv.last_inbound_at
                      ? new Date(selectedConv.last_inbound_at).toLocaleTimeString()
                      : "—"}
                  </span>
                </div>
              </div>

              <div className="inspector-section">
                <div className="section-label">{t.activeCases}</div>

                {selectedConv.hidden_restricted_cases > 0 && (
                  <div className="rbac-notice" role="alert">
                    <ShieldAlert size={16} style={{ flexShrink: 0, marginTop: 1 }} />
                    <span>{t.restrictedBanner}</span>
                  </div>
                )}

                {selectedConv.cases.length === 0 ? (
                  <div style={{ fontSize: 13, color: "var(--muted)", marginTop: 8 }}>{t.noVisibleCases}</div>
                ) : (
                  selectedConv.cases.map((k) => (
                    <div key={k.case_id} className="case-block">
                      <div className="conv-row">
                        <strong style={{ fontSize: 13 }}>
                          {k.sup_id} · {k.queue}
                        </strong>
                        <span className={`pill ${k.state === "resolved" ? "auto" : "human"}`}>
                          {k.state.toUpperCase()} · v{k.version}
                        </span>
                      </div>

                      <div style={{ display: "flex", gap: 5, marginTop: 6, flexWrap: "wrap" }}>
                        {k.visibility === "restricted" && (
                          <span className="pill human">
                            <Lock size={10} /> {t.restrictedBadge}
                          </span>
                        )}
                        <span className={`pill ${k.severity === "urgent" ? "urgent" : ""}`}>{k.severity}</span>
                      </div>

                      <div className="kv-grid">
                        <span className="kv-key">{t.assignee}</span>
                        <span className="kv-val">{k.assignee ?? t.unassigned}</span>
                        {k.next_update_due && (
                          <>
                            <span className="kv-key">{t.dueLabel}</span>
                            <span className="kv-val">{new Date(k.next_update_due).toLocaleTimeString()}</span>
                          </>
                        )}
                      </div>

                      <div className="case-actions">
                        {k.state === "open" && (
                          <button
                            type="button"
                            className="btn warn"
                            disabled={busy}
                            onClick={() =>
                              void runAction(async () => {
                                await api(`/api/cases/${k.case_id}/claim`, "POST", { expected_version: k.version });
                                return locale === "nl"
                                  ? `Zaak ${k.sup_id} overgenomen (MENS-modus actief).`
                                  : `Claimed ${k.sup_id} — conversation switched to HUMAN mode.`;
                              })
                            }
                          >
                            <UserCheck size={13} />
                            {t.claimTakeover}
                          </button>
                        )}
                        {k.state === "claimed" && (
                          <button
                            type="button"
                            className="btn"
                            disabled={busy}
                            onClick={() =>
                              void runAction(async () => {
                                await api(`/api/cases/${k.case_id}/wait`, "POST", { expected_version: k.version });
                                return `${k.sup_id} moved to WAITING.`;
                              })
                            }
                          >
                            {t.waitCase}
                          </button>
                        )}
                        {(k.state === "claimed" || k.state === "waiting") && (
                          <button
                            type="button"
                            className="btn primary"
                            disabled={busy}
                            onClick={() =>
                              void runAction(async () => {
                                await api(`/api/cases/${k.case_id}/resolve`, "POST", { expected_version: k.version });
                                return `${k.sup_id} resolved with confirmed outcome.`;
                              })
                            }
                          >
                            {t.resolveCase}
                          </button>
                        )}
                        {k.state === "resolved" && (
                          <button
                            type="button"
                            className="btn"
                            disabled={busy}
                            onClick={() =>
                              void runAction(async () => {
                                await api(`/api/cases/${k.case_id}/reopen`, "POST", { expected_version: k.version });
                                return `${k.sup_id} reopened.`;
                              })
                            }
                          >
                            {t.reopenCase}
                          </button>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </aside>
      </div>

      {/* BOTTOM COLLAPSIBLE DEVELOPER TOOLS DRAWER */}
      <section className="devtools" aria-label={t.devTools}>
        <div
          className="devtools-header"
          role="button"
          tabIndex={0}
          onClick={() => setDevOpen((v) => !v)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") setDevOpen((v) => !v);
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Terminal size={14} color="var(--teal-dark)" />
            <strong style={{ fontSize: 12 }}>{t.devTools}</strong>
            <span className="pill teal">{t.devRealTag}</span>
            {workspace && (
              <span className="mono" style={{ color: "var(--muted)" }}>
                events={workspace.stats.events_total} · cases={workspace.stats.cases_visible}
                {workspace.stats.cases_restricted_hidden > 0
                  ? ` (+${workspace.stats.cases_restricted_hidden} hidden)`
                  : ""}{" "}
                · pending_replies={workspace.stats.replies_pending}
              </span>
            )}
          </div>
          {devOpen ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
        </div>

        {devOpen && (
          <div className="devtools-body">
            <div className="devtools-group">
              <div className="section-label">{t.devSimulator}</div>
              <div className="chip-row">
                {(
                  [
                    ["payslip", t.sendFaq],
                    ["missing_hours", t.sendPayroll],
                    ["safety", t.sendSafety],
                    ["pickup", t.sendPickup],
                    ["human", t.sendHuman],
                  ] as const
                ).map(([preset, label]) => (
                  <button
                    key={preset}
                    type="button"
                    className="btn"
                    disabled={busy}
                    onClick={() =>
                      void runAction(async () => {
                        const out = await api<{ label: string; webhook: { status: number; json: { outcome: string } } }>(
                          "/api/devtools/simulate-inbound",
                          "POST",
                          { preset },
                        );
                        return `Signed webhook HTTP ${out.webhook.status} (${out.webhook.json.outcome}) · ${out.label}`;
                      })
                    }
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="chip-row" style={{ marginTop: 4 }}>
                <button
                  type="button"
                  className="btn primary"
                  disabled={busy}
                  onClick={() =>
                    void runAction(async () => {
                      const out = await api<{ summary: { accepted: number; attempted: number } }>(
                        "/api/devtools/dispatch",
                        "POST",
                        {},
                      );
                      return `Dispatched ${out.summary.accepted} pending reply(s) via simulated outbound sender.`;
                    })
                  }
                >
                  {t.devDispatch}
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={busy || !workspace?.has_last_payload}
                  onClick={() =>
                    void runAction(async () => {
                      const out = await api<{ webhook: { status: number; json: { outcome: string } } }>(
                        "/api/devtools/simulate-inbound",
                        "POST",
                        { replay: true },
                      );
                      return `Replayed last signed webhook -> HTTP ${out.webhook.status} (${out.webhook.json.outcome}) · 0 duplicates`;
                    })
                  }
                >
                  <RefreshCw size={12} />
                  {t.devReplay}
                </button>
                <button
                  type="button"
                  className={`btn ${workspace?.automation_control.automation_enabled ? "warn" : "primary"}`}
                  disabled={busy || !workspace}
                  onClick={() =>
                    void runAction(async () => {
                      const next = !workspace!.automation_control.automation_enabled;
                      await api("/api/controls/automation", "POST", {
                        automation_enabled: next,
                        expected_version: workspace!.automation_control.version,
                      });
                      return next
                        ? "Global automation Kill Switch resumed (Auto ON)."
                        : "Global automation Kill Switch activated (Auto PAUSED — FAQ dispatch held).";
                    })
                  }
                >
                  {workspace?.automation_control.automation_enabled ? t.toggleKillSwitchOff : t.toggleKillSwitchOn}
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={busy || !selectedConv}
                  onClick={() =>
                    void runAction(async () => {
                      await api("/api/devtools/expire-window", "POST", {
                        conversation_id: selectedConv!.conversation_id,
                      });
                      return "Simulated >24h window expiry on selected conversation (free-form replies locked).";
                    })
                  }
                >
                  {t.simulateWindowExpiry}
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() =>
                    void runAction(async () => {
                      await api("/api/devtools/reset", "POST", { seed: true });
                      return "Disposable PostgreSQL reset and re-seeded with synthetic demo scenario.";
                    })
                  }
                >
                  {t.devSeed}
                </button>
                <button
                  type="button"
                  className="btn danger"
                  disabled={busy}
                  onClick={() =>
                    void runAction(async () => {
                      await api("/api/devtools/reset", "POST", { seed: false });
                      return "Disposable PostgreSQL reset to empty schema.";
                    })
                  }
                >
                  {t.devEmpty}
                </button>
              </div>
            </div>

            <div className="devtools-group">
              <div className="section-label">{t.devAudit}</div>
              <div className="audit-list">
                {workspace?.audits.length ? (
                  workspace.audits.slice(0, 6).map((a) => (
                    <div key={a.audit_id} className="audit-row">
                      <span>
                        <strong>{a.action}</strong> <span style={{ color: "var(--muted)" }}>({a.entity_kind})</span>
                      </span>
                      <span className="mono" style={{ color: "var(--muted)" }}>
                        {a.actor} · rev {a.revision ?? "-"}
                      </span>
                    </div>
                  ))
                ) : (
                  <div style={{ fontSize: 12, color: "var(--muted)" }}>No audit rows yet.</div>
                )}
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
