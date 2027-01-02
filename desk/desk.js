// ENG-03 Staff Desk Frontend — Moderator Board (UI-only, existing /api/cases & /api/faqs endpoints).
// Layout: full-width board; with a case open: board list | case | details (tabs below 1360px, one pane on phone).
(() => {
  const COPY = {
    en: {
      eyebrow: "Flextalent4U internal", loginSub: "Sign in to answer worker messages.",
      username: "Username", password: "Password", loginBtn: "Log in",
      loginNotice: "Sign in with your team account.",
      searchCmd: "Search or run a command", logout: "Log out", dutyOn: "On duty", dutyOff: "Off duty",
      autoOn: "Bot: On", autoPaused: "Bot: Paused", autoTitle: "Automatic answers from the bot, for all workers",
      refresh: "Refresh",
      rtClassifier: "Classifier", rtIntake: "Intake", rtWebhook: "Webhook", rtDispatch: "Dispatch",
      rtOff: "Off", rtShadow: "Shadow", rtOn: "On", rtOk: "OK", rtWarn: "Attention", rtIssue: "Issue",
      menu: "Menu",
      modeBoard: "Board", modeConversations: "Conversations", modeFaqs: "FAQ answers",
      convTitle: "All conversations", convSearchPh: "Search worker, message, FAQ card…",
      convFilterAll: "All", convFilterBotOnly: "Bot only", convFilterFailed: "Failed reply", convFilterCases: "With case", convFilterSolved: "Solved",
      convBotOnly: "Bot only", convFailedReply: "Failed reply", convWithCases: "{n} case(s)", convSolvedBadge: "Solved",
      convEmpty: "No conversations match this filter.", convSelectPrompt: "Pick a conversation on the left to inspect the exact chat and bot trace.",
      convReadOnlyNote: "Read-only conversation mirror. Escalate to open a case and reply as staff.",
      convEscalateBtn: "Escalate to case", convEscalateQueue: "Queue", convEscalateDone: "Escalated to a new case and switched conversation to staff.",
      convOpenCase: "Open case", convTraceTitle: "Bot / LLM decision trace", convTraceEmpty: "No automated decisions recorded yet.",
      convNoCases: "No cases opened yet (bot-only conversation).",
      convSourceRules: "Rules", convSourceModel: "Model", convSourceUnknown: "System",
      llmModeShadow: "Shadow", llmModeOn: "Model",
      llmApplied: "Applied", llmNotApplied: "Shadow only", llmNeedsIntake: "Needs intake",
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
        low_confidence: "Low confidence (routed to staff)",
        topic_card_mismatch: "Topic-card mismatch (routed to staff)",
        correction_detected: "Worker correction (routed to staff)",
      },
      errOpenCaseExists: "An open case already exists for this conversation. Open it from the board.",
      colUnassigned: "New", colMine: "Mine", colClaimedByOthers: "Others have it", colWaiting: "Waiting", colResolved: "Done",
      showAll: "All", takenBy: "With {name}",
      faqTitle: "FAQ answers", faqSearchPlaceholder: "Search answer text or topic…",
      faqImportBtn: "Import from file", faqSaveBtn: "Save answer", faqHistory: "Earlier versions",
      faqNoCard: "Pick an answer from the list to read or edit it.",
      faqLive: "{n} of {t} live",
      faqStatus: { approved: "Live", draft: "Draft", retired: "Retired" },
      faqClash: "Clash", faqTest: "Test data",
      faqClashBanner: "Two answers give different info for “{topic}” ({lang}). The bot sends neither until you retire one.",
      faqClashDetail: "This answer clashes with {others}. The bot sends neither. Retire one of them before you make this one live.",
      faqTeam: "Team", faqOwner: "Owner", faqApprovedBy: "Approved by", faqCheckBy: "Check again before", faqUpdatedBy: "Changed by",
      faqAnswerLabel: "Answer text (max 1024 characters). No BSN, IBAN, date of birth, address, diagnosis, payslip or ID copy.",
      faqStatusLabel: "Status", faqFallbackLabel: "If no answer fits, send to",
      faqOwnerLabel: "Owner (needed to make it live)", faqApproverLabel: "Approved by (needed to make it live)",
      faqCheckByLabel: "Check again before", faqSourceLabel: "Source",
      faqEditTitle: "Edit answer", faqServeNote: "Right now the bot only sends live English answers, one per topic. Other languages are kept ready but not sent.",
      faqBumpNote: "Saving a live answer makes version {next} and keeps version {cur} under Earlier versions.",
      faqVersions: "{n} version(s)", faqCurrent: "Current", faqVersion: "Version {v}",
      faqTech: "Technical info", faqTechId: "Answer ID", faqTechCode: "Topic code", faqTechEnv: "Environment",
      faqTechSup: "Support code", faqTechTest: "Test data", yes: "Yes", no: "No",
      faqImportTitle: "Import answers from file",
      faqImportHelp: "Choose or paste a JSON file exported from Notion. If one answer fails the checks, nothing is imported. Imported answers always arrive as Draft.",
      faqImportOffline: "Works offline: nothing is fetched from Notion.", faqImportGo: "Check and import as Draft", close: "Close",
      faqSaved: "Saved {id} ({lang}).", faqImported: "Imported {n} answer(s) as Draft.",
      faqSaveFailed: "Could not save the answer.", faqImportFailed: "Import refused.",
      faqSummary: "{live} of {answers} live · bot sends {sent} · {topics} topics",
      faqGapsTitle: "FAQ Gaps (read-only)",
      faqGapsNote: "Redacted counts only (no worker text, restricted welfare/sick excluded, no auto-publish).",
      faqGapsEmpty: "No unanswered topic gaps recorded for your queues yet.",
      faqGapsCount: "{n}×",
      faqGapsCorrections: "{n} correction(s)",
      faqLangGroup: "Show answers in", faqLangAll: "All",
      faqSynthAll: "Test answers. These are example texts for the trial, not your company's rules. Workers on the test numbers do get them.",
      faqSynthSome: "{n} of {t} answers are test answers: example texts for the trial, not your company's rules.",
      faqSynthOne: "Test answer: example text for the trial, not your company's rules.",
      faqMissingLang: "{n} topic(s) have no {lang} answer yet.",
      faqNoMatch: "No answers match “{q}”.",
      faqLangsOf: "Languages for {topic}", faqAlt: "alternative {n}",
      faqReviewBtn: "Check change", faqReviewTitle: "Check your change before saving",
      faqConfirmLive: "Save and go live", faqKeepEditing: "Keep editing",
      faqNoChanges: "Nothing has changed yet. Edit the answer first.",
      faqNow: "Now", faqAfter: "After saving", faqEmptyValue: "(empty)",
      faqEffectLive: "Workers who ask about “{topic}” get the new text straight away.",
      faqEffectGoLive: "The bot starts sending this answer to workers who ask about “{topic}”.",
      faqEffectOff: "The bot stops sending this answer ({reason}). Workers who ask about “{topic}” then go to the staff queue.",
      faqEffectNotSent: "Workers do not get this text: {reason}.",
      faqEffectSameText: "Workers keep getting the same text.",
      faqEffectClash: "Another live answer already covers “{topic}” in {lang}, so this one cannot be saved as Live. Retire the other answer first, or save this one as Draft or Retired.",
      faqEffectIdBlock: "The bot never sends a text with a code or number shaped like an ID (such as 2 letters and 7 digits, or 9 digits). Saved like this, workers who ask about “{topic}” would not get this answer. Remove the code or number first. The desk does not save this change.",
      faqGdprLocked: "This answer cannot be saved from the desk: the server refuses its {field} because it contains {what}. Every save is refused, Retired too. A developer has to give it a new ID or topic.",
      faqGdprTextNote: "This text contains {what}, which the server does not accept. Every save of this answer is refused while it is there, Retired too. To retire or change it, remove it from the text in the same save.",
      faqGdprTextBlock: "The server refuses this save: the text contains {what}. This also applies to Retired and Draft. Remove it from the text in this same save, then check again.",
      faqGdprOwner: "The server refuses this save: {field} must be a role or name, not a number.",
      faqGdprField: { card_id: "answer ID", intent: "topic code", locale: "language code", aliases: "search words", source_ref: "source reference", policy_owner: "Policy owner", approved_by: "Approved by" },
      faqGdprWhat: {
        bsn: "a BSN reference or a BSN-like number", iban: "a bank account (IBAN) reference or number", dob: "a date of birth",
        exact_address: "an exact address or postcode", diagnosis: "medical details", payslip_document: "a request for a copy of a payslip",
        id_copy: "a reference to an ID document", sick_nature_or_cause: "a question about the cause of sickness",
      },
      faqBotYes: "The bot sends this answer to workers.",
      faqBotNo: "The bot does not send this answer: {reason}.",
      faqWhyNot: {
        lang: "the bot only sends English answers for now", status: "it is not Live",
        real: "only test answers are sent during this trial", approver: "no approver is filled in",
        dates: "today is outside its valid dates", clash: "another live answer covers the same topic and language",
        id: "its answer ID has an unexpected format", long: "the text is empty or longer than 1000 characters",
        identifier: "the text contains a code or number shaped like an ID (such as 2 letters and 7 digits, or 9 digits), and the bot never sends that",
      },
      faqTopics: {
        bsn_info: "BSN number", first_day_checklist: "First day checklist", housing_checkin_time: "Housing check-in time",
        loonheffingskorting: "Payroll tax credit (loonheffingskorting)", pay_day: "Pay day", payslip_location: "Where to find the payslip",
        reserveringen: "Saved-up pay (reserveringen)", vakantiegeld: "Holiday allowance (vakantiegeld)", welcome: "Welcome message",
      },
      faqExpiryBanner: "{soon} answer(s) need review within 30 days; {exp} expired and not sent.",
      faqExpiringNote: "Review due in {days} day(s) ({date}). Renew before expiry so the bot keeps sending it.",
      faqExpiredNote: "Expired on {date}. The bot no longer sends this answer until reviewed and renewed.",
      faqTopicRegistryUnregistered: "Topic code “{intent}” is not registered in the classifier topic registry. The bot will not auto-serve this card via AI until a developer registers its topic.",
      langNames: { en: "English", nl: "Dutch", pl: "Polish", ro: "Romanian", lv: "Latvian", lt: "Lithuanian", bg: "Bulgarian", uk: "Ukrainian", de: "German", es: "Spanish", pt: "Portuguese", hu: "Hungarian", sk: "Slovak", cs: "Czech" },
      queues: { intake: "Intake", operations: "Operations", payroll: "Payroll", safety: "Safety", restricted_welfare: "Welfare (restricted)" },
      backToBoard: "Back to board",
      searchPlaceholder: "Search name, message or topic…", empty: "Nothing here.",
      claim: "Take case", claimShort: "Take case", release: "Let go", wait: "Set to waiting",
      resume: "Resume", resolve: "Close case", reopen: "Reopen", handback: "Back to bot",
      caseBack: "Board", tabChat: "Chat", tabDetails: "Details",
      composerLabel: "Message type",
      replyTab: "Reply to worker", noteTab: "Internal note",
      replyFrame: "Worker sees this · {channel}", noteFrame: "Only staff see this",
      replyPlaceholder: "Write to the worker on {channel}…", notePlaceholder: "Write a note for the team…",
      sendReply: "Send to worker", sending: "Sending…", saveNote: "Save note",
      claimToReply: "Take this case to reply. Only one person answers a case.",
      windowExpired: "Reply window closed. You can only send an approved template, or add an internal note.",
      windowClosedNoTemplates: "Reply window closed. There is no approved template yet, so you can only add an internal note.",
      sendTemplate: "Send template",
      retrySend: "Retry sending",
      openCaseToRetry: "Open case to retry",
      siblingCasesLabel: "Cases in this chat",
      openSiblingCase: "Open",
      caseNumberPrefix: "Case #{n}",
      staffBadge: "Staff",
      botKindLabels: {
        faq: "FAQ",
        acknowledgment: "Auto reply",
        safety: "Safety 112",
        follow_up: "Intake follow-up",
        disclosure: "Intro",
        optout: "Opt-out",
        callback_solved: "Solved",
      },
      sourceLabels: { rules: "Rules", model: "AI" },
      errorCodePrefix: "Error {code}",
      attachmentLabels: {
        image: "Attachment sent (image)",
        document: "Attachment sent (document)",
        audio: "Attachment sent (audio)",
        video: "Attachment sent (video)",
        generic: "Attachment sent",
      },
      privacyNotice: "Never type a BSN, IBAN, ID number or payslip here.",
      piiIban: "This looks like an IBAN (bank account). Remove it before you send.",
      piiBsn: "This looks like a BSN. Remove it before you send.",
      piiOverride: "It is not a BSN, send anyway",
      piiBsnConfirm: "This looks like a BSN. Only continue if it is not a BSN.",
      sendHint: "Ctrl + Enter sends",
      win: { none: "No time limit", closed: "Reply window closed", open: "Reply window open", left: "{h} h {m} m left", soon: "Closes soon: {h} h {m} m" },
      alsoViewing: "Also open by: {names}",
      details: "Details",
      history: "History", outcome: "Outcome", notResolved: "Not closed yet", back: "Back",
      workerCard: "Worker", triageCard: "Case", intakeCard: "About this topic", tasksCard: "To do",
      intakeSummaryCard: "Intake summary",
      intakeBadge: "Intake {a}/{m}",
      intakeMissing: "{n} question(s) not answered yet",
      intakeNoAnswers: "Waiting for the worker's first intake answer.",
      intakeStatusLabels: {
        active: "In progress", completed: "Complete", timed_out: "Timed out",
        stopped_by_takeover: "Stopped (claimed)", stopped_by_worker: "Skipped", preempted_by_policy: "Escalated",
      },
      workerFallback: "Worker", autoActor: "Bot",
      duePrefix: "Due",
      stateLabels: { open: "New", claimed: "Taken", waiting: "Waiting", resolved: "Closed" },
      priorityLabels: { urgent: "Urgent", high: "High", normal: "Normal", low: "Low" },
      waitingReasons: { worker: "Waiting on worker", internal: "Waiting on team" }, waitingNone: "Nobody",
      replyStateLabels: {
        pending: "Sending", sending: "Sending", accepted: "Sent", sent: "Sent",
        delivered: "Delivered", read: "Read", failed: "Not sent", suppressed: "Cancelled", unknown: "Unconfirmed",
      },
      autoModeLabels: { human: "Staff answering", auto: "Bot answering", needs_staff: "Needs staff", bot_paused: "Bot paused" },
      disclosureSent: "Intro sent", disclosurePending: "Intro not sent yet",
      optedOut: "Doesn't want messages", optedIn: "Allowed",
      reopenedPrefix: "Reopened",
      assigneeLabel: "Assigned to", unassignedOpt: "Nobody",
      suggestedLabel: "Suggested", applyBtn: "Assign",
      kv: { name: "Name", phone: "Phone", channel: "Channel", site: "Site", pickup: "Pickup point", housing: "Housing", messages: "Messages", intro: "Intro", language: "Language" },
      opaqueContact: { Telegram: "Telegram (ID hidden)", WhatsApp: "WhatsApp (number hidden)", fallback: "{channel} (ID hidden)" },
      fields: {
        category: "Topic", priority: "Priority", due: "Due", language: "Language", nextAction: "Next action",
        waitingOn: "Waiting on", nextStep: "Next step", summary: "Summary",
        nextStepPh: "What happens next…", summaryPh: "Short summary of the case…", waitingSince: "Waiting since {t}", labels: "Labels",
      },
      categories: { pay: "Pay", sick: "Sick call", transport: "Transport", housing: "Housing", contract: "Contract", safety: "Safety", intake: "General question" },
      nextActions: {
        review: "Review", call: "Call the worker", reply: "Reply", escalate: "Pass to a lead",
        follow_up: "Follow up", verify_docs: "Check documents", cover_shift: "Find shift cover",
      },
      languages: { en: "English", nl: "Dutch", pl: "Polish", ro: "Romanian", other: "Other" },
      intake: {
        period: "Period", hours_disputed: "Hours in question", docs_status: "Documents",
        docs: { none: "None", requested: "Asked for", received_verified: "Received and checked" },
        reported_at: "Reported at", first_sick_date: "First sick day", expected_duration: "Expected duration",
        shifts_to_cover: "Shifts to cover", arbodienst_notified: "Occupational health service told",
        date: "Date", shift: "Shift", pickup_point: "Pickup point", confirmed: "Pickup confirmed",
        location_code: "Location code", issue: "Problem", safety_flag: "Safety risk",
        doc_type: "Document type", deadline: "Deadline", summary_note: "Note", callback_requested: "Wants a call back",
        ph: {
          period: "e.g. week 48", hours: "e.g. 6", duration: "e.g. 2 days", shifts: "e.g. Thu early", shift: "e.g. early 06:00",
          pickup: "e.g. PICKUP-ZUID-04", location: "e.g. HSG-ROT-12", issue: "e.g. no hot water", docType: "e.g. contract extension",
          site: "Site code", note: "What is going on",
        },
      },
      tags: {
        urgent_callback: "Call back soon", missing_hours: "Missing hours", sick_cover: "Sick cover", pickup_late: "Pickup late",
        housing_repair: "Housing repair", safety_check: "Safety check", contract_renewal: "Contract renewal",
        needs_translator: "Needs translator", docs_pending: "Documents pending", window_closing: "Reply window closing",
        supervisor_escalated: "Passed to a lead", repeat_issue: "Same problem again",
      },
      events: {
        assigned: "Assigned", reassigned: "Reassigned", task_created: "To-do added", task_snoozed: "To-do moved",
        task_completed: "To-do done", triage_updated: "Details changed", resolve_gate_blocked: "Close blocked: fields missing",
        template_reply_queued: "Template queued",
      },
      resolveNeedFields: "Fill in the required fields under Details before closing:",
      chooseCategory: "Choose topic…",
      handbackNeedClose: "Close all open cases in this conversation first",
      noDiagnosisNotice: "Sick calls: work details only. Never write down a diagnosis or medical information.",
      noFollowUps: "Nothing to do yet.",
      addBtn: "Add", taskPh: "What needs doing…", snooze: "+1 day", done: "Done",
      snoozeTitle: "Move one day later", doneTitle: "Mark as done",
      saving: "Saving…", saved: "Saved",
      palLang: "Switch language (EN / NL)", palTheme: "Switch light / dark",
      reconcileTitle: "Unconfirmed messages",
      reconcileSub: "Check whether each message arrived before sending again.",
      reconcilePmidLabel: "Provider message ID (required to mark as sent)",
      reconcilePmidPh: "Paste wamid.… message ID…",
      reconcilePmidRequired: "Enter the provider message ID from Telegram or WhatsApp before marking as sent.",
      reconcileBotBadge: "Bot reply",
      reconcileStaffBadge: "Staff reply",
      markSent: "Mark as sent", markFailed: "Mark as not sent (allow retry)",
      unconfirmedAlert: "Unconfirmed messages to check",
      adminOnDeskTitle: "Signed in as Admin",
      adminOnDeskBody: "Admin accounts have read-only access to System Health. Worker Desk requires a staff account.",
      openAdminHealth: "Open System Health",
      switchToStaffBtn: "Log out and sign in as staff",
      errSessionExpired: "Your session expired. Please log in again.",
      errInvalidCredentials: "Incorrect username or password. Please try again.",
      errRateLimited: "Too many login attempts. Please wait a moment and try again.",
      errInvalidInput: "Some fields are invalid or missing. Check the details and try again.",
      errInvalidTransition: "This action cannot be done in this case's current state. Refresh and try again.",
      errInvalidAssignee: "Choose a valid team member to assign this case.",
      errInvalidOutcome: "Choose a valid outcome before closing this case.",
      errTemplateUnapproved: "This WhatsApp template is not approved yet and cannot be sent.",
      errChannelNotSupported: "This action is not supported on this channel.",
      errConflict: "This case was just updated by someone else. Refresh the board and try again.",
      errWindowClosed: "Reply window closed. Send an approved template or add an internal note.",
      errResolveGate: "Fill in the required fields under Details, then try closing again.",
      errUnresolvedCases: "Close all open cases in this conversation before handing back to the bot.",
      errNotInHumanMode: "This conversation is already handled by the bot.",
      errForbidden: "You do not have permission for this action. Ask a supervisor if you need access.",
      errNotFound: "This case could not be found. Pick another card from the board.",
      errGeneric: "Something went wrong. Please try again.",
      errSend: "Could not send message. Check your connection and try again.",
      errSave: "Could not save changes. Please review the fields and try again.",
      promptReassign: "Why are you reassigning this case?",
      promptRelease: "Why are you letting go of this case?",
      promptReopen: "Why are you reopening this case?",
      controlsBtn: "Controls",
      controlsTitle: "Desk controls",
      controlsBotSection: "Automatic bot replies (all workers)",
      controlsBotOnDesc: "The bot is currently replying automatically to eligible worker questions.",
      controlsBotOffDesc: "Automatic bot replies are paused for all workers. Messages go to staff.",
      controlsPauseBtn: "Pause bot globally…",
      controlsResumeBtn: "Resume bot globally…",
      controlsConfirmPauseTitle: "Pause automatic bot replies for all workers?",
      controlsConfirmResumeTitle: "Resume automatic bot replies for all workers?",
      controlsConfirmImpact: "This affects every worker conversation immediately across all channels.",
      controlsConfirmPauseGo: "Confirm pause bot",
      controlsConfirmResumeGo: "Confirm resume bot",
      controlsReadOnlyNote: "Only a team lead can change global bot replies.",
      controlsAlertsSection: "Browser alerts",
      controlsChimeLabel: "Urgent safety alert chime",
      controlsChimeDesc: "Play a short chime in this browser tab when a new urgent case arrives.",
      controlsDutySection: "Your availability",
      llmBadgeOff: "LLM OFF",
      llmBadgeShadow: "LLM SHADOW",
      llmBadgeOn: "LLM ON",
      llmPanelTitle: "LLM Status",
      llmPanelReadOnlyNote: "Read-only trace view (scoped to your queues; zero worker text or PII).",
      llmLoading: "Loading LLM status…",
      llmLoadErr: "Could not load LLM status. Try Refresh.",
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
      llmNotConfigured: "Not configured",
      llmYes: "Yes",
      llmNo: "No",
      cancel: "Cancel",
      closeModalTitle: "Close case",
      closeOutcomeLabel: "Choose an outcome",
      closeHandbackOpt: "Also hand back to bot after closing",
      closeHandbackNote: "Only check this if the worker can now be answered by the bot again.",
      closeHandbackBlockedNote: "Another open case exists in this conversation, so it will stay with staff after closing.",
      closeHandbackRestrictedNote: "Another open case exists in a restricted queue, so an authorized colleague must close it before handing back to the bot.",
      convHandbackDone: "Conversation handed back to the bot.",
      closePartialNotice: "Case closed, but another open case remains in this conversation — it stayed with staff.",
      reasonReleaseTitle: "Let go of case",
      reasonReassignTitle: "Reassign case",
      reasonReopenTitle: "Reopen case",
      reasonLabel: "Short reason (required)",
      reasonPlaceholder: "Write a short reason for the team log…",
      reasonRequired: "Enter a short reason before continuing.",
      reasonSubmitBtn: "Confirm",
      secNow: "Now",
      secWorker: "Worker",
      secHistory: "History",
      addTagBtn: "+ Tag",
      closeTagsBtn: "Done",
      noTagsYet: "No tags",
      waitBtn: "Wait ▾",
      waitTitle: "Set case to waiting",
      waitWhoLabel: "Waiting on",
      waitWhenLabel: "Follow-up time",
      waitPreset2h: "+2h",
      waitPresetTomorrow9: "Tomorrow 09:00",
      waitPresetCustom: "Custom",
      waitConfirmBtn: "Set waiting",
      taskPreset2h: "+2h",
      taskPresetToday17: "Today 17:00",
      taskPresetTomorrow9: "Tomorrow 09:00",
      taskPresetCustom: "Custom",
      taskOverdue: "Overdue",
      taskDueToday: "Due today",
      routeNotFoundTitle: "Case not found",
      routeNotFoundBody: "This case does not exist or is no longer available.",
      routeNoAccessTitle: "No access to this case",
      routeNoAccessBody: "This case belongs to a restricted queue outside your permissions.",
      backToBoardBtn: "Back to board",
      titleBase: "Worker Desk · Flextalent4U",
      urgentAlertPill: "{n} urgent",
      outcomes: [
        ["answered", "Answered the question"],
        ["action_completed", "Fixed by our team"],
        ["referred", "Passed to the planner"],
        ["worker_withdrew", "No reply needed"],
        ["duplicate", "Duplicate case"],
      ],
    },
    nl: {
      eyebrow: "Flextalent4U intern", loginSub: "Log in om berichten van medewerkers te beantwoorden.",
      username: "Gebruikersnaam", password: "Wachtwoord", loginBtn: "Inloggen",
      loginNotice: "Log in met je teamaccount.",
      searchCmd: "Zoek of voer een opdracht uit", logout: "Uitloggen", dutyOn: "Dienst aan", dutyOff: "Dienst uit",
      autoOn: "Bot: aan", autoPaused: "Bot: gepauzeerd", autoTitle: "Automatische antwoorden van de bot, voor alle medewerkers",
      refresh: "Vernieuwen",
      rtClassifier: "Classificatie", rtIntake: "Intake", rtWebhook: "Webhook", rtDispatch: "Verzending",
      rtOff: "Uit", rtShadow: "Schaduw", rtOn: "Aan", rtOk: "OK", rtWarn: "Let op", rtIssue: "Storing",
      menu: "Menu",
      modeBoard: "Bord", modeConversations: "Gesprekken", modeFaqs: "FAQ-antwoorden",
      convTitle: "Alle gesprekken", convSearchPh: "Zoek op medewerker, bericht, FAQ-kaart…",
      convFilterAll: "Alles", convFilterBotOnly: "Alleen bot", convFilterFailed: "Mislukt antwoord", convFilterCases: "Met zaak", convFilterSolved: "Opgelost",
      convBotOnly: "Alleen bot", convFailedReply: "Mislukt antwoord", convWithCases: "{n} zaak/zaken", convSolvedBadge: "Opgelost",
      convEmpty: "Geen gesprekken voor dit filter.", convSelectPrompt: "Kies links een gesprek om de exacte chat en bot-trace te bekijken.",
      convReadOnlyNote: "Alleen-lezen gespreksspiegel. Zet door naar een zaak om als medewerker te antwoorden.",
      convEscalateBtn: "Doorzetten naar zaak", convEscalateQueue: "Team", convEscalateDone: "Doorgezet naar een nieuwe zaak en overgenomen door medewerker.",
      convOpenCase: "Open zaak", convTraceTitle: "Bot / LLM-besluitspoor", convTraceEmpty: "Nog geen geautomatiseerde besluiten vastgelegd.",
      convNoCases: "Nog geen zaken geopend (alleen-bot gesprek).",
      convSourceRules: "Regels", convSourceModel: "Model", convSourceUnknown: "Systeem",
      llmModeShadow: "Schaduw", llmModeOn: "Model",
      llmApplied: "Toegepast", llmNotApplied: "Alleen schaduw", llmNeedsIntake: "Intake nodig",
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
        low_confidence: "Lage zekerheid (naar team)",
        topic_card_mismatch: "Onderwerp past niet bij kaart (naar team)",
        correction_detected: "Correctie van medewerker (naar team)",
      },
      errOpenCaseExists: "Er is al een open zaak voor dit gesprek. Open deze op het bord.",
      colUnassigned: "Nieuw", colMine: "Van mij", colClaimedByOthers: "Bij collega", colWaiting: "Wacht", colResolved: "Klaar",
      showAll: "Alles", takenBy: "Bij {name}",
      faqTitle: "FAQ-antwoorden", faqSearchPlaceholder: "Zoek op antwoord of onderwerp…",
      faqImportBtn: "Importeren uit bestand", faqSaveBtn: "Antwoord opslaan", faqHistory: "Eerdere versies",
      faqNoCard: "Kies een antwoord uit de lijst om het te lezen of te wijzigen.",
      faqLive: "{n} van {t} live",
      faqStatus: { approved: "Live", draft: "Concept", retired: "Uit gebruik" },
      faqClash: "Botsing", faqTest: "Testdata",
      faqClashBanner: "Twee antwoorden zeggen iets anders over “{topic}” ({lang}). De bot stuurt geen van beide tot je er één uit gebruik neemt.",
      faqClashDetail: "Dit antwoord botst met {others}. De bot stuurt geen van beide. Neem er één uit gebruik voordat je dit antwoord live zet.",
      faqTeam: "Team", faqOwner: "Eigenaar", faqApprovedBy: "Goedgekeurd door", faqCheckBy: "Opnieuw controleren vóór", faqUpdatedBy: "Gewijzigd door",
      faqAnswerLabel: "Antwoordtekst (max. 1024 tekens). Geen BSN, IBAN, geboortedatum, adres, diagnose, loonstrook of kopie van een ID.",
      faqStatusLabel: "Status", faqFallbackLabel: "Geen passend antwoord? Stuur naar",
      faqOwnerLabel: "Eigenaar (nodig om live te zetten)", faqApproverLabel: "Goedgekeurd door (nodig om live te zetten)",
      faqCheckByLabel: "Opnieuw controleren vóór", faqSourceLabel: "Bron",
      faqEditTitle: "Antwoord wijzigen", faqServeNote: "Op dit moment stuurt de bot alleen live Engelse antwoorden, één per onderwerp. Andere talen staan klaar maar worden niet verstuurd.",
      faqBumpNote: "Opslaan van een live antwoord maakt versie {next} en bewaart versie {cur} bij Eerdere versies.",
      faqVersions: "{n} versie(s)", faqCurrent: "Huidig", faqVersion: "Versie {v}",
      faqTech: "Technische info", faqTechId: "Antwoord-ID", faqTechCode: "Onderwerpcode", faqTechEnv: "Omgeving",
      faqTechSup: "Supportcode", faqTechTest: "Testdata", yes: "Ja", no: "Nee",
      faqImportTitle: "Antwoorden importeren uit bestand",
      faqImportHelp: "Kies of plak een JSON-bestand dat uit Notion is geëxporteerd. Als één antwoord de controle niet doorstaat, wordt niets geïmporteerd. Geïmporteerde antwoorden komen altijd binnen als Concept.",
      faqImportOffline: "Werkt offline: er wordt niets uit Notion opgehaald.", faqImportGo: "Controleren en importeren als Concept", close: "Sluiten",
      faqSaved: "{id} ({lang}) opgeslagen.", faqImported: "{n} antwoord(en) geïmporteerd als Concept.",
      faqSaveFailed: "Antwoord opslaan is niet gelukt.", faqImportFailed: "Import geweigerd.",
      faqSummary: "{live} van {answers} live · bot stuurt {sent} · {topics} onderwerpen",
      faqGapsTitle: "FAQ-hiaten (alleen-lezen)",
      faqGapsNote: "Alleen geanonimiseerde tellingen (geen tekst van medewerkers, ziekte/welzijn uitgesloten, geen automatische publicatie).",
      faqGapsEmpty: "Nog geen onbeantwoorde onderwerphiaten voor jouw wachtrijen.",
      faqGapsCount: "{n}×",
      faqGapsCorrections: "{n} correctie(s)",
      faqLangGroup: "Toon antwoorden in", faqLangAll: "Alle",
      faqSynthAll: "Testantwoorden. Dit zijn voorbeeldteksten voor de proef, geen regels van jullie bedrijf. Medewerkers op de testnummers krijgen ze wel.",
      faqSynthSome: "{n} van {t} antwoorden zijn testantwoorden: voorbeeldteksten voor de proef, geen regels van jullie bedrijf.",
      faqSynthOne: "Testantwoord: voorbeeldtekst voor de proef, geen regel van jullie bedrijf.",
      faqMissingLang: "{n} onderwerp(en) hebben nog geen antwoord in het {lang}.",
      faqNoMatch: "Geen antwoorden gevonden voor “{q}”.",
      faqLangsOf: "Talen voor {topic}", faqAlt: "alternatief {n}",
      faqReviewBtn: "Wijziging controleren", faqReviewTitle: "Controleer je wijziging voor het opslaan",
      faqConfirmLive: "Opslaan en live zetten", faqKeepEditing: "Verder bewerken",
      faqNoChanges: "Er is nog niets gewijzigd. Pas eerst het antwoord aan.",
      faqNow: "Nu", faqAfter: "Na opslaan", faqEmptyValue: "(leeg)",
      faqEffectLive: "Medewerkers die vragen naar “{topic}”, krijgen meteen de nieuwe tekst.",
      faqEffectGoLive: "De bot gaat dit antwoord sturen naar medewerkers die vragen naar “{topic}”.",
      faqEffectOff: "De bot stuurt dit antwoord niet meer ({reason}). Medewerkers die vragen naar “{topic}”, gaan dan naar de wachtrij van het team.",
      faqEffectNotSent: "Medewerkers krijgen deze tekst niet: {reason}.",
      faqEffectSameText: "Medewerkers krijgen dezelfde tekst als nu.",
      faqEffectClash: "Er is al een ander live antwoord voor “{topic}” in het {lang}, dus dit antwoord kan niet als Live worden opgeslagen. Neem eerst het andere antwoord uit gebruik, of sla dit op als Concept of Uit gebruik.",
      faqEffectIdBlock: "De bot stuurt nooit een tekst met een code of nummer in de vorm van een ID (zoals 2 letters en 7 cijfers, of 9 cijfers). Zo opgeslagen krijgen medewerkers die vragen naar “{topic}” dit antwoord niet. Haal de code of het nummer eerst weg. De desk slaat deze wijziging niet op.",
      faqGdprLocked: "Dit antwoord kan niet vanuit de desk worden opgeslagen: de server weigert de {field} omdat die {what} bevat. Elke wijziging wordt geweigerd, ook Uit gebruik. Een ontwikkelaar moet het een nieuwe ID of onderwerpcode geven.",
      faqGdprTextNote: "Deze tekst bevat {what}, en dat accepteert de server niet. Zolang dat erin staat, wordt elke wijziging van dit antwoord geweigerd, ook Uit gebruik. Haal het in dezelfde wijziging uit de tekst om het antwoord uit gebruik te nemen of aan te passen.",
      faqGdprTextBlock: "De server weigert deze wijziging: de tekst bevat {what}. Dat geldt ook voor Uit gebruik en Concept. Haal het in dezelfde wijziging uit de tekst en controleer opnieuw.",
      faqGdprOwner: "De server weigert deze wijziging: {field} moet een rol of naam zijn, geen nummer.",
      faqGdprField: { card_id: "antwoord-ID", intent: "onderwerpcode", locale: "taalcode", aliases: "zoekwoorden", source_ref: "bronverwijzing", policy_owner: "Beleidseigenaar", approved_by: "Goedgekeurd door" },
      faqGdprWhat: {
        bsn: "een verwijzing naar een BSN of een BSN-achtig nummer", iban: "een verwijzing naar een bankrekening (IBAN) of een rekeningnummer", dob: "een geboortedatum",
        exact_address: "een exact adres of een postcode", diagnosis: "medische gegevens", payslip_document: "een verzoek om een kopie van een loonstrook",
        id_copy: "een verwijzing naar een identiteitsbewijs", sick_nature_or_cause: "een vraag naar de oorzaak van ziekte",
      },
      faqBotYes: "De bot stuurt dit antwoord naar medewerkers.",
      faqBotNo: "De bot stuurt dit antwoord niet: {reason}.",
      faqWhyNot: {
        lang: "de bot stuurt voorlopig alleen Engelse antwoorden", status: "het staat niet op Live",
        real: "tijdens deze proef worden alleen testantwoorden verstuurd", approver: "er is geen goedkeurder ingevuld",
        dates: "vandaag valt buiten de geldige datums", clash: "een ander live antwoord gaat over hetzelfde onderwerp en dezelfde taal",
        id: "het antwoord-ID heeft een onverwachte vorm", long: "de tekst is leeg of langer dan 1000 tekens",
        identifier: "de tekst bevat een code of nummer in de vorm van een ID (zoals 2 letters en 7 cijfers, of 9 cijfers), en zo'n tekst stuurt de bot nooit",
      },
      faqTopics: {
        bsn_info: "BSN-nummer", first_day_checklist: "Checklist eerste werkdag", housing_checkin_time: "Inchecktijd huisvesting",
        loonheffingskorting: "Loonheffingskorting", pay_day: "Betaaldag", payslip_location: "Waar staat de loonstrook",
        reserveringen: "Reserveringen", vakantiegeld: "Vakantiegeld", welcome: "Welkomstbericht",
      },
      faqExpiryBanner: "{soon} antwoord(en) verlopen binnen 30 dagen; {exp} verlopen en niet verstuurd.",
      faqExpiringNote: "Controle nodig binnen {days} dag(en) ({date}). Verleng op tijd zodat de bot dit blijft sturen.",
      faqExpiredNote: "Verlopen op {date}. De bot stuurt dit antwoord niet meer tot het opnieuw is gecontroleerd.",
      faqTopicRegistryUnregistered: "Onderwerpcode “{intent}” staat niet in het AI-onderwerpregister. De bot stuurt deze kaart niet automatisch via AI totdat een ontwikkelaar het onderwerp registreert.",
      langNames: { en: "Engels", nl: "Nederlands", pl: "Pools", ro: "Roemeens", lv: "Lets", lt: "Litouws", bg: "Bulgaars", uk: "Oekraïens", de: "Duits", es: "Spaans", pt: "Portugees", hu: "Hongaars", sk: "Slowaaks", cs: "Tsjechisch" },
      queues: { intake: "Intake", operations: "Operatie", payroll: "Salarisadministratie", safety: "Veiligheid", restricted_welfare: "Welzijn (beperkt)" },
      backToBoard: "Terug naar bord",
      searchPlaceholder: "Zoek op naam, bericht of onderwerp…", empty: "Niets hier.",
      claim: "Oppakken", claimShort: "Oppakken", release: "Vrijgeven", wait: "Op wachten zetten",
      resume: "Hervatten", resolve: "Afsluiten", reopen: "Heropenen", handback: "Terug naar bot",
      caseBack: "Bord", tabChat: "Gesprek", tabDetails: "Gegevens",
      composerLabel: "Soort bericht",
      replyTab: "Antwoord aan medewerker", noteTab: "Interne notitie",
      replyFrame: "Medewerker ziet dit · {channel}", noteFrame: "Alleen het team ziet dit",
      replyPlaceholder: "Schrijf de medewerker via {channel}…", notePlaceholder: "Schrijf een notitie voor het team…",
      sendReply: "Stuur naar medewerker", sending: "Versturen…", saveNote: "Notitie opslaan",
      claimToReply: "Pak deze melding op om te antwoorden. Eén persoon per melding.",
      windowExpired: "Antwoordtijd voorbij. Je kunt alleen een goedgekeurd sjabloon sturen of een interne notitie plaatsen.",
      windowClosedNoTemplates: "Antwoordtijd voorbij. Er is nog geen goedgekeurd sjabloon, dus je kunt alleen een interne notitie plaatsen.",
      sendTemplate: "Sjabloon versturen",
      retrySend: "Opnieuw versturen",
      openCaseToRetry: "Open melding om opnieuw te proberen",
      siblingCasesLabel: "Meldingen in dit gesprek",
      openSiblingCase: "Openen",
      caseNumberPrefix: "Melding #{n}",
      staffBadge: "Team",
      botKindLabels: {
        faq: "FAQ",
        acknowledgment: "Auto-antwoord",
        safety: "Veiligheid 112",
        follow_up: "Intake-vraag",
        disclosure: "Intro",
        optout: "Uitgeschreven",
        callback_solved: "Opgelost",
      },
      sourceLabels: { rules: "Regels", model: "AI" },
      errorCodePrefix: "Fout {code}",
      attachmentLabels: {
        image: "Bijlage gestuurd (afbeelding)",
        document: "Bijlage gestuurd (document)",
        audio: "Bijlage gestuurd (audio)",
        video: "Bijlage gestuurd (video)",
        generic: "Bijlage gestuurd",
      },
      privacyNotice: "Typ hier nooit een BSN, IBAN, ID-nummer of loonstrook.",
      piiIban: "Dit lijkt op een IBAN (bankrekening). Haal het weg voordat je verstuurt.",
      piiBsn: "Dit lijkt op een BSN. Haal het weg voordat je verstuurt.",
      piiOverride: "Het is geen BSN, toch versturen",
      piiBsnConfirm: "Dit lijkt op een BSN. Ga alleen door als het geen BSN is.",
      sendHint: "Ctrl + Enter verstuurt",
      win: { none: "Geen tijdslimiet", closed: "Antwoordtijd voorbij", open: "Antwoordtijd loopt", left: "Nog {h} u {m} m", soon: "Bijna voorbij: {h} u {m} m" },
      alsoViewing: "Ook open bij: {names}",
      details: "Gegevens",
      history: "Geschiedenis", outcome: "Uitkomst", notResolved: "Nog niet afgesloten", back: "Terug",
      workerCard: "Medewerker", triageCard: "Melding", intakeCard: "Over dit onderwerp", tasksCard: "Te doen",
      intakeSummaryCard: "Intake-overzicht",
      intakeBadge: "Intake {a}/{m}",
      intakeMissing: "{n} vraag/vragen nog niet beantwoord",
      intakeNoAnswers: "Wacht op het eerste intake-antwoord van de medewerker.",
      intakeStatusLabels: {
        active: "Bezig", completed: "Compleet", timed_out: "Verlopen",
        stopped_by_takeover: "Gestopt (opgepakt)", stopped_by_worker: "Overgeslagen", preempted_by_policy: "Doorgezet",
      },
      workerFallback: "Medewerker", autoActor: "Bot",
      duePrefix: "Deadline",
      stateLabels: { open: "Nieuw", claimed: "Opgepakt", waiting: "Wacht", resolved: "Afgesloten" },
      priorityLabels: { urgent: "Urgent", high: "Hoog", normal: "Normaal", low: "Laag" },
      waitingReasons: { worker: "Wacht op medewerker", internal: "Wacht op team" }, waitingNone: "Niemand",
      replyStateLabels: {
        pending: "Versturen", sending: "Versturen", accepted: "Verstuurd", sent: "Verstuurd",
        delivered: "Afgeleverd", read: "Gelezen", failed: "Niet verstuurd", suppressed: "Geannuleerd", unknown: "Onbevestigd",
      },
      autoModeLabels: { human: "Team antwoordt", auto: "Bot antwoordt", needs_staff: "Team nodig", bot_paused: "Bot gepauzeerd" },
      disclosureSent: "Intro verstuurd", disclosurePending: "Intro nog niet verstuurd",
      optedOut: "Wil geen berichten", optedIn: "Toegestaan",
      reopenedPrefix: "Heropend",
      assigneeLabel: "Toegewezen aan", unassignedOpt: "Niemand",
      suggestedLabel: "Suggestie", applyBtn: "Toewijzen",
      kv: { name: "Naam", phone: "Telefoon", channel: "Kanaal", site: "Locatie", pickup: "Ophaalpunt", housing: "Huisvesting", messages: "Berichten", intro: "Intro", language: "Taal" },
      opaqueContact: { Telegram: "Telegram (ID afgeschermd)", WhatsApp: "WhatsApp (nummer afgeschermd)", fallback: "{channel} (ID afgeschermd)" },
      fields: {
        category: "Onderwerp", priority: "Prioriteit", due: "Deadline", language: "Taal", nextAction: "Volgende actie",
        waitingOn: "Wacht op", nextStep: "Volgende stap", summary: "Samenvatting",
        nextStepPh: "Wat gebeurt er nu…", summaryPh: "Korte samenvatting van de melding…", waitingSince: "Wacht sinds {t}", labels: "Labels",
      },
      categories: { pay: "Loon", sick: "Ziekmelding", transport: "Vervoer", housing: "Huisvesting", contract: "Contract", safety: "Veiligheid", intake: "Algemene vraag" },
      nextActions: {
        review: "Nakijken", call: "Medewerker bellen", reply: "Antwoorden", escalate: "Naar leidinggevende",
        follow_up: "Opvolgen", verify_docs: "Documenten controleren", cover_shift: "Vervanging zoeken",
      },
      languages: { en: "Engels", nl: "Nederlands", pl: "Pools", ro: "Roemeens", other: "Anders" },
      intake: {
        period: "Periode", hours_disputed: "Uren in kwestie", docs_status: "Documenten",
        docs: { none: "Geen", requested: "Opgevraagd", received_verified: "Ontvangen en gecontroleerd" },
        reported_at: "Gemeld op", first_sick_date: "Eerste ziektedag", expected_duration: "Verwachte duur",
        shifts_to_cover: "Over te nemen diensten", arbodienst_notified: "Arbodienst ingelicht",
        date: "Datum", shift: "Dienst", pickup_point: "Ophaalpunt", confirmed: "Ophalen bevestigd",
        location_code: "Locatiecode", issue: "Probleem", safety_flag: "Veiligheidsrisico",
        doc_type: "Soort document", deadline: "Deadline", summary_note: "Notitie", callback_requested: "Wil teruggebeld worden",
        ph: {
          period: "bijv. week 48", hours: "bijv. 6", duration: "bijv. 2 dagen", shifts: "bijv. do vroeg", shift: "bijv. vroeg 06:00",
          pickup: "bijv. PICKUP-ZUID-04", location: "bijv. HSG-ROT-12", issue: "bijv. geen warm water", docType: "bijv. contractverlenging",
          site: "Locatiecode", note: "Wat speelt er",
        },
      },
      tags: {
        urgent_callback: "Snel terugbellen", missing_hours: "Uren missen", sick_cover: "Ziektevervanging", pickup_late: "Ophalen te laat",
        housing_repair: "Reparatie woning", safety_check: "Veiligheidscheck", contract_renewal: "Contractverlenging",
        needs_translator: "Tolk nodig", docs_pending: "Documenten verwacht", window_closing: "Antwoordtijd bijna voorbij",
        supervisor_escalated: "Naar leidinggevende", repeat_issue: "Zelfde probleem opnieuw",
      },
      events: {
        assigned: "Toegewezen", reassigned: "Opnieuw toegewezen", task_created: "Taak toegevoegd", task_snoozed: "Taak verschoven",
        task_completed: "Taak klaar", triage_updated: "Gegevens gewijzigd", resolve_gate_blocked: "Afsluiten geblokkeerd: velden ontbreken",
        template_reply_queued: "Sjabloon klaargezet",
      },
      resolveNeedFields: "Vul eerst de verplichte velden bij Gegevens in voordat je afsluit:",
      chooseCategory: "Kies onderwerp…",
      handbackNeedClose: "Sluit eerst alle open meldingen in dit gesprek",
      noDiagnosisNotice: "Ziekmelding: alleen werkgegevens. Schrijf nooit een diagnose of medische informatie op.",
      noFollowUps: "Nog niets te doen.",
      addBtn: "Toevoegen", taskPh: "Wat moet er gebeuren…", snooze: "+1 dag", done: "Klaar",
      snoozeTitle: "Eén dag later", doneTitle: "Markeer als klaar",
      saving: "Opslaan…", saved: "Opgeslagen",
      palLang: "Taal wisselen (EN / NL)", palTheme: "Licht / donker wisselen",
      reconcileTitle: "Onbevestigde berichten",
      reconcileSub: "Controleer eerst of elk bericht is aangekomen voordat je opnieuw verstuurt.",
      reconcilePmidLabel: "Bericht-ID van provider (verplicht om als verstuurd te markeren)",
      reconcilePmidPh: "Plak het wamid.… bericht-ID…",
      reconcilePmidRequired: "Vul eerst het bericht-ID van Telegram of WhatsApp in voordat je als verstuurd markeert.",
      reconcileBotBadge: "Bot-antwoord",
      reconcileStaffBadge: "Team-antwoord",
      markSent: "Markeer als verstuurd", markFailed: "Markeer als niet verstuurd (opnieuw proberen)",
      unconfirmedAlert: "Onbevestigde berichten controleren",
      adminOnDeskTitle: "Ingelogd als Beheerder",
      adminOnDeskBody: "Beheerdersaccounts hebben alleen-lezen toegang tot Systeemstatus. Voor Worker Desk is een teamaccount nodig.",
      openAdminHealth: "Systeemstatus openen",
      switchToStaffBtn: "Uitloggen en inloggen als teamlid",
      errSessionExpired: "Je sessie is verlopen. Log opnieuw in.",
      errInvalidCredentials: "Onjuiste gebruikersnaam of wachtwoord. Probeer het opnieuw.",
      errRateLimited: "Te veel inlogpogingen. Wacht even en probeer het opnieuw.",
      errInvalidInput: "Sommige velden zijn ongeldig of ontbreken. Controleer de velden en probeer opnieuw.",
      errInvalidTransition: "Deze actie kan nu niet worden uitgevoerd voor deze melding. Vernieuw en probeer opnieuw.",
      errInvalidAssignee: "Kies een geldige collega om deze melding aan toe te wijzen.",
      errInvalidOutcome: "Kies een geldige uitkomst voordat je deze melding afsluit.",
      errTemplateUnapproved: "Dit WhatsApp-sjabloon is nog niet goedgekeurd en kan niet worden verstuurd.",
      errChannelNotSupported: "Deze actie wordt niet ondersteund op dit kanaal.",
      errConflict: "Deze melding is net door iemand anders bijgewerkt. Vernieuw het bord en probeer opnieuw.",
      errWindowClosed: "Antwoordtijd voorbij. Stuur een goedgekeurd sjabloon of plaats een interne notitie.",
      errResolveGate: "Vul eerst de verplichte velden bij Gegevens in en sluit daarna af.",
      errUnresolvedCases: "Sluit eerst alle open meldingen in dit gesprek voordat je teruggeeft aan de bot.",
      errNotInHumanMode: "Dit gesprek wordt al door de bot beantwoord.",
      errForbidden: "Je hebt geen rechten voor deze actie. Vraag een leidinggevende om toegang.",
      errNotFound: "Deze melding is niet gevonden. Kies een andere kaart op het bord.",
      errGeneric: "Er ging iets mis. Probeer het opnieuw.",
      errSend: "Bericht versturen is niet gelukt. Controleer je verbinding en probeer opnieuw.",
      errSave: "Opslaan is niet gelukt. Controleer de velden en probeer opnieuw.",
      promptReassign: "Waarom wijs je deze melding opnieuw toe?",
      promptRelease: "Waarom geef je deze melding vrij?",
      promptReopen: "Waarom heropen je deze melding?",
      controlsBtn: "Beheer",
      controlsTitle: "Desk-beheer",
      controlsBotSection: "Automatische bot-antwoorden (alle medewerkers)",
      controlsBotOnDesc: "De bot beantwoordt op dit moment automatisch geschikte vragen van medewerkers.",
      controlsBotOffDesc: "Automatische bot-antwoorden zijn gepauzeerd voor alle medewerkers. Berichten gaan naar het team.",
      controlsPauseBtn: "Bot overal pauzeren…",
      controlsResumeBtn: "Bot overal hervatten…",
      controlsConfirmPauseTitle: "Automatische bot-antwoorden voor alle medewerkers pauzeren?",
      controlsConfirmResumeTitle: "Automatische bot-antwoorden voor alle medewerkers hervatten?",
      controlsConfirmImpact: "Dit geldt direct voor alle gesprekken met alle medewerkers op elk kanaal.",
      controlsConfirmPauseGo: "Bevestig pauzeren",
      controlsConfirmResumeGo: "Bevestig hervatten",
      controlsReadOnlyNote: "Alleen een teamleider kan automatische bot-antwoorden wijzigen.",
      controlsAlertsSection: "Browsermeldingen",
      controlsChimeLabel: "Geluidssignaal bij urgente veiligheid",
      controlsChimeDesc: "Speel een kort signaal af in dit tabblad zodra een nieuwe urgente melding binnenkomt.",
      controlsDutySection: "Jouw beschikbaarheid",
      llmBadgeOff: "LLM UIT",
      llmBadgeShadow: "LLM SCHADUW",
      llmBadgeOn: "LLM AAN",
      llmPanelTitle: "LLM-status",
      llmPanelReadOnlyNote: "Alleen-lezen overzicht (beperkt tot jouw wachtrijen; geen medewerkertekst of PII).",
      llmLoading: "LLM-status laden…",
      llmLoadErr: "Kon LLM-status niet laden. Probeer Vernieuwen.",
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
      llmNotConfigured: "Niet ingesteld",
      llmYes: "Ja",
      llmNo: "Nee",
      cancel: "Annuleren",
      closeModalTitle: "Melding afsluiten",
      closeOutcomeLabel: "Kies een uitkomst",
      closeHandbackOpt: "Na afsluiten ook teruggeven aan de bot",
      closeHandbackNote: "Vink dit alleen aan als de bot dit gesprek weer mag overnemen.",
      closeHandbackBlockedNote: "Er is nog een andere open melding in dit gesprek, dus het gesprek blijft bij het team.",
      closeHandbackRestrictedNote: "Er staat nog een open melding in een afgeschermde wachtrij; een bevoegde collega moet die eerst afsluiten voordat het gesprek terug kan naar de bot.",
      convHandbackDone: "Gesprek is teruggegeven aan de bot.",
      closePartialNotice: "Melding afgesloten, maar er is nog een andere open melding in dit gesprek — het gesprek bleef bij het team.",
      reasonReleaseTitle: "Melding vrijgeven",
      reasonReassignTitle: "Melding opnieuw toewijzen",
      reasonReopenTitle: "Melding heropenen",
      reasonLabel: "Korte reden (verplicht)",
      reasonPlaceholder: "Schrijf een korte reden voor het teamlogboek…",
      reasonRequired: "Vul eerst een korte reden in om door te gaan.",
      reasonSubmitBtn: "Bevestigen",
      secNow: "Nu",
      secWorker: "Medewerker",
      secHistory: "Geschiedenis",
      addTagBtn: "+ Label",
      closeTagsBtn: "Klaar",
      noTagsYet: "Geen labels",
      waitBtn: "Wacht ▾",
      waitTitle: "Op wachten zetten",
      waitWhoLabel: "Wacht op",
      waitWhenLabel: "Opvolgmoment",
      waitPreset2h: "+2u",
      waitPresetTomorrow9: "Morgen 09:00",
      waitPresetCustom: "Zelf kiezen",
      waitConfirmBtn: "Op wachten zetten",
      taskPreset2h: "+2u",
      taskPresetToday17: "Vandaag 17:00",
      taskPresetTomorrow9: "Morgen 09:00",
      taskPresetCustom: "Zelf kiezen",
      taskOverdue: "Te laat",
      taskDueToday: "Vandaag",
      routeNotFoundTitle: "Melding niet gevonden",
      routeNotFoundBody: "Deze melding bestaat niet of is niet meer beschikbaar.",
      routeNoAccessTitle: "Geen toegang tot deze melding",
      routeNoAccessBody: "Deze melding staat in een beperkte wachtrij buiten jouw rechten.",
      backToBoardBtn: "Terug naar bord",
      titleBase: "Worker Desk · Flextalent4U",
      urgentAlertPill: "{n} spoed",
      outcomes: [
        ["answered", "Vraag beantwoord"],
        ["action_completed", "Opgelost door ons team"],
        ["referred", "Doorgezet naar de planner"],
        ["worker_withdrew", "Geen antwoord nodig"],
        ["duplicate", "Dubbele melding"],
      ],
    },
  };

  const BOARD_COLUMNS = ["unassigned", "mine", "claimed_by_others", "waiting", "resolved"];
  const CATEGORY_CODES = ["pay", "sick", "transport", "housing", "contract", "safety", "intake"];
  const PRIORITY_CODES = ["urgent", "high", "normal", "low"];
  const LANGUAGE_CODES = ["en", "nl", "pl", "ro", "other"];
  const NEXT_ACTION_CODES = ["review", "call", "reply", "escalate", "follow_up", "verify_docs", "cover_shift"];
  const QUEUE_CODES = ["intake", "operations", "payroll", "safety", "restricted_welfare"];
  const RAW_ID_RE = /^(?:worker:[a-z0-9_-]+|wk_[a-z0-9_-]+|conv_[a-z0-9_-]+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
  const DEFAULT_REF_NAME_RE = /^(?:worker|medewerker)(?:\s+(?:worker|(?:wk|tg|waha)_[a-z0-9_-]*|#[0-9a-f]{4,}|[0-9a-f]{6,}|··[a-z0-9]+))?$/i;

  function parseDeskRoute(pathname, hash) {
    const clean = String(pathname || "/").replace(/\/+$/, "") || "/";
    if (clean === "/board") return { kind: "board", caseId: null, convId: null, cardId: null, locale: null };
    const caseMatch = clean.match(/^\/cases\/([^/]+)$/);
    if (caseMatch) return { kind: "case", caseId: decodeURIComponent(caseMatch[1]), convId: null, cardId: null, locale: null };
    const convDetailMatch = clean.match(/^\/conversations\/([^/]+)$/);
    if (convDetailMatch) return { kind: "conversations", caseId: null, convId: decodeURIComponent(convDetailMatch[1]), cardId: null, locale: null };
    if (clean === "/conversations") return { kind: "conversations", caseId: null, convId: null, cardId: null, locale: null };
    const faqCardMatch = clean.match(/^\/faqs\/([^/]+)\/([^/]+)$/);
    if (faqCardMatch) {
      return {
        kind: "faqs",
        caseId: null,
        convId: null,
        cardId: decodeURIComponent(faqCardMatch[1]),
        locale: decodeURIComponent(faqCardMatch[2]),
      };
    }
    if (clean === "/faqs") return { kind: "faqs", caseId: null, convId: null, cardId: null, locale: null };
    if (clean === "/" && hash === "#faqs") return { kind: "faqs", caseId: null, convId: null, cardId: null, locale: null };
    if (clean === "/" && hash === "#conversations") return { kind: "conversations", caseId: null, convId: null, cardId: null, locale: null };
    return { kind: "board", caseId: null, convId: null, cardId: null, locale: null };
  }

  function buildDeskPath(route) {
    if (!route || route.kind === "board") return "/";
    if (route.kind === "case" && route.caseId) return `/cases/${encodeURIComponent(route.caseId)}`;
    if (route.kind === "conversations") {
      return route.convId ? `/conversations/${encodeURIComponent(route.convId)}` : "/conversations";
    }
    if (route.kind === "faqs") {
      return route.cardId && route.locale
        ? `/faqs/${encodeURIComponent(route.cardId)}/${encodeURIComponent(route.locale)}`
        : "/faqs";
    }
    return "/";
  }

  const initialRoute = parseDeskRoute(window.location?.pathname, window.location?.hash);
  let storedChime = true;
  try {
    if (typeof localStorage !== "undefined" && localStorage.getItem("wd_alert_chime") === "false") storedChime = false;
  } catch { /* ignore storage errors */ }

  const state = {
    lang: "en",
    theme: window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light",
    duty: true,
    staff: null,
    data: null,
    detail: null,
    mode: initialRoute.kind === "faqs" ? "faqs" : initialRoute.kind === "conversations" ? "conversations" : "board", // "board" | "conversations" | "faqs"
    search: "",
    boardFilter: "all",
    selectedId: initialRoute.kind === "case" ? initialRoute.caseId : null,
    convData: null,
    convDetail: null,
    selectedConvId: initialRoute.kind === "conversations" ? initialRoute.convId : null,
    convFilter: "all",
    convSearch: "",
    caseTab: "chat", // "chat" | "details" (used below 1360px and on phone)
    menuOpen: false,
    llmOpen: false,
    llmStatus: null,
    llmLoading: false,
    llmError: false,
    faqData: null,
    faqGaps: null,
    faqSearch: "",
    faqLang: "en", // language filter for the FAQ list: "all" or a locale code; a fresh page starts on English, the language the bot sends
    faqReview: null, // { key, body, before } while the moderator checks a change before saving
    faqEdit: null, // { key, vals } keeps typed values when going back from the check step
    faqNoChange: null, // key of the answer where "Check change" found nothing to save
    selectedFaqKey: initialRoute.kind === "faqs" && initialRoute.cardId && initialRoute.locale ? `${initialRoute.cardId}::${initialRoute.locale}` : null,
    faqCardOpen: Boolean(initialRoute.kind === "faqs" && initialRoute.cardId && initialRoute.locale),
    faqHistory: [],
    faqError: "",
    showFaqImport: false,
    faqImportText: "",
    // Composer drafts live in memory only (never localStorage), one entry per case.
    // Each entry keeps the reply and the internal note apart, so text can never move from one to the other.
    drafts: new Map(),
    showResolve: false,
    showReconcile: false,
    autosaveMsg: "",
    lastScrolledKey: "",
    // Slice 1 ControlsAndModalState (preserved across 8s background polls, FR-017)
    controlsOpen: false,
    killSwitchConfirm: false,
    alertChime: storedChime,
    closeModal: null, // { caseId, outcome, handback } | null
    waitPopover: null, // { caseId, waitingOn, preset, customDue } | null
    reasonModal: null, // { kind, caseId, targetActor?, reason, err? } | null
    panelOpen: null, // { caseId, now, worker, history } | null
    tagPopOpen: false,
    taskDrafts: new Map(), // Map<caseId, { title, preset, customDue }>
    seenUrgentCaseIds: new Set(),
    urgentSeeded: false,
    routeError: null, // { kind: "not_found" | "forbidden", caseId } | null
  };

  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const L = () => COPY[state.lang] || COPY.en;
  const fmt = (s, vars = {}) => String(s ?? "").replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ""));
  const humanize = (code) => {
    const s = String(code ?? "").replace(/_/g, " ").trim();
    return s ? s.charAt(0).toUpperCase() + s.slice(1) : "";
  };
  const labelOf = (map, code) => (map && map[code]) || humanize(code);
  const clip = (s, n) => {
    const t = String(s ?? "");
    return t.length > n ? `${t.slice(0, n - 1)}…` : t;
  };
  const timeOf = (iso) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const dayTimeOf = (iso) => new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const dayKeyOf = (iso) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const dayLabelOf = (iso) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleDateString(state.lang === "nl" ? "nl-NL" : "en-US", { month: "short", day: "numeric", year: "numeric" });
  };
  const BOT_TIMELINE_KINDS = new Set(["faq", "acknowledgment", "safety", "follow_up", "disclosure", "optout"]);
  const attachmentTextOf = (m) => {
    const map = L().attachmentLabels || {};
    return map[m.message_type] || map.generic || "Attachment sent";
  };
  let presenceTimer = null;
  let livePollTimer = null;
  let pollInFlight = false;
  const LIVE_POLL_MS = 8000;

  function applyTheme() {
    document.documentElement.dataset.theme = state.theme;
  }

  // ---------- Composer drafts and personal-data check ----------

  function draftEntry(caseId) {
    let entry = state.drafts.get(caseId);
    if (!entry) {
      entry = { mode: "reply", reply: "", note: "", idem: null, pii: null, bsnOkFor: null, sending: false };
      state.drafts.set(caseId, entry);
    }
    return entry;
  }

  // Normalize before checking, so look-alike spaces and invisible characters cannot hide a number:
  // NFKC turns non-breaking/thin spaces and full-width digits into plain ones; zero-width characters and soft hyphens are dropped.
  function normalizeForPii(text) {
    return String(text ?? "")
      .normalize("NFKC")
      .replace(/[\u200B-\u200D\u2060\uFEFF\u00AD]/g, "")
      .replace(/\s+/g, " ");
  }

  // IBAN: a country code and 2 check digits, then 11-30 letters/digits, optionally split by spaces, dots, dashes or slashes.
  // Blocked when it holds at least 10 digits, so an IBAN with a typo in it is still caught.
  const IBAN_RE = /\b[A-Z]{2}\d{2}(?:[ .\/-]?[A-Z0-9]){11,30}/gi;

  function looksLikeIban(text) {
    for (const m of normalizeForPii(text).matchAll(IBAN_RE)) {
      if ((m[0].match(/\d/g) || []).length >= 10) return true;
    }
    return false;
  }

  const BSN_RE = /(?<![\d.])(\d{3})[ .-]?(\d{3})[ .-]?(\d{3})(?!\d)/g;

  // Dutch BSN "11-proef": 9*d1 + 8*d2 + ... + 2*d8 - 1*d9 must be divisible by 11.
  function looksLikeBsn(text) {
    for (const m of normalizeForPii(text).matchAll(BSN_RE)) {
      const d = `${m[1]}${m[2]}${m[3]}`.split("").map(Number);
      if (d.every((x) => x === 0)) continue;
      let sum = 0;
      for (let i = 0; i < 8; i += 1) sum += d[i] * (9 - i);
      sum -= d[8];
      if (sum % 11 === 0) return true;
    }
    return false;
  }

  function piiKind(text) {
    if (looksLikeIban(text)) return "iban";
    if (looksLikeBsn(text)) return "bsn";
    return null;
  }

  // For every free-text path outside the composer (retry, to-do, case fields, FAQ answer):
  // an IBAN always blocks; a BSN look-alike needs an explicit confirm. Returns true when the text may be sent.
  function piiAllowed(text) {
    const kind = piiKind(text);
    if (kind === "iban") { showBanner(L().piiIban, true); return false; }
    if (kind === "bsn") {
      const ok = typeof confirm === "function" && confirm(L().piiBsnConfirm);
      if (!ok) showBanner(L().piiBsn, true);
      return Boolean(ok);
    }
    return true;
  }

  // ---------- Display helpers ----------

  function legacyDefaultMaskedPhone(ref) {
    const s = String(ref ?? "").trim();
    if (!s) return "";
    const short = s.slice(0, 6);
    return `+31 6 **** ${short.slice(-4).padStart(4, "0")}`;
  }

  function isLegacyDefaultName(raw, ref) {
    const trimmed = String(raw ?? "").trim();
    if (!trimmed || RAW_ID_RE.test(trimmed) || DEFAULT_REF_NAME_RE.test(trimmed)) return true;
    const s = String(ref ?? "").trim();
    if (!s) return false;
    const lower = trimmed.toLowerCase();
    const front6 = s.slice(0, 6).toLowerCase();
    const back6 = s.slice(-6).toLowerCase();
    if (front6 && (lower === `worker ${front6}` || lower === `medewerker ${front6}`)) return true;
    if (back6.length >= 4 && (lower === `worker ${back6}` || lower === `medewerker ${back6}`)) return true;
    return false;
  }

  function workerDisplayName(item) {
    const raw = String(item?.worker_profile?.display_name ?? item?.display_name ?? "").trim();
    const ref = item?.worker_ref ?? item?.worker_profile?.worker_ref ?? "";
    if (isLegacyDefaultName(raw, ref)) return L().workerFallback;
    return raw;
  }

  function genuineMaskedPhone(raw, item) {
    const trimmed = String(raw ?? "").trim();
    if (!trimmed) return "";
    const ref = String(item?.worker_ref ?? item?.worker_profile?.worker_ref ?? "").trim();
    if ((item && channelOf(item) === "Telegram") || /^worker:tg_/i.test(ref)) return "";
    if (/\(opaque\)/i.test(trimmed)) return "";
    if (ref) {
      const legacyMask = legacyDefaultMaskedPhone(ref);
      if (legacyMask && trimmed.toLowerCase() === legacyMask.toLowerCase()) return "";
      const back4 = ref.slice(-4);
      const rawName = item?.worker_profile?.display_name ?? item?.display_name ?? "";
      if ((!rawName || isLegacyDefaultName(rawName, ref)) && /^\d{4}$/.test(back4) && trimmed === `+31 6 **** ${back4}`) return "";
    }
    if (!/^[+\d\s().*•-]+$/.test(trimmed) || !/[*•]{2,}/.test(trimmed) || /\d{5,}/.test(trimmed)) return "";
    if ((trimmed.match(/\d/g) || []).length > 7) return "";
    return /(?<!\d)\d{2,4}$/.test(trimmed) ? trimmed : "";
  }

  // Deterministic 16-hex (64-bit) dual-lane cross-mixed finalized tag for opaque workers.
  function opaqueWorkerCode(ref) {
    const s = String(ref ?? "").trim();
    if (!s) return "";
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    for (let i = 0; i < s.length; i += 1) {
      const c = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193);
      h2 = Math.imul(h2 ^ (c + Math.imul(i + 1, 31)), 0x85ebca6b);
      h1 ^= h2 >>> 13;
      h2 ^= h1 >>> 11;
    }
    h1 ^= s.length;
    h2 ^= Math.imul(s.length, 0x27d4eb2d);
    h1 ^= h1 >>> 16; h1 = Math.imul(h1, 0x85ebca6b); h1 ^= h1 >>> 13; h1 = Math.imul(h1, 0xc2b2ae35); h1 ^= h1 >>> 16;
    h2 ^= h2 >>> 16; h2 = Math.imul(h2, 0xc2b2ae35); h2 ^= h2 >>> 13; h2 = Math.imul(h2, 0x27d4eb2d); h2 ^= h2 >>> 16;
    const hi = ((h1 ^ (h2 >>> 16)) >>> 0).toString(16).toUpperCase().padStart(8, "0");
    const lo = ((h2 ^ (h1 >>> 16)) >>> 0).toString(16).toUpperCase().padStart(8, "0");
    return hi + lo;
  }

  function opaqueContactLabel(channel) {
    const ch = String(channel || "").trim() || "Chat";
    const map = L().opaqueContact || {};
    return map[ch] || fmt(map.fallback || "{channel} (ID hidden)", { channel: ch });
  }

  // When no real name is known: use last 2-4 digits of a genuine masked phone ("Worker ··4821"),
  // or a deterministic 16-hex opaque tag ("Worker #7F2A91C4B80E135D") for opaque channels. Never slices words like "aque" or "rker".
  function workerLabel(item) {
    const name = workerDisplayName(item);
    if (name !== L().workerFallback) return name;
    const phone = genuineMaskedPhone(item?.worker_profile?.masked_phone ?? item?.masked_phone ?? "", item);
    if (phone) {
      const m = phone.match(/(\d{2,4})$/);
      if (m) return `${name} ··${m[1]}`;
    }
    const ref = [item?.worker_ref, item?.worker_profile?.worker_ref, item?.conversation_id, item?.case_id]
      .map((v) => String(v ?? "").trim())
      .find(Boolean) || "";
    const code = opaqueWorkerCode(ref);
    return code ? `${name} #${code}` : name;
  }

  function actorDisplayName(actor, staffDir, workerName) {
    const raw = String(actor ?? "").trim();
    if (!raw) return L().workerFallback;
    if (raw === "system" || raw === "bot" || raw === "auto") return L().autoActor;
    const staffMatch = (staffDir || []).find((s) => s.actor === raw);
    if (staffMatch?.display_name) return staffMatch.display_name;
    if (raw.startsWith("staff-")) {
      const rest = raw.slice(6);
      return rest ? rest.charAt(0).toUpperCase() + rest.slice(1) : L().autoActor;
    }
    if (RAW_ID_RE.test(raw) || DEFAULT_REF_NAME_RE.test(raw)) return workerName || L().workerFallback;
    return raw;
  }

  function isAdminRole(staff) {
    return Boolean(staff && staff.role === "admin");
  }

  function resetToLogin(message) {
    if (presenceTimer) clearInterval(presenceTimer);
    if (livePollTimer) clearInterval(livePollTimer);
    presenceTimer = null;
    livePollTimer = null;
    state.staff = null;
    state.data = null;
    state.detail = null;
    state.selectedId = null;
    state.showResolve = false;
    state.showReconcile = false;
    state.menuOpen = false;
    state.controlsOpen = false;
    state.killSwitchConfirm = false;
    state.closeModal = null;
    state.waitPopover = null;
    state.reasonModal = null;
    state.routeError = null;
    document.title = L().titleBase;
    render();
    const loginErr = $("#dkLoginErr");
    if (loginErr && message) {
      loginErr.textContent = message;
      loginErr.hidden = false;
    }
  }

  function updateBrowserAlerts(cases) {
    const list = Array.isArray(cases) ? cases : [];
    const attentionCount = list.filter((c) => c.state !== "resolved" && (!c.assignee || c.priority === "urgent")).length;
    document.title = attentionCount > 0 ? `(${attentionCount}) ${L().titleBase}` : L().titleBase;

    const urgentOpenIds = list
      .filter((c) => c.state !== "resolved" && c.priority === "urgent")
      .map((c) => c.case_id);
    if (!state.urgentSeeded) {
      for (const id of urgentOpenIds) state.seenUrgentCaseIds.add(id);
      state.urgentSeeded = true;
      return;
    }
    let hasNewUrgent = false;
    for (const id of urgentOpenIds) {
      if (!state.seenUrgentCaseIds.has(id)) {
        state.seenUrgentCaseIds.add(id);
        hasNewUrgent = true;
      }
    }
    if (hasNewUrgent && state.alertChime) {
      playUrgentChime();
    }
  }

  function playUrgentChime() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext || globalThis.AudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(880, ctx.currentTime);
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.26);
      setTimeout(() => { try { ctx.close?.(); } catch { /* ignore */ } }, 350);
    } catch {
      // Autoplay restriction or unsupported browser: fail silently while keeping visual indicators
    }
  }

  function computePresetDueIso(preset, customDue) {
    const now = new Date();
    if (preset === "custom" && customDue) {
      const parsed = new Date(customDue);
      if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
    }
    if (preset === "today_17") {
      const d = new Date(now.getTime());
      d.setHours(17, 0, 0, 0);
      if (d.getTime() <= now.getTime()) d.setDate(d.getDate() + 1);
      return d.toISOString();
    }
    if (preset === "tomorrow_9") {
      const d = new Date(now.getTime());
      d.setDate(d.getDate() + 1);
      d.setHours(9, 0, 0, 0);
      return d.toISOString();
    }
    return new Date(now.getTime() + 2 * 3600_000).toISOString();
  }

  function taskDraftFor(caseId) {
    let d = state.taskDrafts.get(caseId);
    if (!d) {
      d = { title: "", preset: "+2h", customDue: "" };
      state.taskDrafts.set(caseId, d);
    }
    return d;
  }

  function pushRoutePath(route, replace = false) {
    try {
      const target = buildDeskPath(route);
      const cur = String(window.location?.pathname || "/");
      if (cur === target) return;
      if (replace) window.history?.replaceState?.(null, "", target);
      else window.history?.pushState?.(null, "", target);
    } catch { /* ignore history errors */ }
  }

  function friendlyError(err, fallbackKey = "errGeneric") {
    const code = String(err?.payload?.error || err?.code || "").toLowerCase();
    if (code === "unauthenticated" || err?.status === 401) return L().errSessionExpired;
    if (code === "rate_limited" || err?.status === 429) return L().errRateLimited;
    if (code === "invalid_credentials") return L().errInvalidCredentials;
    if (code === "invalid_input" || code === "invalid_json") return L().errInvalidInput;
    if (code === "invalid_transition") return L().errInvalidTransition;
    if (code === "invalid_assignee") return L().errInvalidAssignee;
    if (code === "invalid_outcome_code") return L().errInvalidOutcome;
    if (code === "template_unapproved") return L().errTemplateUnapproved;
    if (code === "channel_not_supported") return L().errChannelNotSupported;
    if (code === "conflict" || code === "version_conflict" || code === "already_claimed") return L().errConflict;
    if (code === "window_expired") return L().errWindowClosed;
    if (code === "open_case_exists") return L().errOpenCaseExists;
    if (code === "resolve_gate_failed") return L().errResolveGate;
    if (code === "unresolved_cases_exist") return L().errUnresolvedCases;
    if (code === "not_in_human_mode") return L().errNotInHumanMode;
    if (code === "forbidden") return L().errForbidden;
    if (code === "not_found") return L().errNotFound;
    return L()[fallbackKey] || L().errGeneric;
  }

  function showBanner(msg, isErr = false) {
    const el = $("#dkBanner");
    el.className = "dk-banner" + (isErr ? " err" : "");
    el.innerHTML = `<span>${esc(msg)}</span><button type="button" class="btn" id="dkBannerClose">OK</button>`;
    el.hidden = false;
    $("#dkBannerClose").onclick = () => { el.hidden = true; };
  }

  async function api(path, method = "GET", body) {
    const res = await fetch(path, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = await res.json();
    if (!res.ok) {
      const extra = Array.isArray(json.missing) ? ` (${json.missing.join(", ")})` : "";
      const err = new Error((json.message || json.error || `HTTP ${res.status}`) + extra);
      err.status = res.status;
      err.payload = json;
      if (res.status === 401 && path !== "/api/auth/login" && path !== "/api/auth/me") {
        resetToLogin(L().errSessionExpired);
      }
      throw err;
    }
    return json;
  }

  function windowLabel(channel, status, remainingMin) {
    const w = L().win;
    if (channel === "Telegram") return w.none;
    if (status === "closed") return w.closed;
    if (remainingMin == null) return w.open;
    const h = Math.floor(remainingMin / 60);
    const m = remainingMin % 60;
    return fmt(status === "closing_soon" ? w.soon : w.left, { h, m });
  }

  function windowClass(channel, status) {
    if (channel === "Telegram") return "";
    return status === "closed" ? "p-closed" : status === "closing_soon" ? "p-closing_soon" : "p-open";
  }

  function toDatetimeLocal(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  }

  function channelOf(item) {
    if (item && (item.channel === "Telegram" || item.channel === "WhatsApp")) return item.channel;
    return String(item?.conversation_id || "").startsWith("conv_tg_") ? "Telegram" : "WhatsApp";
  }

  // Exact single-column assignment, precedence:
  // Resolved > Waiting > Mine > Claimed by others > Unassigned.
  // Fail-visible: never returns null for any case.
  function boardColumnOf(c, actor) {
    if (c.state === "resolved") return "resolved";
    if (c.state === "waiting" || (c.waiting_on && c.waiting_on !== "none")) return "waiting";
    if (c.state === "claimed" && actor && c.assignee === actor) return "mine";
    if (c.state === "claimed" && c.assignee && c.assignee !== actor) return "claimed_by_others";
    if (c.state === "open" && !c.assignee) return "unassigned";
    return "unassigned";
  }

  // Strip technical IDs from card preview display only (never alters stored values).
  function sanitizeCardPreview(text) {
    return String(text ?? "")
      .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "")
      .replace(/\bworker:(?:tg|waha)_[a-z0-9_-]+\b/gi, "")
      .replace(/\bworker:[a-z0-9_-]+\b/gi, "")
      .replace(/\bSUP-\d+\b/gi, "")
      .replace(/\bv\d+\b/gi, "")
      .replace(/\s+/g, " ")
      .replace(/^[\s·|:,-]+|[\s·|:,-]+$/g, "")
      .trim();
  }

  function cardPreviewText(c) {
    return sanitizeCardPreview(c.summary) || sanitizeCardPreview(c.preview) || "";
  }

  function matchesSearch(c, q) {
    if (!q) return true;
    const hay = [
      workerDisplayName(c),
      workerLabel(c),
      channelOf(c),
      c.category || "",
      labelOf(L().categories, c.category),
      c.priority || "",
      c.state || "",
      c.summary || "",
      c.next_action_text || "",
      c.preview || "",
      c.notes_text || "",
      (c.tags || []).join(" "),
    ]
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  }

  function filteredCases() {
    if (!state.data) return [];
    const q = state.search.trim().toLowerCase();
    return state.data.cases.filter((c) => matchesSearch(c, q));
  }

  function startPresenceHeartbeat() {
    if (presenceTimer) clearInterval(presenceTimer);
    presenceTimer = setInterval(async () => {
      if (!state.staff || isAdminRole(state.staff) || !state.selectedId) return;
      if (document.visibilityState === "hidden") return;
      try {
        const res = await api(`/api/cases/${encodeURIComponent(state.selectedId)}/presence`, "POST", {});
        if (state.detail && state.detail.case.case_id === state.selectedId) {
          state.detail.active_viewers = res.active_viewers || [];
          renderCollisionBar();
        }
      } catch {
        // Ignore transient presence heartbeat errors
      }
    }, 25000);
    startLivePolling();
  }

  async function runBackgroundPoll() {
    if (!state.staff || isAdminRole(state.staff) || pollInFlight) return;
    if (document.visibilityState === "hidden") return;
    pollInFlight = true;
    try {
      if (state.mode === "conversations") {
        await refreshConversations(state.selectedConvId ?? undefined, { background: true });
      } else {
        await refreshAll(undefined, { background: true });
      }
    } catch {
      // Ignore transient poll errors; 401 is handled inside api()
    } finally {
      pollInFlight = false;
    }
  }

  function startLivePolling() {
    if (livePollTimer) clearInterval(livePollTimer);
    livePollTimer = setInterval(() => {
      void runBackgroundPoll();
    }, LIVE_POLL_MS);
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && state.staff && !isAdminRole(state.staff)) {
      void runBackgroundPoll();
    }
  });

  function collisionText(viewers) {
    return fmt(L().alsoViewing, { names: viewers.map((v) => v.display_name).join(", ") });
  }

  function renderCollisionBar() {
    const bar = $("#dkCollision");
    if (!bar || !state.detail) return;
    const viewers = state.detail.active_viewers || [];
    if (!viewers.length) {
      bar.hidden = true;
      return;
    }
    bar.hidden = false;
    bar.textContent = collisionText(viewers);
  }

  function faqKeyOf(c) {
    return `${c.card_id}::${c.locale}`;
  }

  // Same rule as the case view: a slower, older answer list or history never replaces a newer pick.
  let convSeq = 0;
  async function refreshConversations(selectConvId, opts = {}) {
    const seq = ++convSeq;
    if (selectConvId !== undefined) state.selectedConvId = selectConvId;
    const data = await api("/api/conversations");
    if (seq !== convSeq) return;
    state.convData = data;
    const list = data?.conversations || [];
    if (state.selectedConvId && !list.some((c) => c.conversation_id === state.selectedConvId)) {
      state.selectedConvId = null;
      state.convDetail = null;
    }
    const wantId = state.selectedConvId;
    const detail = wantId ? await api(`/api/conversations/${encodeURIComponent(wantId)}`) : null;
    if (seq !== convSeq || state.selectedConvId !== wantId) return;
    state.convDetail = detail;
    if (!opts.background && !state.data) {
      await refreshAll(undefined, { background: true });
      return;
    }
    render();
  }

  let faqSeq = 0;
  async function refreshFaqs(selectKey) {
    const seq = ++faqSeq;
    if (selectKey !== undefined && selectKey !== state.selectedFaqKey) {
      state.selectedFaqKey = selectKey;
      state.faqReview = null;
      state.faqEdit = null;
    }
    const [data, gapsData] = await Promise.all([
      api("/api/faqs"),
      api("/api/faqs/gaps").catch(() => ({ gaps: [], excluded_restricted: true })),
    ]);
    if (seq !== faqSeq) return;
    state.faqData = data;
    state.faqGaps = gapsData && Array.isArray(gapsData.gaps) ? gapsData : { gaps: [], excluded_restricted: true };
    const all = state.faqData?.cards || [];
    if (state.selectedFaqKey && !all.some((c) => faqKeyOf(c) === state.selectedFaqKey)) {
      state.selectedFaqKey = all[0] ? faqKeyOf(all[0]) : null;
    } else if (!state.selectedFaqKey && all[0]) {
      const firstConflict = all.find((c) => c.conflict);
      state.selectedFaqKey = faqKeyOf(firstConflict || all[0]);
    }
    const sel = all.find((c) => faqKeyOf(c) === state.selectedFaqKey) || null;
    let history = [];
    if (sel) {
      const h = await api(`/api/faqs/${encodeURIComponent(sel.card_id)}/${encodeURIComponent(sel.locale)}/history`);
      if (seq !== faqSeq) return;
      history = h.history || [];
    }
    state.faqHistory = history;
    render();
  }

  // The case detail only counts when it belongs to the case that is open right now.
  function currentDetail() {
    return state.detail && state.detail.case?.case_id === state.selectedId ? state.detail : null;
  }

  // No case is opened automatically: the board starts full width, and a case opens when a moderator picks one.
  // The new selection is taken before any network wait, and every refresh carries a sequence number:
  // a slower, older response (for example the case you clicked first) is dropped instead of replacing the open case.
  // Captures live draft text, focus, caret selection, and scroll position before a background poll redraw.
  let pendingPreservedUi = null;
  function captureUiPreservation() {
    const active = document.activeElement;
    const detail = currentDetail();
    const convEl = $(".dk-conv");
    const cmainEl = $(".dk-cmain");
    let draftFocus = null;
    if (detail) {
      const ta = $("#dkDraft");
      const entry = draftEntry(detail.case.case_id);
      if (ta && ta.dataset?.case === detail.case.case_id && ta.dataset?.mode === entry.mode && typeof ta.value === "string") {
        entry[entry.mode] = ta.value;
      }
      if (active && active.id === "dkDraft") {
        draftFocus = {
          caseId: detail.case.case_id,
          selectionStart: typeof active.selectionStart === "number" ? active.selectionStart : null,
          selectionEnd: typeof active.selectionEnd === "number" ? active.selectionEnd : null,
        };
      }
    }
    const convNearBottom = convEl ? (convEl.scrollHeight - (convEl.scrollTop + convEl.clientHeight) <= 48) : true;
    const cmainNearBottom = cmainEl ? (cmainEl.scrollHeight - (cmainEl.scrollTop + cmainEl.clientHeight) <= 48) : true;
    return {
      caseId: detail?.case?.case_id ?? null,
      draftFocus,
      convScrollTop: convEl ? convEl.scrollTop : null,
      convNearBottom,
      cmainScrollTop: cmainEl ? cmainEl.scrollTop : null,
      cmainNearBottom,
    };
  }

  let refreshSeq = 0;
  async function refreshAll(selectId, opts = {}) {
    const isBg = opts.background === true;
    const seq = ++refreshSeq;
    const prevId = state.selectedId;
    if (selectId !== undefined) state.selectedId = selectId;
    if (state.selectedId !== prevId) {
      state.caseTab = "chat";
      if (!currentDetail()) state.detail = null;
    }
    const data = await api("/api/cases");
    if (seq !== refreshSeq) return;
    state.data = data;
    if (typeof data.staff_on_duty === "boolean") state.duty = data.staff_on_duty;
    updateBrowserAlerts(data.cases);

    const wantId = state.selectedId;
    let detail = null;
    if (wantId) {
      try {
        detail = await api(`/api/cases/${encodeURIComponent(wantId)}`);
        state.routeError = null;
      } catch (err) {
        if (err?.status === 404 || err?.status === 403) {
          state.routeError = { kind: err.status === 403 ? "forbidden" : "not_found", caseId: wantId };
          detail = null;
        } else {
          throw err;
        }
      }
    } else {
      state.routeError = null;
    }
    if (seq !== refreshSeq || state.selectedId !== wantId) return;
    if (detail && detail.case?.case_id !== wantId) return;
    pendingPreservedUi = isBg ? captureUiPreservation() : null;
    state.detail = detail;
    if (!isBg && state.mode === "conversations" && !state.convData) {
      await refreshConversations(state.selectedConvId ?? undefined);
      return;
    }
    if (!isBg && (state.mode === "faqs" || !state.faqData)) {
      await refreshFaqs(state.selectedFaqKey ?? undefined);
      return;
    }
    render();
    pendingPreservedUi = null;
  }

  function closeCase(opts = {}) {
    state.selectedId = null;
    state.detail = null;
    state.routeError = null;
    state.showResolve = false;
    state.showReconcile = false;
    state.closeModal = null;
    state.waitPopover = null;
    state.reasonModal = null;
    state.tagPopOpen = false;
    if (!opts.fromPopstate) pushRoutePath({ kind: "board" });
    render();
  }

  function renderBoardCardHtml(c, col) {
    const isLate = c.due_at && Date.parse(c.due_at) < Date.now() && c.state !== "resolved";
    const dueText = c.due_at ? dayTimeOf(c.due_at) : "";
    const channel = channelOf(c);
    const name = workerLabel(c);
    const prioLbl = L().priorityLabels[c.priority] || c.priority;
    const waitReason = c.waiting_on && c.waiting_on !== "none" ? (L().waitingReasons[c.waiting_on] || humanize(c.waiting_on)) : "";
    const isUnassigned = col === "unassigned" && c.state === "open" && !c.assignee;
    const owner = col === "claimed_by_others" && c.assignee ? fmt(L().takenBy, { name: actorDisplayName(c.assignee, [], "") }) : "";
    const previewText = cardPreviewText(c);
    const winCls = windowClass(channel, c.window_status);
    const winBadgeHtml = channel !== "Telegram"
      ? `<span class="dk-pill ${winCls}">${esc(windowLabel(channel, c.window_status, c.window_remaining_minutes))}</span>`
      : "";

    return `
      <div role="listitem" class="dk-board-card" data-id="${esc(c.case_id)}" aria-current="${c.case_id === state.selectedId}" tabindex="0">
        <div class="dk-card-top">
          <span class="dk-pills">
            <span class="dk-pill p-ch-${channel.toLowerCase()}">${esc(channel)}</span>
            <span class="dk-pill p-${esc(c.priority)}">${esc(prioLbl)}</span>
          </span>
          ${winBadgeHtml}
        </div>
        <b class="dk-card-name">${esc(name)}</b>
        ${previewText ? `<span class="dk-prev">${esc(previewText)}</span>` : ""}
        <div class="dk-card-foot">
          <span class="dk-meta">
            ${owner ? `<span>${esc(owner)}</span>` : ""}
            ${c.intake_badge ? `<span class="dk-pill p-intake p-intake-${esc(c.intake_badge.status)}">${esc(fmt(L().intakeBadge, { a: c.intake_badge.answered_count, m: c.intake_badge.max_steps }))}</span>` : ""}
            ${waitReason ? `<span class="dk-pill p-human">${esc(waitReason)}</span>` : ""}
            ${dueText ? `<span class="dk-due ${isLate ? "late" : ""}">${esc(L().duePrefix)} ${esc(dueText)}</span>` : ""}
          </span>
          ${isUnassigned ? `<button type="button" class="btn btn-p dk-card-claim" data-card-claim="${esc(c.case_id)}" data-version="${c.version}">${esc(L().claimShort)}</button>` : ""}
        </div>
      </div>`;
  }

  function render() {
    document.documentElement.lang = state.lang;
    document.querySelectorAll("[data-i18n]").forEach((el) => {
      const v = L()[el.dataset.i18n];
      if (typeof v === "string") el.textContent = v;
    });
    document.querySelectorAll("[data-lang]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.lang === state.lang)));
    const userIn = $("#dkUser");
    if (userIn) userIn.placeholder = L().username;
    const passIn = $("#dkPass");
    if (passIn) passIn.placeholder = L().password;

    const app = $("#dkApp");
    const isAdmin = isAdminRole(state.staff);
    const hasStaffSession = Boolean(state.staff) && !isAdmin;
    $("#dkLogin").hidden = hasStaffSession;
    app.hidden = !hasStaffSession;
    const loginForm = $("#dkLoginForm");
    const adminGuard = $("#dkAdminGuard");
    if (loginForm) loginForm.hidden = isAdmin;
    if (adminGuard) {
      adminGuard.hidden = !isAdmin;
      if (isAdmin) {
        adminGuard.innerHTML = `
          <div class="dk-brand-mark">fj</div>
          <p class="eyebrow">${esc(L().eyebrow)}</p>
          <h2>${esc(L().adminOnDeskTitle)}</h2>
          <p class="dk-lsub">${esc(L().adminOnDeskBody)}</p>
          <div class="dk-admin-guard-acts">
            <a class="btn btn-p dk-full" href="/admin">${esc(L().openAdminHealth)}</a>
            <button type="button" class="btn dk-full" data-admin-logout="1">${esc(L().switchToStaffBtn)}</button>
          </div>`;
      } else {
        adminGuard.innerHTML = "";
      }
    }
    app.dataset.mode = state.mode;
    document.querySelectorAll("[data-ptab]").forEach((b) => {
      if (b.dataset?.ptab === state.mode) b.setAttribute("aria-current", "page");
      else b.removeAttribute?.("aria-current");
    });
    app.classList.toggle(
      "has-case",
      state.mode === "board" && Boolean(currentDetail() || state.routeError || (state.showReconcile && state.data?.unknown_replies?.length)),
    );
    app.classList.toggle("menu-open", state.menuOpen);
    const menuBtn = $("#dkMenuBtn");
    if (menuBtn) {
      menuBtn.setAttribute("aria-expanded", String(state.menuOpen));
      menuBtn.setAttribute("aria-label", L().menu);
    }
    if (!hasStaffSession || !state.data) {
      renderOverlays();
      return;
    }

    const ctrl = state.data.automation_control;
    const ctrlBtn = $("#dkControlsBtn");
    if (ctrlBtn) {
      ctrlBtn.textContent = `${L().controlsBtn} · ${ctrl.automation_enabled ? L().autoOn : L().autoPaused}`;
      ctrlBtn.title = L().autoTitle;
      ctrlBtn.className = "dk-ks dk-controls-btn" + (ctrl.automation_enabled ? "" : " off");
      ctrlBtn.setAttribute("aria-expanded", String(state.controlsOpen));
    }

    const llmBtn = $("#dkLlmBtn");
    if (llmBtn) {
      const rtLlm = state.data.runtime_status || {};
      const llmMode = state.llmStatus?.mode || rtLlm.classifier_mode || "off";
      const llmHealth = state.llmStatus?.health || rtLlm.llm_health || (llmMode === "off" ? "off" : "ok");
      const llmLabel = llmMode === "on" ? L().llmBadgeOn : llmMode === "shadow" ? L().llmBadgeShadow : L().llmBadgeOff;
      const dotCls = llmHealth === "error" ? "is-err" : llmHealth === "warn" ? "is-warn" : llmHealth === "ok" ? "is-ok" : "is-off";
      llmBtn.innerHTML = `<i class="dk-llm-dot ${dotCls}" aria-hidden="true"></i><span>${esc(llmLabel)}</span>`;
      llmBtn.setAttribute("aria-expanded", String(state.llmOpen));
    }

    $("#dkDuty").setAttribute("aria-checked", String(state.duty));
    $("#dkDutyLbl").textContent = state.duty ? L().dutyOn : L().dutyOff;
    $("#dkMe").innerHTML = `<b>${esc(state.staff.displayName)}</b><small>${esc(state.lang === "nl" ? state.staff.roleNl : state.staff.roleEn)}</small>`;
    renderOverlays();

    // Alert bar: unconfirmed sends (board) + zero-PII urgent count pill on phone (<768px) across all modes.
    const unknownCount = state.data.unknown_replies?.length || state.data.counts?.unknown_outbox || 0;
    const urgentCount = (state.data.cases || []).filter((c) => c.state !== "resolved" && c.priority === "urgent").length;
    const urgentPillHtml = urgentCount > 0
      ? `<button type="button" class="btn btn-sm dk-urgent-pill" data-urgent-alert="1">${esc(fmt(L().urgentAlertPill, { n: urgentCount }))}</button>`
      : "";
    const todayBar = $("#dkToday");
    const todayParts = [];
    if (state.mode === "board" && unknownCount > 0) {
      todayParts.push(`<button type="button" class="btn btn-danger" id="dkReconBtn">${esc(L().unconfirmedAlert)} (${unknownCount})</button>`);
    }
    if (urgentCount > 0) {
      todayParts.push(`<button type="button" class="btn btn-sm dk-urgent-pill dk-today-urgent" data-urgent-alert="1">${esc(fmt(L().urgentAlertPill, { n: urgentCount }))}</button>`);
    }
    if (todayParts.length > 0) {
      todayBar.hidden = false;
      todayBar.classList.toggle("dk-today-mobile-only", !(state.mode === "board" && unknownCount > 0));
      todayBar.innerHTML = todayParts.join("");
      if ($("#dkReconBtn")) {
        $("#dkReconBtn").onclick = () => { state.showReconcile = !state.showReconcile; render(); };
      }
    } else {
      todayBar.innerHTML = "";
      todayBar.classList.remove("dk-today-mobile-only");
      todayBar.hidden = true;
    }

    const rt = state.data.runtime_status || null;
    const rtHtml = rt
      ? (() => {
          const clsVal = rt.classifier_mode === "on" ? L().rtOn : rt.classifier_mode === "shadow" ? L().rtShadow : L().rtOff;
          const clsCls = rt.classifier_mode === "on" ? "p-open" : "";
          const inVal = rt.intake_enabled ? L().rtOn : L().rtOff;
          const inCls = rt.intake_enabled ? "p-open" : "";
          const wh = rt.webhook || {};
          const whVal = wh.status === "ok" ? L().rtOk : wh.status === "disabled" ? L().rtOff : L().rtIssue;
          const whCls = wh.status === "ok" ? "p-open" : wh.status === "disabled" ? "" : "p-urgent";
          const whExtra = wh.pending_update_count > 0 ? ` (${wh.pending_update_count})` : "";
          const dp = rt.dispatch || {};
          const dpVal = dp.status === "ok" ? L().rtOk : dp.status === "warn" ? L().rtWarn : L().rtIssue;
          const dpCls = dp.status === "ok" ? "p-open" : dp.status === "warn" ? "p-high" : "p-urgent";
          const dpTitle = `Telegram: ${dp.dead_letter_telegram ?? "—"} · WhatsApp/WAHA: ${dp.dead_letter_whatsapp ?? "—"}`;
          return `<div class="dk-rt-bar" data-runtime-bar="1">
            <button type="button" class="dk-pill dk-rt-btn ${clsCls}" data-act="open-llm">${esc(L().rtClassifier)}: ${esc(clsVal)}</button>
            <span class="dk-pill ${inCls}">${esc(L().rtIntake)}: ${esc(inVal)}</span>
            <span class="dk-pill ${whCls}">${esc(L().rtWebhook)}: ${esc(whVal)}${esc(whExtra)}</span>
            <span class="dk-pill ${dpCls}" title="${esc(dpTitle)}">${esc(L().rtDispatch)}: ${esc(dpVal)}${dp.dead_letter_telegram > 0 ? ` (TG ${dp.dead_letter_telegram})` : ""}</span>
          </div>`;
        })()
      : "";

    // Mode bar: Board / Conversations / FAQ answers + read-only runtime indicators + manual Refresh button.
    const convBotBadge = state.convData?.counts?.failed_replies > 0
      ? ` <span class="dk-count">${state.convData.counts.failed_replies}</span>`
      : "";
    $("#dkSide").innerHTML =
      `<div class="dk-mode-seg" role="group" aria-label="${esc(L().menu)}">
        <button type="button" data-mode="board" aria-pressed="${state.mode === "board"}">${esc(L().modeBoard)}</button>
        <button type="button" data-mode="conversations" aria-pressed="${state.mode === "conversations"}">${esc(L().modeConversations)}${convBotBadge}</button>
        <button type="button" data-mode="faqs" aria-pressed="${state.mode === "faqs"}">${esc(L().modeFaqs)}</button>
      </div>
      ${urgentPillHtml}
      ${rtHtml}
      <button type="button" class="btn btn-sm dk-refresh-btn" id="dkRefreshBtn" data-act="refresh">${esc(L().refresh)}</button>`;

    // One mode at a time: Conversations or FAQs replaces the board completely.
    if (state.mode === "conversations") {
      renderConversationsListAndDetail();
      return;
    }
    if (state.mode === "faqs") {
      renderFaqListAndEditor();
      return;
    }

    // Board: New / Mine / Others have it / Waiting / Done. Empty columns are hidden.
    const rows = filteredCases();
    const grouped = { unassigned: [], mine: [], claimed_by_others: [], waiting: [], resolved: [] };
    for (const c of rows) {
      grouped[boardColumnOf(c, state.staff.actor)].push(c);
    }

    const colTitles = {
      unassigned: L().colUnassigned,
      mine: L().colMine,
      claimed_by_others: L().colClaimedByOthers,
      waiting: L().colWaiting,
      resolved: L().colResolved,
    };

    const nonEmpty = BOARD_COLUMNS.filter((col) => grouped[col].length > 0);
    if (state.boardFilter !== "all" && !nonEmpty.includes(state.boardFilter)) state.boardFilter = "all";
    const visibleCols = state.boardFilter === "all" ? nonEmpty : [state.boardFilter];
    // Phone: segment chips instead of sideways-scrolling columns.
    const chips = nonEmpty.length > 1
      ? `<div class="dk-chips" role="group" aria-label="${esc(L().modeBoard)}">
          <button type="button" class="dk-chip" data-filter="all" aria-pressed="${state.boardFilter === "all"}">${esc(L().showAll)} <b>${rows.length}</b></button>
          ${nonEmpty.map((col) => `<button type="button" class="dk-chip" data-filter="${col}" aria-pressed="${state.boardFilter === col}">${esc(colTitles[col])} <b>${grouped[col].length}</b></button>`).join("")}
        </div>`
      : "";
    const boardBody = visibleCols.length
      ? `${chips}<div class="dk-board" id="dkBoard">${visibleCols.map((col) => `
          <section class="dk-col" data-col="${col}" aria-label="${esc(colTitles[col])}">
            <header class="dk-col-hdr">
              <span>${esc(colTitles[col])}</span>
              <span class="dk-count" data-col-count="${col}">${grouped[col].length}</span>
            </header>
            <div class="dk-col-cards" role="list">
              ${grouped[col].map((c) => renderBoardCardHtml(c, col)).join("")}
            </div>
          </section>`).join("")}</div>`
      : `<div class="dk-empty">${esc(L().empty)}</div>`;

    const listEl = $("#dkList");
    const existingWrap = $("#dkBoardWrap");
    if (existingWrap && typeof listEl.contains === "function" && listEl.contains(existingWrap)) {
      const titleEl = $("#dkBoardTitle");
      if (titleEl) titleEl.textContent = L().modeBoard;
      const mobRefresh = $("#dkMobileRefreshBtn");
      if (mobRefresh) mobRefresh.textContent = L().refresh;
      const mobRt = $("#dkMobileRt");
      if (mobRt) mobRt.innerHTML = rtHtml;
      const searchInput = $("#dkSearch");
      if (searchInput) {
        searchInput.placeholder = L().searchPlaceholder;
        if (searchInput.value !== state.search) searchInput.value = state.search;
      }
      existingWrap.innerHTML = boardBody;
    } else {
      const active = document.activeElement;
      const hadSearchFocus = Boolean(active && active.id === "dkSearch");
      const selStart = hadSearchFocus && typeof active.selectionStart === "number" ? active.selectionStart : null;
      const selEnd = hadSearchFocus && typeof active.selectionEnd === "number" ? active.selectionEnd : selStart;

      listEl.innerHTML =
        `<div class="dk-lhead">
          <div class="dk-lhead-top">
            <h2 id="dkBoardTitle">${esc(L().modeBoard)}</h2>
            <button type="button" class="btn btn-sm dk-mobile-refresh" id="dkMobileRefreshBtn" data-act="refresh">${esc(L().refresh)}</button>
          </div>
          <div class="dk-mobile-rt" id="dkMobileRt">${rtHtml}</div>
          <input type="search" id="dkSearch" value="${esc(state.search)}" placeholder="${esc(L().searchPlaceholder)}"/>
        </div>
        <div class="dk-board-wrap" id="dkBoardWrap">${boardBody}</div>`;

      const searchInput = $("#dkSearch");
      if (searchInput) {
        searchInput.value = state.search;
        searchInput.oninput = (e) => { state.search = e.target.value; render(); };
        if (hadSearchFocus) {
          searchInput.focus();
          if (selStart != null && typeof searchInput.setSelectionRange === "function") {
            searchInput.setSelectionRange(selStart, selEnd ?? selStart);
          }
        }
      }
    }
    renderCase();
  }

  function intakeLabel(key, required) {
    return `${esc(L().intake[key])}${required ? " *" : ""}`;
  }

  function renderIntakeFormFields(category, form) {
    const f = form || {};
    const ph = L().intake.ph;
    if (category === "pay") {
      const docs = L().intake.docs;
      return `
        <div class="dk-form-grid">
          <label>${intakeLabel("period", true)}<input data-intake="period" value="${esc(f.period || "")}" placeholder="${esc(ph.period)}" /></label>
          <label>${intakeLabel("hours_disputed", true)}<input type="number" step="0.5" data-intake="hours_disputed" value="${esc(f.hours_disputed ?? "")}" placeholder="${esc(ph.hours)}" /></label>
        </div>
        <div class="dk-form-col">
          <label>${intakeLabel("docs_status")}
            <select data-intake="docs_status">
              <option value="" ${!f.docs_status ? "selected" : ""}>—</option>
              ${["none", "requested", "received_verified"].map((v) => `<option value="${v}" ${f.docs_status === v ? "selected" : ""}>${esc(docs[v])}</option>`).join("")}
            </select>
          </label>
        </div>`;
    }
    if (category === "sick") {
      // Strictly NO diagnosis field anywhere!
      return `
        <p class="dk-privacy-note">${esc(L().noDiagnosisNotice)}</p>
        <div class="dk-form-grid">
          <label>${intakeLabel("reported_at", true)}<input type="datetime-local" data-intake="reported_at" value="${esc(toDatetimeLocal(f.reported_at))}" /></label>
          <label>${intakeLabel("first_sick_date", true)}<input type="date" data-intake="first_sick_date" value="${esc(f.first_sick_date || "")}" /></label>
          <label>${intakeLabel("expected_duration", true)}<input data-intake="expected_duration" value="${esc(f.expected_duration || "")}" placeholder="${esc(ph.duration)}" /></label>
          <label>${intakeLabel("shifts_to_cover")}<input data-intake="shifts_to_cover" value="${esc(f.shifts_to_cover || "")}" placeholder="${esc(ph.shifts)}" /></label>
        </div>
        <label class="dk-chk"><input type="checkbox" data-intake="arbodienst_notified" ${f.arbodienst_notified ? "checked" : ""} /> ${intakeLabel("arbodienst_notified")}</label>`;
    }
    if (category === "transport") {
      return `
        <div class="dk-form-grid">
          <label>${intakeLabel("date")}<input type="date" data-intake="date" value="${esc(f.date || "")}" /></label>
          <label>${intakeLabel("shift")}<input data-intake="shift" value="${esc(f.shift || "")}" placeholder="${esc(ph.shift)}" /></label>
        </div>
        <div class="dk-form-col">
          <label>${intakeLabel("pickup_point")}<input data-intake="pickup_point" value="${esc(f.pickup_point || "")}" placeholder="${esc(ph.pickup)}" /></label>
          <label class="dk-chk"><input type="checkbox" data-intake="confirmed" ${f.confirmed ? "checked" : ""} /> ${intakeLabel("confirmed")}</label>
        </div>`;
    }
    if (category === "housing") {
      return `
        <div class="dk-form-col">
          <label>${intakeLabel("location_code")}<input data-intake="location_code" value="${esc(f.location_code || "")}" placeholder="${esc(ph.location)}" /></label>
          <label>${intakeLabel("issue")}<input data-intake="issue" value="${esc(f.issue || "")}" placeholder="${esc(ph.issue)}" /></label>
          <label class="dk-chk"><input type="checkbox" data-intake="safety_flag" ${f.safety_flag ? "checked" : ""} /> ${intakeLabel("safety_flag")}</label>
        </div>`;
    }
    if (category === "contract") {
      return `
        <div class="dk-form-grid">
          <label>${intakeLabel("doc_type")}<input data-intake="doc_type" value="${esc(f.doc_type || "")}" placeholder="${esc(ph.docType)}" /></label>
          <label>${intakeLabel("deadline")}<input type="date" data-intake="deadline" value="${esc(f.deadline || "")}" /></label>
        </div>`;
    }
    return `
      <div class="dk-form-col">
        <label>${intakeLabel("location_code")}<input data-intake="location_code" value="${esc(f.location_code || "")}" placeholder="${esc(ph.site)}" /></label>
        <label>${intakeLabel("summary_note")}<input data-intake="summary_note" value="${esc(f.summary_note || "")}" placeholder="${esc(ph.note)}" /></label>
        <label class="dk-chk"><input type="checkbox" data-intake="callback_requested" ${f.callback_requested ? "checked" : ""} /> ${intakeLabel("callback_requested")}</label>
      </div>`;
  }

  function missingResolveFields(triage) {
    const f = triage.intake_form || {};
    const t = L().intake;
    const miss = [];
    const unsavedCategory = triage.category_saved === false || !triage.category;
    if (unsavedCategory) {
      miss.push(L().fields.category);
      return miss;
    }
    if (triage.category === "pay") {
      if (!String(f.period ?? "").trim()) miss.push(t.period);
      if (f.hours_disputed === undefined || f.hours_disputed === null || String(f.hours_disputed).trim() === "") miss.push(t.hours_disputed);
    }
    if (triage.category === "sick") {
      if (!String(f.reported_at ?? "").trim()) miss.push(t.reported_at);
      if (!String(f.first_sick_date ?? "").trim()) miss.push(t.first_sick_date);
      if (!String(f.expected_duration ?? "").trim()) miss.push(t.expected_duration);
    }
    return miss;
  }

  // ---------- FAQ answers ----------

  function faqStatusLabel(status) {
    return labelOf(L().faqStatus, status);
  }

  const FAQ_LANG_ORDER = ["en", "nl", "pl", "ro"];
  const faqLangRank = (code) => {
    const i = FAQ_LANG_ORDER.indexOf(code);
    return i === -1 ? FAQ_LANG_ORDER.length : i;
  };
  const sortLangs = (codes) => [...codes].sort((x, y) => faqLangRank(x) - faqLangRank(y) || x.localeCompare(y));
  const langName = (code) => L().langNames?.[code] || String(code || "").toUpperCase();
  const faqTopicLabel = (intent) =>
    L().faqTopics?.[intent] || humanize(intent).replace(/\b(bsn|iban|id|faq|kvk)\b/gi, (w) => w.toUpperCase());

  // Mirror of the reply rules in src/core/routing/route.ts with the staging context (every channel routes with
  // locale "en"): the bot sends a card only if it is the one approved, current, synthetic card for its topic in
  // English. Returns null when the bot sends it, else the reason code it does not. Keep in step with route.ts.
  // Single shared GDPR & sensitive-identifier module loaded via /faq-gdpr-rules.js (desk/faq-gdpr-rules.cjs).
  // Zero duplicated rule copies between server (faq-store.ts, policy-engine.ts) and browser UI.
  const BOT_LOCALES = ["en"];
  function serverGdprIssue(card) {
    const shared = globalThis.WorkerDeskFaqGdpr;
    if (!shared || typeof shared.findFaqGdprViolation !== "function") return null;
    const hit = shared.findFaqGdprViolation(card);
    if (!hit) return null;
    return { field: hit.field.startsWith("aliases[") ? "aliases" : hit.field, kind: hit.kind };
  }
  // The card as the server checks it on this save: fixed fields from the stored card, editable ones from the form.
  const faqGdprIssue = (sel, vals) => serverGdprIssue({
    card_id: sel.card_id, intent: sel.intent, locale: sel.locale, aliases: sel.aliases || [], source_ref: sel.source_ref,
    text: vals.text, policy_owner: vals.policy_owner || null, approved_by: vals.approved_by || null,
  });
  const FAQ_LOCKED_FIELDS = ["card_id", "intent", "locale", "aliases", "source_ref"];
  // Plain words for a refusal: what the moderator can do about it depends on the field.
  function faqGdprText(issue, stored) {
    const what = L().faqGdprWhat?.[issue.kind] || issue.kind;
    const field = L().faqGdprField?.[issue.field] || issue.field;
    if (FAQ_LOCKED_FIELDS.includes(issue.field)) return fmt(L().faqGdprLocked, { field, what });
    if (issue.kind === "number_shaped_owner") return fmt(L().faqGdprOwner, { field });
    return fmt(stored ? L().faqGdprTextNote : L().faqGdprTextBlock, { what });
  }
  function faqWhyNotSent(card, allCards, today = new Date().toISOString().slice(0, 10)) {
    if (!BOT_LOCALES.includes(card.locale)) return "lang";
    if (card.status !== "approved") return "status";
    if (!card.synthetic) return "real";
    if (!String(card.approved_by ?? "").trim()) return "approver";
    const from = String(card.effective_from ?? ""), until = String(card.review_by ?? "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(until) || from > today || until < today) return "dates";
    if (allCards.some((c) => c !== card && c.card_id !== card.card_id && c.intent === card.intent && c.locale === card.locale && c.status === "approved")) return "clash";
    if (!/^FAQ-[A-Z0-9-]+$/.test(card.card_id) || !Number.isSafeInteger(card.version) || card.version < 1) return "id";
    if (!String(card.text ?? "").trim() || Array.from(String(card.text)).length > 1000) return "long";
    if (globalThis.WorkerDeskFaqGdpr?.containsSensitiveIdentifier(card.text)) return "identifier";
    return null;
  }
  const faqWhyText = (code) => L().faqWhyNot?.[code] || code;

  // Other approved cards for the same topic and language: the server refuses a second live one.
  const faqLivePeers = (card, allCards) =>
    allCards.filter((c) => c.card_id !== card.card_id && c.intent === card.intent && c.locale === card.locale && c.status === "approved");

  // One entry per topic (intent). Alternatives for the same topic and language (a clash) stay in the same row.
  function faqTopicGroups(cards) {
    const byIntent = new Map();
    for (const c of cards) {
      if (!byIntent.has(c.intent)) byIntent.set(c.intent, { intent: c.intent, cards: [] });
      byIntent.get(c.intent).cards.push(c);
    }
    const topics = [...byIntent.values()];
    for (const t of topics) {
      t.cards.sort((x, y) => faqLangRank(x.locale) - faqLangRank(y.locale) || x.locale.localeCompare(y.locale) || x.card_id.localeCompare(y.card_id));
      const lead = t.cards.find((c) => c.locale === "en") || t.cards[0];
      t.queue = lead.fallback_queue;
      t.label = faqTopicLabel(t.intent);
      t.key = t.intent;
    }
    return topics.sort((x, y) => x.label.localeCompare(y.label, state.lang));
  }

  // The language shown for a topic: the filter if set, else the desk language, else English, else the first one.
  function faqPreferredCard(topic) {
    const by = (code) => topic.cards.find((c) => c.locale === code);
    if (state.faqLang !== "all") return by(state.faqLang) || null;
    return by(state.lang) || by("en") || topic.cards[0];
  }

  function faqMatches(topic, q) {
    if (!q) return true;
    const cards = state.faqLang === "all" ? topic.cards : topic.cards.filter((c) => c.locale === state.faqLang);
    const hay = [topic.label, topic.intent, ...topic.cards.map((c) => c.card_id), COPY.en.faqTopics?.[topic.intent], COPY.nl.faqTopics?.[topic.intent]]
      .concat(cards.flatMap((c) => [c.text, ...(Array.isArray(c.aliases) ? c.aliases : [])]))
      .join(" ").toLowerCase();
    return hay.includes(q);
  }

  // State word shown on the chip itself, so colour is never the only signal.
  function faqChipState(c) {
    return c.conflict ? "conflict" : c.status;
  }
  function faqLangChip(c, selectedKey, topicLabel, siblings) {
    const key = faqKeyOf(c);
    const stateCode = faqChipState(c);
    const stateWord = c.conflict ? L().faqClash : faqStatusLabel(c.status);
    const same = siblings.filter((x) => x.locale === c.locale);
    const alt = same.length > 1 ? ` · ${fmt(L().faqAlt, { n: same.indexOf(c) + 1 })}` : "";
    return `<button type="button" class="dk-flang s-${esc(stateCode)}" data-faq-key="${esc(key)}"
      aria-current="${key === selectedKey}" title="${esc(`${topicLabel} · ${langName(c.locale)} · ${stateWord}${alt} · ${clip(c.text, 80)}`)}"
      aria-label="${esc(`${langName(c.locale)}, ${stateWord}${alt}`)}"><b>${esc(String(c.locale).toUpperCase())}</b><span>${esc(stateWord)}</span></button>`;
  }

  function faqRowsHtml() {
    const fd = state.faqData || { cards: [] };
    const q = state.faqSearch.trim().toLowerCase();
    const all = faqTopicGroups(fd.cards);
    const inLang = state.faqLang === "all" ? all : all.filter((t) => t.cards.some((c) => c.locale === state.faqLang));
    const shown = inLang.filter((t) => faqMatches(t, q));
    const selectedTopic = (fd.cards.find((c) => faqKeyOf(c) === state.selectedFaqKey) || {}).intent;

    const sections = QUEUE_CODES.concat([...new Set(shown.map((t) => t.queue))].filter((x) => !QUEUE_CODES.includes(x)))
      .map((queue) => ({ queue, topics: shown.filter((t) => t.queue === queue) }))
      .filter((sec) => sec.topics.length);

    const rows = sections.map((sec) => `
      <section class="dk-fsec" aria-label="${esc(labelOf(L().queues, sec.queue))}">
        <h3 class="dk-fsec-h"><span>${esc(labelOf(L().queues, sec.queue))}</span><span class="dk-fsec-n">${sec.topics.length}</span></h3>
        ${sec.topics.map((t) => {
          const pref = faqPreferredCard(t) || t.cards[0];
          return `
            <div class="dk-ftopic" role="listitem" aria-current="${t.intent === selectedTopic}">
              <button type="button" class="dk-ftopic-main" data-faq-open="${esc(faqKeyOf(pref))}">
                <span class="dk-ftopic-name">${esc(t.label)}</span>
                <span class="dk-ftopic-prev">${esc(clip(pref.text, 120))}</span>
              </button>
              <div class="dk-ftopic-foot">
                <span class="dk-flangs" role="group" aria-label="${esc(fmt(L().faqLangsOf, { topic: t.label }))}">
                  ${t.cards.map((c) => faqLangChip(c, state.selectedFaqKey, t.label, t.cards)).join("")}
                </span>
              </div>
            </div>`;
        }).join("")}
      </section>`).join("");

    const missing = state.faqLang === "all" || q ? 0 : all.length - inLang.length;
    const missingNote = missing
      ? `<p class="dk-note dk-fmissing">${esc(fmt(L().faqMissingLang, { n: missing, lang: langName(state.faqLang) }))}</p>` : "";
    if (!shown.length) {
      return `<div class="dk-empty">${esc(q ? fmt(L().faqNoMatch, { q: state.faqSearch.trim() }) : L().empty)}</div>${missingNote}`;
    }
    return rows + missingNote;
  }

  function faqLangChipsHtml() {
    const cards = (state.faqData || { cards: [] }).cards;
    const codes = sortLangs(new Set(cards.map((c) => c.locale)));
    const chip = (code, label, n, title) => `<button type="button" class="dk-chip" data-faq-lang="${esc(code)}"
      aria-pressed="${state.faqLang === code}" title="${esc(title)}">${esc(label)} <b>${n}</b></button>`;
    return chip("all", L().faqLangAll, cards.length, L().faqLangAll)
      + codes.map((code) => chip(code, String(code).toUpperCase(), cards.filter((c) => c.locale === code).length, langName(code))).join("");
  }

  // Only the rows are redrawn while typing or filtering, so the search box keeps focus and caret.
  function renderFaqRows() {
    const box = $("#dkFaqRows");
    if (box) box.innerHTML = faqRowsHtml();
  }

  // Spec 006 FR-020 (P3): Accurate minimal conversation status label.
  // Never shows "Bot answering" when global automation is paused or an unclaimed open case needs staff.
  function resolveConversationStatusLabel(conv, globalAutomationEnabled, copy = L()) {
    const labels = copy.autoModeLabels || {};
    if (globalAutomationEnabled === false) {
      return { text: labels.bot_paused || "Bot paused", cls: "p-human", key: "bot_paused" };
    }
    if (conv?.automation_state === "human") {
      return { text: labels.human || "Staff answering", cls: "p-human", key: "human" };
    }
    if (Number(conv?.open_case_count || 0) > 0) {
      return { text: labels.needs_staff || "Needs staff", cls: "p-urgent", key: "needs_staff" };
    }
    return { text: labels.auto || "Bot answering", cls: "p-auto", key: "auto" };
  }

  function renderConversationsListAndDetail() {
    const app = $("#dkApp");
    app.classList.toggle("open-case", Boolean(state.convDetail));
    const listEl = $("#dkList");
    const all = state.convData?.conversations || [];
    const counts = state.convData?.counts || { total: all.length, bot_only: 0, with_cases: 0, failed_replies: 0, solved: 0 };
    const q = state.convSearch.trim().toLowerCase();
    const filtered = all.filter((c) => {
      if (state.convFilter === "bot_only" && !c.bot_only) return false;
      if (state.convFilter === "failed" && !c.has_failed_reply) return false;
      if (state.convFilter === "with_cases" && c.bot_only) return false;
      if (state.convFilter === "solved" && !c.has_solved_feedback) return false;
      if (!q) return true;
      return `${c.worker_display_name || ""} ${c.preview || ""} ${c.latest_faq_card_id || ""} ${c.channel || ""} ${c.conversation_id || ""}`
        .toLowerCase()
        .includes(q);
    });

    const filters = [
      ["all", L().convFilterAll, counts.total],
      ["bot_only", L().convFilterBotOnly, counts.bot_only],
      ["failed", L().convFilterFailed, counts.failed_replies],
      ["with_cases", L().convFilterCases, counts.with_cases],
      ["solved", L().convFilterSolved, counts.solved || 0],
    ];
    const filterBar = `<div class="dk-conv-filters" role="group" aria-label="${esc(L().convTitle)}">
      ${filters.map(([id, lbl, n]) => `<button type="button" class="dk-chip" data-conv-filter="${id}" aria-pressed="${state.convFilter === id}">${esc(lbl)} <b>${n}</b></button>`).join("")}
    </div>`;

    const globalAutoOn =
      typeof state.convData?.automation_enabled === "boolean"
        ? state.convData.automation_enabled
        : (state.data?.automation_control?.automation_enabled ?? true);

    const rowsHtml = filtered.length
      ? filtered.map((c) => {
          const chCls = c.channel === "Telegram" ? "p-ch-telegram" : "p-ch-whatsapp";
          const statusInfo = resolveConversationStatusLabel(c, globalAutoOn);
          const timeLbl = c.last_inbound_at ? dayTimeOf(c.last_inbound_at) : "";
          return `
            <button type="button" class="dk-board-card dk-conv-card" data-conv-id="${esc(c.conversation_id)}" aria-current="${c.conversation_id === state.selectedConvId}">
              <div class="dk-card-top">
                <span class="dk-pills">
                  <span class="dk-pill ${chCls}">${esc(c.channel)}</span>
                  <span class="dk-pill ${statusInfo.cls}" data-conv-status="${esc(statusInfo.key)}">${esc(statusInfo.text)}</span>
                  ${c.bot_only ? `<span class="dk-pill p-normal">${esc(L().convBotOnly)}</span>` : `<span class="dk-pill">${esc(fmt(L().convWithCases, { n: c.case_count }))}</span>`}
                  ${c.has_failed_reply ? `<span class="dk-pill p-urgent">${esc(L().convFailedReply)}</span>` : ""}
                  ${c.has_solved_feedback ? `<span class="dk-pill p-open" data-solved-badge="true">${esc(L().convSolvedBadge)}</span>` : ""}
                </span>
                ${timeLbl ? `<small class="dk-note">${esc(timeLbl)}</small>` : ""}
              </div>
              <b class="dk-card-name">${esc(c.worker_display_name || L().workerFallback)}</b>
              ${c.latest_faq_card_id ? `<div class="dk-pills"><span class="dk-pill p-faq-id">${esc(c.latest_faq_card_id)}</span></div>` : ""}
              ${c.preview ? `<span class="dk-prev">${esc(c.preview)}</span>` : ""}
            </button>`;
        }).join("")
      : `<div class="dk-empty">${esc(L().convEmpty)}</div>`;

    listEl.innerHTML = `
      <div class="dk-lhead">
        <div class="dk-lhead-top">
          <h2>${esc(L().convTitle)}</h2>
          <button type="button" class="btn btn-sm dk-mobile-refresh" id="dkMobileRefreshBtn" data-act="refresh">${esc(L().refresh)}</button>
        </div>
        <input type="search" id="dkConvSearch" value="${esc(state.convSearch)}" placeholder="${esc(L().convSearchPh)}" />
        ${filterBar}
      </div>
      <div class="dk-board-wrap"><div class="dk-conv-list" role="list">${rowsHtml}</div></div>`;

    const sIn = $("#dkConvSearch");
    if (sIn) {
      sIn.oninput = (e) => { state.convSearch = e.target.value; renderConversationsListAndDetail(); };
    }

    const box = $("#dkCase");
    const d = state.convDetail;
    if (!d) {
      box.innerHTML = `<div class="dk-cmain"><div class="dk-empty">${esc(L().convSelectPrompt)}</div></div>`;
      return;
    }

    const conv = d.conversation;
    const wp = d.worker_profile || {};
    const wName = wp.display_name || L().workerFallback;
    const cases = d.cases || [];
    const timeline = d.timeline || [];
    const trace = d.decision_trace || [];
    const staffDir = state.data?.staff_directory || [];
    const allowedQueues = state.staff?.allowedQueues || ["intake"];

    let lastDayKey = "";
    const timelineHtml = timeline.map((m) => {
      const parts = [];
      const dk = dayKeyOf(m.at);
      if (dk && dk !== lastDayKey) {
        lastDayKey = dk;
        parts.push(`<div class="dk-date-sep" role="separator"><span>${esc(dayLabelOf(m.at))}</span></div>`);
      }
      const isBot = BOT_TIMELINE_KINDS.has(m.kind);
      const isCmd = m.kind === "start_command" || m.kind === "worker_command" || m.kind === "callback_solved";
      const sender = m.kind === "worker" || isCmd ? wName : actorDisplayName(m.actor, staffDir, wName);
      const stLabel = m.state ? (L().replyStateLabels[m.state] || m.state) : "";
      const kindLbl = isBot || m.kind === "callback_solved" ? (L().botKindLabels?.[m.kind] || "") : m.kind === "staff_reply" ? L().staffBadge : "";
      const srcLbl = m.decision_source ? (L().sourceLabels?.[m.decision_source] || m.decision_source) : "";
      const errLbl = m.state === "failed" && m.error_code ? fmt(L().errorCodePrefix, { code: m.error_code }) : "";
      const classes = ["dk-b"];
      if (isBot) classes.push("bot");
      classes.push(m.kind);
      if (m.state === "suppressed") classes.push("suppressed");
      const metaBadges = [
        kindLbl ? `<span class="dk-pill p-kind-${esc(m.kind)}">${esc(kindLbl)}</span>` : "",
        m.faq_card_id ? `<span class="dk-pill p-faq-id">${esc(m.faq_card_id)}</span>` : "",
        srcLbl ? `<span class="dk-pill p-src">${esc(srcLbl)}</span>` : "",
        errLbl ? `<span class="dk-pill p-urgent">${esc(errLbl)}</span>` : "",
      ].filter(Boolean).join("");
      const bodyHtml = m.attachment_present
        ? `<div class="dk-att-msg">${esc(attachmentTextOf(m))}</div>${m.body && m.body !== "[Protected transcript unavailable]" ? `<div>${esc(m.body)}</div>` : ""}`
        : `<div>${esc(m.body)}</div>`;
      parts.push(`
        <div class="${esc(classes.join(" "))}">
          ${metaBadges ? `<div class="dk-b-meta">${metaBadges}</div>` : ""}
          ${bodyHtml}
          <small>
            <span>${esc(sender)} · ${esc(timeOf(m.at))}</span>
            ${stLabel ? `<span class="dk-pill">${esc(stLabel)}</span>` : ""}
          </small>
        </div>`);
      return parts.join("");
    }).join("");

    const traceHtml = trace.length
      ? trace.map((tr) => {
          const srcTxt = tr.source === "model" ? L().convSourceModel : tr.source === "rules" ? L().convSourceRules : L().convSourceUnknown;
          const u = tr.understanding || null;
          let understandingHtml = "";
          if (u) {
            const modeLbl = u.mode === "shadow" ? L().llmModeShadow : L().llmModeOn;
            const reasonLbl = u.reason_code ? (L().llmReasonLabels?.[u.reason_code] || u.reason_code) : "";
            const riskBadges = Array.isArray(u.risk_flags) && u.risk_flags.length
              ? u.risk_flags.map((rf) => `<span class="dk-pill p-urgent">${esc(rf)}</span>`).join("")
              : "";
            const modelInfo = [u.model, u.latency_ms != null ? `${u.latency_ms} ms` : ""].filter(Boolean).join(" · ");
            understandingHtml = `
              <div class="dk-llm-trace" data-llm-mode="${esc(u.mode)}">
                <div class="dk-pills">
                  <span class="dk-pill ${u.mode === "shadow" ? "p-shadow" : "p-src"}">${esc(modeLbl)}</span>
                  ${u.msg_type ? `<span class="dk-pill">${esc(u.msg_type)}</span>` : ""}
                  ${u.topic ? `<span class="dk-pill">${esc(u.topic)}</span>` : ""}
                  ${u.language ? `<span class="dk-pill">${esc(u.language)}</span>` : ""}
                  ${u.card_id ? `<span class="dk-pill p-faq-id">${esc(u.card_id)}</span>` : ""}
                  ${u.needs_intake ? `<span class="dk-pill">${esc(L().llmNeedsIntake)}</span>` : ""}
                  ${u.mode === "on" && u.applied ? `<span class="dk-pill p-open">${esc(L().llmApplied)}</span>` : ""}
                  ${u.error_code ? `<span class="dk-pill p-urgent">${esc(fmt(L().errorCodePrefix, { code: u.error_code }))}</span>` : ""}
                  ${riskBadges}
                </div>
                ${reasonLbl ? `<div class="dk-llm-reason">${esc(reasonLbl)}</div>` : ""}
                ${modelInfo ? `<small class="dk-note">${esc(modelInfo)}</small>` : ""}
              </div>`;
          }
          return `
            <div class="dk-trace-item">
              <div class="dk-pills">
                <span class="dk-pill p-src">${esc(srcTxt)}</span>
                <span class="dk-pill">${esc(tr.kind)}</span>
                ${tr.validation_result ? `<span class="dk-pill ${tr.validation_result === "accepted" ? "p-open" : "p-urgent"}">${esc(tr.validation_result)}</span>` : ""}
                ${tr.faq_card_id ? `<span class="dk-pill p-faq-id">${esc(tr.faq_card_id)}</span>` : ""}
                ${tr.queue ? `<span class="dk-pill">${esc(tr.queue)}</span>` : ""}
                ${tr.sup_id ? `<span class="dk-pill">${esc(tr.sup_id)}</span>` : ""}
                ${tr.reply_state ? `<span class="dk-pill ${tr.reply_state === "failed" ? "p-urgent" : ""}">${esc(L().replyStateLabels[tr.reply_state] || tr.reply_state)}</span>` : ""}
                ${tr.error_code ? `<span class="dk-pill p-urgent">${esc(fmt(L().errorCodePrefix, { code: tr.error_code }))}</span>` : ""}
              </div>
              ${understandingHtml}
              <small class="dk-note">${esc(dayTimeOf(tr.at))}</small>
            </div>`;
        }).join("")
      : `<p class="dk-note">${esc(L().convTraceEmpty)}</p>`;

    const escalateHtml = d.can_escalate
      ? `<div class="dk-escalate-bar">
          <label class="dk-escalate-q">
            <span>${esc(L().convEscalateQueue)}</span>
            <select id="dkEscalateQueue">
              ${allowedQueues.map((qCode) => `<option value="${esc(qCode)}">${esc(humanize(qCode))}</option>`).join("")}
            </select>
          </label>
          <button type="button" class="btn btn-p" data-act="escalate-conv" data-conv-id="${esc(conv.conversation_id)}">${esc(L().convEscalateBtn)}</button>
        </div>`
      : "";

    const linkedCasesHtml = cases.length
      ? cases.map((c, idx) => `
          <button type="button" class="btn btn-sm" data-open-case="${esc(c.case_id)}">
            ${esc(L().convOpenCase)} #${idx + 1} (${esc(L().stateLabels[c.state] || c.state)} · ${esc(humanize(c.queue))})
          </button>`).join("")
      : `<p class="dk-note">${esc(L().convNoCases)}</p>`;

    const convHandbackHtml =
      conv.automation_state === "human" && Number(conv.open_case_count || 0) === 0
        ? `<button type="button" class="btn btn-warn" data-act="conv-handback" data-conv-id="${esc(conv.conversation_id)}">${esc(L().handback)}</button>`
        : "";
    const convRestrictedHandbackNote =
      conv.automation_state === "human" &&
      Number(conv.open_case_count || 0) > 0 &&
      Number(conv.hidden_open_case_count || 0) > 0 &&
      Number(conv.visible_open_case_count || 0) === 0
        ? `<p class="dk-note" data-handback-blocked="restricted">${esc(L().closeHandbackRestrictedNote)}</p>`
        : "";

    const convStatusInfo = resolveConversationStatusLabel(conv, globalAutoOn);

    box.innerHTML = `
      <div class="dk-cmain">
        <div class="dk-chead">
          <div class="dk-chead-row">
            <div class="dk-chead-title">
              <button type="button" class="btn btn-sm dk-backbtn" data-act="conv-back">← ${esc(L().modeConversations)}</button>
              <h2>${esc(wName)}</h2>
            </div>
            <div class="dk-cacts">${convHandbackHtml}${escalateHtml}</div>
          </div>
          <div class="dk-pills">
            <span class="dk-pill ${conv.channel === "Telegram" ? "p-ch-telegram" : "p-ch-whatsapp"}">${esc(conv.channel)}</span>
            <span class="dk-pill ${convStatusInfo.cls}" data-conv-status="${esc(convStatusInfo.key)}">${esc(convStatusInfo.text)}</span>
            ${conv.bot_only ? `<span class="dk-pill p-normal">${esc(L().convBotOnly)}</span>` : ""}
            ${conv.has_failed_reply ? `<span class="dk-pill p-urgent">${esc(L().convFailedReply)}</span>` : ""}
            ${conv.has_solved_feedback ? `<span class="dk-pill p-open" data-solved-badge="true">${esc(L().convSolvedBadge)}</span>` : ""}
          </div>
          ${convRestrictedHandbackNote}
          <p class="dk-note">${esc(L().convReadOnlyNote)}</p>
        </div>
        <div class="dk-thread">
          <div class="dk-conv">${timelineHtml || `<p class="dk-note">${esc(L().empty)}</p>`}</div>
        </div>
      </div>
      <aside class="dk-dpane">
        <section class="dk-card">
          <h3>${esc(L().convTraceTitle)}</h3>
          <div class="dk-trace-list">${traceHtml}</div>
        </section>
        <section class="dk-card">
          <h3>${esc(L().siblingCasesLabel)}</h3>
          <div class="dk-conv-cases">${linkedCasesHtml}</div>
        </section>
      </aside>`;
  }

  function renderFaqListAndEditor() {
    $("#dkApp").classList.toggle("open-case", Boolean(state.faqCardOpen && state.selectedFaqKey));
    const fd = state.faqData || { cards: [], conflicts: [], servable_count: 0, total_count: 0 };
    if (state.faqLang !== "all" && !fd.cards.some((c) => c.locale === state.faqLang)) state.faqLang = "all";
    const topicCount = new Set(fd.cards.map((c) => c.intent)).size;
    const sentCount = fd.cards.filter((c) => !faqWhyNotSent(c, fd.cards)).length;
    const synth = fd.cards.filter((c) => c.synthetic).length;
    const synthBanner = synth
      ? `<div class="dk-fsynth" role="note" id="dkFaqSynth">
          <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false"><circle cx="10" cy="10" r="8.25" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M10 9v5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><circle cx="10" cy="6.2" r="1" fill="currentColor"/></svg>
          <span>${esc(synth === fd.cards.length ? L().faqSynthAll : fmt(L().faqSynthSome, { n: synth, t: fd.cards.length }))}</span>
        </div>`
      : "";
    const expiringSoon = Number(fd.expiring_soon_count || 0);
    const expiredCount = Number(fd.expired_count || 0);
    const expiryBanner = expiringSoon > 0 || expiredCount > 0
      ? `<div class="dk-faq-conflict-bar" role="status" id="dkFaqExpiryBanner">
          <span>${esc(fmt(L().faqExpiryBanner, { soon: expiringSoon, exp: expiredCount }))}</span>
        </div>`
      : "";
    const conflictBanner = fd.conflicts.length
      ? `<div class="dk-faq-conflict-bar" role="alert" id="dkFaqConflictBanner">
          ${fd.conflicts.map((cf) => `<span>${esc(fmt(L().faqClashBanner, { topic: faqTopicLabel(cf.intent), lang: langName(cf.locale) }))}</span>`).join("")}
        </div>`
      : "";

    const gapRows = (state.faqGaps && Array.isArray(state.faqGaps.gaps)) ? state.faqGaps.gaps : [];
    const faqGapsSection =
      `<section class="dk-card dk-faq-gaps" id="dkFaqGaps" aria-label="${esc(L().faqGapsTitle)}">
        <div class="dk-lhead-top">
          <h3>${esc(L().faqGapsTitle)}</h3>
          <span class="dk-note">${esc(String(gapRows.length))}</span>
        </div>
        <p class="dk-note">${esc(L().faqGapsNote)}</p>
        ${gapRows.length === 0
          ? `<p class="dk-note">${esc(L().faqGapsEmpty)}</p>`
          : `<ul class="dk-faq-gaps-list">${gapRows.map((g) => {
              const corr = Number(g.correction_count || 0) > 0
                ? ` · ${esc(fmt(L().faqGapsCorrections, { n: g.correction_count }))}`
                : "";
              const when = g.last_seen_at ? ` · ${esc(String(g.last_seen_at).slice(0, 10))}` : "";
              return `<li class="dk-faq-gap-row"><strong>${esc(g.topic)}</strong> <code>${esc(g.reason_code)}</code> — <span>${esc(fmt(L().faqGapsCount, { n: g.occurrence_count }))}${corr}${when}</span></li>`;
            }).join("")}</ul>`}
      </section>`;

    $("#dkList").innerHTML =
      `<div class="dk-lhead dk-fhead">
        <div class="dk-lhead-top">
          <div class="dk-lhead-title">
            <button type="button" class="btn btn-sm dk-fback" data-act="back-to-board">← ${esc(L().backToBoard)}</button>
            <h2>${esc(L().faqTitle)}</h2>
          </div>
          <button type="button" class="btn btn-sm" id="dkFaqImportToggle">${esc(L().faqImportBtn)}</button>
        </div>
        <p class="dk-note dk-fsum">${esc(fmt(L().faqSummary, { topics: topicCount, answers: fd.total_count, live: fd.servable_count, sent: sentCount }))}</p>
        <input type="search" id="dkFaqSearch" value="${esc(state.faqSearch)}" placeholder="${esc(L().faqSearchPlaceholder)}" aria-label="${esc(L().faqSearchPlaceholder)}" />
        <div class="dk-flangbar" id="dkFaqLangs" role="group" aria-label="${esc(L().faqLangGroup)}">${faqLangChipsHtml()}</div>
      </div>
      ${synthBanner}
      ${expiryBanner}
      ${conflictBanner}
      ${faqGapsSection}
      <div class="dk-rows dk-frows" id="dkFaqRows" role="list" aria-label="${esc(L().faqTitle)}">${faqRowsHtml()}</div>`;

    $("#dkFaqSearch").oninput = (e) => { state.faqSearch = e.target.value; renderFaqRows(); };
    $("#dkFaqLangs").onclick = (e) => {
      const chip = e.target.closest("[data-faq-lang]");
      if (!chip) return;
      state.faqLang = chip.dataset.faqLang;
      const bar = $("#dkFaqLangs");
      if (bar) bar.innerHTML = faqLangChipsHtml();
      $(`[data-faq-lang="${state.faqLang}"]`)?.focus?.();
      renderFaqRows();
    };
    $("#dkFaqImportToggle").onclick = () => { state.showFaqImport = !state.showFaqImport; state.faqError = ""; renderFaqEditorPane(); };
    renderFaqEditorPane();
  }

  function renderFaqEditorPane() {
    const box = $("#dkCase");
    const fd = state.faqData || { cards: [], conflicts: [] };
    const sel = fd.cards.find((c) => faqKeyOf(c) === state.selectedFaqKey) || null;

    const importCard = state.showFaqImport
      ? `<section class="dk-card">
          <h3><span>${esc(L().faqImportTitle)}</span><button type="button" class="btn btn-sm" id="dkFaqImportClose">${esc(L().close)}</button></h3>
          <p class="dk-note">${esc(L().faqImportHelp)}</p>
          <form id="dkFaqImportForm" class="dk-faq-form dk-form-col">
            <input type="file" id="dkFaqFile" accept=".json,application/json" />
            <textarea id="dkFaqImportJson" placeholder='[{"card_id":"FAQ-EXAMPLE", ...}]'>${esc(state.faqImportText)}</textarea>
            <div class="dk-comp-row">
              <span class="dk-note">${esc(L().faqImportOffline)}</span>
              <button type="submit" class="btn btn-p">${esc(L().faqImportGo)}</button>
            </div>
          </form>
        </section>`
      : "";

    if (!sel) {
      box.innerHTML = `<div class="dk-faq-wrap">${importCard}<div class="dk-empty">${esc(L().faqNoCard)}</div></div>`;
      wireFaqPaneEvents();
      return;
    }

    const topic = faqTopicLabel(sel.intent);
    const lang = langName(sel.locale);
    const siblings = fd.cards.filter((c) => c.intent === sel.intent)
      .sort((x, y) => faqLangRank(x.locale) - faqLangRank(y.locale) || x.locale.localeCompare(y.locale) || x.card_id.localeCompare(y.card_id));
    const whyNot = faqWhyNotSent(sel, fd.cards);
    // Checked with the stored values: shows before any edit when every save of this card would be refused.
    const storedIssue = faqGdprIssue(sel, { text: sel.text, policy_owner: sel.policy_owner, approved_by: sel.approved_by });
    const key = faqKeyOf(sel);
    const v = state.faqEdit && state.faqEdit.key === key ? state.faqEdit.vals : {
      text: sel.text, status: sel.status, fallback_queue: sel.fallback_queue,
      policy_owner: sel.policy_owner || "", approved_by: sel.approved_by || "", review_by: sel.review_by || "",
    };
    const review = state.faqReview && state.faqReview.key === key ? state.faqReview : null;
    const others = (sel.conflicting_card_ids || []).map((id) => {
      const other = fd.cards.find((c) => c.card_id === id && c.locale === sel.locale);
      return other ? `“${clip(other.text, 60)}”` : id;
    }).join(", ");

    box.innerHTML = `
      <div class="dk-chead">
        <div class="dk-chead-row">
          <div class="dk-chead-title">
            <button type="button" class="btn dk-backbtn" data-act="back">← ${esc(L().back)}</button>
            <h2>${esc(topic)} · ${esc(lang)}</h2>
            <span class="dk-pill p-${esc(sel.status)}">${esc(faqStatusLabel(sel.status))}</span>
            ${sel.conflict ? `<span class="dk-pill p-conflict">${esc(L().faqClash)}</span>` : ""}
          </div>
        </div>
        ${siblings.length > 1 ? `<div class="dk-flangs dk-flangs-ed" role="group" aria-label="${esc(fmt(L().faqLangsOf, { topic }))}">
          ${siblings.map((c) => faqLangChip(c, key, topic, siblings).replace('class="dk-flang', 'class="dk-flang dk-flang-lg')).join("")}
        </div>` : ""}
        <p class="dk-fbot ${whyNot ? "is-off" : "is-on"}" id="dkFaqBot">${esc(whyNot ? fmt(L().faqBotNo, { reason: faqWhyText(whyNot) }) : L().faqBotYes)}</p>
        ${sel.topic_registry_registered === false ? `<p class="dk-fbot is-off" id="dkFaqRegistryWarn" role="status">${esc(fmt(L().faqTopicRegistryUnregistered, { intent: sel.intent }))}</p>` : ""}
        ${sel.expiry_status === "expired" ? `<p class="dk-fbot is-off" id="dkFaqExpiryNote" role="status">${esc(fmt(L().faqExpiredNote, { date: sel.review_by }))}</p>` : sel.expiry_status === "expiring_soon" ? `<p class="dk-fbot is-off" id="dkFaqExpiryNote" role="status">${esc(fmt(L().faqExpiringNote, { days: sel.days_until_review ?? 0, date: sel.review_by }))}</p>` : ""}
        ${storedIssue ? `<p class="dk-fbot is-off" id="dkFaqGdpr" role="note">${esc(faqGdprText(storedIssue, true))}</p>` : ""}
        <span class="dk-note">${esc(L().faqServeNote)}${sel.synthetic ? ` ${esc(L().faqSynthOne)}` : ""}</span>
      </div>
      <div class="dk-faq-wrap">
        ${importCard}
        ${sel.conflict ? `<div class="dk-err" role="alert">${esc(fmt(L().faqClashDetail, { others }))}</div>` : ""}
        ${state.faqError ? `<div class="dk-err" role="alert" id="dkFaqErr">${esc(state.faqError)}</div>` : ""}
        <section class="dk-card">
          <h3><span>${esc(L().faqEditTitle)}</span><span>${esc(fmt(L().faqVersion, { v: sel.version }))}</span></h3>
          <form id="dkFaqEditForm" class="dk-faq-form dk-form-col">
            <fieldset class="dk-ffields" ${review ? "disabled" : ""}>
            <label>${esc(L().faqAnswerLabel)}
              <textarea id="dkFaqText" maxlength="1024" required>${esc(v.text)}</textarea>
            </label>
            <div class="dk-form-grid">
              <label>${esc(L().faqStatusLabel)}
                <select id="dkFaqStatus">
                  ${["draft", "approved", "retired"].map((s) => `<option value="${s}" ${v.status === s ? "selected" : ""}>${esc(faqStatusLabel(s))}</option>`).join("")}
                </select>
              </label>
              <label>${esc(L().faqFallbackLabel)}
                <select id="dkFaqQueue">
                  ${QUEUE_CODES.map((q) => `<option value="${q}" ${v.fallback_queue === q ? "selected" : ""}>${esc(labelOf(L().queues, q))}</option>`).join("")}
                </select>
              </label>
              <label>${esc(L().faqOwnerLabel)}
                <input id="dkFaqOwner" value="${esc(v.policy_owner)}" placeholder="SYNTH-OWNER-PAYROLL" />
              </label>
              <label>${esc(L().faqApproverLabel)}
                <input id="dkFaqApprover" value="${esc(v.approved_by)}" placeholder="SYNTH-OWNER-PAYROLL" />
              </label>
              <label>${esc(L().faqCheckByLabel)}
                <input id="dkFaqReviewBy" type="date" value="${esc(v.review_by)}" required />
              </label>
            </div>
            </fieldset>
            ${review ? faqReviewHtml(sel, review) : `
            ${state.faqNoChange === key ? `<p class="dk-note dk-fnochange" role="status">${esc(L().faqNoChanges)}</p>` : ""}
            <div class="dk-comp-row">
              <span class="dk-note">${esc(sel.status === "approved" ? fmt(L().faqBumpNote, { next: sel.version + 1, cur: sel.version }) : "")}</span>
              <button type="submit" class="btn btn-p" id="dkFaqSaveBtn">${esc(L().faqReviewBtn)}</button>
            </div>`}
          </form>
        </section>

        <section class="dk-card">
          <h3><span>${esc(L().faqHistory)}</span><span>${esc(fmt(L().faqVersions, { n: state.faqHistory.length }))}</span></h3>
          ${state.faqHistory.map((h) => `
            <div class="dk-faq-hist-row">
              <div class="dk-r1">
                <span><b>${esc(fmt(L().faqVersion, { v: h.version }))}</b> <span class="dk-pill p-${esc(h.status)}">${esc(faqStatusLabel(h.status))}</span> ${h.is_current ? `<span class="dk-pill p-open">${esc(L().faqCurrent)}</span>` : ""}</span>
                <span class="dk-note">${esc(L().faqUpdatedBy)}: ${esc(h.updated_by)} · ${esc(L().faqOwner)}: ${esc(h.policy_owner || "—")} · ${esc(L().faqApprovedBy)}: ${esc(h.approved_by || "—")}</span>
              </div>
              <div>${esc(h.text)}</div>
            </div>`).join("")}
        </section>

        <details class="dk-tech">
          <summary>${esc(L().faqTech)}</summary>
          <dl class="dk-kv">
            <dt>${esc(L().faqTechId)}</dt><dd>${esc(sel.card_id)}</dd>
            <dt>${esc(L().faqTechCode)}</dt><dd>${esc(sel.intent)}</dd>
            <dt>${esc(L().faqTechSup)}</dt><dd>${esc(sel.sup_id || "—")}</dd>
            <dt>${esc(L().faqTechEnv)}</dt><dd>${esc(sel.environment || "—")}</dd>
            <dt>${esc(L().faqTechTest)}</dt><dd>${esc(sel.synthetic ? L().yes : L().no)}</dd>
            <dt>${esc(L().faqSourceLabel)}</dt><dd>${esc(sel.source_ref || "—")}</dd>
          </dl>
        </details>
      </div>`;
    wireFaqPaneEvents();
  }

  const FAQ_FIELDS = ["text", "status", "fallback_queue", "policy_owner", "approved_by", "review_by"];

  function faqFieldLabel(field) {
    return {
      text: L().faqAnswerLabel.split(" (")[0].split(". ")[0],
      status: L().faqStatusLabel, fallback_queue: L().faqFallbackLabel,
      policy_owner: L().faqOwner, approved_by: L().faqApprovedBy, review_by: L().faqCheckBy,
    }[field];
  }

  function faqFieldValue(field, value) {
    if (value === null || value === undefined || value === "") return L().faqEmptyValue;
    if (field === "status") return faqStatusLabel(value);
    if (field === "fallback_queue") return labelOf(L().queues, value);
    return String(value);
  }

  // What changes for workers, in plain words, judged with the same rules the bot uses (faqWhyNotSent).
  // A new ID-shaped text, or one going Live, is never sent by the bot: the desk refuses it instead of saving an
  // answer that silently does nothing. Retiring or drafting an old card with its text unchanged stays possible.
  const faqIdBlocked = (sel, after) => Boolean(faqGdprIssue(sel, after)) ||
    (Boolean(globalThis.WorkerDeskFaqGdpr?.containsSensitiveIdentifier(after.text)) && (after.status === "approved" || after.text !== sel.text));

  function faqEffects(sel, after) {
    const cards = state.faqData?.cards || [];
    const topic = faqTopicLabel(sel.intent);
    const lang = langName(sel.locale);
    const gdpr = faqGdprIssue(sel, after);
    if (gdpr) return [faqGdprText(gdpr, false)];
    if (after.status === "approved" && faqLivePeers(sel, cards).length) return [fmt(L().faqEffectClash, { topic, lang })];
    if (faqIdBlocked(sel, after)) return [fmt(L().faqEffectIdBlock, { topic })];
    const afterCard = { ...sel, ...after, approved_by: after.approved_by || null, conflict: false };
    const others = cards.filter((c) => c !== sel);
    const wasSent = !faqWhyNotSent(sel, cards);
    const whyAfter = faqWhyNotSent(afterCard, others);
    const out = [];
    if (!whyAfter) {
      if (!wasSent) out.push(fmt(L().faqEffectGoLive, { topic }));
      else out.push(after.text !== sel.text ? fmt(L().faqEffectLive, { topic }) : L().faqEffectSameText);
    } else if (wasSent) {
      out.push(fmt(L().faqEffectOff, { topic, reason: faqWhyText(whyAfter) }));
    } else {
      out.push(fmt(L().faqEffectNotSent, { reason: faqWhyText(whyAfter) }));
    }
    if (sel.status === "approved") out.push(fmt(L().faqBumpNote, { next: sel.version + 1, cur: sel.version }));
    return out;
  }

  function faqReviewHtml(sel, review) {
    const before = {
      text: sel.text, status: sel.status, fallback_queue: sel.fallback_queue,
      policy_owner: sel.policy_owner || "", approved_by: sel.approved_by || "", review_by: sel.review_by || "",
    };
    const after = review.vals;
    const changed = FAQ_FIELDS.filter((f) => String(before[f] ?? "") !== String(after[f] ?? ""));
    const rows = changed.map((f) => f === "text"
      ? `<div class="dk-fdiff dk-fdiff-text">
          <div class="dk-fdiff-k">${esc(faqFieldLabel(f))}</div>
          <div class="dk-fdiff-old"><span class="dk-fdiff-tag">${esc(L().faqNow)}</span><p>${esc(before.text)}</p></div>
          <div class="dk-fdiff-new"><span class="dk-fdiff-tag">${esc(L().faqAfter)}</span><p>${esc(after.text)}</p></div>
        </div>`
      : `<div class="dk-fdiff">
          <div class="dk-fdiff-k">${esc(faqFieldLabel(f))}</div>
          <div class="dk-fdiff-v"><s>${esc(faqFieldValue(f, before[f]))}</s><span aria-hidden="true">→</span><b>${esc(faqFieldValue(f, after[f]))}</b></div>
        </div>`).join("");
    const confirmLabel = after.status === "approved" ? L().faqConfirmLive : L().faqSaveBtn;
    // The server refuses a second live answer for the same topic and language; say so here instead of failing on save.
    const blocked = (after.status === "approved" && faqLivePeers(sel, state.faqData?.cards || []).length > 0) || faqIdBlocked(sel, after);
    return `
      <section class="dk-freview" id="dkFaqReview" role="region" aria-labelledby="dkFaqReviewTitle">
        <h4 id="dkFaqReviewTitle">${esc(L().faqReviewTitle)}</h4>
        <div class="dk-fdiffs">${rows}</div>
        <ul class="dk-feffects${blocked ? " is-blocked" : ""}"${blocked ? ' role="alert"' : ""}>${faqEffects(sel, after).map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
        <div class="dk-comp-row">
          <button type="button" class="btn" data-faq-edit="1">${esc(L().faqKeepEditing)}</button>
          <button type="button" class="btn btn-p" id="dkFaqConfirmBtn" data-faq-confirm="1"${blocked ? " disabled" : ""}>${esc(confirmLabel)}</button>
        </div>
      </section>`;
  }

  function readFaqForm() {
    return {
      text: $("#dkFaqText").value,
      status: $("#dkFaqStatus").value,
      fallback_queue: $("#dkFaqQueue").value,
      policy_owner: $("#dkFaqOwner").value.trim(),
      approved_by: $("#dkFaqApprover").value.trim(),
      review_by: $("#dkFaqReviewBy").value,
    };
  }

  async function confirmFaqSave() {
    const review = state.faqReview;
    const sel = state.faqData?.cards?.find((c) => faqKeyOf(c) === state.selectedFaqKey);
    if (!review || !sel || review.key !== faqKeyOf(sel)) return;
    if (review.vals.status === "approved" && faqLivePeers(sel, state.faqData.cards).length) return;
    if (faqIdBlocked(sel, review.vals)) return;
    if (!piiAllowed(review.vals.text)) return;
    const btn = $("#dkFaqConfirmBtn");
    if (btn) btn.disabled = true;
    state.faqError = "";
    try {
      // Same request body as before this change: the check step is client-side only.
      await api(`/api/faqs/${encodeURIComponent(sel.card_id)}/${encodeURIComponent(sel.locale)}`, "PUT", {
        text: review.vals.text,
        status: review.vals.status,
        policy_owner: review.vals.policy_owner || null,
        approved_by: review.vals.approved_by || null,
        review_by: review.vals.review_by,
        fallback_queue: review.vals.fallback_queue,
      });
      state.faqReview = null;
      state.faqEdit = null;
      showBanner(fmt(L().faqSaved, { id: faqTopicLabel(sel.intent), lang: langName(sel.locale) }));
      await refreshFaqs(state.selectedFaqKey);
    } catch (err) {
      state.faqReview = null;
      state.faqError = err.message || L().faqSaveFailed;
      renderFaqEditorPane();
    }
  }

  function wireFaqPaneEvents() {
    const closeBtn = $("#dkFaqImportClose");
    if (closeBtn) closeBtn.onclick = () => { state.showFaqImport = false; renderFaqEditorPane(); };
    const confirmBtn = $("#dkFaqConfirmBtn");
    if (confirmBtn) confirmBtn.onclick = () => { void confirmFaqSave(); };
    const editBtn = $('[data-faq-edit]');
    if (editBtn) editBtn.onclick = () => { state.faqReview = null; renderFaqEditorPane(); $("#dkFaqText")?.focus?.(); };
    const fileInput = $("#dkFaqFile");
    if (fileInput) {
      fileInput.onchange = async () => {
        const f = fileInput.files?.[0];
        if (!f) return;
        state.faqImportText = await f.text();
        const ta = $("#dkFaqImportJson");
        if (ta) ta.value = state.faqImportText;
      };
    }
  }

  // ---------- Case: header, chat + composer, details pane ----------

  function renderComposer(k, channel, isMine, isWindowClosed, canFreeReply, approvedTemplates) {
    const entry = draftEntry(k.case_id);
    const isNote = entry.mode === "note";
    const replyLocked = !isNote && !canFreeReply;
    const frameLabel = isNote ? L().noteFrame : fmt(L().replyFrame, { channel });
    const placeholder = isNote ? L().notePlaceholder : fmt(L().replyPlaceholder, { channel });
    const piiMsg = entry.pii === "iban" ? L().piiIban : entry.pii === "bsn" ? L().piiBsn : "";

    const closedSection = approvedTemplates.length > 0
      ? `<div class="dk-tpl-box">
          <strong>${esc(L().windowExpired)}</strong>
          ${approvedTemplates.map((t) => `
            <div class="dk-tpl-item">
              <div>
                <b>${esc(t.template_name)}</b> <span class="dk-pill">${esc(t.language.toUpperCase())}</span>
                <div class="dk-tpl-prev">${esc(t.body_preview)}</div>
              </div>
              <button type="button" class="btn btn-p" data-tpl-send="${esc(t.template_id)}" ${isMine ? "" : "disabled"}>${esc(L().sendTemplate)}</button>
            </div>`).join("")}
        </div>`
      : `<p class="dk-window-closed-msg" id="dkWindowClosedMsg">${esc(L().windowClosedNoTemplates)}</p>`;

    return `
      <form class="dk-comp ${isNote ? "is-note" : "is-reply"}" id="dkComp">
        <div class="dk-comp-row">
          <div class="dk-cmodes" role="group" aria-label="${esc(L().composerLabel)}">
            <button type="button" class="dk-cmode" data-cmode="reply" aria-pressed="${!isNote}">${esc(L().replyTab)}</button>
            <button type="button" class="dk-cmode" data-cmode="note" aria-pressed="${isNote}">${esc(L().noteTab)}</button>
          </div>
          ${!isNote && !isMine && k.state !== "resolved" ? `<small class="dk-hint">${esc(L().claimToReply)}</small>` : ""}
        </div>
        ${!isNote && isWindowClosed
          ? closedSection
          : `<div class="dk-frame" data-frame="${isNote ? "note" : "reply"}">
              <label class="dk-frame-lbl" for="dkDraft"><i aria-hidden="true"></i>${esc(frameLabel)}</label>
              <textarea id="dkDraft" data-case="${esc(k.case_id)}" data-mode="${isNote ? "note" : "reply"}" ${replyLocked ? "disabled" : ""} placeholder="${esc(placeholder)}">${esc(isNote ? entry.note : entry.reply)}</textarea>
            </div>
            <div class="dk-pii" id="dkPiiWarn" role="alert" ${piiMsg ? "" : "hidden"}>
              <span>${esc(piiMsg)}</span>
              ${entry.pii === "bsn" ? `<button type="button" class="btn btn-sm" data-pii-override="bsn">${esc(L().piiOverride)}</button>` : ""}
            </div>
            <div class="dk-comp-row">
              <small class="dk-privacy">${esc(L().privacyNotice)}</small>
              <span class="dk-send">
                <small class="dk-kbd-hint">${esc(L().sendHint)}</small>
                <button type="submit" id="dkSendBtn" class="btn ${isNote ? "btn-note" : "btn-p"}" ${entry.sending || replyLocked ? "disabled" : ""}>${esc(entry.sending ? L().sending : (isNote ? L().saveNote : L().sendReply))}</button>
              </span>
            </div>`}
      </form>`;
  }

  async function loadLlmStatus() {
    state.llmLoading = true;
    state.llmError = false;
    renderOverlays();
    try {
      const snap = await api("/api/llm-status");
      if (snap && typeof snap === "object" && "mode" in snap) {
        state.llmStatus = snap;
        state.llmError = false;
      } else {
        state.llmError = true;
      }
    } catch {
      state.llmError = true;
    } finally {
      state.llmLoading = false;
      render();
    }
  }

  function renderOverlays() {
    const drawer = $("#dkControlsDrawer");
    const llmDrawer = $("#dkLlmDrawer");
    const closeEl = $("#dkCloseModal");
    const reasonEl = $("#dkReasonModal");
    const hasStaff = Boolean(state.staff) && !isAdminRole(state.staff) && Boolean(state.data);

    // 0. LLM Status read-only slide-over panel
    if (llmDrawer) {
      llmDrawer.hidden = !hasStaff || !state.llmOpen;
      if (!llmDrawer.hidden) {
        const snap = state.llmStatus;
        const mode = snap?.mode || state.data.runtime_status?.classifier_mode || "off";
        const health = snap?.health || state.data.runtime_status?.llm_health || (mode === "off" ? "off" : "ok");
        const badgeText = mode === "on" ? L().llmBadgeOn : mode === "shadow" ? L().llmBadgeShadow : L().llmBadgeOff;
        const dotCls = health === "error" ? "is-err" : health === "warn" ? "is-warn" : health === "ok" ? "is-ok" : "is-off";
        const providerModel = snap && snap.model ? `${snap.provider} / ${snap.model}` : snap && snap.provider && snap.provider !== "none" ? snap.provider : L().llmNotConfigured;
        const lastTrace = snap?.last_trace_at ? dayTimeOf(snap.last_trace_at) : "—";
        const latencyText = snap && snap.latency_avg_ms != null && snap.latency_p95_ms != null
          ? `${snap.latency_avg_ms} ms / ${snap.latency_p95_ms} ms`
          : "—";
        const errText = snap ? `${snap.errors_total} / ${snap.timeouts_total}` : "0 / 0";
        const hitText = snap && snap.card_hit_pct != null ? `${snap.card_hit_pct}% (${snap.card_hit_count}/${snap.traces_total})` : "—";
        const fbText = snap && snap.human_fallback_pct != null ? `${snap.human_fallback_pct}% (${snap.human_fallback_count}/${snap.traces_total})` : "—";

        const bridge = snap?.bridge && snap.bridge.configured ? snap.bridge : null;
        const bridgeStatusHtml = bridge
          ? `<div class="dk-llm-stat" data-llm-bridge-state="${bridge.online ? "online" : "offline"}">
              <small>${esc(L().llmBridgeStatus)}</small>
              <b class="dk-llm-bridge-val"><i class="dk-llm-dot ${bridge.online ? "is-ok" : "is-err"}" aria-hidden="true"></i>${esc(bridge.online ? L().llmBridgeOnline : L().llmBridgeOffline)}${bridge.worker_id ? ` · ${esc(bridge.worker_id)}` : ""}</b>
            </div>
            <div class="dk-llm-stat">
              <small>${esc(L().llmLastHeartbeat)}</small>
              <b>${esc(bridge.last_heartbeat_at ? dayTimeOf(bridge.last_heartbeat_at) : "—")}</b>
            </div>`
          : "";
        const emptyHtml = snap?.empty_state_reason === "classifier_off_no_vps_model"
          ? `<div class="dk-llm-empty" data-llm-empty="off"><b>${esc(L().llmEmptyOffTitle)}</b>${esc(L().llmEmptyOffBody)}</div>`
          : bridge && !bridge.online
            ? `<div class="dk-llm-empty is-offline" data-llm-empty="offline"><b>${esc(L().llmEmptyOfflineTitle)}</b>${esc(L().llmEmptyOfflineBody)}</div>`
            : snap?.empty_state_reason === "no_traces_yet"
              ? `<div class="dk-llm-empty" data-llm-empty="idle"><b>${esc(L().llmEmptyIdleTitle)}</b>${esc(L().llmEmptyIdleBody)}</div>`
              : "";

        const actions = Array.isArray(snap?.recent_actions) ? snap.recent_actions : [];
        const feedHtml = actions.length > 0
          ? `<div class="dk-llm-feed-wrap"><table class="dk-llm-feed">
              <thead><tr>
                <th>${esc(L().llmColTime)}</th><th>${esc(L().llmColMode)}</th><th>${esc(L().llmColType)}</th>
                <th>${esc(L().llmColTarget)}</th><th>${esc(L().llmColApplied)}</th><th>${esc(L().llmColLatency)}</th><th>${esc(L().llmColError)}</th>
              </tr></thead>
              <tbody>${actions.map((a) => `<tr>
                <td data-label="${esc(L().llmColTime)}">${esc(dayTimeOf(a.created_at))}</td>
                <td data-label="${esc(L().llmColMode)}">${esc(a.mode === "on" ? L().rtOn : L().rtShadow)}</td>
                <td data-label="${esc(L().llmColType)}">${esc(a.msg_type || "—")}</td>
                <td data-label="${esc(L().llmColTarget)}">${esc(a.card_id || a.sup_id || "—")}</td>
                <td data-label="${esc(L().llmColApplied)}">${esc(a.applied ? L().llmYes : L().llmNo)}</td>
                <td data-label="${esc(L().llmColLatency)}">${esc(`${a.latency_ms} ms`)}</td>
                <td data-label="${esc(L().llmColError)}" class="${a.error_code ? "dk-llm-err-cell" : ""}">${esc(a.error_code || "—")}</td>
              </tr>`).join("")}</tbody>
            </table></div>`
          : `<p class="dk-note">${esc(L().llmRecentEmpty)}</p>`;

        llmDrawer.innerHTML = `
          <div class="dk-drawer-panel dk-llm-panel" role="dialog" aria-modal="true" aria-label="${esc(L().llmPanelTitle)}">
            <div class="dk-modal-head">
              <div class="dk-llm-head-l">
                <i class="dk-llm-dot ${dotCls}" aria-hidden="true"></i>
                <h3>${esc(L().llmPanelTitle)}</h3>
                <span class="dk-pill ${mode === "on" ? "p-open" : ""}">${esc(badgeText)}</span>
              </div>
              <div class="dk-llm-head-r">
                <button type="button" class="btn btn-sm" data-llm-act="refresh">${esc(L().refresh)}</button>
                <button type="button" class="btn btn-sm" data-llm-act="close">${esc(L().close)}</button>
              </div>
            </div>
            <p class="dk-note">${esc(L().llmPanelReadOnlyNote)}</p>
            ${state.llmLoading && !snap ? `<p class="dk-note">${esc(L().llmLoading)}</p>` : ""}
            ${state.llmError ? `<p class="dk-err" role="alert">${esc(L().llmLoadErr)}</p>` : ""}
            ${emptyHtml}
            <div class="dk-llm-grid">
              ${bridgeStatusHtml}
              <div class="dk-llm-stat"><small>${esc(L().llmProviderModel)}</small><b>${esc(providerModel)}</b></div>
              <div class="dk-llm-stat"><small>${esc(L().llmLastTrace)}</small><b>${esc(lastTrace)}</b></div>
              <div class="dk-llm-stat"><small>${esc(L().llmLatencyAvgP95)}</small><b>${esc(latencyText)}</b></div>
              <div class="dk-llm-stat"><small>${esc(L().llmErrorsTimeouts)}</small><b>${esc(errText)}</b></div>
              <div class="dk-llm-stat"><small>${esc(L().llmCardHitPct)}</small><b>${esc(hitText)}</b></div>
              <div class="dk-llm-stat"><small>${esc(L().llmFallbackPct)}</small><b>${esc(fbText)}</b></div>
            </div>
            <section class="dk-ctrl-block">
              <h4>${esc(L().llmRecentTitle)}</h4>
              ${feedHtml}
            </section>
          </div>`;
      } else {
        llmDrawer.innerHTML = "";
      }
    }

    // 1. Controls slide-over drawer (lead-only 2-step global Bot confirm, duty switch, chime toggle)
    if (drawer) {
      drawer.hidden = !hasStaff || !state.controlsOpen;
      if (!drawer.hidden) {
        const ctrl = state.data.automation_control;
        const botOn = Boolean(ctrl.automation_enabled);
        const canLead = Boolean(state.staff.canManageKillSwitch);
        const botActionHtml = !canLead
          ? `<p class="dk-note">${esc(L().controlsReadOnlyNote)}</p>`
          : state.killSwitchConfirm
            ? `<div class="dk-ctrl-confirm" role="alert">
                <b>${esc(botOn ? L().controlsConfirmPauseTitle : L().controlsConfirmResumeTitle)}</b>
                <p class="dk-note">${esc(L().controlsConfirmImpact)}</p>
                <div class="dk-ctrl-row">
                  <button type="button" class="btn" data-ctrl-act="ks-cancel">${esc(L().cancel)}</button>
                  <button type="button" class="btn ${botOn ? "btn-danger" : "btn-p"}" data-ctrl-act="ks-confirm">${esc(botOn ? L().controlsConfirmPauseGo : L().controlsConfirmResumeGo)}</button>
                </div>
              </div>`
            : `<button type="button" class="btn ${botOn ? "btn-warn" : "btn-p"}" data-ctrl-act="ks-step1">${esc(botOn ? L().controlsPauseBtn : L().controlsResumeBtn)}</button>`;

        drawer.innerHTML = `
          <div class="dk-drawer-panel" role="dialog" aria-modal="true" aria-label="${esc(L().controlsTitle)}">
            <div class="dk-modal-head">
              <h3>${esc(L().controlsTitle)}</h3>
              <button type="button" class="btn btn-sm" data-ctrl-act="close">${esc(L().close)}</button>
            </div>
            <section class="dk-ctrl-block">
              <h4>${esc(L().controlsBotSection)}</h4>
              <div class="dk-ctrl-row">
                <span class="dk-pill ${botOn ? "p-open" : "p-urgent"}">${esc(botOn ? L().autoOn : L().autoPaused)}</span>
              </div>
              <p class="dk-note">${esc(botOn ? L().controlsBotOnDesc : L().controlsBotOffDesc)}</p>
              ${botActionHtml}
            </section>
            <section class="dk-ctrl-block">
              <h4>${esc(L().controlsDutySection)}</h4>
              <div class="dk-ctrl-row">
                <span>${esc(state.duty ? L().dutyOn : L().dutyOff)}</span>
                <button type="button" class="btn btn-sm" data-ctrl-act="toggle-duty">${esc(state.duty ? L().dutyOff : L().dutyOn)}</button>
              </div>
            </section>
            <section class="dk-ctrl-block">
              <h4>${esc(L().controlsAlertsSection)}</h4>
              <label class="dk-chk">
                <input type="checkbox" id="dkAlertChimeChk" data-ctrl-act="toggle-chime" ${state.alertChime ? "checked" : ""} />
                <span><b>${esc(L().controlsChimeLabel)}</b><br/><small class="dk-note">${esc(L().controlsChimeDesc)}</small></span>
              </label>
            </section>
          </div>`;
      } else {
        drawer.innerHTML = "";
      }
    }

    // 2. Close case confirmation modal with unchecked-by-default opt-in handback (FR-007)
    if (closeEl) {
      const detail = currentDetail();
      const cm = state.closeModal && detail && state.closeModal.caseId === detail.case.case_id ? state.closeModal : null;
      closeEl.hidden = !hasStaff || !cm;
      if (!closeEl.hidden && detail) {
        const conv = detail.conversation;
        const missFields = missingResolveFields(detail.triage);
        const openCount = typeof conv.open_case_count === "number" ? conv.open_case_count : 1;
        const hiddenOpenCount = typeof conv.hidden_open_case_count === "number" ? conv.hidden_open_case_count : 0;
        const onlyRestrictedOthers = hiddenOpenCount > 0 && openCount - hiddenOpenCount <= 1;
        const canOfferHandback = conv.automation_state === "human" && openCount === 1;
        const handbackHtml = canOfferHandback
          ? `<label class="dk-close-handback">
              <input type="checkbox" id="dkCloseHandback" ${cm.handback ? "checked" : ""} />
              <span><b>${esc(L().closeHandbackOpt)}</b><br/><small class="dk-note">${esc(L().closeHandbackNote)}</small></span>
            </label>`
          : conv.automation_state === "human" && openCount > 1
            ? `<p class="dk-note" data-handback-blocked="${onlyRestrictedOthers ? "restricted" : "open"}">${esc(onlyRestrictedOthers ? L().closeHandbackRestrictedNote : L().closeHandbackBlockedNote)}</p>`
            : "";

        closeEl.innerHTML = `
          <div class="dk-modal-box" role="dialog" aria-modal="true" aria-label="${esc(L().closeModalTitle)}">
            <div class="dk-modal-head">
              <h3>${esc(L().closeModalTitle)}</h3>
              <button type="button" class="btn btn-sm" data-close-cancel="1">${esc(L().cancel)}</button>
            </div>
            ${missFields.length ? `<div class="dk-privacy-note">${esc(L().resolveNeedFields)} <b>${esc(missFields.join(", "))}</b></div>` : ""}
            ${handbackHtml}
            <p class="dk-note">${esc(L().closeOutcomeLabel)}</p>
            <div class="dk-close-outcomes">
              ${L().outcomes.map(([code, lbl]) => `<button type="button" class="btn btn-p" data-resolve="${esc(code)}">${esc(lbl)}</button>`).join("")}
            </div>
          </div>`;
      } else {
        closeEl.innerHTML = "";
      }
    }

    // 3. Inline Reason modal replacing native browser prompt dialogs (FR-008)
    if (reasonEl) {
      const rm = state.reasonModal;
      reasonEl.hidden = !hasStaff || !rm;
      if (!reasonEl.hidden && rm) {
        const title = rm.kind === "reassign" ? L().reasonReassignTitle : rm.kind === "reopen" ? L().reasonReopenTitle : L().reasonReleaseTitle;
        reasonEl.innerHTML = `
          <div class="dk-modal-box" role="dialog" aria-modal="true" aria-label="${esc(title)}">
            <div class="dk-modal-head">
              <h3>${esc(title)}</h3>
              <button type="button" class="btn btn-sm" data-reason-cancel="1">${esc(L().cancel)}</button>
            </div>
            <label class="dk-form-col">
              <span>${esc(L().reasonLabel)}</span>
              <textarea id="dkReasonInput" class="dk-reason-ta" placeholder="${esc(L().reasonPlaceholder)}">${esc(rm.reason || "")}</textarea>
            </label>
            ${rm.err ? `<p class="dk-err" role="alert">${esc(rm.err)}</p>` : ""}
            <div class="dk-ctrl-row">
              <button type="button" class="btn" data-reason-cancel="1">${esc(L().cancel)}</button>
              <button type="button" class="btn btn-p" data-reason-submit="1">${esc(L().reasonSubmitBtn)}</button>
            </div>
          </div>`;
      } else {
        reasonEl.innerHTML = "";
      }
    }
  }

  function renderDetailsPane(ctx) {
    const { k, conv, triage, wp, wName, tasks, suggested, staffDir, allTags, caseEvents, eligibleStaff, intakeSummary, siblingCases = [] } = ctx;
    const kv = L().kv;
    const fl = L().fields;
    const outcomeEntry = k.outcome ? L().outcomes.find(([code]) => code === k.outcome.code) : null;
    const openTasks = (tasks || []).filter((t) => t.status !== "done").length;

    const isPhone = typeof window !== "undefined" && Number(window.innerWidth || 1440) < 768;
    const savedPanel = state.panelOpen && state.panelOpen.caseId === k.case_id ? state.panelOpen : null;
    const openNow = savedPanel ? savedPanel.now : true;
    const openWorker = savedPanel ? savedPanel.worker : !isPhone;
    const openHistory = savedPanel ? savedPanel.history : k.state === "resolved";

    const cleanPhone = genuineMaskedPhone(wp.masked_phone, { ...k, worker_profile: wp });
    const contactLabel = cleanPhone ? kv.phone : kv.channel;
    const contactValue = cleanPhone || opaqueContactLabel(channelOf(k));
    const intakeSummaryHtml = intakeSummary
      ? `<div class="dk-sec-sub dk-intake-summary" data-card="intake-summary">
          <h4><span>${esc(L().intakeSummaryCard)}</span><span class="dk-pill p-intake p-intake-${esc(intakeSummary.status)}">${esc(L().intakeStatusLabels[intakeSummary.status] || intakeSummary.status)}</span></h4>
          ${(intakeSummary.answers || []).length
            ? `<dl class="dk-kv">
                ${intakeSummary.answers.map((a) => `<dt>${esc(state.lang === "nl" ? a.label_nl : a.label_en)}</dt><dd>${esc(a.answer)}</dd>`).join("")}
              </dl>`
            : `<p class="dk-note">${esc(L().intakeNoAnswers)}</p>`}
          ${intakeSummary.missing_count > 0 ? `<small class="dk-note">${esc(fmt(L().intakeMissing, { n: intakeSummary.missing_count }))}</small>` : ""}
        </div>`
      : "";

    const activeTags = Array.isArray(triage.tags) ? triage.tags : [];
    const tagsHtml = (allTags || []).length
      ? `<div class="dk-sec-sub">
          <div class="dk-tags-row">
            ${activeTags.length
              ? activeTags.map((tag) => `<button type="button" class="dk-tag-btn on" aria-pressed="true" data-toggle-tag="${esc(tag)}">${esc(labelOf(L().tags, tag))} ×</button>`).join("")
              : `<small class="dk-note">${esc(L().noTagsYet)}</small>`}
            <button type="button" class="btn btn-sm" data-act="toggle-tag-pop">${esc(state.tagPopOpen ? L().closeTagsBtn : L().addTagBtn)}</button>
          </div>
          ${state.tagPopOpen
            ? `<div class="dk-tag-pop" role="group" aria-label="${esc(fl.labels)}">
                ${allTags.map((tag) => `<button type="button" class="dk-tag-btn ${activeTags.includes(tag) ? "on" : ""}" aria-pressed="${activeTags.includes(tag)}" data-toggle-tag="${esc(tag)}">${esc(labelOf(L().tags, tag))}</button>`).join("")}
              </div>`
            : ""}
        </div>`
      : "";

    const td = taskDraftFor(k.case_id);
    const nowMs = Date.now();
    const todayKey = dayKeyOf(new Date(nowMs).toISOString());
    const taskPresets = [
      ["+2h", L().taskPreset2h],
      ["today_17", L().taskPresetToday17],
      ["tomorrow_9", L().taskPresetTomorrow9],
      ["custom", L().taskPresetCustom],
    ];

    const linkedSibsHtml = siblingCases.length > 1
      ? `<div class="dk-sec-sub">
          <h4>${esc(L().siblingCasesLabel)}</h4>
          <div class="dk-tags-row">
            ${siblingCases.map((sc, idx) => `<button type="button" class="btn btn-sm" data-open-case="${esc(sc.case_id)}">${esc(fmt(L().caseNumberPrefix, { n: idx + 1 }))} · ${esc(L().stateLabels[sc.state] || sc.state)}</button>`).join("")}
          </div>
        </div>`
      : "";

    return `
      <aside class="dk-dpane" id="dkDetails" aria-label="${esc(L().details)}">
        <details class="dk-sec" data-section="now" ${openNow ? "open" : ""}>
          <summary><span>${esc(L().secNow)}</span><span class="dk-autosave" id="dkAutosaveLbl">${esc(state.autosaveMsg)}</span></summary>
          <div class="dk-sec-body">
            <div class="dk-assign-bar">
              <label>${esc(L().assigneeLabel)}
                <select id="dkAssignSel" ${k.state === "resolved" ? "disabled" : ""}>
                  <option value="">${esc(L().unassignedOpt)}</option>
                  ${eligibleStaff.map((s) => `<option value="${esc(s.actor)}" ${k.assignee === s.actor ? "selected" : ""}>${esc(s.display_name)}</option>`).join("")}
                </select>
              </label>
              ${suggested && k.state !== "resolved" && k.assignee !== suggested.actor ? `<span class="dk-suggest">${esc(L().suggestedLabel)}: <b>${esc(suggested.display_name)}</b> <button type="button" class="btn btn-sm" data-suggest="${esc(suggested.actor)}">${esc(L().applyBtn)}</button></span>` : ""}
            </div>

            <div class="dk-form-grid">
              <label>${esc(fl.category)}
                <select data-triage="category">
                  ${triage.category_saved === false ? `<option value="" selected disabled>${esc(L().chooseCategory)}</option>` : ""}
                  ${CATEGORY_CODES.map((cat) => `<option value="${cat}" ${triage.category_saved !== false && triage.category === cat ? "selected" : ""}>${esc(labelOf(L().categories, cat))}</option>`).join("")}
                </select>
              </label>
              <label>${esc(fl.priority)}
                <select data-triage="priority">
                  ${PRIORITY_CODES.map((p) => `<option value="${p}" ${triage.priority === p ? "selected" : ""}>${esc(L().priorityLabels[p] || p)}</option>`).join("")}
                </select>
              </label>
              <label>${esc(fl.language)}
                <select data-triage="language">
                  ${LANGUAGE_CODES.map((lg) => `<option value="${lg}" ${triage.language === lg ? "selected" : ""}>${esc(labelOf(L().languages, lg))}</option>`).join("")}
                </select>
              </label>
            </div>

            <div class="dk-form-col">
              <label>${esc(fl.summary)}<input data-triage="summary" value="${esc(triage.summary || "")}" placeholder="${esc(fl.summaryPh)}" /></label>
              ${triage.waiting_since ? `<small class="dk-note">${esc(fmt(fl.waitingSince, { t: new Date(triage.waiting_since).toLocaleString() }))}</small>` : ""}
            </div>

            <div class="dk-sec-sub">
              <h4>${esc(L().intakeCard)}: ${esc(labelOf(L().categories, triage.category))}</h4>
              ${renderIntakeFormFields(triage.category, triage.intake_form)}
            </div>

            ${intakeSummaryHtml}
            ${tagsHtml}

            <div class="dk-sec-sub">
              <h4><span>${esc(L().tasksCard)}</span><span class="dk-count">${openTasks}</span></h4>
              ${(tasks || []).length
                ? tasks.map((t) => {
                    const dueMs = Date.parse(t.due_at);
                    const isOverdue = t.status !== "done" && Number.isFinite(dueMs) && dueMs < nowMs;
                    const isToday = t.status !== "done" && !isOverdue && dayKeyOf(t.due_at) === todayKey;
                    const duePill = isOverdue
                      ? `<span class="dk-pill p-urgent">${esc(L().taskOverdue)}</span>`
                      : isToday
                        ? `<span class="dk-pill p-high">${esc(L().taskDueToday)}</span>`
                        : "";
                    return `
                      <div class="dk-task-card ${t.status === "done" ? "done" : ""}">
                        <div class="dk-task-card-main">
                          <b>${esc(t.title)}</b>
                          <div class="dk-pills">
                            ${duePill}
                            <small class="dk-note">${esc(L().duePrefix)} ${esc(dayTimeOf(t.due_at))}</small>
                          </div>
                        </div>
                        ${t.status !== "done" ? `
                          <div class="dk-task-acts">
                            <button type="button" class="btn btn-sm" data-task-snooze="${esc(t.task_id)}" title="${esc(L().snoozeTitle)}">${esc(L().snooze)}</button>
                            <button type="button" class="btn btn-sm btn-p" data-task-done="${esc(t.task_id)}" title="${esc(L().doneTitle)}">${esc(L().done)}</button>
                          </div>` : ""}
                      </div>`;
                  }).join("")
                : `<small class="dk-note">${esc(L().noFollowUps)}</small>`}
              <form id="dkTaskForm" class="dk-form-col">
                <input id="dkTaskTitle" value="${esc(td.title)}" placeholder="${esc(L().taskPh)}" required />
                <div class="dk-task-presets" role="group" aria-label="${esc(L().waitWhenLabel)}">
                  ${taskPresets.map(([key, lbl]) => `<button type="button" class="dk-chip" data-task-preset="${esc(key)}" aria-pressed="${td.preset === key}">${esc(lbl)}</button>`).join("")}
                </div>
                <div class="dk-task-new">
                  ${td.preset === "custom" ? `<input id="dkTaskDue" type="datetime-local" value="${esc(td.customDue)}" required />` : ""}
                  <button type="submit" class="btn btn-p btn-sm">${esc(L().addBtn)}</button>
                </div>
              </form>
            </div>
          </div>
        </details>

        <details class="dk-sec" data-section="worker" ${openWorker ? "open" : ""}>
          <summary><span>${esc(L().secWorker)}</span><span class="dk-note">${esc(wName)}</span></summary>
          <div class="dk-sec-body">
            <dl class="dk-kv">
              <dt>${esc(kv.name)}</dt><dd>${esc(wName)}</dd>
              <dt>${esc(contactLabel)}</dt><dd>${esc(contactValue)}</dd>
              <dt>${esc(kv.language)}</dt><dd>${esc(labelOf(L().languages, wp.language))}</dd>
              ${wp.site_code ? `<dt>${esc(kv.site)}</dt><dd>${esc(wp.site_code)}</dd>` : ""}
              ${wp.pickup_code ? `<dt>${esc(kv.pickup)}</dt><dd>${esc(wp.pickup_code)}</dd>` : ""}
              ${wp.housing_code ? `<dt>${esc(kv.housing)}</dt><dd>${esc(wp.housing_code)}</dd>` : ""}
              <dt>${esc(kv.messages)}</dt><dd>${esc(wp.opt_in_status === "opted_out" ? L().optedOut : L().optedIn)}</dd>
            </dl>
            ${linkedSibsHtml}
          </div>
        </details>

        <details class="dk-sec dk-hist" data-section="history" ${openHistory ? "open" : ""}>
          <summary><span>${esc(L().secHistory)}</span><span class="dk-note">${esc(k.outcome ? (outcomeEntry ? outcomeEntry[1] : k.outcome.code) : L().notResolved)}</span></summary>
          <div class="dk-sec-body">
            <div class="dk-sec-sub">
              <h4>${esc(L().outcome)}</h4>
              <p class="dk-note">${k.outcome ? `${esc(outcomeEntry ? outcomeEntry[1] : k.outcome.code)} · ${esc(actorDisplayName(k.outcome.confirmed_by, staffDir, wName))}` : esc(L().notResolved)}</p>
            </div>
            <ol>
              ${(k.history || []).map((h) => `<li><b>${esc(timeOf(h.at))} · ${esc(actorDisplayName(h.actor, staffDir, wName))}</b>${esc(L().stateLabels[h.from] || h.from)} → ${esc(L().stateLabels[h.to] || h.to)}${h.reason ? ` (${esc(h.reason)})` : ""}</li>`).join("")}
              ${(caseEvents || []).slice(-8).map((ev) => `<li><b>${esc(timeOf(ev.created_at))} · ${esc(actorDisplayName(ev.actor, staffDir, wName))}</b>${esc(labelOf(L().events, ev.event_type))}${ev.reason ? ` (${esc(ev.reason)})` : ""}</li>`).join("")}
            </ol>
          </div>
        </details>
      </aside>`;
  }

  function renderCase() {
    const box = $("#dkCase");
    box.dataset.tab = state.caseTab;
    if (state.showReconcile && state.data?.unknown_replies?.length) {
      box.innerHTML = `<div class="dk-cmain"><div class="dk-chead"><h2>${esc(L().reconcileTitle)}</h2><p class="dk-note">${esc(L().reconcileSub)}</p></div>` +
        `<div class="dk-conv">` +
        state.data.unknown_replies.map((r) => `
          <div class="dk-b" data-recon-source="${esc(r.source || "staff_reply")}">
            <div class="dk-b-meta"><span class="dk-pill ${r.source === "bot_effect" ? "p-src" : ""}">${esc(r.source === "bot_effect" ? L().reconcileBotBadge : L().reconcileStaffBadge)}</span></div>
            <div>${esc(r.body)}</div>
            <label class="dk-recon-field">
              <span>${esc(L().reconcilePmidLabel)}</span>
              <input type="text" class="dk-recon-pmid" data-recon-pmid="${esc(r.reply_id)}" placeholder="${esc(L().reconcilePmidPh)}" autocomplete="off" />
            </label>
            <div class="dk-cacts">
              <button type="button" class="btn btn-p" data-recon="${esc(r.reply_id)}" data-res="accepted">${esc(L().markSent)}</button>
              <button type="button" class="btn btn-danger" data-recon="${esc(r.reply_id)}" data-res="failed">${esc(L().markFailed)}</button>
            </div>
          </div>`).join("") + `</div></div>`;
      return;
    }

    if (state.routeError) {
      const isForb = state.routeError.kind === "forbidden";
      box.innerHTML = `
        <div class="dk-cmain">
          <div class="dk-route-err" role="alert">
            <h2>${esc(isForb ? L().routeNoAccessTitle : L().routeNotFoundTitle)}</h2>
            <p class="dk-note">${esc(isForb ? L().routeNoAccessBody : L().routeNotFoundBody)}</p>
            <div>
              <button type="button" class="btn btn-p" data-act="back-to-board">← ${esc(L().backToBoardBtn)}</button>
            </div>
          </div>
        </div>`;
      return;
    }

    if (!currentDetail()) {
      box.innerHTML = "";
      return;
    }
    const {
      case: k,
      conversation: conv,
      triage,
      worker_profile: wp,
      case_events: caseEvents,
      tasks,
      suggested_assignee: suggested,
      staff_directory: staffDir,
      controlled_tags: allTags,
      templates,
      active_viewers: activeViewers,
      intake_summary: intakeSummary,
      sibling_cases: siblingCases = [],
      timeline,
    } = state.detail;

    const isMine = k.assignee === state.staff.actor;
    const isWindowClosed = conv.window_status === "closed" || !conv.within_24h_window;
    const canFreeReply = isMine && k.state !== "resolved" && !isWindowClosed;
    const missFields = missingResolveFields(triage);
    const approvedTemplates = (templates || []).filter((t) => Boolean(t.approved));

    const actions = [];
    if (k.state === "open") actions.push(`<button type="button" class="btn btn-p" data-act="claim">${esc(L().claim)}</button>`);
    if (isMine && k.state === "claimed") {
      actions.push(`<button type="button" class="btn" data-act="wait">${esc(L().waitBtn)}</button>`);
      actions.push(`<button type="button" class="btn" data-act="release">${esc(L().release)}</button>`);
      actions.push(`<button type="button" class="btn btn-p" data-act="toggleResolve">${esc(L().resolve)}</button>`);
    }
    if (isMine && k.state === "waiting") {
      actions.push(`<button type="button" class="btn" data-act="resume">${esc(L().resume)}</button>`);
      actions.push(`<button type="button" class="btn btn-p" data-act="toggleResolve">${esc(L().resolve)}</button>`);
    }
    if (k.state === "resolved") actions.push(`<button type="button" class="btn" data-act="reopen">${esc(L().reopen)}</button>`);
    // FR-006: Hide disabled standalone Back to bot while any case in the conversation remains open.
    if (conv.automation_state === "human") {
      const hasOpenCases = typeof conv.open_case_count === "number" ? conv.open_case_count > 0 : k.state !== "resolved";
      if (!hasOpenCases) {
        actions.push(`<button type="button" class="btn btn-warn" data-act="handback">${esc(L().handback)}</button>`);
      } else if (
        k.state === "resolved" &&
        Number(conv.hidden_open_case_count || 0) > 0 &&
        Number(conv.visible_open_case_count || 0) === 0
      ) {
        actions.push(`<span class="dk-note" data-handback-blocked="restricted">${esc(L().closeHandbackRestrictedNote)}</span>`);
      }
    }

    const eligibleStaff = (staffDir || []).filter((s) => s.allowed_queues.includes(k.queue));
    const channel = channelOf(k);
    // The composer names the channel from case.channel only (never guessed from the conversation id).
    const composerChannel = k.channel === "Telegram" ? "Telegram" : "WhatsApp";
    const wName = workerLabel({ ...k, worker_profile: wp });
    const stateLbl = L().stateLabels[k.state] || k.state;
    const prioLbl = L().priorityLabels[triage.priority] || triage.priority;
    const globalAutoOn = state.data?.automation_control?.automation_enabled ?? true;
    const caseConvStatus = resolveConversationStatusLabel(
      {
        automation_state: conv.automation_state,
        open_case_count: typeof conv.open_case_count === "number" ? conv.open_case_count : (k.state !== "resolved" ? 1 : 0),
      },
      globalAutoOn,
    );
    const autoLbl = caseConvStatus.text;

    const caseIndexMap = new Map();
    siblingCases.forEach((sc, idx) => caseIndexMap.set(sc.case_id, { num: idx + 1, ...sc }));
    const siblingStripHtml = siblingCases.length > 1
      ? `<div class="dk-siblings" data-sibling-cases="1" role="navigation" aria-label="${esc(L().siblingCasesLabel)}">
          <span class="dk-sib-lbl">${esc(L().siblingCasesLabel)}:</span>
          ${siblingCases.map((sc, idx) => `
            <button type="button" class="dk-sib-btn${sc.case_id === k.case_id ? " is-current" : ""}" data-open-case="${esc(sc.case_id)}" aria-current="${sc.case_id === k.case_id}">
              <span>${esc(fmt(L().caseNumberPrefix, { n: idx + 1 }))}</span>
              <span class="dk-pill p-${esc(sc.state)}">${esc(L().stateLabels[sc.state] || sc.state)}</span>
              <small>${esc(dayLabelOf(sc.created_at))}</small>
            </button>`).join("")}
        </div>`
      : "";

    let lastDayKey = "";
    let lastCaseId = null;
    const timelineHtml = timeline.map((m) => {
      const parts = [];
      const dk = dayKeyOf(m.at);
      if (dk && dk !== lastDayKey) {
        lastDayKey = dk;
        parts.push(`<div class="dk-date-sep" role="separator"><span>${esc(dayLabelOf(m.at))}</span></div>`);
      }
      if (siblingCases.length > 1 && m.case_id && m.case_id !== lastCaseId) {
        lastCaseId = m.case_id;
        const info = caseIndexMap.get(m.case_id);
        const cLabel = info ? fmt(L().caseNumberPrefix, { n: info.num }) : L().triageCard;
        const cState = info ? (L().stateLabels[info.state] || info.state) : "";
        parts.push(
          `<div class="dk-case-sep" data-case-sep="${esc(m.case_id)}" role="separator">
            <span><b>${esc(cLabel)}</b>${cState ? ` · ${esc(cState)}` : ""}</span>
            ${m.case_id !== k.case_id ? `<button type="button" class="btn btn-sm" data-open-case="${esc(m.case_id)}">${esc(L().openSiblingCase)}</button>` : ""}
          </div>`,
        );
      }

      const isBot = BOT_TIMELINE_KINDS.has(m.kind);
      const isCmd = m.kind === "start_command" || m.kind === "worker_command" || m.kind === "callback_solved";
      const sender = m.kind === "worker" || isCmd ? wName : actorDisplayName(m.actor, staffDir, wName);
      const stLabel = m.state ? (L().replyStateLabels[m.state] || m.state) : "";
      const kindLbl = isBot || m.kind === "callback_solved" ? (L().botKindLabels?.[m.kind] || "") : m.kind === "staff_reply" ? L().staffBadge : "";
      const srcLbl = m.decision_source ? (L().sourceLabels?.[m.decision_source] || m.decision_source) : "";
      const errLbl = m.state === "failed" && m.error_code ? fmt(L().errorCodePrefix, { code: m.error_code }) : "";
      const classes = ["dk-b"];
      if (isBot) classes.push("bot");
      classes.push(m.kind);
      if (m.state === "suppressed") classes.push("suppressed");
      const metaBadges = [
        kindLbl ? `<span class="dk-pill p-kind-${esc(m.kind)}">${esc(kindLbl)}</span>` : "",
        m.faq_card_id ? `<span class="dk-pill p-faq-id">${esc(m.faq_card_id)}</span>` : "",
        srcLbl ? `<span class="dk-pill p-src">${esc(srcLbl)}</span>` : "",
        errLbl ? `<span class="dk-pill p-urgent">${esc(errLbl)}</span>` : "",
      ].filter(Boolean).join("");
      const bodyHtml = m.attachment_present
        ? `<div class="dk-att-msg">${esc(attachmentTextOf(m))}</div>${m.body && m.body !== "[Protected transcript unavailable]" ? `<div>${esc(m.body)}</div>` : ""}`
        : `<div>${esc(m.body)}</div>`;
      const isCrossCaseRetry = m.state === "failed" && m.reply_id && m.case_id && m.case_id !== k.case_id;
      const retryHtml = m.state === "failed" && m.reply_id
        ? (isCrossCaseRetry
          ? `<button type="button" class="btn btn-sm" data-open-case="${esc(m.case_id)}">${esc(L().openCaseToRetry)}</button>`
          : `<button type="button" class="btn btn-sm" data-retry="${esc(m.reply_id)}" data-case="${esc(m.case_id || k.case_id)}" data-body="${esc(m.body)}">${esc(L().retrySend)}</button>`)
        : "";

      parts.push(`
        <div class="${esc(classes.join(" "))}">
          ${metaBadges ? `<div class="dk-b-meta">${metaBadges}</div>` : ""}
          ${bodyHtml}
          <small>
            <span>${esc(sender)} · ${esc(timeOf(m.at))}</span>
            <span>
              ${stLabel ? `<span class="dk-pill">${esc(stLabel)}</span>` : ""}
              ${retryHtml}
            </span>
          </small>
        </div>`);
      return parts.join("");
    }).join("");

    const wpPop = state.waitPopover && state.waitPopover.caseId === k.case_id ? state.waitPopover : null;
    const waitPopoverHtml = wpPop
      ? `<div class="dk-wait-pop" data-wait-popover="1" role="region" aria-label="${esc(L().waitTitle)}">
          <div class="dk-ctrl-row">
            <b>${esc(L().waitTitle)}</b>
            <button type="button" class="btn btn-sm" data-wait-cancel="1">${esc(L().cancel)}</button>
          </div>
          <div class="dk-wait-row" role="group" aria-label="${esc(L().waitWhoLabel)}">
            <button type="button" class="dk-chip" data-wait-who="worker" aria-pressed="${wpPop.waitingOn === "worker"}">${esc(L().waitingReasons.worker)}</button>
            <button type="button" class="dk-chip" data-wait-who="internal" aria-pressed="${wpPop.waitingOn === "internal"}">${esc(L().waitingReasons.internal)}</button>
          </div>
          <div class="dk-wait-row" role="group" aria-label="${esc(L().waitWhenLabel)}">
            <button type="button" class="dk-chip" data-wait-preset="+2h" aria-pressed="${wpPop.preset === "+2h"}">${esc(L().waitPreset2h)}</button>
            <button type="button" class="dk-chip" data-wait-preset="tomorrow_9" aria-pressed="${wpPop.preset === "tomorrow_9"}">${esc(L().waitPresetTomorrow9)}</button>
            <button type="button" class="dk-chip" data-wait-preset="custom" aria-pressed="${wpPop.preset === "custom"}">${esc(L().waitPresetCustom)}</button>
          </div>
          ${wpPop.preset === "custom" ? `<input id="dkWaitCustomDue" type="datetime-local" value="${esc(wpPop.customDue || "")}" />` : ""}
          <div class="dk-ctrl-row">
            <span></span>
            <button type="button" class="btn btn-p btn-sm" data-wait-submit="1">${esc(L().waitConfirmBtn)}</button>
          </div>
        </div>`
      : "";

    box.innerHTML = `
      <div class="dk-cmain">
        <div class="dk-collision" id="dkCollision" ${activeViewers?.length ? "" : "hidden"}>${activeViewers?.length ? esc(collisionText(activeViewers)) : ""}</div>
        <div class="dk-chead">
          <div class="dk-chead-row">
            <div class="dk-chead-title">
              <button type="button" class="btn btn-sm dk-closebtn" data-act="back">← ${esc(L().caseBack)}</button>
              <h2>${esc(wName)}</h2>
            </div>
            <div class="dk-cacts">${actions.join("")}</div>
          </div>
          <div class="dk-pills">
            <span class="dk-pill p-ch-${channel.toLowerCase()}">${esc(channel)}</span>
            <span class="dk-pill p-${esc(triage.priority)}">${esc(prioLbl)}</span>
            <span class="dk-pill">${esc(stateLbl)}</span>
            <span class="dk-pill p-${esc(conv.automation_state)}">${esc(autoLbl)}</span>
            ${channel !== "Telegram" ? `<span class="dk-pill ${windowClass(channel, conv.window_status)}">${esc(windowLabel(channel, conv.window_status, conv.window_remaining_minutes))}</span>` : ""}
            ${wp.opt_in_status === "opted_out" ? `<span class="dk-pill p-urgent">${esc(L().optedOut)}</span>` : ""}
            ${k.reopen_count ? `<span class="dk-pill">${esc(L().reopenedPrefix)} ${k.reopen_count}×</span>` : ""}
          </div>
          ${siblingStripHtml}
          ${waitPopoverHtml}
        </div>
        <div class="dk-ctabs" role="tablist">
          <button type="button" role="tab" data-ctab="chat" aria-selected="${state.caseTab === "chat"}">${esc(L().tabChat)}</button>
          <button type="button" role="tab" data-ctab="details" aria-selected="${state.caseTab === "details"}">${esc(L().tabDetails)}</button>
        </div>
        <div class="dk-thread">
          <div class="dk-conv">
            ${timelineHtml}
          </div>
          ${renderComposer(k, composerChannel, isMine, isWindowClosed, canFreeReply, approvedTemplates)}
        </div>
      </div>
      ${renderDetailsPane({ k, conv, triage, wp, wName, tasks, suggested, staffDir, allTags, caseEvents, eligibleStaff, intakeSummary, siblingCases })}`;

    const lastMsgId = timeline.length ? timeline[timeline.length - 1].id : "";
    const scrollKey = `${k.case_id}:${lastMsgId}:${timeline.length}`;
    const convEl = $(".dk-conv");
    const cmainEl = $(".dk-cmain");
    const preserved = pendingPreservedUi && pendingPreservedUi.caseId === k.case_id ? pendingPreservedUi : null;
    if (preserved) {
      if (convEl) {
        convEl.scrollTop = preserved.convNearBottom ? convEl.scrollHeight : (preserved.convScrollTop ?? convEl.scrollTop);
      }
      if (cmainEl && convEl && convEl.scrollHeight <= convEl.clientHeight && cmainEl.scrollHeight > cmainEl.clientHeight) {
        cmainEl.scrollTop = preserved.cmainNearBottom ? cmainEl.scrollHeight : (preserved.cmainScrollTop ?? cmainEl.scrollTop);
      }
      state.lastScrolledKey = scrollKey;
    } else if (convEl && state.lastScrolledKey !== scrollKey) {
      convEl.scrollTop = convEl.scrollHeight;
      if (cmainEl && convEl.scrollHeight <= convEl.clientHeight && cmainEl.scrollHeight > cmainEl.clientHeight) {
        cmainEl.scrollTop = cmainEl.scrollHeight;
      }
      state.lastScrolledKey = scrollKey;
    }

    const caseId = k.case_id;
    const draftEl = $("#dkDraft");
    if (draftEl) {
      if (preserved?.draftFocus && preserved.draftFocus.caseId === caseId) {
        draftEl.focus?.();
        if (preserved.draftFocus.selectionStart != null && typeof draftEl.setSelectionRange === "function") {
          draftEl.setSelectionRange(
            preserved.draftFocus.selectionStart,
            preserved.draftFocus.selectionEnd ?? preserved.draftFocus.selectionStart,
          );
        }
      }
      draftEl.oninput = (e) => {
        const entry = draftEntry(caseId);
        entry[entry.mode] = e.target.value;
        if (entry.mode === "reply") entry.idem = null;
        if (entry.pii) {
          entry.pii = null;
          const warn = $("#dkPiiWarn");
          if (warn) warn.hidden = true;
        }
      };
      draftEl.onkeydown = (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
          e.preventDefault?.();
          void submitComposer();
        }
      };
    }

    const assignSel = $("#dkAssignSel");
    if (assignSel) {
      assignSel.onchange = async () => {
        const target = assignSel.value;
        if (target === (k.assignee || "")) return;
        if (currentDetail()?.case.case_id !== k.case_id) return;
        if (!target && k.assignee) {
          assignSel.value = k.assignee;
          state.reasonModal = { kind: "release", caseId: k.case_id, reason: "", err: "" };
          renderOverlays();
          $("#dkReasonInput")?.focus?.();
          return;
        }
        if (k.assignee) {
          assignSel.value = k.assignee;
          state.reasonModal = { kind: "reassign", caseId: k.case_id, targetActor: target, reason: "", err: "" };
          renderOverlays();
          $("#dkReasonInput")?.focus?.();
          return;
        }
        await runAction(() => api(`/api/cases/${k.case_id}/assign`, "POST", { target_actor: target, expected_version: k.version }));
      };
    }

    document.querySelectorAll?.("#dkDetails details[data-section]")?.forEach?.((sec) => {
      sec.ontoggle = () => {
        const isPhone = typeof window !== "undefined" && Number(window.innerWidth || 1440) < 768;
        const cur = state.panelOpen && state.panelOpen.caseId === k.case_id
          ? { ...state.panelOpen }
          : { caseId: k.case_id, now: true, worker: !isPhone, history: k.state === "resolved" };
        const key = sec.dataset?.section;
        if (key === "now" || key === "worker" || key === "history") {
          cur[key] = Boolean(sec.open);
          state.panelOpen = cur;
        }
      };
    });
  }

  // Sends the current case's draft in its own mode. The case and mode are read once, at the start,
  // so switching case or mode while a send is in flight can never redirect or clear the wrong draft.
  async function submitComposer() {
    const detail = currentDetail();
    if (!detail) return; // the open case has not finished loading: never send to the previous one
    const k = detail.case;
    const entry = draftEntry(k.case_id);
    if (entry.sending) return;
    const isNote = entry.mode === "note";
    // Ctrl+Enter, paste or autofill may not fire "input": read the live textarea when it belongs to this case and mode.
    const ta = $("#dkDraft");
    if (ta && ta.dataset?.case === k.case_id && ta.dataset?.mode === entry.mode && typeof ta.value === "string"
        && ta.value !== entry[entry.mode]) {
      entry[entry.mode] = ta.value;
      if (!isNote) entry.idem = null;
    }
    const text = (isNote ? entry.note : entry.reply).trim();
    if (!text) return;
    const kind = piiKind(text);
    if (kind === "iban" || (kind === "bsn" && entry.bsnOkFor !== text)) {
      entry.pii = kind;
      renderCase();
      return;
    }
    entry.pii = null;
    const ep = isNote ? `/api/cases/${k.case_id}/notes` : `/api/cases/${k.case_id}/replies`;
    if (!isNote && !entry.idem) {
      entry.idem = (typeof crypto !== "undefined" && crypto.randomUUID)
        ? crypto.randomUUID()
        : `idem-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    }
    entry.sending = true;
    const sendBtn = $("#dkSendBtn");
    if (sendBtn) { sendBtn.disabled = true; sendBtn.textContent = L().sending; }
    try {
      await api(ep, "POST", isNote ? { body: text } : { body: text, idempotency_key: entry.idem });
      if (isNote) entry.note = "";
      else { entry.reply = ""; entry.idem = null; }
      entry.bsnOkFor = null;
      await refreshAll(state.selectedId);
    } catch (err) {
      showBanner(friendlyError(err, "errSend"), true);
    } finally {
      entry.sending = false;
      renderCase();
    }
  }

  async function saveTriagePatch(patch) {
    const detail = currentDetail();
    if (!detail) return;
    try {
      state.autosaveMsg = L().saving;
      const lbl = $("#dkAutosaveLbl");
      if (lbl) lbl.textContent = state.autosaveMsg;
      await api(`/api/cases/${detail.case.case_id}/triage`, "PATCH", patch);
      state.autosaveMsg = L().saved;
      await refreshAll(state.selectedId);
    } catch (err) {
      state.autosaveMsg = "";
      showBanner(friendlyError(err, "errSave"), true);
      await refreshAll(state.selectedId);
    }
  }

  function collectIntakeForm() {
    const out = {};
    document.querySelectorAll("[data-intake]").forEach((el) => {
      const key = el.dataset.intake;
      if (el.type === "checkbox") {
        out[key] = el.checked;
      } else if (el.type === "number") {
        if (el.value !== "") out[key] = Number(el.value);
      } else if (el.type === "datetime-local") {
        if (el.value) out[key] = new Date(el.value).toISOString();
      } else if (el.value !== "") {
        out[key] = el.value;
      }
    });
    return out;
  }

  async function runAction(fn, selectAfterId) {
    try {
      await fn();
      await refreshAll(selectAfterId !== undefined ? selectAfterId : state.selectedId);
    } catch (err) {
      showBanner(friendlyError(err), true);
    }
  }

  function openCase(caseId, opts = {}) {
    state.mode = "board";
    state.showReconcile = false;
    state.showResolve = false;
    state.closeModal = null;
    state.waitPopover = null;
    state.reasonModal = null;
    state.tagPopOpen = false;
    state.routeError = null;
    state.autosaveMsg = "";
    if (!opts.fromPopstate) pushRoutePath({ kind: "case", caseId });
    void refreshAll(caseId);
  }

  function setMode(mode, opts = {}) {
    state.mode = mode === "faqs" ? "faqs" : mode === "conversations" ? "conversations" : "board";
    state.showReconcile = false;
    state.faqError = "";
    state.menuOpen = false;
    state.routeError = null;
    $("#dkApp").classList.remove("open-case");
    if (state.mode === "faqs") {
      state.faqCardOpen = false;
      if (!opts.fromPopstate) {
        pushRoutePath({ kind: "faqs", cardId: null, locale: null });
      }
      void refreshFaqs();
      return;
    }
    if (state.mode === "conversations") {
      if (!opts.fromPopstate) pushRoutePath({ kind: "conversations", convId: state.selectedConvId || null });
      void refreshConversations(state.selectedConvId ?? undefined);
      return;
    }
    // FR-002: Board route (/ or /board) always displays full Board with no open case.
    state.selectedId = null;
    state.detail = null;
    state.closeModal = null;
    state.waitPopover = null;
    state.reasonModal = null;
    if (!opts.fromPopstate) pushRoutePath({ kind: "board" });
    render();
  }

  window.addEventListener?.("popstate", () => {
    if (!state.staff || isAdminRole(state.staff)) return;
    const route = parseDeskRoute(window.location?.pathname, window.location?.hash);
    state.showReconcile = false;
    state.closeModal = null;
    state.waitPopover = null;
    state.reasonModal = null;
    state.routeError = null;
    if (route.kind === "board") {
      state.mode = "board";
      closeCase({ fromPopstate: true });
      return;
    }
    if (route.kind === "case" && route.caseId) {
      openCase(route.caseId, { fromPopstate: true });
      return;
    }
    if (route.kind === "conversations") {
      state.mode = "conversations";
      state.selectedConvId = route.convId;
      void refreshConversations(route.convId);
      return;
    }
    if (route.kind === "faqs") {
      state.mode = "faqs";
      const hasCard = Boolean(route.cardId && route.locale);
      state.faqCardOpen = hasCard;
      $("#dkApp").classList.toggle("open-case", hasCard);
      const key = hasCard ? `${route.cardId}::${route.locale}` : undefined;
      void refreshFaqs(key);
    }
  });

  // Event listeners
  $("#dkLoginForm").onsubmit = async (e) => {
    e.preventDefault();
    $("#dkLoginErr").hidden = true;
    try {
      const res = await api("/api/auth/login", "POST", { username: $("#dkUser").value, password: $("#dkPass").value });
      state.staff = res.staff;
      if (isAdminRole(state.staff)) {
        state.data = null;
        render();
        window.location?.assign?.("/admin");
        return;
      }
      startPresenceHeartbeat();
      await refreshAll();
    } catch (err) {
      $("#dkLoginErr").textContent = friendlyError(err);
      $("#dkLoginErr").hidden = false;
    }
  };
  const adminGuardEl = $("#dkAdminGuard");
  if (adminGuardEl) {
    adminGuardEl.onclick = async (e) => {
      const btn = e.target?.closest?.('[data-admin-logout="1"]');
      if (!btn) return;
      try { await api("/api/auth/logout", "POST"); } catch { /* clear local state regardless */ }
      resetToLogin("");
    };
  }
  $("#dkLogout").onclick = async () => {
    if (presenceTimer) clearInterval(presenceTimer);
    if (livePollTimer) clearInterval(livePollTimer);
    presenceTimer = null;
    livePollTimer = null;
    await api("/api/auth/logout", "POST");
    state.staff = null; state.data = null; state.detail = null; state.selectedId = null;
    state.drafts.clear();
    state.menuOpen = false;
    state.llmOpen = false;
    state.llmStatus = null;
    render();
  };
  const llmBtnEl = $("#dkLlmBtn");
  if (llmBtnEl) {
    llmBtnEl.onclick = () => {
      state.llmOpen = !state.llmOpen;
      if (state.llmOpen) {
        state.controlsOpen = false;
        state.menuOpen = false;
        void loadLlmStatus();
      } else {
        render();
      }
    };
  }
  const llmDrawerEl = $("#dkLlmDrawer");
  if (llmDrawerEl) {
    llmDrawerEl.onclick = (e) => {
      if (e.target?.id === "dkLlmDrawer") {
        state.llmOpen = false;
        render();
        return;
      }
      const btn = e.target?.closest?.("[data-llm-act]");
      if (!btn) return;
      if (btn.dataset?.llmAct === "close") {
        state.llmOpen = false;
        render();
      } else if (btn.dataset?.llmAct === "refresh") {
        void loadLlmStatus();
      }
    };
  }
  const controlsBtnEl = $("#dkControlsBtn");
  if (controlsBtnEl) {
    controlsBtnEl.onclick = () => {
      state.controlsOpen = !state.controlsOpen;
      if (state.controlsOpen) state.menuOpen = false;
      state.killSwitchConfirm = false;
      render();
    };
  }
  const controlsDrawerEl = $("#dkControlsDrawer");
  if (controlsDrawerEl) {
    controlsDrawerEl.onclick = (e) => {
      if (e.target?.id === "dkControlsDrawer") {
        state.controlsOpen = false;
        state.killSwitchConfirm = false;
        render();
        return;
      }
      const btn = e.target?.closest?.("[data-ctrl-act]");
      if (!btn) return;
      const act = btn.dataset?.ctrlAct;
      if (act === "close") {
        state.controlsOpen = false;
        state.killSwitchConfirm = false;
        render();
        return;
      }
      if (act === "ks-step1" && state.staff?.canManageKillSwitch) {
        state.killSwitchConfirm = true;
        renderOverlays();
        return;
      }
      if (act === "ks-cancel") {
        state.killSwitchConfirm = false;
        renderOverlays();
        return;
      }
      if (act === "ks-confirm" && state.staff?.canManageKillSwitch) {
        state.killSwitchConfirm = false;
        void runAction(async () => {
          const ctrl = state.data.automation_control;
          await api("/api/controls/automation", "POST", {
            automation_enabled: !ctrl.automation_enabled,
            expected_version: ctrl.version,
          });
        });
        return;
      }
      if (act === "toggle-duty") {
        void runAction(async () => {
          state.duty = !state.duty;
          await api("/api/staff/duty", "POST", { on_duty: state.duty });
        });
        return;
      }
      if (act === "toggle-chime") {
        state.alertChime = !state.alertChime;
        try { localStorage?.setItem?.("wd_alert_chime", String(state.alertChime)); } catch { /* ignore */ }
        renderOverlays();
      }
    };
  }

  const closeModalEl = $("#dkCloseModal");
  if (closeModalEl) {
    closeModalEl.onchange = (e) => {
      if (e.target?.id === "dkCloseHandback" && state.closeModal) {
        state.closeModal.handback = Boolean(e.target.checked);
        renderOverlays();
      }
    };
    closeModalEl.onclick = (e) => {
      if (e.target?.id === "dkCloseModal" || e.target?.closest?.("[data-close-cancel]")) {
        state.closeModal = null;
        renderOverlays();
        return;
      }
      const resBtn = e.target?.closest?.("[data-resolve]");
      if (!resBtn) return;
      const detail = currentDetail();
      if (!detail) return;
      const wantHandback = Boolean(state.closeModal?.handback);
      const outcomeCode = resBtn.dataset.resolve;
      const k = detail.case;
      const conv = detail.conversation;
      state.closeModal = null;
      state.showResolve = false;
      void (async () => {
        try {
          await api(`/api/cases/${encodeURIComponent(k.case_id)}/resolve`, "POST", {
            expected_version: k.version,
            outcome_code: outcomeCode,
          });
        } catch (err) {
          showBanner(friendlyError(err), true);
          await refreshAll(state.selectedId);
          return;
        }
        if (wantHandback) {
          try {
            await api(`/api/conversations/${encodeURIComponent(conv.conversation_id)}/handback`, "POST", {
              expected_automation_version: conv.automation_version,
            });
          } catch (err) {
            const errCode = String(err?.payload?.error || "").toLowerCase();
            if (err?.status === 409 && (errCode === "unresolved_cases_exist" || errCode === "unresolved_cases_remain" || errCode === "conflict")) {
              showBanner(L().closePartialNotice, false);
            } else {
              showBanner(friendlyError(err), true);
            }
          }
        }
        await refreshAll(state.selectedId);
      })();
    };
  }

  const reasonModalEl = $("#dkReasonModal");
  if (reasonModalEl) {
    reasonModalEl.oninput = (e) => {
      if (e.target?.id === "dkReasonInput" && state.reasonModal) {
        state.reasonModal.reason = String(e.target.value ?? "");
        state.reasonModal.err = "";
      }
    };
    reasonModalEl.onclick = (e) => {
      if (e.target?.id === "dkReasonModal" || e.target?.closest?.("[data-reason-cancel]")) {
        state.reasonModal = null;
        renderOverlays();
        return;
      }
      const submitBtn = e.target?.closest?.("[data-reason-submit]");
      if (!submitBtn || !state.reasonModal) return;
      const inputEl = $("#dkReasonInput");
      if (inputEl && typeof inputEl.value === "string") state.reasonModal.reason = inputEl.value;
      const reason = String(state.reasonModal.reason || "").trim();
      if (!reason) {
        state.reasonModal.err = L().reasonRequired;
        renderOverlays();
        return;
      }
      const rm = state.reasonModal;
      const detail = currentDetail();
      if (!detail || detail.case.case_id !== rm.caseId) {
        state.reasonModal = null;
        renderOverlays();
        return;
      }
      const k = detail.case;
      state.reasonModal = null;
      renderOverlays();
      if (rm.kind === "release") {
        void runAction(() => api(`/api/cases/${encodeURIComponent(k.case_id)}/release`, "POST", { expected_version: k.version, reason }));
      } else if (rm.kind === "reopen") {
        void runAction(() => api(`/api/cases/${encodeURIComponent(k.case_id)}/reopen`, "POST", { expected_version: k.version, reason }));
      } else if (rm.kind === "reassign" && rm.targetActor) {
        void runAction(() => api(`/api/cases/${encodeURIComponent(k.case_id)}/assign`, "POST", { target_actor: rm.targetActor, expected_version: k.version, reason }));
      }
    };
  }

  $("#dkDuty").onclick = () => runAction(async () => {
    state.duty = !state.duty;
    await api("/api/staff/duty", "POST", { on_duty: state.duty });
  });
  $("#dkThemeBtn").onclick = () => { state.theme = state.theme === "dark" ? "light" : "dark"; applyTheme(); };
  $("#dkMenuBtn").onclick = () => { state.menuOpen = !state.menuOpen; render(); };
  document.querySelectorAll("[data-lang]").forEach((b) => { b.onclick = () => { state.lang = b.dataset.lang; render(); }; });

  $("#dkSide").onclick = (e) => {
    const openLlmBtn = e.target.closest('[data-act="open-llm"]');
    if (openLlmBtn) {
      e.stopPropagation?.();
      state.llmOpen = true;
      state.controlsOpen = false;
      state.menuOpen = false;
      void loadLlmStatus();
      return;
    }
    const refBtn = e.target.closest('[data-act="refresh"]');
    if (refBtn) {
      e.stopPropagation?.();
      if (state.mode === "conversations") { void refreshConversations(state.selectedConvId ?? undefined); return; }
      void refreshAll(state.selectedId);
      return;
    }
    const m = e.target.closest("[data-mode]");
    if (m) { e.stopPropagation?.(); setMode(m.dataset.mode); }
  };

  $("#dkList").onclick = (e) => {
    const refBtn = e.target.closest('[data-act="refresh"]');
    if (refBtn) {
      e.stopPropagation?.();
      if (state.mode === "conversations") { void refreshConversations(state.selectedConvId ?? undefined); return; }
      void refreshAll(state.selectedId);
      return;
    }
    const backBoard = e.target.closest('[data-act="back-to-board"]');
    if (backBoard) {
      setMode("board");
      return;
    }
    const chip = e.target.closest("[data-filter]");
    if (chip) {
      state.boardFilter = chip.dataset.filter || "all";
      render();
      return;
    }
    const claimBtn = e.target.closest("[data-card-claim]");
    if (claimBtn) {
      e.stopPropagation?.();
      const caseId = claimBtn.dataset.cardClaim;
      const version = Number(claimBtn.dataset.version);
      const selectedAtClick = state.selectedId;
      state.showReconcile = false;
      state.showResolve = false;
      state.autosaveMsg = "";
      void (async () => {
        try {
          await api(`/api/cases/${encodeURIComponent(caseId)}/claim`, "POST", { expected_version: version });
        } catch (err) {
          showBanner(friendlyError(err), true);
          return;
        }
        // Open the claimed case, unless the moderator opened another case while the claim was running.
        await refreshAll(state.selectedId === selectedAtClick ? caseId : undefined);
      })();
      return;
    }
    // A topic row opens its preferred language (data-faq-open); a language chip opens that language (data-faq-key).
    const faqRow = e.target.closest("[data-faq-key]") || e.target.closest("[data-faq-open]");
    if (faqRow) {
      state.faqError = "";
      state.faqNoChange = null;
      state.faqCardOpen = true;
      $("#dkApp").classList.add("open-case");
      const nextKey = faqRow.dataset.faqKey || faqRow.dataset.faqOpen;
      const parts = String(nextKey || "").split("::");
      if (parts[0] && parts[1]) pushRoutePath({ kind: "faqs", cardId: parts[0], locale: parts[1] });
      void refreshFaqs(nextKey);
      return;
    }
    const row = e.target.closest("[data-id]");
    if (row) openCase(row.dataset.id);
  };
  $("#dkList").onkeydown = (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const card = e.target?.classList?.contains?.("dk-board-card") ? e.target : null;
    if (!card) return;
    e.preventDefault?.();
    openCase(card.dataset.id);
  };

  $("#dkCase").oninput = (e) => {
    const detail = currentDetail();
    if (!detail) return;
    if (e.target?.id === "dkTaskTitle") {
      taskDraftFor(detail.case.case_id).title = String(e.target.value ?? "");
      return;
    }
    if (e.target?.id === "dkTaskDue") {
      taskDraftFor(detail.case.case_id).customDue = String(e.target.value ?? "");
      return;
    }
    if (e.target?.id === "dkWaitCustomDue" && state.waitPopover) {
      state.waitPopover.customDue = String(e.target.value ?? "");
    }
  };

  $("#dkCase").onchange = (e) => {
    if (!currentDetail()) return;
    const tr = e.target.closest("[data-triage]");
    if (tr) {
      const key = tr.dataset.triage;
      const val = tr.type === "datetime-local" ? (tr.value ? new Date(tr.value).toISOString() : null) : tr.value;
      if (key === "category" && !val) return;
      if (typeof val === "string" && !piiAllowed(val)) { renderCase(); return; }
      void saveTriagePatch({ [key]: val });
      return;
    }
    const inf = e.target.closest("[data-intake]");
    if (inf) {
      const form = collectIntakeForm();
      const texts = Object.values(form).filter((v) => typeof v === "string").join(" \n ");
      if (!piiAllowed(texts)) { renderCase(); return; }
      void saveTriagePatch({ intake_form: form });
    }
  };

  $("#dkCase").onclick = (e) => {
    if (state.mode === "faqs") {
      const langChip = e.target.closest("[data-faq-key]");
      if (langChip) {
        state.faqError = "";
        state.faqNoChange = null;
        const nextKey = langChip.dataset.faqKey;
        const parts = String(nextKey || "").split("::");
        if (parts[0] && parts[1]) pushRoutePath({ kind: "faqs", cardId: parts[0], locale: parts[1] });
        void refreshFaqs(nextKey);
        return;
      }
    }
    const backBoardBtn = e.target.closest('[data-act="back-to-board"]');
    if (backBoardBtn) {
      setMode("board");
      return;
    }
    const openSib = e.target.closest("[data-open-case]");
    if (openSib) {
      const targetId = openSib.dataset.openCase;
      if (targetId) {
        openCase(targetId);
      }
      return;
    }
    const detail = currentDetail();
    const waitWho = e.target.closest("[data-wait-who]");
    if (waitWho && state.waitPopover) {
      state.waitPopover.waitingOn = waitWho.dataset.waitWho === "internal" ? "internal" : "worker";
      renderCase();
      return;
    }
    const waitPreset = e.target.closest("[data-wait-preset]");
    if (waitPreset && state.waitPopover) {
      state.waitPopover.preset = waitPreset.dataset.waitPreset || "+2h";
      renderCase();
      return;
    }
    if (e.target.closest("[data-wait-cancel]")) {
      state.waitPopover = null;
      renderCase();
      return;
    }
    if (e.target.closest("[data-wait-submit]") && state.waitPopover && detail) {
      const wp = state.waitPopover;
      const customEl = $("#dkWaitCustomDue");
      if (customEl && typeof customEl.value === "string") wp.customDue = customEl.value;
      const nextDue = computePresetDueIso(wp.preset, wp.customDue);
      const waitingOn = wp.waitingOn === "internal" ? "internal" : "worker";
      state.waitPopover = null;
      void runAction(() => api(`/api/cases/${encodeURIComponent(detail.case.case_id)}/wait`, "POST", {
        expected_version: detail.case.version,
        waiting_on: waitingOn,
        next_update_due: nextDue,
      }));
      return;
    }
    const taskPreset = e.target.closest("[data-task-preset]");
    if (taskPreset && detail) {
      const td = taskDraftFor(detail.case.case_id);
      const titleEl = $("#dkTaskTitle");
      if (titleEl && typeof titleEl.value === "string") td.title = titleEl.value;
      td.preset = taskPreset.dataset.taskPreset || "+2h";
      renderCase();
      return;
    }
    const tagBtn = e.target.closest("[data-toggle-tag]");
    if (tagBtn && detail) {
      const tag = tagBtn.dataset.toggleTag;
      const cur = new Set(detail.triage.tags || []);
      if (cur.has(tag)) cur.delete(tag); else cur.add(tag);
      void saveTriagePatch({ tags: [...cur] });
      return;
    }
    const sug = e.target.closest("[data-suggest]");
    if (sug && detail) {
      const k = detail.case;
      if (k.assignee) {
        state.reasonModal = { kind: "reassign", caseId: k.case_id, targetActor: sug.dataset.suggest, reason: "", err: "" };
        renderOverlays();
        $("#dkReasonInput")?.focus?.();
        return;
      }
      void runAction(() => api(`/api/cases/${k.case_id}/assign`, "POST", { target_actor: sug.dataset.suggest, expected_version: k.version }));
      return;
    }
    const td = e.target.closest("[data-task-done]");
    if (td) { void runAction(() => api(`/api/tasks/${td.dataset.taskDone}/complete`, "POST", {})); return; }
    const ts = e.target.closest("[data-task-snooze]");
    if (ts) {
      const nextDue = new Date(Date.now() + 24 * 3600_000).toISOString();
      void runAction(() => api(`/api/tasks/${ts.dataset.taskSnooze}/snooze`, "POST", { due_at: nextDue }));
      return;
    }
    const tpl = e.target.closest("[data-tpl-send]");
    if (tpl && !tpl.disabled && detail) {
      void runAction(() => api(`/api/cases/${detail.case.case_id}/template-replies`, "POST", { template_id: tpl.dataset.tplSend }));
      return;
    }
    const cm = e.target.closest("[data-cmode]");
    if (cm) {
      if (detail) {
        const entry = draftEntry(detail.case.case_id);
        entry.mode = cm.dataset.cmode === "note" ? "note" : "reply";
        entry.pii = null;
      }
      renderCase();
      return;
    }
    const tab = e.target.closest("[data-ctab]");
    if (tab) { state.caseTab = tab.dataset.ctab === "details" ? "details" : "chat"; renderCase(); return; }
    const piiOk = e.target.closest("[data-pii-override]");
    if (piiOk && detail) {
      const entry = draftEntry(detail.case.case_id);
      const ta = $("#dkDraft");
      if (ta && ta.dataset?.case === detail.case.case_id && ta.dataset?.mode === entry.mode && typeof ta.value === "string") {
        entry[entry.mode] = ta.value;
      }
      entry.bsnOkFor = (entry.mode === "note" ? entry.note : entry.reply).trim();
      void submitComposer();
      return;
    }
    const rec = e.target.closest("[data-recon]");
    if (rec) {
      const replyId = rec.dataset.recon;
      const resolution = rec.dataset.res;
      if (resolution === "accepted") {
        const pmidInput = $(`[data-recon-pmid="${replyId}"]`);
        const pmid = typeof pmidInput?.value === "string" ? pmidInput.value.trim() : "";
        if (!pmid) {
          showBanner(L().reconcilePmidRequired, true);
          pmidInput?.focus?.();
          return;
        }
        void runAction(() => api(`/api/replies/${encodeURIComponent(replyId)}/reconcile`, "POST", { resolution, provider_message_id: pmid }));
        return;
      }
      void runAction(() => api(`/api/replies/${encodeURIComponent(replyId)}/reconcile`, "POST", { resolution }));
      return;
    }
    const ret = e.target.closest("[data-retry]");
    if (ret) {
      // Retry only on the open case it was shown in, and through the same personal-data check as a new reply.
      if (!detail || ret.dataset.case !== detail.case.case_id) return;
      if (!piiAllowed(ret.dataset.body)) return;
      void runAction(() => api(`/api/cases/${detail.case.case_id}/replies`, "POST", { body: ret.dataset.body, retry_of: ret.dataset.retry }));
      return;
    }
    const resBtn = e.target.closest("[data-resolve]");
    if (resBtn) {
      if (!detail) return;
      state.showResolve = false;
      void runAction(() => api(`/api/cases/${detail.case.case_id}/resolve`, "POST", { expected_version: detail.case.version, outcome_code: resBtn.dataset.resolve }));
      return;
    }
    const act = e.target.closest("[data-act]");
    if (!act) return;
    if (act.dataset.act === "back") {
      if (state.mode === "faqs") {
        state.faqCardOpen = false;
        $("#dkApp").classList.remove("open-case");
        pushRoutePath({ kind: "faqs", cardId: null, locale: null });
        return;
      }
      closeCase();
      return;
    }
    if (act.dataset.act === "conv-back") {
      state.selectedConvId = null;
      state.convDetail = null;
      $("#dkApp").classList.remove("open-case");
      pushRoutePath({ kind: "conversations", convId: null });
      renderConversationsListAndDetail();
      return;
    }
    if (!detail) return;
    const k = detail.case, conv = detail.conversation;
    if (act.dataset.act === "toggle-tag-pop") { state.tagPopOpen = !state.tagPopOpen; renderCase(); return; }
    if (act.dataset.act === "toggleResolve") {
      state.closeModal = { caseId: k.case_id, outcome: null, handback: false };
      state.showResolve = true;
      renderOverlays();
      return;
    }
    if (act.dataset.act === "claim") return void runAction(() => api(`/api/cases/${k.case_id}/claim`, "POST", { expected_version: k.version }));
    if (act.dataset.act === "wait") {
      state.waitPopover = state.waitPopover && state.waitPopover.caseId === k.case_id
        ? null
        : { caseId: k.case_id, waitingOn: "worker", preset: "+2h", customDue: "" };
      renderCase();
      return;
    }
    if (act.dataset.act === "resume") return void runAction(() => api(`/api/cases/${k.case_id}/resume`, "POST", { expected_version: k.version }));
    if (act.dataset.act === "release") {
      state.reasonModal = { kind: "release", caseId: k.case_id, reason: "", err: "" };
      renderOverlays();
      $("#dkReasonInput")?.focus?.();
      return;
    }
    if (act.dataset.act === "reopen") {
      state.reasonModal = { kind: "reopen", caseId: k.case_id, reason: "", err: "" };
      renderOverlays();
      $("#dkReasonInput")?.focus?.();
      return;
    }
    if (act.dataset.act === "handback") {
      if (act.disabled) return;
      return void runAction(() => api(`/api/conversations/${encodeURIComponent(conv.conversation_id)}/handback`, "POST", { expected_automation_version: conv.automation_version }));
    }
  };

  $("#dkCase").onsubmit = async (e) => {
    if (e.target.id === "dkFaqEditForm") {
      // Step 1 of 2: show what changes and what workers will get. Nothing is saved until the moderator confirms.
      e.preventDefault();
      const sel = state.faqData?.cards?.find((c) => faqKeyOf(c) === state.selectedFaqKey);
      if (!sel || state.faqReview) return;
      state.faqError = "";
      const key = faqKeyOf(sel);
      const vals = readFaqForm();
      state.faqEdit = { key, vals };
      // A stored text left unchanged is explained in the check step (how to retire it); new text gets the usual check.
      if (vals.text !== sel.text && !piiAllowed(vals.text)) return;
      const before = {
        text: sel.text, status: sel.status, fallback_queue: sel.fallback_queue,
        policy_owner: sel.policy_owner || "", approved_by: sel.approved_by || "", review_by: sel.review_by || "",
      };
      const changed = FAQ_FIELDS.some((f) => String(before[f] ?? "") !== String(vals[f] ?? ""));
      state.faqNoChange = changed ? null : key;
      state.faqReview = changed ? { key, vals } : null;
      renderFaqEditorPane();
      if (changed) $("#dkFaqConfirmBtn")?.focus?.();
      return;
    }
    if (e.target.id === "dkFaqImportForm") {
      e.preventDefault();
      state.faqError = "";
      const rawJson = $("#dkFaqImportJson")?.value || "";
      state.faqImportText = rawJson;
      if (!piiAllowed(rawJson)) return;
      try {
        const res = await api("/api/faqs/import", "POST", { raw_json: rawJson });
        state.showFaqImport = false;
        state.faqImportText = "";
        showBanner(fmt(L().faqImported, { n: res.count }));
        await refreshFaqs();
      } catch (err) {
        state.faqError = err.message || L().faqImportFailed;
        renderFaqEditorPane();
      }
      return;
    }
    if (e.target.id === "dkTaskForm") {
      e.preventDefault();
      const detail = currentDetail();
      if (!detail) return;
      const td = taskDraftFor(detail.case.case_id);
      const titleInput = $("#dkTaskTitle");
      const title = (typeof titleInput?.value === "string" ? titleInput.value : td.title || "").trim();
      const dueInput = $("#dkTaskDue");
      if (dueInput && typeof dueInput.value === "string") td.customDue = dueInput.value;
      const dueIso = computePresetDueIso(td.preset, td.customDue);
      if (!title || !dueIso) return;
      if (!piiAllowed(title)) return;
      state.taskDrafts.delete(detail.case.case_id);
      await runAction(() => api(`/api/cases/${detail.case.case_id}/tasks`, "POST", { title, due_at: dueIso }));
      return;
    }
    if (e.target.id !== "dkComp") return;
    e.preventDefault();
    await submitComposer();
  };

  $("#dkPhoneTabs").onclick = (e) => {
    const b = e.target.closest("[data-ptab]");
    if (!b) return;
    document.querySelectorAll("[data-ptab]").forEach((x) => x.removeAttribute("aria-current"));
    b.setAttribute("aria-current", "page");
    $("#dkApp").classList.remove("open-case");
    setMode(b.dataset.ptab === "faqs" ? "faqs" : b.dataset.ptab === "conversations" ? "conversations" : "board");
  };

  // Delegated handlers for Conversations mode + zero-PII urgent count pill
  document.addEventListener("click", (e) => {
    const target = e.target;
    if (!target || typeof target.closest !== "function") return;
    const urgBtn = target.closest("[data-urgent-alert]");
    if (urgBtn) {
      setMode("board");
      return;
    }
    const modeBtn = target.closest("[data-mode]");
    if (modeBtn && modeBtn.id !== "dkApp") {
      setMode(modeBtn.dataset.mode);
      return;
    }
    const convFilter = target.closest("[data-conv-filter]");
    if (convFilter) {
      state.convFilter = convFilter.dataset.convFilter || "all";
      renderConversationsListAndDetail();
      return;
    }
    const actBtn = target.closest("[data-act]");
    if (actBtn && actBtn.dataset?.act === "conv-handback") {
      const convId = actBtn.dataset.convId || state.selectedConvId;
      const conv = state.convDetail?.conversation;
      if (!convId || !conv || conv.conversation_id !== convId) return;
      void (async () => {
        try {
          await api(`/api/conversations/${encodeURIComponent(convId)}/handback`, "POST", {
            expected_automation_version: conv.automation_version,
          });
          showBanner(L().convHandbackDone);
          await refreshConversations(convId);
          await refreshAll();
        } catch (err) {
          showBanner(friendlyError(err), true);
          await refreshConversations(convId);
        }
      })();
      return;
    }
    if (actBtn && actBtn.dataset?.act === "escalate-conv") {
      const convId = actBtn.dataset.convId || state.selectedConvId;
      if (!convId) return;
      const qSel = $("#dkEscalateQueue");
      const queue = qSel && qSel.value ? qSel.value : "intake";
      void (async () => {
        try {
          const res = await api(`/api/conversations/${encodeURIComponent(convId)}/escalate`, "POST", { queue });
          showBanner(L().convEscalateDone);
          state.mode = "board";
          window.location.hash = "";
          await refreshAll(res.case_id);
        } catch (err) {
          showBanner(friendlyError(err), true);
        }
      })();
      return;
    }
    const convCard = target.closest("[data-conv-id]");
    if (convCard) {
      const convId = convCard.dataset.convId;
      if (convId) {
        pushRoutePath({ kind: "conversations", convId });
        void refreshConversations(convId);
      }
    }
  });

  // Command palette (Ctrl+K) + keyboard shortcuts
  let palItems = [], palI = 0;
  function buildPal(q) {
    const all = [
      { label: L().modeBoard, run: () => setMode("board") },
      { label: L().modeFaqs, run: () => setMode("faqs") },
      { label: L().palLang, run: () => { state.lang = state.lang === "en" ? "nl" : "en"; render(); } },
      { label: L().palTheme, run: () => { state.theme = state.theme === "dark" ? "light" : "dark"; applyTheme(); } },
    ];
    const f = q.trim().toLowerCase();
    palItems = f ? all.filter((x) => x.label.toLowerCase().includes(f)) : all;
    palI = 0;
    $("#dkPalList").innerHTML = palItems.map((x, i) => `<li role="option" data-pi="${i}" aria-selected="${i === palI}">${esc(x.label)}</li>`).join("");
  }
  function openPal() { $("#dkPal").hidden = false; $("#dkPalIn").value = ""; buildPal(""); $("#dkPalIn").focus(); }
  function closePal() { $("#dkPal").hidden = true; }
  $("#dkCmdBtn").onclick = openPal;
  $("#dkPal").onclick = (e) => {
    if (e.target.id === "dkPal") closePal();
    const li = e.target.closest("[data-pi]");
    if (li) { palItems[Number(li.dataset.pi)]?.run(); closePal(); }
  };
  $("#dkPalIn").oninput = (e) => buildPal(e.target.value);
  $("#dkPalIn").onkeydown = (e) => {
    if (e.key === "Escape") closePal();
    else if (e.key === "ArrowDown") { e.preventDefault(); palI = (palI + 1) % Math.max(1, palItems.length); buildPal($("#dkPalIn").value); }
    else if (e.key === "ArrowUp") { e.preventDefault(); palI = (palI - 1 + palItems.length) % Math.max(1, palItems.length); buildPal($("#dkPalIn").value); }
    else if (e.key === "Enter") { e.preventDefault(); palItems[palI]?.run(); closePal(); }
  };
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" && state.staff) { e.preventDefault(); openPal(); }
    if (e.key === "Escape") {
      if (state.reasonModal) { state.reasonModal = null; renderOverlays(); return; }
      if (state.closeModal) { state.closeModal = null; renderOverlays(); return; }
      if (state.llmOpen) { state.llmOpen = false; render(); return; }
      if (state.controlsOpen) { state.controlsOpen = false; state.killSwitchConfirm = false; render(); return; }
      if (state.waitPopover) { state.waitPopover = null; renderCase(); return; }
      if (state.menuOpen) { state.menuOpen = false; render(); }
    }
  });

  // Boot: restore existing session if cookie is valid
  applyTheme();
  api("/api/auth/me").then((r) => {
    state.staff = r.staff;
    if (isAdminRole(state.staff)) {
      render();
      return;
    }
    startPresenceHeartbeat();
    return refreshAll();
  }).catch(() => render());
})();
