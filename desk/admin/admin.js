// Admin Dashboard Step 3 — Strictly Read-Only System Health UI.
// Issues strictly HTTP GET /api/admin/health (read-only, zero mutations).
// Plain EN/NL copy matching the Worker Desk COPY style; zero raw IDs or secrets on screen.
(() => {
  const COPY = {
    en: {
      heading: "System Health",
      subtitle: "Read-only overview of what this server can inspect directly",
      readOnly: "Read-only",
      tabHealth: "System Health",
      tabMirror: "Chat Mirror (Read-only)",
      refresh: "Refresh",
      deskLink: "Worker Desk",
      logout: "Log out",
      loading: "Loading health status…",
      checkedPrefix: "Checked",
      loadError: "Could not load health status. Refresh to try again.",
      mirrorLoadError: "Could not load conversations. Refresh to try again.",
      cardConversations: "Conversations & Cases",
      convTotal: "Total conversations",
      convBotOnly: "Bot-only (no case)",
      convAutoHuman: "Auto / Human",
      convFailed: "With failed replies",
      convCasesTotal: "Total cases",
      convCasesStates: "Cases by state",
      mirrorTitle: "Read-only Chat Mirror",
      mirrorBanner: "Read-only admin audit view — exact worker timeline and Bot/LLM trace. No replies or edits can be made here.",
      mirrorFilterAll: "All",
      mirrorFilterBotOnly: "Bot-only",
      mirrorFilterFailed: "Failed reply",
      mirrorFilterCases: "With case",
      mirrorFilterSolved: "Solved",
      mirrorSolved: "Solved",
      mirrorBack: "Back to list",
      mirrorEmpty: "No conversations match this filter.",
      mirrorSelectPrompt: "Select a conversation on the left to inspect its exact chat timeline and Bot/LLM trace.",
      mirrorTraceTitle: "Bot / LLM decision trace",
      mirrorTraceEmpty: "No automated decisions recorded for this conversation.",
      mirrorCasesTitle: "Linked cases",
      mirrorNoCases: "No cases (bot-only conversation).",
      mirrorRestrictedPreview: "Restricted queue — open conversation to inspect",
      mirrorSourceRules: "Rules",
      mirrorSourceModel: "Model",
      mirrorSourceUnknown: "System",
      llmModeShadow: "Shadow",
      llmModeOn: "Model",
      llmApplied: "Applied",
      llmNeedsIntake: "Needs intake",
      llmReasonLabels: {
        matched_approved_card: "Matched approved card",
        no_matching_card: "No matching card",
        ambiguous_intent_needs_intake: "Needs clarification",
        personal_dispute_or_request: "Personal case / dispute",
        safety_escalation: "Safety escalation (112)",
        sick_privacy_escalation: "Sick / welfare privacy",
        human_requested: "Worker asked for human",
        non_english_escalation: "Non-English escalation",
        attachment_escalation: "Attachment escalation",
        pii_escalation: "Sensitive data (PII)",
        greeting_only: "Greeting only",
        prompt_injection_blocked: "Prompt injection blocked",
        out_of_scope_topic: "Out-of-scope topic",
      },
      mirrorBotOnly: "Bot-only",
      mirrorFailed: "Failed reply",
      mirrorModeAuto: "Bot handling",
      mirrorModeHuman: "Staff answering",
      mirrorErrPrefix: "Error",
      mirrorAttachment: "Attachment sent",
      mirrorKinds: {
        start_command: "Start",
        worker_command: "Command",
        worker: "Worker",
        disclosure: "Intro",
        faq: "FAQ",
        callback_solved: "Solved",
        acknowledgment: "Ack",
        safety: "Safety 112",
        follow_up: "Intake",
        optout: "Opt-out",
        staff_reply: "Staff",
      },
      mirrorStates: {
        pending: "Queued",
        sending: "Sending",
        accepted: "Sent",
        sent: "Sent",
        delivered: "Delivered",
        read: "Read",
        failed: "Failed",
        unknown: "Unconfirmed",
        suppressed: "Stopped",
      },
      statusOk: "Healthy",
      statusWarn: "Attention",
      statusErr: "Issue",
      statusOff: "Off",
      statusDisabled: "Disabled",
      statusInactive: "Inactive",
      statusOn: "On",
      statusPaused: "Paused",
      statusUnavailable: "Unavailable",
      yes: "Yes",
      no: "No",
      none: "None",
      notRecorded: "Not recorded locally",
      notConfigured: "Not configured",
      cardDeploy: "Deploy & Runtime",
      deployedSha: "Deployed build",
      environment: "Environment",
      runtime: "Node runtime",
      uptime: "Uptime",
      cardServices: "Local Services",
      deskApp: "Desk web app",
      postgres: "PostgreSQL database",
      telegramLocal: "Telegram webhook listener",
      wahaLocal: "WAHA bridge listener",
      cardWebhook: "Telegram Webhook",
      webhookUrl: "Webhook target",
      pendingUpdates: "Pending updates",
      lastError: "Last error",
      lastErrorAt: "Last error time",
      cardTransports: "Transports",
      whatsappTransport: "WhatsApp transport",
      telegramChannel: "Telegram channel",
      botHandle: "Bot handle",
      metaConfig: "Meta Cloud config",
      cardMigrations: "Database Migrations",
      migApplied: "Applied",
      migPending: "Pending",
      cardBot: "Automatic Replies (Bot)",
      botState: "Bot status",
      lastUpdated: "Last updated",
      cardClassifier: "Classifier (Stage 2)",
      clsMode: "Mode",
      clsModeOff: "Off",
      clsModeShadow: "Shadow",
      clsModeOn: "On",
      clsModel: "Model",
      clsLatency: "Last latency",
      clsLastError: "Last error",
      clsCalls: "Calls",
      llmBadgeOff: "LLM OFF",
      llmBadgeShadow: "LLM SHADOW",
      llmBadgeOn: "LLM ON",
      llmPanelTitle: "LLM Status",
      llmInspectBtn: "Open LLM status panel",
      llmClose: "Close",
      llmPanelNote: "Read-only environment overview from durable understanding traces (zero worker text or PII).",
      llmEmptyOffTitle: "LLM is OFF — no traces yet",
      llmEmptyOffBody: "Local Qwen is not connected to this VPS. Automated replies use deterministic fixed rules only.",
      llmEmptyOfflineTitle: "Local PC Qwen bridge is OFFLINE",
      llmEmptyOfflineBody: "No fresh heartbeat from the PC daemon. Worker messages use deterministic fallback only (fail-closed).",
      llmEmptyIdleTitle: "No LLM traces recorded yet",
      llmEmptyIdleBody: "Waiting for eligible unmatched English messages in this environment.",
      llmBridgeStatus: "PC Bridge",
      llmBridgeOnline: "PC Online",
      llmBridgeOffline: "PC Offline",
      llmLastHeartbeat: "Last heartbeat",
      llmProviderModel: "Provider / Model",
      llmLastTrace: "Last trace",
      llmLatencyAvgP95: "Latency avg / p95",
      llmErrorsTimeouts: "Errors / Timeouts",
      llmCardHitPct: "Card hit %",
      llmFallbackPct: "Human fallback %",
      llmRecentTitle: "Recent redacted actions",
      llmRecentEmpty: "No redacted LLM actions recorded yet.",
      llmColTime: "Time",
      llmColMode: "Mode",
      llmColType: "Type",
      llmColTarget: "Card / SUP",
      llmColApplied: "Applied",
      llmColLatency: "Latency",
      llmColError: "Error",
      cardIntake: "Worker Intake",
      intakeFlag: "Intake feature",
      intakeActive: "Active sessions",
      intakeCompleted: "Completed",
      intakeTimedOut: "Timed out",
      intakeTakeover: "Stopped by claim",
      intakeSkipped: "Skipped by worker",
      intakePreempted: "Escalated by safety/policy",
      cardDispatch: "Outbound Dispatch",
      dispTimer: "Timer",
      dispQueueDepth: "Pending queue depth",
      dispOldestLag: "Oldest pending lag",
      dispDeadLetter: "Dead-letter (failed)",
      dispDeadLetterByCh: "Dead-letter by channel",
      dispLastTick: "Last tick",
      dispLastError: "Last dispatch error",
      cardFaq: "FAQ Sync State",
      faqTable: "FAQ store",
      faqCurrentEnv: "Cards in this environment",
      faqServable: "Live servable",
      faqDraft: "Draft",
      faqRetired: "Retired",
      faqConflicts: "Conflicts",
      faqExpiringSoon: "Expiring within 30 days",
      faqExpired: "Expired (not served)",
      faqByEnv: "Cards by environment",
      cardErrors: "Recent Delivery Errors",
      failedOutbox: "Failed replies",
      failedByCh: "Failed by channel",
      unknownOutbox: "Unconfirmed replies",
      lastFailedAt: "Latest delivery issue",
      telegramErr: "Telegram API error",
      cardRefs: "Logs, Tests & Merge State",
      repoLink: "Repository & commits (GitHub)",
      actionsLink: "Test runs & CI evidence (GitHub Actions)",
      pullsLink: "Pull requests & merge state (GitHub)",
      logsLink: "External logs dashboard",
      logsNote: "Container logs, sibling Docker containers, and remote main SHA are checked on the host and not queried from inside this container.",
      footerNote: "Read-only admin view · No settings can be changed from this page.",
    },
    nl: {
      heading: "Systeemstatus",
      subtitle: "Alleen-lezen overzicht van wat deze server direct kan controleren",
      readOnly: "Alleen-lezen",
      tabHealth: "Systeemstatus",
      tabMirror: "Gespreksspiegel (alleen-lezen)",
      refresh: "Vernieuwen",
      deskLink: "Worker Desk",
      logout: "Uitloggen",
      loading: "Systeemstatus laden…",
      checkedPrefix: "Gecontroleerd",
      loadError: "Kon de systeemstatus niet laden. Vernieuw om opnieuw te proberen.",
      mirrorLoadError: "Kon gesprekken niet laden. Vernieuw om opnieuw te proberen.",
      cardConversations: "Gesprekken & Zaken",
      convTotal: "Totaal gesprekken",
      convBotOnly: "Alleen bot (geen zaak)",
      convAutoHuman: "Bot / Medewerker",
      convFailed: "Met mislukte antwoorden",
      convCasesTotal: "Totaal zaken",
      convCasesStates: "Zaken per status",
      mirrorTitle: "Alleen-lezen gespreksspiegel",
      mirrorBanner: "Alleen-lezen beheerweergave — exacte chat-tijdlijn en Bot/LLM-besluitspoor. Hier kunnen geen berichten of wijzigingen worden verstuurd.",
      mirrorFilterAll: "Alles",
      mirrorFilterBotOnly: "Alleen bot",
      mirrorFilterFailed: "Mislukt antwoord",
      mirrorFilterCases: "Met zaak",
      mirrorFilterSolved: "Opgelost",
      mirrorSolved: "Opgelost",
      mirrorBack: "Terug naar lijst",
      mirrorEmpty: "Geen gesprekken voor dit filter.",
      mirrorSelectPrompt: "Kies links een gesprek om de exacte tijdlijn en het Bot/LLM-besluitspoor te bekijken.",
      mirrorTraceTitle: "Bot / LLM-besluitspoor",
      mirrorTraceEmpty: "Geen geautomatiseerde besluiten vastgelegd voor dit gesprek.",
      mirrorCasesTitle: "Gekoppelde zaken",
      mirrorNoCases: "Geen zaken (alleen-bot gesprek).",
      mirrorRestrictedPreview: "Beperkt team — open gesprek om te bekijken",
      mirrorSourceRules: "Regels",
      mirrorSourceModel: "Model",
      mirrorSourceUnknown: "Systeem",
      llmModeShadow: "Schaduw",
      llmModeOn: "Model",
      llmApplied: "Toegepast",
      llmNeedsIntake: "Intake nodig",
      llmReasonLabels: {
        matched_approved_card: "Goedgekeurde kaart gevonden",
        no_matching_card: "Geen passende kaart",
        ambiguous_intent_needs_intake: "Verduidelijking nodig",
        personal_dispute_or_request: "Persoonlijke zaak / geschil",
        safety_escalation: "Veiligheidsmelding (112)",
        sick_privacy_escalation: "Ziekte / privacy-escalatie",
        human_requested: "Medewerker vraagt om medewerker",
        non_english_escalation: "Niet-Engels doorgestuurd",
        attachment_escalation: "Bijlage doorgestuurd",
        pii_escalation: "Gevoelige gegevens (PII)",
        greeting_only: "Alleen begroeting",
        prompt_injection_blocked: "Prompt-injectie geblokkeerd",
        out_of_scope_topic: "Onderwerp buiten bereik",
      },
      mirrorBotOnly: "Alleen bot",
      mirrorFailed: "Mislukt antwoord",
      mirrorModeAuto: "Bot actief",
      mirrorModeHuman: "Medewerker actief",
      mirrorErrPrefix: "Fout",
      mirrorAttachment: "Bijlage verstuurd",
      mirrorKinds: {
        start_command: "Start",
        worker_command: "Commando",
        worker: "Medewerker",
        disclosure: "Intro",
        faq: "FAQ",
        callback_solved: "Opgelost",
        acknowledgment: "Bevestiging",
        safety: "Veiligheid 112",
        follow_up: "Intake",
        optout: "Afgemeld",
        staff_reply: "Medewerker",
      },
      mirrorStates: {
        pending: "In wachtrij",
        sending: "Versturen",
        accepted: "Verstuurd",
        sent: "Verstuurd",
        delivered: "Afgeleverd",
        read: "Gelezen",
        failed: "Mislukt",
        unknown: "Onbevestigd",
        suppressed: "Gestopt",
      },
      statusOk: "Gezond",
      statusWarn: "Let op",
      statusErr: "Storing",
      statusOff: "Uit",
      statusDisabled: "Uitgeschakeld",
      statusInactive: "Inactief",
      statusOn: "Aan",
      statusPaused: "Gepauzeerd",
      statusUnavailable: "Niet beschikbaar",
      yes: "Ja",
      no: "Nee",
      none: "Geen",
      notRecorded: "Niet lokaal vastgelegd",
      notConfigured: "Niet ingesteld",
      cardDeploy: "Uitrol & Runtime",
      deployedSha: "Uitgerolde versie",
      environment: "Omgeving",
      runtime: "Node-versie",
      uptime: "Looptijd",
      cardServices: "Lokale Services",
      deskApp: "Desk webapp",
      postgres: "PostgreSQL database",
      telegramLocal: "Telegram webhook-service",
      wahaLocal: "WAHA bridge-service",
      cardWebhook: "Telegram Webhook",
      webhookUrl: "Webhook-doel",
      pendingUpdates: "Wachtende updates",
      lastError: "Laatste fout",
      lastErrorAt: "Tijdstip laatste fout",
      cardTransports: "Kanalen",
      whatsappTransport: "WhatsApp-koppeling",
      telegramChannel: "Telegram-kanaal",
      botHandle: "Bot-naam",
      metaConfig: "Meta Cloud-instellingen",
      cardMigrations: "Databasemigraties",
      migApplied: "Toegepast",
      migPending: "Openstaand",
      cardBot: "Automatische Antwoorden (Bot)",
      botState: "Bot-status",
      lastUpdated: "Laatst bijgewerkt",
      cardClassifier: "Classificatie (Fase 2)",
      clsMode: "Modus",
      clsModeOff: "Uit",
      clsModeShadow: "Schaduw",
      clsModeOn: "Aan",
      clsModel: "Model",
      clsLatency: "Laatste reactietijd",
      clsLastError: "Laatste fout",
      clsCalls: "Aanroepen",
      llmBadgeOff: "LLM UIT",
      llmBadgeShadow: "LLM SCHADUW",
      llmBadgeOn: "LLM AAN",
      llmPanelTitle: "LLM-status",
      llmInspectBtn: "Open LLM-statuspaneel",
      llmClose: "Sluiten",
      llmPanelNote: "Alleen-lezen overzicht uit opgeslagen understanding-traces (geen medewerkertekst of PII).",
      llmEmptyOffTitle: "LLM staat UIT — nog geen traces",
      llmEmptyOffBody: "Lokale Qwen is niet gekoppeld aan deze VPS. Automatische antwoorden gebruiken alleen vaste regels.",
      llmEmptyOfflineTitle: "Lokale pc Qwen-bridge is OFFLINE",
      llmEmptyOfflineBody: "Geen recente heartbeat van de pc-daemon. Berichten vallen veilig terug op vaste regels.",
      llmEmptyIdleTitle: "Nog geen LLM-traces opgeslagen",
      llmEmptyIdleBody: "Wacht op geschikte niet-herkende Engelse berichten in deze omgeving.",
      llmBridgeStatus: "PC-bridge",
      llmBridgeOnline: "PC Online",
      llmBridgeOffline: "PC Offline",
      llmLastHeartbeat: "Laatste heartbeat",
      llmProviderModel: "Provider / Model",
      llmLastTrace: "Laatste trace",
      llmLatencyAvgP95: "Reactietijd gem. / p95",
      llmErrorsTimeouts: "Fouten / Timeouts",
      llmCardHitPct: "Kaartmatch %",
      llmFallbackPct: "Naar medewerker %",
      llmRecentTitle: "Recente geanonimiseerde acties",
      llmRecentEmpty: "Nog geen geanonimiseerde LLM-acties opgeslagen.",
      llmColTime: "Tijd",
      llmColMode: "Modus",
      llmColType: "Type",
      llmColTarget: "Kaart / SUP",
      llmColApplied: "Toegepast",
      llmColLatency: "Tijd (ms)",
      llmColError: "Fout",
      cardIntake: "Intake-gesprekken",
      intakeFlag: "Intake-functie",
      intakeActive: "Actieve sessies",
      intakeCompleted: "Afgerond",
      intakeTimedOut: "Verlopen (15 min)",
      intakeTakeover: "Gestopt bij oppakken",
      intakeSkipped: "Overgeslagen door medewerker",
      intakePreempted: "Doorgezet door beleid",
      cardDispatch: "Uitgaande Verzending",
      dispTimer: "Timer",
      dispQueueDepth: "Wachtrij (in afwachting)",
      dispOldestLag: "Oudste vertraging",
      dispDeadLetter: "Mislukt (dead-letter)",
      dispDeadLetterByCh: "Mislukt per kanaal",
      dispLastTick: "Laatste cyclus",
      dispLastError: "Laatste verzendfout",
      cardFaq: "FAQ-synchronisatie",
      faqTable: "FAQ-opslag",
      faqCurrentEnv: "Kaarten in deze omgeving",
      faqServable: "Live actief",
      faqDraft: "Concept",
      faqRetired: "Uit gebruik",
      faqConflicts: "Conflicten",
      faqExpiringSoon: "Verloopt binnen 30 dagen",
      faqExpired: "Verlopen (niet verstuurd)",
      faqByEnv: "Kaarten per omgeving",
      cardErrors: "Recente Bezorgfouten",
      failedOutbox: "Mislukte antwoorden",
      failedByCh: "Mislukt per kanaal",
      unknownOutbox: "Onbevestigde antwoorden",
      lastFailedAt: "Laatste bezorgprobleem",
      telegramErr: "Telegram API-fout",
      cardRefs: "Logs, Tests & Mergestatus",
      repoLink: "Repository & commits (GitHub)",
      actionsLink: "Testruns & CI-bewijs (GitHub Actions)",
      pullsLink: "Pull requests & mergestatus (GitHub)",
      logsLink: "Extern log-overzicht",
      logsNote: "Containerlogs, overige Docker-containers en de externe main-versie worden op de host gecontroleerd en niet vanuit deze container opgehaald.",
      footerNote: "Alleen-lezen beheeroverzicht · Op deze pagina kan niets worden gewijzigd.",
    },
  };

  let lang = "en";
  let activeView = "health";
  let lastData = null;
  let llmDrawerOpen = false;
  let mirrorListData = null;
  let mirrorDetailData = null;
  let selectedConvId = null;
  let mirrorFilter = "all";
  let mirrorMobileOpen = false;

  const $ = (s) => document.querySelector(s);
  const L = () => COPY[lang] || COPY.en;
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  function badge(kind, text) {
    return `<span class="adm-badge adm-badge-${kind}">${esc(text)}</span>`;
  }

  function formatUptime(sec) {
    const s = Math.max(0, Number(sec) || 0);
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (d > 0) return `${d}d ${h}h ${m}m`;
    if (h > 0) return `${h}h ${m}m`;
    return `${m}m ${s % 60}s`;
  }

  function formatTime(iso) {
    if (!iso) return L().none;
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return L().none;
    return d.toLocaleString();
  }

  function serviceBadge(status, extra) {
    const t = L();
    if (status === "ok") return badge("ok", extra ? `${t.statusOk} (${extra})` : t.statusOk);
    if (status === "disabled") return badge("muted", t.statusDisabled);
    if (status === "inactive") return badge("muted", t.statusInactive);
    return badge("err", extra ? `${t.statusErr} (${extra})` : t.statusErr);
  }

  function renderStaticChrome() {
    const t = L();
    document.documentElement.lang = lang;
    $("#admHeading").textContent = t.heading;
    $("#admSubtitle").textContent = t.subtitle;
    $("#admRoBadge").textContent = t.readOnly;
    const tabHealth = $("#admTabHealth");
    if (tabHealth) {
      tabHealth.textContent = t.tabHealth;
      tabHealth.setAttribute("aria-pressed", String(activeView === "health"));
    }
    const tabMirror = $("#admTabMirror");
    if (tabMirror) {
      tabMirror.textContent = t.tabMirror;
      tabMirror.setAttribute("aria-pressed", String(activeView === "mirror"));
    }
    $("#admRefreshBtn").textContent = t.refresh;
    const deskLink = $("#admDeskLink");
    if (deskLink) deskLink.textContent = t.deskLink;
    const logoutBtn = $("#admLogoutBtn");
    if (logoutBtn) logoutBtn.textContent = t.logout;
    $("#admFooter").textContent = t.footerNote;
    document.querySelectorAll("[data-lang]").forEach((b) => {
      b.setAttribute("aria-pressed", String(b.dataset.lang === lang));
    });
    renderLlmStatusChrome();
  }

  function resolveLlmSnapshot(data) {
    if (data && data.llm_status) return data.llm_status;
    const cls = (data && data.classifier) || { mode: "off", provider: "none", model: null, timeout_ms: 8000, last_error: null, last_called_at: null };
    const mode = cls.mode || "off";
    return {
      mode,
      health: mode === "off" ? "off" : cls.last_error ? "error" : "ok",
      provider: cls.provider || "none",
      model: cls.model || null,
      timeout_ms: cls.timeout_ms || 8000,
      table_present: true,
      traces_total: 0,
      last_trace_at: cls.last_called_at || null,
      latency_avg_ms: null,
      latency_p95_ms: null,
      errors_total: 0,
      timeouts_total: 0,
      card_hit_count: 0,
      card_hit_pct: null,
      human_fallback_count: 0,
      human_fallback_pct: null,
      recent_actions: [],
      empty_state_reason: mode === "off" ? "classifier_off_no_vps_model" : "no_traces_yet",
    };
  }

  function renderLlmStatusChrome() {
    const t = L();
    const snap = resolveLlmSnapshot(lastData);
    const mode = snap.mode || "off";
    const health = snap.health || (mode === "off" ? "off" : "ok");
    const badgeLabel = mode === "on" ? t.llmBadgeOn : mode === "shadow" ? t.llmBadgeShadow : t.llmBadgeOff;
    const dotCls = health === "error" ? "is-err" : health === "warn" ? "is-warn" : health === "ok" ? "is-ok" : "is-off";

    const btn = $("#admLlmBtn");
    if (btn) {
      btn.innerHTML = `<i class="adm-llm-dot ${dotCls}" aria-hidden="true"></i><span>${esc(badgeLabel)}</span>`;
      btn.setAttribute("aria-expanded", String(llmDrawerOpen));
    }

    const drawer = $("#admLlmDrawer");
    if (!drawer) return;
    drawer.hidden = !llmDrawerOpen;
    if (!llmDrawerOpen) {
      drawer.innerHTML = "";
      return;
    }

    const providerModel = snap.model
      ? `${snap.provider} / ${snap.model}`
      : snap.provider && snap.provider !== "none"
        ? snap.provider
        : t.notConfigured;
    const latencyText = snap.latency_avg_ms != null && snap.latency_p95_ms != null
      ? `${snap.latency_avg_ms} ms / ${snap.latency_p95_ms} ms`
      : "—";
    const hitText = snap.card_hit_pct != null ? `${snap.card_hit_pct}% (${snap.card_hit_count}/${snap.traces_total})` : "—";
    const fbText = snap.human_fallback_pct != null ? `${snap.human_fallback_pct}% (${snap.human_fallback_count}/${snap.traces_total})` : "—";
    const bridge = snap.bridge && snap.bridge.configured ? snap.bridge : null;
    const bridgeStatusHtml = bridge
      ? `<div class="adm-llm-stat" data-llm-bridge-state="${bridge.online ? "online" : "offline"}">
          <small>${esc(t.llmBridgeStatus)}</small>
          <b class="adm-llm-bridge-val"><i class="adm-llm-dot ${bridge.online ? "is-ok" : "is-err"}" aria-hidden="true"></i>${esc(bridge.online ? t.llmBridgeOnline : t.llmBridgeOffline)}${bridge.worker_id ? ` · ${esc(bridge.worker_id)}` : ""}</b>
        </div>
        <div class="adm-llm-stat">
          <small>${esc(t.llmLastHeartbeat)}</small>
          <b>${esc(bridge.last_heartbeat_at ? formatTime(bridge.last_heartbeat_at) : "—")}</b>
        </div>`
      : "";
    const emptyHtml = snap.empty_state_reason === "classifier_off_no_vps_model"
      ? `<div class="adm-llm-empty" data-llm-empty="off"><b>${esc(t.llmEmptyOffTitle)}</b>${esc(t.llmEmptyOffBody)}</div>`
      : bridge && !bridge.online
        ? `<div class="adm-llm-empty is-offline" data-llm-empty="offline"><b>${esc(t.llmEmptyOfflineTitle)}</b>${esc(t.llmEmptyOfflineBody)}</div>`
        : snap.empty_state_reason === "no_traces_yet"
          ? `<div class="adm-llm-empty" data-llm-empty="idle"><b>${esc(t.llmEmptyIdleTitle)}</b>${esc(t.llmEmptyIdleBody)}</div>`
          : "";
    const actions = Array.isArray(snap.recent_actions) ? snap.recent_actions : [];
    const feedHtml = actions.length > 0
      ? `<div class="adm-llm-feed-wrap"><table class="adm-llm-feed">
          <thead><tr>
            <th>${esc(t.llmColTime)}</th><th>${esc(t.llmColMode)}</th><th>${esc(t.llmColType)}</th>
            <th>${esc(t.llmColTarget)}</th><th>${esc(t.llmColApplied)}</th><th>${esc(t.llmColLatency)}</th><th>${esc(t.llmColError)}</th>
          </tr></thead>
          <tbody>${actions.map((a) => `<tr>
            <td data-label="${esc(t.llmColTime)}">${esc(formatTime(a.created_at))}</td>
            <td data-label="${esc(t.llmColMode)}">${esc(a.mode === "on" ? t.clsModeOn : t.clsModeShadow)}</td>
            <td data-label="${esc(t.llmColType)}">${esc(a.msg_type || "—")}</td>
            <td data-label="${esc(t.llmColTarget)}">${esc(a.card_id || a.sup_id || "—")}</td>
            <td data-label="${esc(t.llmColApplied)}">${esc(a.applied ? t.yes : t.no)}</td>
            <td data-label="${esc(t.llmColLatency)}">${esc(`${a.latency_ms} ms`)}</td>
            <td data-label="${esc(t.llmColError)}" class="${a.error_code ? "adm-llm-err-cell" : ""}">${esc(a.error_code || "—")}</td>
          </tr>`).join("")}</tbody>
        </table></div>`
      : `<p class="adm-note">${esc(t.llmRecentEmpty)}</p>`;

    drawer.innerHTML = `
      <div class="adm-drawer-panel" role="dialog" aria-modal="true" aria-label="${esc(t.llmPanelTitle)}">
        <div class="adm-drawer-head">
          <div class="adm-drawer-head-l">
            <i class="adm-llm-dot ${dotCls}" aria-hidden="true"></i>
            <h2>${esc(t.llmPanelTitle)}</h2>
            ${badge(health === "ok" ? "ok" : health === "warn" ? "warn" : health === "error" ? "err" : "muted", badgeLabel)}
          </div>
          <div class="adm-drawer-head-r">
            <button type="button" class="adm-drawer-btn" data-adm-llm-act="refresh">${esc(t.refresh)}</button>
            <button type="button" class="adm-drawer-btn" data-adm-llm-act="close">${esc(t.llmClose)}</button>
          </div>
        </div>
        <p class="adm-note">${esc(t.llmPanelNote)}</p>
        ${emptyHtml}
        <div class="adm-llm-grid">
          ${bridgeStatusHtml}
          <div class="adm-llm-stat"><small>${esc(t.llmProviderModel)}</small><b>${esc(providerModel)}</b></div>
          <div class="adm-llm-stat"><small>${esc(t.llmLastTrace)}</small><b>${esc(snap.last_trace_at ? formatTime(snap.last_trace_at) : "—")}</b></div>
          <div class="adm-llm-stat"><small>${esc(t.llmLatencyAvgP95)}</small><b>${esc(latencyText)}</b></div>
          <div class="adm-llm-stat"><small>${esc(t.llmErrorsTimeouts)}</small><b>${esc(`${snap.errors_total} / ${snap.timeouts_total}`)}</b></div>
          <div class="adm-llm-stat"><small>${esc(t.llmCardHitPct)}</small><b>${esc(hitText)}</b></div>
          <div class="adm-llm-stat"><small>${esc(t.llmFallbackPct)}</small><b>${esc(fbText)}</b></div>
        </div>
        <div>
          <h3 style="margin:0 0 8px;font-size:13px">${esc(t.llmRecentTitle)}</h3>
          ${feedHtml}
        </div>
      </div>`;
  }

  function renderCards(data) {
    const t = L();
    $("#admChecked").textContent = `${t.checkedPrefix}: ${formatTime(data.checked_at)}`;

    const svcs = data.services;
    const allServicesOk =
      svcs.desk.status === "ok" &&
      svcs.postgres.status === "ok" &&
      svcs.telegram_webhook.status !== "error" &&
      svcs.waha_bridge.status !== "error";

    const wh = data.telegram_webhook_info;
    const whBadge =
      wh.status === "disabled"
        ? badge("muted", t.statusDisabled)
        : wh.status === "unconfigured"
          ? badge("warn", t.notConfigured)
          : wh.status === "ok" && wh.url_configured && !wh.has_last_error
            ? badge("ok", t.statusOk)
            : badge("err", t.statusErr);

    const mig = data.migrations;
    const migBadge = mig.pending_count === 0 && mig.applied_count > 0 ? badge("ok", t.statusOk) : badge("warn", `${mig.pending_count} ${t.migPending}`);

    const bot = data.bot;
    const botBadge =
      bot.status === "on"
        ? badge("ok", t.statusOn)
        : bot.status === "paused"
          ? badge("warn", t.statusPaused)
          : badge("err", t.statusUnavailable);

    const cls = data.classifier || {
      mode: "off",
      provider: "none",
      model: null,
      timeout_ms: 8000,
      calls_total: 0,
      shadow_calls_total: 0,
      applied_faq_total: 0,
      fallback_total: 0,
      last_outcome: null,
      last_latency_ms: null,
      last_error: null,
      last_called_at: null,
    };
    const clsModeText = cls.mode === "on" ? t.clsModeOn : cls.mode === "shadow" ? t.clsModeShadow : t.clsModeOff;
    const clsBadge = cls.last_error
      ? badge("warn", clsModeText)
      : cls.mode === "on"
        ? badge("ok", clsModeText)
        : badge("muted", clsModeText);

    const intake = data.intake || {
      enabled: false,
      table_present: false,
      active_sessions: 0,
      completed_total: 0,
      timed_out_total: 0,
      stopped_by_takeover_total: 0,
      stopped_by_worker_total: 0,
      preempted_total: 0,
    };
    const intakeBadge = !intake.enabled
      ? badge("muted", t.statusOff)
      : intake.table_present
        ? badge("ok", t.statusOn)
        : badge("warn", t.statusUnavailable);

    const disp = data.dispatch || {
      status: "unavailable",
      timer_running: false,
      interval_ms: 30000,
      pending_queue_depth: null,
      oldest_pending_lag_seconds: null,
      dead_letter_failed_count: null,
      unknown_count: null,
      ticks_total: 0,
      skipped_overlaps_total: 0,
      last_tick_at: null,
      last_tick_duration_ms: null,
      last_error: null,
    };
    const dispUnavailable = disp.status !== "ok";
    const dispBadge = dispUnavailable
      ? badge("err", t.statusUnavailable)
      : disp.last_error || (disp.dead_letter_failed_count ?? 0) > 0
        ? badge("warn", t.statusWarn)
        : disp.timer_running
          ? badge("ok", `${Math.round(disp.interval_ms / 1000)}s`)
          : badge("muted", t.statusOff);

    const faq = data.faq_sync;
    const faqExpired = Number(faq.expired_cards_count ?? 0);
    const faqExpiringSoon = Number(faq.expiring_within_30d_count ?? 0);
    const faqBadge = !faq.table_present
      ? badge("err", t.statusUnavailable)
      : faq.conflicts_count > 0
        ? badge("warn", `${faq.conflicts_count} ${t.faqConflicts}`)
        : faqExpired > 0
          ? badge("warn", `${faqExpired} ${t.faqExpired}`)
          : faqExpiringSoon > 0
            ? badge("warn", `${faqExpiringSoon} ${t.faqExpiringSoon}`)
            : badge("ok", `${faq.servable_cards}/${faq.total_cards}`);

    const errs = data.recent_errors;
    const errUnavailable = errs.status !== "ok";
    const errTotal = errUnavailable
      ? null
      : (errs.failed_outbox_count ?? 0) + (errs.unknown_outbox_count ?? 0) + (errs.telegram_last_error ? 1 : 0);
    const errBadge = errUnavailable
      ? badge("err", t.statusUnavailable)
      : errTotal === 0
        ? badge("ok", t.none)
        : badge("warn", String(errTotal));

    const dispByChText = dispUnavailable || !disp.dead_letter_by_channel
      ? t.statusUnavailable
      : `Telegram: ${disp.dead_letter_by_channel.telegram} · WhatsApp/WAHA: ${disp.dead_letter_by_channel.whatsapp}`;
    const errByChText = errUnavailable || !errs.failed_by_channel
      ? t.statusUnavailable
      : `Telegram: ${errs.failed_by_channel.telegram} · WhatsApp/WAHA: ${errs.failed_by_channel.whatsapp}`;
    const refs = data.references;

    $("#admGrid").innerHTML = `
      <section class="adm-card" data-card="deploy">
        <div class="adm-card-hdr">
          <h2>${esc(t.cardDeploy)}</h2>
          ${badge("ok", data.deploy.environment)}
        </div>
        <dl class="adm-kv">
          <dt>${esc(t.deployedSha)}</dt><dd title="${esc(data.deploy.deployed_sha || "")}">${esc(data.deploy.deployed_sha_short || t.notRecorded)}</dd>
          <dt>${esc(t.environment)}</dt><dd>${esc(data.deploy.environment)}</dd>
          <dt>${esc(t.runtime)}</dt><dd>${esc(data.deploy.node_version)}</dd>
          <dt>${esc(t.uptime)}</dt><dd>${esc(formatUptime(data.deploy.uptime_seconds))}</dd>
        </dl>
      </section>

      <section class="adm-card" data-card="services">
        <div class="adm-card-hdr">
          <h2>${esc(t.cardServices)}</h2>
          ${allServicesOk ? badge("ok", t.statusOk) : badge("err", t.statusErr)}
        </div>
        <dl class="adm-kv">
          <dt>${esc(t.deskApp)}</dt><dd>${serviceBadge(svcs.desk.status, `:${svcs.desk.port}`)}</dd>
          <dt>${esc(t.postgres)}</dt><dd>${serviceBadge(svcs.postgres.status, svcs.postgres.latency_ms != null ? `${svcs.postgres.latency_ms} ms` : "")}</dd>
          <dt>${esc(t.telegramLocal)}</dt><dd>${serviceBadge(svcs.telegram_webhook.status, svcs.telegram_webhook.http_status ? `HTTP ${svcs.telegram_webhook.http_status}` : "")}</dd>
          <dt>${esc(t.wahaLocal)}</dt><dd>${serviceBadge(svcs.waha_bridge.status, svcs.waha_bridge.http_status ? `HTTP ${svcs.waha_bridge.http_status}` : "")}</dd>
        </dl>
      </section>

      <section class="adm-card" data-card="webhook">
        <div class="adm-card-hdr">
          <h2>${esc(t.cardWebhook)}</h2>
          ${whBadge}
        </div>
        <dl class="adm-kv">
          <dt>${esc(t.webhookUrl)}</dt><dd>${esc(wh.url_configured ? `${wh.url_host}${wh.url_path || ""}` : t.notConfigured)}</dd>
          <dt>${esc(t.pendingUpdates)}</dt><dd>${esc(wh.pending_update_count ?? "—")}</dd>
          <dt>${esc(t.lastError)}</dt><dd>${esc(wh.last_error_message || t.none)}</dd>
          <dt>${esc(t.lastErrorAt)}</dt><dd>${esc(wh.last_error_date ? formatTime(wh.last_error_date) : t.none)}</dd>
        </dl>
      </section>

      <section class="adm-card" data-card="transports">
        <div class="adm-card-hdr">
          <h2>${esc(t.cardTransports)}</h2>
          ${badge("muted", data.transports.whatsapp_transport.toUpperCase())}
        </div>
        <dl class="adm-kv">
          <dt>${esc(t.whatsappTransport)}</dt><dd>${esc(data.transports.whatsapp_transport.toUpperCase())}</dd>
          <dt>${esc(t.telegramChannel)}</dt><dd>${data.transports.telegram_enabled ? badge("ok", t.statusOn) : badge("muted", t.statusOff)}</dd>
          <dt>${esc(t.botHandle)}</dt><dd>${esc(data.transports.telegram_bot_username || t.notConfigured)}</dd>
          <dt>${esc(t.metaConfig)}</dt><dd>${data.transports.meta_configured ? badge("ok", t.yes) : badge("muted", t.notConfigured)}</dd>
        </dl>
      </section>

      <section class="adm-card" data-card="migrations">
        <div class="adm-card-hdr">
          <h2>${esc(t.cardMigrations)}</h2>
          ${migBadge}
        </div>
        <dl class="adm-kv">
          <dt>${esc(t.migApplied)}</dt><dd>${mig.applied_count} / ${mig.total}</dd>
          <dt>${esc(t.migPending)}</dt><dd>${mig.pending_count}</dd>
        </dl>
        <ul class="adm-list">
          ${mig.applied.map((m) => `<li class="adm-chip">${esc(m.slice(0, 4))}</li>`).join("")}
          ${(mig.pending || []).map((m) => `<li class="adm-chip adm-chip-pending">${esc(m.slice(0, 4))}</li>`).join("")}
        </ul>
      </section>

      <section class="adm-card" data-card="bot">
        <div class="adm-card-hdr">
          <h2>${esc(t.cardBot)}</h2>
          ${botBadge}
        </div>
        <dl class="adm-kv">
          <dt>${esc(t.botState)}</dt><dd>${esc(bot.status === "on" ? t.statusOn : bot.status === "paused" ? t.statusPaused : t.statusUnavailable)}</dd>
          <dt>${esc(t.lastUpdated)}</dt><dd>${esc(formatTime(bot.updated_at))}</dd>
        </dl>
      </section>

      <section class="adm-card" data-card="classifier">
        <div class="adm-card-hdr">
          <h2>${esc(t.cardClassifier)}</h2>
          ${clsBadge}
        </div>
        <dl class="adm-kv">
          <dt>${esc(t.clsMode)}</dt><dd>${esc(clsModeText)}</dd>
          <dt>${esc(t.clsModel)}</dt><dd>${esc(cls.model || t.notConfigured)}</dd>
          <dt>${esc(t.clsLatency)}</dt><dd>${esc(cls.last_latency_ms != null ? `${cls.last_latency_ms} ms` : t.none)}</dd>
          <dt>${esc(t.clsLastError)}</dt><dd>${esc(cls.last_error || t.none)}</dd>
          <dt>${esc(t.clsCalls)}</dt><dd>${esc(cls.calls_total)}</dd>
        </dl>
        <div><button type="button" class="adm-drawer-btn" data-adm-open-llm="1">${esc(t.llmInspectBtn)}</button></div>
      </section>

      <section class="adm-card" data-card="intake">
        <div class="adm-card-hdr">
          <h2>${esc(t.cardIntake)}</h2>
          ${intakeBadge}
        </div>
        <dl class="adm-kv">
          <dt>${esc(t.intakeFlag)}</dt><dd>${esc(intake.enabled ? t.statusOn : t.statusOff)}</dd>
          <dt>${esc(t.intakeActive)}</dt><dd>${esc(intake.table_present ? intake.active_sessions : t.statusUnavailable)}</dd>
          <dt>${esc(t.intakeCompleted)}</dt><dd>${esc(intake.table_present ? intake.completed_total : t.statusUnavailable)}</dd>
          <dt>${esc(t.intakeTimedOut)}</dt><dd>${esc(intake.table_present ? intake.timed_out_total : t.statusUnavailable)}</dd>
          <dt>${esc(t.intakeTakeover)}</dt><dd>${esc(intake.table_present ? intake.stopped_by_takeover_total : t.statusUnavailable)}</dd>
          <dt>${esc(t.intakeSkipped)}</dt><dd>${esc(intake.table_present ? intake.stopped_by_worker_total : t.statusUnavailable)}</dd>
          <dt>${esc(t.intakePreempted)}</dt><dd>${esc(intake.table_present ? intake.preempted_total : t.statusUnavailable)}</dd>
        </dl>
      </section>

      <section class="adm-card" data-card="dispatch">
        <div class="adm-card-hdr">
          <h2>${esc(t.cardDispatch)}</h2>
          ${dispBadge}
        </div>
        <dl class="adm-kv">
          <dt>${esc(t.dispTimer)}</dt><dd>${esc(disp.timer_running ? `${t.statusOn} (${Math.round(disp.interval_ms / 1000)} s)` : t.statusOff)}</dd>
          <dt>${esc(t.dispQueueDepth)}</dt><dd>${esc(dispUnavailable ? t.statusUnavailable : disp.pending_queue_depth)}</dd>
          <dt>${esc(t.dispOldestLag)}</dt><dd>${esc(dispUnavailable ? t.statusUnavailable : `${disp.oldest_pending_lag_seconds ?? 0} s`)}</dd>
          <dt>${esc(t.dispDeadLetter)}</dt><dd>${esc(dispUnavailable ? t.statusUnavailable : disp.dead_letter_failed_count)}</dd>
          <dt>${esc(t.dispDeadLetterByCh)}</dt><dd>${esc(dispByChText)}</dd>
          <dt>${esc(t.dispLastTick)}</dt><dd>${esc(formatTime(disp.last_tick_at))}</dd>
          <dt>${esc(t.dispLastError)}</dt><dd>${esc(disp.last_error || t.none)}</dd>
        </dl>
      </section>

      <section class="adm-card" data-card="faq">
        <div class="adm-card-hdr">
          <h2>${esc(t.cardFaq)}</h2>
          ${faqBadge}
        </div>
        <dl class="adm-kv">
          <dt>${esc(t.faqTable)}</dt><dd>${faq.table_present ? t.statusOk : t.statusUnavailable}</dd>
          <dt>${esc(t.faqCurrentEnv)}</dt><dd>${faq.total_cards}</dd>
          <dt>${esc(t.faqServable)}</dt><dd>${faq.servable_cards}</dd>
          <dt>${esc(t.faqDraft)}</dt><dd>${faq.draft_cards}</dd>
          <dt>${esc(t.faqRetired)}</dt><dd>${faq.retired_cards}</dd>
          <dt>${esc(t.faqConflicts)}</dt><dd>${faq.conflicts_count}</dd>
          <dt>${esc(t.faqExpiringSoon)}</dt><dd>${faqExpiringSoon}</dd>
          <dt>${esc(t.faqExpired)}</dt><dd>${faqExpired}</dd>
          <dt>${esc(t.faqByEnv)}</dt><dd>local: ${faq.by_environment.local} · staging: ${faq.by_environment.staging}</dd>
        </dl>
      </section>

      <section class="adm-card" data-card="errors">
        <div class="adm-card-hdr">
          <h2>${esc(t.cardErrors)}</h2>
          ${errBadge}
        </div>
        <dl class="adm-kv">
          <dt>${esc(t.failedOutbox)}</dt><dd>${esc(errUnavailable ? t.statusUnavailable : errs.failed_outbox_count)}</dd>
          <dt>${esc(t.failedByCh)}</dt><dd>${esc(errByChText)}</dd>
          <dt>${esc(t.unknownOutbox)}</dt><dd>${esc(errUnavailable ? t.statusUnavailable : errs.unknown_outbox_count)}</dd>
          <dt>${esc(t.lastFailedAt)}</dt><dd>${esc(errUnavailable ? t.statusUnavailable : formatTime(errs.last_failed_at))}</dd>
          <dt>${esc(t.telegramErr)}</dt><dd>${esc(errs.telegram_last_error || t.none)}</dd>
        </dl>
      </section>

      ${(() => {
        const cov = data.conversations_overview || { status: "unavailable" };
        const covOk = cov.status === "ok";
        const covBadge = !covOk
          ? badge("err", t.statusUnavailable)
          : (cov.failed_reply_conversations || 0) > 0
            ? badge("warn", `${cov.total_conversations ?? 0}`)
            : badge("ok", `${cov.total_conversations ?? 0}`);
        const st = cov.cases_by_state || { open: 0, claimed: 0, waiting: 0, resolved: 0 };
        const stText = covOk
          ? `Open: ${st.open} · Claimed: ${st.claimed} · Waiting: ${st.waiting} · Resolved: ${st.resolved}`
          : t.statusUnavailable;
        return `<section class="adm-card" data-card="conversations">
          <div class="adm-card-hdr">
            <h2>${esc(t.cardConversations)}</h2>
            ${covBadge}
          </div>
          <dl class="adm-kv">
            <dt>${esc(t.convTotal)}</dt><dd>${esc(covOk ? cov.total_conversations : t.statusUnavailable)}</dd>
            <dt>${esc(t.convBotOnly)}</dt><dd>${esc(covOk ? cov.bot_only_conversations : t.statusUnavailable)}</dd>
            <dt>${esc(t.convAutoHuman)}</dt><dd>${esc(covOk ? `${cov.auto_conversations} / ${cov.human_conversations}` : t.statusUnavailable)}</dd>
            <dt>${esc(t.convFailed)}</dt><dd>${esc(covOk ? cov.failed_reply_conversations : t.statusUnavailable)}</dd>
            <dt>${esc(t.convCasesTotal)}</dt><dd>${esc(covOk ? cov.cases_total : t.statusUnavailable)}</dd>
            <dt>${esc(t.convCasesStates)}</dt><dd>${esc(stText)}</dd>
          </dl>
        </section>`;
      })()}

      <section class="adm-card" data-card="references">
        <div class="adm-card-hdr">
          <h2>${esc(t.cardRefs)}</h2>
          ${badge("ro", t.readOnly)}
        </div>
        <div class="adm-links">
          <a href="${esc(refs.repo_url)}" target="_blank" rel="noopener noreferrer">${esc(t.repoLink)} ↗</a>
          <a href="${esc(refs.actions_url)}" target="_blank" rel="noopener noreferrer">${esc(t.actionsLink)} ↗</a>
          <a href="${esc(refs.pulls_url)}" target="_blank" rel="noopener noreferrer">${esc(t.pullsLink)} ↗</a>
          ${refs.logs_url ? `<a href="${esc(refs.logs_url)}" target="_blank" rel="noopener noreferrer">${esc(t.logsLink)} ↗</a>` : ""}
        </div>
        <p class="adm-note">${esc(t.logsNote)}</p>
      </section>`;
  }

  function renderMirror() {
    const host = $("#admMirror");
    if (!host) return;
    const t = L();
    const all = mirrorListData?.conversations || [];
    const counts = mirrorListData?.counts || { total: all.length, bot_only: 0, with_cases: 0, failed_replies: 0, solved: 0 };
    const filtered = all.filter((c) => {
      if (mirrorFilter === "bot_only" && !c.bot_only) return false;
      if (mirrorFilter === "failed" && !c.has_failed_reply) return false;
      if (mirrorFilter === "with_cases" && c.bot_only) return false;
      if (mirrorFilter === "solved" && !c.has_solved_feedback) return false;
      return true;
    });

    const filters = [
      ["all", t.mirrorFilterAll, counts.total],
      ["bot_only", t.mirrorFilterBotOnly, counts.bot_only],
      ["failed", t.mirrorFilterFailed, counts.failed_replies],
      ["with_cases", t.mirrorFilterCases, counts.with_cases],
      ["solved", t.mirrorFilterSolved, counts.solved || 0],
    ];

    const listHtml = filtered.length
      ? filtered.map((c) => {
          const modeLbl = c.automation_state === "human" ? t.mirrorModeHuman : t.mirrorModeAuto;
          const prevText = c.restricted && !c.preview ? t.mirrorRestrictedPreview : (c.preview || "");
          return `<button type="button" class="adm-m-item${c.conversation_id === selectedConvId ? " is-active" : ""}" data-mirror-conv="${esc(c.conversation_id)}">
            <div class="adm-m-top">
              <span class="adm-m-badges">
                ${badge("ro", c.channel)}
                ${badge(c.automation_state === "human" ? "warn" : "ok", modeLbl)}
                ${c.bot_only ? badge("muted", t.mirrorBotOnly) : ""}
                ${c.has_failed_reply ? badge("err", t.mirrorFailed) : ""}
                ${c.has_solved_feedback ? badge("ok", t.mirrorSolved) : ""}
              </span>
              <span class="adm-note">${esc(formatTime(c.last_inbound_at))}</span>
            </div>
            <div class="adm-m-name">${esc(c.worker_display_name || "Worker")}</div>
            ${c.latest_faq_card_id ? `<div class="adm-m-sub">${badge("ro", c.latest_faq_card_id)}</div>` : ""}
            ${prevText ? `<div class="adm-m-prev">${esc(prevText)}</div>` : ""}
          </button>`;
        }).join("")
      : `<p class="adm-note">${esc(t.mirrorEmpty)}</p>`;

    const d = mirrorDetailData;
    let detailHtml = `<div class="adm-m-empty"><p class="adm-note">${esc(t.mirrorSelectPrompt)}</p></div>`;
    if (d) {
      const conv = d.conversation;
      const wp = d.worker_profile || {};
      const timeline = d.timeline || [];
      const trace = d.decision_trace || [];
      const cases = d.cases || [];
      const bubbles = timeline.map((m) => {
        const isWorker = m.kind === "worker" || m.kind === "start_command" || m.kind === "worker_command" || m.kind === "callback_solved";
        const isStaff = m.kind === "staff_reply";
        const kindLbl = (t.mirrorKinds && t.mirrorKinds[m.kind]) || m.kind;
        const stLbl = m.state ? ((t.mirrorStates && t.mirrorStates[m.state]) || m.state) : "";
        const srcLbl = m.decision_source === "model" ? t.mirrorSourceModel : m.decision_source === "rules" ? t.mirrorSourceRules : "";
        const errLbl = m.state === "failed" && m.error_code ? `${t.mirrorErrPrefix} ${m.error_code}` : "";
        const bodyTxt = m.attachment_present
          ? `<div class="adm-m-att">${esc(t.mirrorAttachment)}</div>${m.body && m.body !== "[Protected transcript unavailable]" ? `<div>${esc(m.body)}</div>` : ""}`
          : `<div>${esc(m.body)}</div>`;
        return `<div class="adm-b ${isWorker ? "is-worker" : isStaff ? "is-staff" : "is-bot"}">
          <div class="adm-b-meta">
            ${badge(isStaff ? "ok" : isWorker ? "muted" : "ro", kindLbl)}
            ${m.faq_card_id ? badge("ro", m.faq_card_id) : ""}
            ${srcLbl ? badge("muted", srcLbl) : ""}
            ${errLbl ? badge("err", errLbl) : ""}
          </div>
          ${bodyTxt}
          <div class="adm-b-foot">
            <span>${esc(m.actor || "")} · ${esc(formatTime(m.at))}</span>
            ${stLbl ? badge(m.state === "failed" ? "err" : "muted", stLbl) : ""}
          </div>
        </div>`;
      }).join("");

      const traceHtml = trace.length
        ? trace.map((tr) => {
            const srcLbl = tr.source === "model" ? t.mirrorSourceModel : tr.source === "rules" ? t.mirrorSourceRules : t.mirrorSourceUnknown;
            const u = tr.understanding || null;
            let uHtml = "";
            if (u) {
              const modeLbl = u.mode === "shadow" ? t.llmModeShadow : t.llmModeOn;
              const reasonLbl = u.reason_code ? (t.llmReasonLabels?.[u.reason_code] || u.reason_code) : "";
              const riskBadges = Array.isArray(u.risk_flags) && u.risk_flags.length
                ? u.risk_flags.map((rf) => badge("err", rf)).join("")
                : "";
              const modelInfo = [u.model, u.latency_ms != null ? `${u.latency_ms} ms` : ""].filter(Boolean).join(" · ");
              uHtml = `<div class="adm-llm-trace" data-llm-mode="${esc(u.mode)}">
                <div class="adm-m-badges">
                  ${badge(u.mode === "shadow" ? "warn" : "ro", modeLbl)}
                  ${u.msg_type ? badge("muted", u.msg_type) : ""}
                  ${u.topic ? badge("muted", u.topic) : ""}
                  ${u.language ? badge("muted", u.language) : ""}
                  ${u.card_id ? badge("ro", u.card_id) : ""}
                  ${u.needs_intake ? badge("muted", t.llmNeedsIntake) : ""}
                  ${u.mode === "on" && u.applied ? badge("ok", t.llmApplied) : ""}
                  ${u.error_code ? badge("err", `${t.mirrorErrPrefix} ${u.error_code}`) : ""}
                  ${riskBadges}
                </div>
                ${reasonLbl ? `<div class="adm-llm-reason">${esc(reasonLbl)}</div>` : ""}
                ${modelInfo ? `<span class="adm-note">${esc(modelInfo)}</span>` : ""}
              </div>`;
            }
            return `<div class="adm-trace-row">
              <div class="adm-m-badges">
                ${badge("ro", srcLbl)}
                ${badge("muted", tr.kind)}
                ${tr.validation_result ? badge(tr.validation_result === "accepted" ? "ok" : "err", tr.validation_result) : ""}
                ${tr.faq_card_id ? badge("ro", tr.faq_card_id) : ""}
                ${tr.queue ? badge("muted", tr.queue) : ""}
                ${tr.sup_id ? badge("muted", tr.sup_id) : ""}
                ${tr.reply_state ? badge(tr.reply_state === "failed" ? "err" : "muted", tr.reply_state) : ""}
                ${tr.error_code ? badge("err", `${t.mirrorErrPrefix} ${tr.error_code}`) : ""}
              </div>
              ${uHtml}
              <span class="adm-note">${esc(formatTime(tr.at))}</span>
            </div>`;
          }).join("")
        : `<p class="adm-note">${esc(t.mirrorTraceEmpty)}</p>`;

      const casesHtml = cases.length
        ? cases.map((c, idx) => `<span class="adm-chip">#${idx + 1} · ${esc(c.queue)} · ${esc(c.state)} (${esc(c.sup_id)})</span>`).join("")
        : `<span class="adm-note">${esc(t.mirrorNoCases)}</span>`;

      detailHtml = `
        <div class="adm-m-detail-hdr">
          <div class="adm-m-detail-title">
            <button type="button" class="adm-btn adm-m-back" data-mirror-back="1">← ${esc(t.mirrorBack)}</button>
            <h2>${esc(wp.display_name || "Worker")}</h2>
            ${badge("ro", conv.channel)}
            ${badge(conv.automation_state === "human" ? "warn" : "ok", conv.automation_state === "human" ? t.mirrorModeHuman : t.mirrorModeAuto)}
            ${conv.bot_only ? badge("muted", t.mirrorBotOnly) : ""}
            ${conv.has_failed_reply ? badge("err", t.mirrorFailed) : ""}
            ${conv.has_solved_feedback ? badge("ok", t.mirrorSolved) : ""}
          </div>
          <div class="adm-m-cases"><b>${esc(t.mirrorCasesTitle)}:</b> ${casesHtml}</div>
        </div>
        <div class="adm-m-split">
          <div class="adm-m-thread">${bubbles || `<p class="adm-note">${esc(t.mirrorEmpty)}</p>`}</div>
          <aside class="adm-m-trace">
            <h3>${esc(t.mirrorTraceTitle)}</h3>
            <div class="adm-trace-list">${traceHtml}</div>
          </aside>
        </div>`;
    }

    host.innerHTML = `
      <div class="adm-m-banner">
        <strong>${esc(t.mirrorTitle)}</strong> — ${esc(t.mirrorBanner)}
      </div>
      <div class="adm-m-layout${mirrorMobileOpen ? " is-detail-open" : ""}">
        <div class="adm-m-sidebar">
          <div class="adm-m-filters">
            ${filters.map(([id, lbl, n]) => `<button type="button" class="adm-m-fbtn" data-mirror-filter="${id}" aria-pressed="${mirrorFilter === id}">${esc(lbl)} (${n})</button>`).join("")}
          </div>
          <div class="adm-m-list">${listHtml}</div>
        </div>
        <div class="adm-m-main">${detailHtml}</div>
      </div>`;
  }

  async function loadAdminConversationDetail(convId) {
    const errBanner = $("#admErrBanner");
    errBanner.hidden = true;
    selectedConvId = convId;
    try {
      const res = await fetch(`/api/admin/conversations/${encodeURIComponent(convId)}`, { method: "GET" });
      if (res.status === 401) {
        if (typeof window !== "undefined" && window.location && typeof window.location.reload === "function") {
          window.location.reload();
        }
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      mirrorDetailData = await res.json();
      renderMirror();
    } catch {
      errBanner.textContent = L().mirrorLoadError;
      errBanner.hidden = false;
    }
  }

  async function loadAdminConversations(preferId) {
    const errBanner = $("#admErrBanner");
    errBanner.hidden = true;
    try {
      const res = await fetch("/api/admin/conversations", { method: "GET" });
      if (res.status === 401) {
        if (typeof window !== "undefined" && window.location && typeof window.location.reload === "function") {
          window.location.reload();
        }
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      mirrorListData = await res.json();
      const list = mirrorListData?.conversations || [];
      const nextId =
        preferId && list.some((c) => c.conversation_id === preferId)
          ? preferId
          : selectedConvId && list.some((c) => c.conversation_id === selectedConvId)
            ? selectedConvId
            : (list[0]?.conversation_id || null);
      selectedConvId = nextId;
      if (nextId) {
        await loadAdminConversationDetail(nextId);
      } else {
        mirrorDetailData = null;
        renderMirror();
      }
    } catch {
      errBanner.textContent = L().mirrorLoadError;
      errBanner.hidden = false;
    }
  }

  function setAdminView(view) {
    activeView = view === "mirror" ? "mirror" : "health";
    const grid = $("#admGrid");
    const mirror = $("#admMirror");
    if (grid) grid.hidden = activeView !== "health";
    if (mirror) mirror.hidden = activeView !== "mirror";
    renderStaticChrome();
    if (activeView === "mirror") {
      if (!mirrorListData) {
        void loadAdminConversations();
      } else {
        renderMirror();
      }
    } else if (lastData) {
      renderCards(lastData);
    }
  }

  async function loadHealth() {
    const errBanner = $("#admErrBanner");
    errBanner.hidden = true;
    try {
      const res = await fetch("/api/admin/health", { method: "GET" });
      if (res.status === 401) {
        if (typeof window !== "undefined" && window.location && typeof window.location.reload === "function") {
          window.location.reload();
        }
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      lastData = await res.json();
      renderLlmStatusChrome();
      renderCards(lastData);
    } catch {
      errBanner.textContent = L().loadError;
      errBanner.hidden = false;
    }
  }

  document.querySelectorAll("[data-lang]").forEach((b) => {
    b.onclick = () => {
      lang = b.dataset.lang === "nl" ? "nl" : "en";
      renderStaticChrome();
      if (activeView === "mirror") renderMirror();
      else if (lastData) renderCards(lastData);
    };
  });
  const tabHealthBtn = $("#admTabHealth");
  if (tabHealthBtn) tabHealthBtn.onclick = () => setAdminView("health");
  const tabMirrorBtn = $("#admTabMirror");
  if (tabMirrorBtn) tabMirrorBtn.onclick = () => setAdminView("mirror");
  const mirrorHost = $("#admMirror");
  if (mirrorHost) {
    mirrorHost.onclick = (e) => {
      const t = e.target;
      if (!t || typeof t.closest !== "function") return;
      const backBtn = t.closest("[data-mirror-back]");
      if (backBtn) { mirrorMobileOpen = false; renderMirror(); return; }
      const fBtn = t.closest("[data-mirror-filter]");
      if (fBtn) { mirrorFilter = fBtn.dataset.mirrorFilter || "all"; renderMirror(); return; }
      const cBtn = t.closest("[data-mirror-conv]");
      if (cBtn) {
        mirrorMobileOpen = true;
        void loadAdminConversationDetail(cBtn.dataset.mirrorConv);
      }
    };
  }
  $("#admRefreshBtn").onclick = () => {
    if (activeView === "mirror") void loadAdminConversations(selectedConvId);
    else void loadHealth();
  };
  const admLlmBtn = $("#admLlmBtn");
  if (admLlmBtn) {
    admLlmBtn.onclick = () => {
      llmDrawerOpen = !llmDrawerOpen;
      renderLlmStatusChrome();
    };
  }
  const admLlmDrawer = $("#admLlmDrawer");
  if (admLlmDrawer) {
    admLlmDrawer.onclick = (e) => {
      if (e.target && e.target.id === "admLlmDrawer") {
        llmDrawerOpen = false;
        renderLlmStatusChrome();
        return;
      }
      const btn = e.target && typeof e.target.closest === "function" ? e.target.closest("[data-adm-llm-act]") : null;
      if (!btn) return;
      if (btn.dataset.admLlmAct === "close") {
        llmDrawerOpen = false;
        renderLlmStatusChrome();
      } else if (btn.dataset.admLlmAct === "refresh") {
        void loadHealth();
      }
    };
  }
  const admGridEl = $("#admGrid");
  if (admGridEl) {
    admGridEl.onclick = (e) => {
      const btn = e.target && typeof e.target.closest === "function" ? e.target.closest("[data-adm-open-llm]") : null;
      if (btn) {
        llmDrawerOpen = true;
        renderLlmStatusChrome();
      }
    };
  }

  if (typeof document.addEventListener === "function") {
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && llmDrawerOpen) {
        llmDrawerOpen = false;
        renderLlmStatusChrome();
      }
    });
  }

  renderStaticChrome();
  $("#admGrid").innerHTML = `<p class="adm-note">${esc(L().loading)}</p>`;
  void loadHealth();
})();
