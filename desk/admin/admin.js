// Admin Dashboard Step 3 — Strictly Read-Only System Health UI.
// Issues strictly HTTP GET /api/admin/health (read-only, zero mutations).
// Plain EN/NL copy matching the Worker Desk COPY style; zero raw IDs or secrets on screen.
(() => {
  const COPY = {
    en: {
      heading: "System Health",
      subtitle: "Read-only overview of what this server can inspect directly",
      readOnly: "Read-only",
      refresh: "Refresh",
      deskLink: "Worker Desk",
      logout: "Log out",
      loading: "Loading health status…",
      checkedPrefix: "Checked",
      loadError: "Could not load health status. Refresh to try again.",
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
      refresh: "Vernieuwen",
      deskLink: "Worker Desk",
      logout: "Uitloggen",
      loading: "Systeemstatus laden…",
      checkedPrefix: "Gecontroleerd",
      loadError: "Kon de systeemstatus niet laden. Vernieuw om opnieuw te proberen.",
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
  let lastData = null;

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
    $("#admRefreshBtn").textContent = t.refresh;
    const deskLink = $("#admDeskLink");
    if (deskLink) deskLink.textContent = t.deskLink;
    const logoutBtn = $("#admLogoutBtn");
    if (logoutBtn) logoutBtn.textContent = t.logout;
    $("#admFooter").textContent = t.footerNote;
    document.querySelectorAll("[data-lang]").forEach((b) => {
      b.setAttribute("aria-pressed", String(b.dataset.lang === lang));
    });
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
      if (lastData) renderCards(lastData);
    };
  });
  $("#admRefreshBtn").onclick = () => { void loadHealth(); };

  renderStaticChrome();
  $("#admGrid").innerHTML = `<p class="adm-note">${esc(L().loading)}</p>`;
  void loadHealth();
})();
