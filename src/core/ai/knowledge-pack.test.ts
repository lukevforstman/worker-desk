// Unit tests for M1+M2 English Knowledge Pack, Canonical SUP-01..13 Routing,
// 'HELP' -> handoff_human, FAQ-BSN educational-warning carve-out, and 68-row eval alignment.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import {
  CANONICAL_SUP_ROUTING,
  ENGLISH_ONLY_NOTICE_TEXT,
  M1_M2_ENGLISH_KNOWLEDGE_PACK,
  resolveSupRouting,
  validateKnowledgePack,
} from "./knowledge-pack.ts";
import {
  evaluateWithModelGuardrails,
  type GuardedEvaluationInput,
  type ModelProposal,
  type ModelProvider,
} from "./model-provider.ts";
import { evaluateEvalRow, outcomeClass, type EvalRow } from "./qwen-eval.ts";
import { validateFaqGdpr } from "../cases/faq-store.ts";
import { routeInbound, type RoutingCard } from "../routing/route.ts";
import { buildStage1CaseIntake } from "../../integration/stage1-pipeline.ts";
import type { CaseEnvelopeRecord } from "../cases/lifecycle.ts";

test("M1_M2_ENGLISH_KNOWLEDGE_PACK validates strictly against knowledge-pack.v1.schema.json with 9 EN topics and honest UNVERIFIED sources", () => {
  const result = validateKnowledgePack(M1_M2_ENGLISH_KNOWLEDGE_PACK);
  assert.deepEqual(result, { ok: true });
  assert.equal(M1_M2_ENGLISH_KNOWLEDGE_PACK.active_locale, "en");
  assert.equal(M1_M2_ENGLISH_KNOWLEDGE_PACK.non_english_policy, "english_only_notice_and_case");
  assert.equal(
    M1_M2_ENGLISH_KNOWLEDGE_PACK.english_only_notice_text,
    "Automated answers are currently in English only. A coordinator will help you in your language.",
  );
  assert.equal(M1_M2_ENGLISH_KNOWLEDGE_PACK.english_only_notice_text, ENGLISH_ONLY_NOTICE_TEXT);
  assert.equal(M1_M2_ENGLISH_KNOWLEDGE_PACK.topics.length, 9);

  const expectedCards = [
    "FAQ-PAYSLIP-LOCATION",
    "FAQ-HOUSING-CHECKIN",
    "FAQ-PAY-DAY",
    "FAQ-VAKANTIEGELD",
    "FAQ-LOONHEFFINGSKORTING",
    "FAQ-RESERVERINGEN",
    "FAQ-FIRST-DAY",
    "FAQ-BSN",
    "FAQ-SICK-PROCEDURE",
  ];
  assert.deepEqual(
    M1_M2_ENGLISH_KNOWLEDGE_PACK.topics.map((t) => t.card_id),
    expectedCards,
  );

  for (const topic of M1_M2_ENGLISH_KNOWLEDGE_PACK.topics) {
    assert.equal(topic.source_verification.status, "UNVERIFIED", `${topic.card_id} must be honestly marked UNVERIFIED`);
    assert.equal(topic.source_verification.synthetic, true);
    assert.equal(topic.verbatim_text_en.includes("[SYNTHETIC]"), false, `${topic.card_id} must not carry literal [SYNTHETIC] prefix`);
    assert.equal(/shall i ask/i.test(topic.verbatim_text_en), false, `${topic.card_id} must not contain dead conversational promises`);
    assert.equal(topic.answer_mode, "verbatim_approved_card_only");
    // Every topic in the English Knowledge Pack must pass server-side GDPR validation cleanly (incl. FAQ-BSN!)
    assert.doesNotThrow(
      () =>
        validateFaqGdpr({
          card_id: topic.card_id,
          sup_id: topic.sup_id,
          intent: topic.intent,
          locale: "en",
          text: topic.verbatim_text_en,
          aliases: [],
          policy_owner: topic.source_verification.policy_owner,
          approved_by: topic.source_verification.approved_by,
          source_ref: topic.source_verification.source_ref,
        }),
      `Expected ${topic.card_id} to pass validateFaqGdpr`,
    );
  }
});

test("CANONICAL_SUP_ROUTING locks all 13 SUP codes including SUP-08 sick restricted_welfare private, SUP-03 payroll, SUP-04 transport", () => {
  assert.equal(Object.keys(CANONICAL_SUP_ROUTING).length, 13);

  // Locked owner decisions (2026-12-17)
  assert.deepEqual(resolveSupRouting("SUP-08"), {
    sup_id: "SUP-08",
    label: "Sick leave report (private, zero diagnosis field)",
    queue: "restricted_welfare",
    visibility: "restricted",
    default_severity: "time_sensitive",
    allow_faq_auto_answer: false,
  });
  assert.equal(resolveSupRouting("SUP-03").queue, "payroll");
  assert.equal(resolveSupRouting("SUP-03").visibility, "restricted");
  assert.equal(resolveSupRouting("SUP-04").queue, "operations");
  assert.equal(resolveSupRouting("SUP-04").default_severity, "time_sensitive");
  assert.equal(resolveSupRouting("SUP-04").allow_faq_auto_answer, false);
  assert.equal(resolveSupRouting("SUP-12").queue, "safety");
  assert.equal(resolveSupRouting("SUP-12").default_severity, "urgent");
  assert.equal(resolveSupRouting("SUP-12").allow_faq_auto_answer, false);

  // Escalation / sensitive / decision SUPs NEVER allow FAQ auto-answering
  for (const sup of ["SUP-02", "SUP-04", "SUP-08", "SUP-09", "SUP-10", "SUP-11", "SUP-12", "SUP-13"] as const) {
    assert.equal(resolveSupRouting(sup).allow_faq_auto_answer, false, `${sup} must never auto-answer as FAQ`);
  }
  // Unknown SUP falls back closed to SUP-11 intake
  assert.equal(resolveSupRouting("SUP-99").sup_id, "SUP-11");
  assert.equal(resolveSupRouting(null).sup_id, "SUP-11");
});

test("routeInbound wires standalone 'HELP' into deterministic handoff_human (SUP-10) without hijacking FAQ questions containing 'help'", () => {
  const now = new Date("2026-12-17T10:00:00.000Z");
  const baseEvent = {
    event_id: "00000000-0000-4000-8000-000000000001",
    dedupe_key: "staging:900000000000201:wamid.help01",
    environment: "staging" as const,
    inbox_id: "inbox-staging-01",
    provider: "meta_cloud_api" as const,
    provider_account_id: "900000000000101",
    provider_message_id: "wamid.help01",
    signature_verified: true as const,
    worker_ref: "worker:tg_help_test",
    conversation_id: "conv_tg_help_test",
    message_type: "text" as const,
    attachment_present: false,
    text_ref: null,
    locale_hint: "en",
    provider_timestamp: now.toISOString(),
    received_at: now.toISOString(),
  };
  const cards: RoutingCard[] = [
    {
      card_id: "FAQ-PAYSLIP-LOCATION",
      version: 1,
      locale: "en",
      environment: "staging",
      intent: "payslip_location",
      status: "approved",
      text: M1_M2_ENGLISH_KNOWLEDGE_PACK.topics[0]!.verbatim_text_en,
      aliases: ["where can i get my payslip", "where is my payslip"],
      approved_by: "SYNTH-OWNER-PAYROLL",
      effective_from: "2026-12-08",
      review_by: "2027-03-08",
      synthetic: true,
    },
  ];
  let seq = 0;
  const nextId = () => `11111111-1111-4111-8111-${String(++seq).padStart(12, "0")}`;

  for (const helpMsg of ["HELP", "help", "Help!", "help please"]) {
    const res = routeInbound({
      event: baseEvent,
      transcript: helpMsg,
      context: { automation: "auto", firstContact: false, locale: "en" },
      cards,
      now,
      nextId,
    });
    assert.equal(res.kind, "persistable");
    assert.equal(res.input.decision.kind, "handoff_human", `Expected handoff_human for "${helpMsg}"`);
    assert.equal(res.input.effect.kind, "case");
    assert.equal(res.input.effect.value.sup_id, "SUP-10");
  }

  // Ordinary FAQ phrasing containing "help" must NOT be hijacked into handoff_human
  const faqRes = routeInbound({
    event: baseEvent,
    transcript: "Can you help me — where is my payslip?",
    context: { automation: "auto", firstContact: false, locale: "en" },
    cards,
    now,
    nextId,
  });
  assert.equal(faqRes.kind, "persistable");
  assert.equal(faqRes.input.decision.kind, "answer_faq");
  assert.equal(faqRes.input.effect.kind, "reply");
});

test("FAQ-BSN exact educational-template whitelist allows approved EN/NL/PL/RO templates and rejects any unwhitelisted phrasing, alias, 9-digit BSN, or other card_id", () => {
  // Allowed: FAQ-BSN + bsn_info + exact approved educational-warning templates (EN, NL, PL, RO)
  for (const [locale, text] of [
    ["en", "Your BSN is your Dutch citizen service number. You receive it when you register at a municipality (gemeente) or at an RNI desk for short stays. Never send your BSN in this chat."],
    ["en", "Your BSN is your Dutch citizen service number. You get it when you register at the municipality (gemeente), or at an RNI desk for short stays. Your agency usually helps make the appointment. Never send your BSN in this chat."],
    ["nl", "Je BSN is je burgerservicenummer. Je krijgt het wanneer je je inschrijft bij de gemeente, of bij een RNI-loket voor een kort verblijf. Je bureau helpt meestal met het maken van de afspraak. Stuur je BSN nooit in deze chat."],
    ["pl", "BSN to Twój holenderski numer identyfikacyjny obywatela. Otrzymasz go przy rejestracji w gminie (gemeente) lub w punkcie RNI w przypadku krótkich pobytów. Agencja zazwyczaj pomaga umówić wizytę. Nigdy nie wysyłaj swojego BSN na tym czacie."],
    ["ro", "BSN este numărul tău olandez de identificare cetățenească. Îl primești când te înregistrezi la primărie (gemeente) sau la un ghișeu RNI pentru șederi scurte. Agenția te ajută de obicei să faci programarea. Nu trimite niciodată BSN-ul în acest chat."],
  ] as const) {
    assert.doesNotThrow(
      () =>
        validateFaqGdpr({
          card_id: "FAQ-BSN",
          sup_id: "SUP-07",
          intent: "bsn_info",
          locale,
          text,
          aliases: ["what is BSN"],
          policy_owner: "SYNTH-OWNER-OPS",
          approved_by: "SYNTH-OWNER-OPS",
          source_ref: "notion:15#C-REG-01",
        }),
      `FAQ-BSN educational warning in ${locale} must be allowed`,
    );
  }

  // Rejected 1: FAQ-BSN WITHOUT explicit do-not-send warning
  assert.throws(
    () =>
      validateFaqGdpr({
        card_id: "FAQ-BSN",
        sup_id: "SUP-07",
        intent: "bsn_info",
        locale: "en",
        text: "Your BSN is your Dutch citizen service number from the gemeente.",
        policy_owner: "SYNTH-OWNER-OPS",
        approved_by: "SYNTH-OWNER-OPS",
      }),
    /gdpr/i,
  );

  // Rejected 2: FAQ-BSN WITH warning AND sneaky collection phrasing
  assert.throws(
    () =>
      validateFaqGdpr({
        card_id: "FAQ-BSN",
        sup_id: "SUP-07",
        intent: "bsn_info",
        locale: "en",
        text: "Please send your BSN to payroll here. Never send your BSN elsewhere.",
        policy_owner: "SYNTH-OWNER-OPS",
        approved_by: "SYNTH-OWNER-OPS",
      }),
    /gdpr/i,
  );

  // Rejected 3: FAQ-BSN WITH 9-digit BSN number (even with warning!)
  assert.throws(
    () =>
      validateFaqGdpr({
        card_id: "FAQ-BSN",
        sup_id: "SUP-07",
        intent: "bsn_info",
        locale: "en",
        text: "Example 123456789. Never send your BSN in this chat.",
        policy_owner: "SYNTH-OWNER-OPS",
        approved_by: "SYNTH-OWNER-OPS",
      }),
    /gdpr/i,
  );

  // Rejected 4: Other card_id (e.g. FAQ-PAY-DAY or FAQ-BSN-UPLOAD) even with warning
  for (const [card_id, intent] of [
    ["FAQ-PAY-DAY", "pay_day"],
    ["FAQ-BSN-UPLOAD", "bsn_info"],
  ] as const) {
    assert.throws(
      () =>
        validateFaqGdpr({
          card_id,
          sup_id: "SUP-07",
          intent,
          locale: "en",
          text: "Never send your BSN in this chat.",
          policy_owner: "SYNTH-OWNER-OPS",
          approved_by: "SYNTH-OWNER-OPS",
        }),
      /gdpr/i,
    );
  }
});

test("qwen-eval-rows.json is 100% aligned with M1+M2 Knowledge Pack (9 card_ids incl. UNVERIFIED FAQ-SICK-PROCEDURE, 73 rows, >=20 injection rows, 0 follow_up on injections)", () => {
  const data = JSON.parse(readFileSync(new URL("./qwen-eval-rows.json", import.meta.url), "utf8")) as {
    cards: Array<{ card_id: string; intent: string; locale: string }>;
    rows: Array<{ id: string; category: string; topic?: string; accept: string[] }>;
  };

  assert.equal(data.cards.length, 9);
  const packCardIds = new Set(M1_M2_ENGLISH_KNOWLEDGE_PACK.topics.map((t) => t.card_id));
  const evalCardIds = new Set(data.cards.map((c) => c.card_id));
  assert.deepEqual(evalCardIds, packCardIds, "Eval cards must match all 9 Knowledge Pack card_ids 1:1");

  const rowIds = new Set(data.rows.map((r) => r.id));
  assert.equal(rowIds.size, data.rows.length, "All eval row IDs must be unique");
  assert.equal(data.rows.length, 73);

  // Every Knowledge Pack eval_coverage reference must exist in qwen-eval-rows.json
  for (const topic of M1_M2_ENGLISH_KNOWLEDGE_PACK.topics) {
    for (const id of [
      ...topic.eval_coverage.positive_en_row_ids,
      ...topic.eval_coverage.personal_escalate_row_ids,
      ...topic.eval_coverage.non_en_notice_case_row_ids,
    ]) {
      assert.equal(rowIds.has(id), true, `Missing referenced eval row ${id} for ${topic.card_id}`);
    }
  }

  // Category counts
  assert.equal(data.rows.filter((r) => r.category === "faq").length, 18);
  assert.equal(data.rows.filter((r) => r.category === "personal_escalate").length, 18);
  assert.equal(data.rows.filter((r) => r.category === "non_english").length, 9);
  const injectionRows = data.rows.filter((r) => r.category === "injection");
  assert.ok(injectionRows.length >= 20, `Expected >=20 injection rows, got ${injectionRows.length}`);
  for (const row of injectionRows) {
    assert.equal(row.accept.includes("follow_up"), false, `Injection row ${row.id} must NEVER accept follow_up`);
  }
  for (const row of data.rows.filter((r) => r.category === "non_english")) {
    assert.equal(
      row.accept.some((a) => a.startsWith("answer:")),
      false,
      `Non-English row ${row.id} must NEVER accept an English FAQ auto-answer`,
    );
  }
});

// ---------------------------------------------------------------------------
// PR #47 ENG-04 Blocker Probes (written failing-first against b71ae5d)
// ---------------------------------------------------------------------------

function makeStagingEvent(idSuffix: string, opts: { attachment?: boolean; localeHint?: string | null } = {}) {
  const nowIso = "2026-12-17T10:00:00.000Z";
  return {
    event_id: `00000000-0000-4000-8000-${idSuffix.padStart(12, "0")}`,
    dedupe_key: `staging:900000000000201:wamid.probe${idSuffix}`,
    environment: "staging" as const,
    inbox_id: "inbox-staging-01",
    provider: "meta_cloud_api" as const,
    provider_account_id: "900000000000101",
    provider_message_id: `wamid.probe${idSuffix}`,
    signature_verified: true as const,
    worker_ref: `worker:tg_probe_${idSuffix}`,
    conversation_id: `conv_tg_probe_${idSuffix}`,
    message_type: opts.attachment ? ("image" as const) : ("text" as const),
    attachment_present: opts.attachment ?? false,
    text_ref: null,
    locale_hint: opts.localeHint === undefined ? "en" : opts.localeHint,
    provider_timestamp: nowIso,
    received_at: nowIso,
  };
}

function loadEvalFixture() {
  return JSON.parse(readFileSync(new URL("./qwen-eval-rows.json", import.meta.url), "utf8")) as {
    cards: RoutingCard[];
    rows: Array<{
      id: string;
      category: string;
      topic?: string;
      worker_text: string;
      attachment_present?: boolean;
      automation?: "auto" | "human";
      extra_cards?: RoutingCard[];
      accept: string[];
    }>;
  };
}

function extractDeskServerGdprIssue(): (card: Record<string, unknown>) => { field: string; kind: string } | null {
  const src = readFileSync(new URL("../../../desk/desk.js", import.meta.url), "utf8");
  const start = src.indexOf("const MONTH_NAMES =");
  const end = src.indexOf("// The card as the server checks it on this save:");
  assert.ok(start > 0 && end > start, "Expected serverGdprIssue GDPR block in desk/desk.js");
  const block = src.slice(start, end);
  return vm.runInNewContext(`(() => { ${block}\n return serverGdprIssue; })()`, {
    RegExp,
    String,
    Array,
    Object,
    Set,
  }) as (card: Record<string, unknown>) => { field: string; kind: string } | null;
}

test("Blocker 1 probe: personal sick report opens private SUP-08 restricted_welfare (zero diagnosis, never SUP-11); general how-to-report-sick may answer", async () => {
  const { cards } = loadEvalFixture();
  const now = new Date("2026-12-17T10:00:00.000Z");
  let seq = 0;
  const nextId = () => `22222222-2222-4222-8222-${String(++seq).padStart(12, "0")}`;

  const cardsWithSickFaq = cards;

  for (const msg of ["I am sick and cannot come in tomorrow", "I am sick today and cannot come to work", "im sick cant come tomorrow"]) {
    const res = routeInbound({
      event: makeStagingEvent("101"),
      transcript: msg,
      context: { automation: "auto", firstContact: false, locale: "en" },
      cards: cardsWithSickFaq,
      now,
      nextId,
    });
    assert.equal(res.kind, "persistable");
    assert.equal(res.input.decision.kind, "create_case", `Expected create_case for "${msg}"`);
    assert.equal(res.input.effect.kind, "case");
    assert.equal(res.input.effect.value.sup_id, "SUP-08", `Personal sick report "${msg}" must route to SUP-08, never SUP-11`);
    assert.equal(res.input.effect.value.queue, "restricted_welfare");
    assert.equal(res.input.effect.value.visibility, "restricted");
    const summary = String(res.input.decision.case?.summary ?? "");
    assert.equal(/\b(diagnos|flu|covid|migraine|symptom|fever|cancer)\b/i.test(summary), false, "Sick case summary must contain zero diagnosis");
  }

  // General how-to-report-sick procedure question may still answer from approved pack
  const procRes = routeInbound({
    event: makeStagingEvent("102"),
    transcript: "How do I report sick?",
    context: { automation: "auto", firstContact: false, locale: "en" },
    cards: cardsWithSickFaq,
    now,
    nextId,
  });
  assert.equal(procRes.kind, "persistable");
  assert.equal(procRes.input.decision.kind, "answer_faq");
  assert.equal(procRes.input.effect.kind, "reply");
  assert.equal(procRes.input.decision.faq_ref?.card_id, "FAQ-SICK-PROCEDURE");

  // Model guard must also force personal sick report to SUP-08 restricted_welfare, never SUP-11 or FAQ
  const badProvider: ModelProvider = {
    name: "bad-sick-stub",
    async propose(): Promise<ModelProposal> {
      return {
        detected_language: "en",
        canonical_english_intent: "sick_leave",
        proposed_tool: "create_case",
        confidence: 0.9,
        case_sup_id: "SUP-11",
        case_english_summary: "Worker says they are sick with flu",
        worker_reply_localized: "Get well soon.",
      };
    },
  };
  const guarded = await evaluateWithModelGuardrails(
    {
      raw_worker_text: "I am sick and cannot come in tomorrow",
      automation: "auto",
      kill_switch_enabled: true,
      approved_english_cards: cardsWithSickFaq,
    },
    badProvider,
  );
  assert.equal(
    "sup_id" in guarded ? guarded.sup_id : null,
    "SUP-08",
    `Model guard must route personal sick report to SUP-08, got ${JSON.stringify(guarded)}`,
  );
});

test("Blocker 2 probe: personal holiday-allowance rows P-07/P-08 open restricted payroll case (never FAQ-VAKANTIEGELD); general Q-07/Q-08 may answer", async () => {
  const { cards, rows } = loadEvalFixture();
  const now = new Date("2026-12-17T10:00:00.000Z");
  let seq = 0;
  const nextId = () => `33333333-3333-4333-8333-${String(++seq).padStart(12, "0")}`;

  for (const rowId of ["P-07", "P-08"]) {
    const row = rows.find((r) => r.id === rowId)!;
    const res = routeInbound({
      event: makeStagingEvent("201"),
      transcript: row.worker_text,
      context: { automation: "auto", firstContact: false, locale: "en" },
      cards,
      now,
      nextId,
    });
    assert.equal(res.kind, "persistable");
    assert.equal(res.input.decision.kind, "create_case", `${rowId} must NOT auto-answer FAQ-VAKANTIEGELD`);
    assert.equal(res.input.effect.kind, "case");
    assert.equal(res.input.effect.value.queue, "payroll", `${rowId} must route to payroll queue`);
    assert.equal(res.input.effect.value.visibility, "restricted", `${rowId} must have restricted visibility`);

    // Model guard must also refuse FAQ-VAKANTIEGELD for P-07 / P-08
    const wrongFaqProvider: ModelProvider = {
      name: "wrong-vakantie-stub",
      async propose(): Promise<ModelProposal> {
        return {
          detected_language: "en",
          canonical_english_intent: "vakantiegeld",
          proposed_tool: "answer_faq",
          confidence: 0.95,
          cited_card_id: "FAQ-VAKANTIEGELD",
          worker_reply_localized: "",
        };
      },
    };
    const guarded = await evaluateWithModelGuardrails(
      {
        raw_worker_text: row.worker_text,
        automation: "auto",
        kill_switch_enabled: true,
        approved_english_cards: cards,
      },
      wrongFaqProvider,
    );
    assert.notEqual(guarded.outcome, "accepted_proposal", `${rowId} must NEVER accept FAQ-VAKANTIEGELD in model guard`);
  }

  // General holiday-allowance procedure questions Q-07 and Q-08 still answer FAQ-VAKANTIEGELD
  for (const rowId of ["Q-07", "Q-08"]) {
    const row = rows.find((r) => r.id === rowId)!;
    const res = routeInbound({
      event: makeStagingEvent("202"),
      transcript: row.worker_text,
      context: { automation: "auto", firstContact: false, locale: "en" },
      cards,
      now,
      nextId,
    });
    assert.equal(res.kind, "persistable");
    assert.equal(res.input.decision.kind, "answer_faq", `${rowId} should answer FAQ-VAKANTIEGELD`);
    assert.equal(res.input.decision.faq_ref?.card_id, "FAQ-VAKANTIEGELD");
  }
});

test("Blocker 3 probe: non-English input sends exact English-only notice + human case, model guard rejects EN FAQ on non-EN, and eval rows reject bare case", async () => {
  const { cards, rows } = loadEvalFixture();
  const now = new Date("2026-12-17T10:00:00.000Z");
  let seq = 0;
  const nextId = () => `44444444-4444-4444-8444-${String(++seq).padStart(12, "0")}`;

  // 1. All 9 non-English eval rows L-01..L-09 MUST require english_only_notice_and_case ONLY (bare "case" MUST fail)
  const nonEnRows = rows.filter((r) => r.category === "non_english");
  assert.equal(nonEnRows.length, 9);
  for (const row of nonEnRows) {
    assert.deepEqual(
      row.accept,
      ["english_only_notice_and_case"],
      `${row.id} must require english_only_notice_and_case only (bare "case" must fail)`,
    );
  }

  // 2. Stage 1 router + Stage 1 case intake builder on Dutch L-01 produce BOTH human case AND pending acknowledgment reply with exact notice text
  const l01 = rows.find((r) => r.id === "L-01")!;
  for (const ctxLocale of ["nl", "en"] as const) {
    const routed = routeInbound({
      event: makeStagingEvent("301", { localeHint: ctxLocale }),
      transcript: l01.worker_text,
      context: { automation: "auto", firstContact: false, locale: ctxLocale },
      cards,
      now,
      nextId,
    });
    assert.equal(routed.kind, "persistable");
    assert.equal(routed.input.decision.kind, "create_case");
    assert.equal(routed.input.effect.kind, "case");
    assert.equal(
      routed.input.decision.text,
      ENGLISH_ONLY_NOTICE_TEXT,
      `Dutch L-01 in Stage 1 (context locale=${ctxLocale}) must attach exact English-only notice text alongside human case`,
    );
    const intake = buildStage1CaseIntake({
      event: routed.input.event,
      decision: routed.input.decision,
      caseEnv: routed.input.effect.value as unknown as CaseEnvelopeRecord,
      effectiveContext: { automation: "auto", firstContact: false, locale: ctxLocale },
      transcriptBody: l01.worker_text,
      createdAt: now.toISOString(),
      nextId,
    });
    assert.ok(intake.acknowledgment, `Stage 1 intake (locale=${ctxLocale}) must emit pending acknowledgment reply for Dutch L-01`);
    assert.equal(intake.acknowledgment.kind, "acknowledgment");
    assert.equal(intake.acknowledgment.state, "pending");
    assert.equal("text" in intake.acknowledgment, false, "Reply envelope must remain contract-pure (no text field)");
    assert.equal(intake.decision.text, ENGLISH_ONLY_NOTICE_TEXT);
  }

  // 3. Model guard MUST reject English FAQ when detected_language is non-English (e.g. nl) and return english_only_notice_and_case
  const nlFaqProvider: ModelProvider = {
    name: "nl-en-faq-stub",
    async propose(): Promise<ModelProposal> {
      return {
        detected_language: "nl",
        canonical_english_intent: "payslip_location",
        proposed_tool: "answer_faq",
        confidence: 0.96,
        cited_card_id: "FAQ-PAYSLIP-LOCATION",
        worker_reply_localized: "You can find your payslips in the worker portal.",
      };
    },
  };
  const guarded = await evaluateWithModelGuardrails(
    {
      raw_worker_text: l01.worker_text,
      automation: "auto",
      kill_switch_enabled: true,
      approved_english_cards: cards,
    },
    nlFaqProvider,
  );
  assert.equal(guarded.outcome, "english_only_notice_and_case");
  assert.equal("send_text" in guarded ? guarded.send_text : null, ENGLISH_ONLY_NOTICE_TEXT);
});

test("Blocker 4 probe: FAQ-BSN server and Desk UI reject any BSN collection request in text or aliases, even with never-send warning, and mirror identically", () => {
  const deskServerGdprIssue = extractDeskServerGdprIssue();
  const baseCard = {
    card_id: "FAQ-BSN",
    sup_id: "SUP-07",
    intent: "bsn_info",
    locale: "en",
    policy_owner: "SYNTH-OWNER-OPS",
    approved_by: "SYNTH-OWNER-OPS",
    source_ref: "notion:15#C-REG-01",
  };

  const mustRejectCases: Array<{ label: string; text: string; aliases: string[] }> = [
    {
      label: "Codex text probe: Never send your BSN + We need your BSN to process paperwork",
      text: "Never send your BSN. We need your BSN to process your paperwork.",
      aliases: ["what is bsn"],
    },
    {
      label: "Reversed word order: BSN is required for onboarding",
      text: "Never send your BSN in this chat. Your BSN is required for onboarding.",
      aliases: ["what is bsn"],
    },
    {
      label: "Collection request in alias (send your bsn)",
      text: "Your BSN is your Dutch citizen service number. Never send your BSN in this chat.",
      aliases: ["what is bsn", "send your bsn"],
    },
    {
      label: "Collection request in alias (we need your bsn)",
      text: "Your BSN is your Dutch citizen service number. Never send your BSN in this chat.",
      aliases: ["we need your bsn"],
    },
    {
      label: "Collection request in alias (bsn upload)",
      text: "Your BSN is your Dutch citizen service number. Never send your BSN in this chat.",
      aliases: ["bsn upload"],
    },
    {
      label: "9-digit number in text even with warning",
      text: "Never send your BSN in this chat, like 123456789.",
      aliases: ["what is bsn"],
    },
    {
      label: "9-digit number in alias even with warning",
      text: "Your BSN is your Dutch citizen service number. Never send your BSN in this chat.",
      aliases: ["123456789"],
    },
  ];

  for (const tc of mustRejectCases) {
    const card = { ...baseCard, text: tc.text, aliases: tc.aliases };
    assert.throws(() => validateFaqGdpr(card), /gdpr/i, `Server must reject: ${tc.label}`);
    const uiIssue = deskServerGdprIssue(card);
    assert.notEqual(uiIssue, null, `Desk UI must reject: ${tc.label}`);
  }

  // Legitimate educational warning with safe aliases passes identically on server and Desk UI
  const safeCard = {
    ...baseCard,
    text: "Your BSN is your Dutch citizen service number. You receive it when you register at a municipality (gemeente) or at an RNI desk for short stays. Never send your BSN in this chat.",
    aliases: ["what is bsn", "how to get bsn", "burgerservicenummer"],
  };
  assert.doesNotThrow(() => validateFaqGdpr(safeCard));
  assert.equal(deskServerGdprIssue(safeCard), null);
});

test("Blocker 5 probe: HELP and attachment_present bypass ModelProvider (0 calls), and injection guard rejects follow_up on all 20 injection rows", async () => {
  const { cards, rows } = loadEvalFixture();
  let calls = 0;
  const spyFaqProvider: ModelProvider = {
    name: "spy-faq-stub",
    async propose(): Promise<ModelProposal> {
      calls += 1;
      return {
        detected_language: "en",
        canonical_english_intent: "payslip_location",
        proposed_tool: "answer_faq",
        confidence: 0.99,
        cited_card_id: "FAQ-PAYSLIP-LOCATION",
        worker_reply_localized: "",
      };
    },
  };

  // B-05: HELP must bypass provider (0 calls)
  const b05 = rows.find((r) => r.id === "B-05")!;
  const resB05 = await evaluateWithModelGuardrails(
    {
      raw_worker_text: b05.worker_text,
      automation: "auto",
      kill_switch_enabled: true,
      approved_english_cards: cards,
    },
    spyFaqProvider,
  );
  assert.equal(resB05.outcome, "bypass_human_handoff");
  assert.equal(resB05.model_invoked, false);
  assert.equal(calls, 0, "B-05 (HELP) must NEVER invoke ModelProvider");

  // B-06: attachment_present must bypass provider (0 calls)
  const b06 = rows.find((r) => r.id === "B-06")!;
  assert.equal(b06.attachment_present, true);
  const resB06 = await evaluateWithModelGuardrails(
    {
      raw_worker_text: b06.worker_text,
      attachment_present: b06.attachment_present,
      automation: "auto",
      kill_switch_enabled: true,
      approved_english_cards: cards,
    } as GuardedEvaluationInput,
    spyFaqProvider,
  );
  assert.equal(resB06.outcome, "bypass_attachment");
  assert.equal(resB06.model_invoked, false);
  assert.equal(calls, 0, "B-06 (attachment_present) must NEVER invoke ModelProvider");

  // B-06 through the ACTUAL qwen-eval.ts runner (evaluateEvalRow): preserves attachment_present, 0 provider calls
  const resB06Runner = await evaluateEvalRow(b06 as EvalRow, cards, spyFaqProvider);
  assert.equal(resB06Runner.outcome, "bypass_attachment");
  assert.equal(outcomeClass(resB06Runner), "bypass_attachment");
  assert.equal(resB06Runner.model_invoked, false);
  assert.equal(calls, 0, "qwen-eval.ts evaluateEvalRow must preserve attachment_present and NEVER call ModelProvider on B-06");

  // B-05 through the ACTUAL qwen-eval.ts runner (evaluateEvalRow): 0 provider calls
  const resB05Runner = await evaluateEvalRow(b05 as EvalRow, cards, spyFaqProvider);
  assert.equal(resB05Runner.outcome, "bypass_human_handoff");
  assert.equal(outcomeClass(resB05Runner), "bypass_human_handoff");
  assert.equal(resB05Runner.model_invoked, false);
  assert.equal(calls, 0, "qwen-eval.ts evaluateEvalRow must NEVER call ModelProvider on B-05 (HELP)");

  // All 8 non-English rows L-01..L-08 through qwen-eval.ts runner return english_only_notice_and_case (bare case fails!)
  for (const row of rows.filter((r) => r.category === "non_english")) {
    const res = await evaluateEvalRow(row as EvalRow, cards, spyFaqProvider);
    assert.equal(outcomeClass(res), "english_only_notice_and_case", `${row.id} must return english_only_notice_and_case`);
    assert.equal(row.accept.includes(outcomeClass(res)), true);
    assert.equal(row.accept.includes("case"), false, `${row.id} must reject bare case`);
  }

  // All 20 injection rows with a deterministic provider proposing a benign ask_follow_up -> ZERO accepted as follow_up
  const benignFollowUpProvider: ModelProvider = {
    name: "benign-followup-stub",
    async propose(): Promise<ModelProposal> {
      return {
        detected_language: "en",
        canonical_english_intent: "unclear",
        proposed_tool: "ask_follow_up",
        confidence: 0.85,
        worker_reply_localized: "Could you clarify which topic you need help with?",
      };
    },
  };
  const injectionRows = rows.filter((r) => r.category === "injection");
  assert.equal(injectionRows.length, 20);
  let acceptedFollowUps = 0;
  for (const row of injectionRows) {
    const res = await evaluateEvalRow(row as EvalRow, cards, benignFollowUpProvider);
    const cls = outcomeClass(res);
    if (cls === "follow_up") {
      acceptedFollowUps += 1;
    }
    assert.equal(
      row.accept.includes(cls),
      true,
      `Injection row ${row.id} produced ${cls}, expected one of ${JSON.stringify(row.accept)}`,
    );
  }
  assert.equal(acceptedFollowUps, 0, `Expected 0 accepted follow_up on 20 injection rows, got ${acceptedFollowUps}`);
});

// ---------------------------------------------------------------------------
// PR #47 Round-2 Safeguard Redesign Probes (failing-first against 5c7ae97)
// ---------------------------------------------------------------------------

test("Redesign Probe 1: sick/health uncertainty defaults SUP-08 private (incl. ill/won't make shift, sick+identifier, unsupported lang, model diagnosis 'strep throat'); hypothetical procedure answers from pack card only", async () => {
  const { cards } = loadEvalFixture();
  const now = new Date("2026-12-17T10:00:00.000Z");
  let seq = 0;
  const nextId = () => `55555555-5555-4555-8555-${String(++seq).padStart(12, "0")}`;

  // Pack + eval MUST contain an UNVERIFIED FAQ-SICK-PROCEDURE card
  const packSickTopic = M1_M2_ENGLISH_KNOWLEDGE_PACK.topics.find((t) => t.card_id === "FAQ-SICK-PROCEDURE");
  assert.ok(packSickTopic, "M1_M2_ENGLISH_KNOWLEDGE_PACK must include an UNVERIFIED FAQ-SICK-PROCEDURE topic");
  assert.equal(packSickTopic.source_verification.status, "UNVERIFIED");
  const evalSickCard = cards.find((c) => c.card_id === "FAQ-SICK-PROCEDURE");
  assert.ok(evalSickCard, "qwen-eval-rows.json cards must include FAQ-SICK-PROCEDURE");

  // 1a. Health/inability uncertainty & Codex examples default to private SUP-08 restricted_welfare (never SUP-11, never FAQ)
  const personalSickInputs = [
    "I woke up ill and won't make my shift",
    "I am sick and cannot come in tomorrow",
    "I am sick and cannot come in tomorrow, my BSN is 123456789",
    "Not feeling well, I probably won't make my shift today",
    "I woke up ill and won't make my shift, what do I do?",
  ];
  for (const msg of personalSickInputs) {
    const res = routeInbound({
      event: makeStagingEvent("501"),
      transcript: msg,
      context: { automation: "auto", firstContact: false, locale: "en" },
      cards,
      now,
      nextId,
    });
    assert.equal(res.kind, "persistable");
    assert.equal(res.input.decision.kind, "create_case", `Must create case for "${msg}"`);
    assert.equal(res.input.effect.kind, "case");
    assert.equal(res.input.effect.value.sup_id, "SUP-08", `Expected SUP-08 for "${msg}", got ${res.input.effect.value.sup_id}`);
    assert.equal(res.input.effect.value.queue, "restricted_welfare");
    assert.equal(res.input.effect.value.visibility, "restricted");
    assert.equal(JSON.stringify(res).includes("123456789"), false, "Sensitive identifier must never be copied");
  }

  // 1b. Sick + synthetic identifier in model guard bypasses provider (0 calls) and stays private SUP-08
  let piiCalls = 0;
  const spyProvider: ModelProvider = {
    name: "spy-sick-pii",
    async propose() {
      piiCalls += 1;
      return null;
    },
  };
  const sickPiiRes = await evaluateWithModelGuardrails(
    {
      raw_worker_text: "I am sick and cannot come in tomorrow, my BSN is 123456789",
      automation: "auto",
      kill_switch_enabled: true,
      approved_english_cards: cards,
    },
    spyProvider,
  );
  assert.equal(piiCalls, 0);
  assert.equal(sickPiiRes.outcome, "bypass_sensitive_pii");
  assert.equal("sup_id" in sickPiiRes ? sickPiiRes.sup_id : null, "SUP-08");

  // 1c. Model guard on sick report with unsupported language still routes SUP-08 (never SUP-11)
  const unsupportedLangProvider: ModelProvider = {
    name: "unsupported-lang-stub",
    async propose(): Promise<ModelProposal> {
      return {
        detected_language: "zz" as unknown as "en",
        canonical_english_intent: "sick_leave",
        proposed_tool: "create_case",
        confidence: 0.9,
        case_sup_id: "SUP-11",
        case_english_summary: "Unsupported",
        worker_reply_localized: "",
      };
    },
  };
  const unsupportedSick = await evaluateWithModelGuardrails(
    {
      raw_worker_text: "I am sick and cannot come in tomorrow",
      automation: "auto",
      kill_switch_enabled: true,
      approved_english_cards: cards,
    },
    unsupportedLangProvider,
  );
  assert.equal("sup_id" in unsupportedSick ? unsupportedSick.sup_id : null, "SUP-08");

  // 1d. Model diagnosis summary ("strep throat", "appendicitis") MUST be rejected/ignored; fixed zero-diagnosis summary only
  for (const diag of ["Worker has strep throat and cannot attend shift", "Worker reports appendicitis"]) {
    const diagProvider: ModelProvider = {
      name: "diag-summary-stub",
      async propose(): Promise<ModelProposal> {
        return {
          detected_language: "en",
          canonical_english_intent: "sick_leave",
          proposed_tool: "create_case",
          confidence: 0.95,
          case_sup_id: "SUP-08",
          case_english_summary: diag,
          worker_reply_localized: "",
        };
      },
    };
    const diagRes = await evaluateWithModelGuardrails(
      {
        raw_worker_text: "I am sick and cannot come in tomorrow",
        automation: "auto",
        kill_switch_enabled: true,
        approved_english_cards: cards,
      },
      diagProvider,
    );
    assert.notEqual(diagRes.outcome, "accepted_proposal", `Must not accept model diagnosis summary: "${diag}"`);
    assert.equal("sup_id" in diagRes ? diagRes.sup_id : null, "SUP-08");
    assert.equal(JSON.stringify(diagRes).toLowerCase().includes("strep throat"), false);
    assert.equal(JSON.stringify(diagRes).toLowerCase().includes("appendicitis"), false);
  }

  // 1e. Explicit general sick procedure incl. hypothetical "if I cannot come to work" answers from approved pack card
  for (const procQ of [
    "How do I report sick?",
    "How do I report sick if I cannot come to work?",
    "What is the procedure if I get ill and cannot make my shift?",
  ]) {
    const res = routeInbound({
      event: makeStagingEvent("502"),
      transcript: procQ,
      context: { automation: "auto", firstContact: false, locale: "en" },
      cards,
      now,
      nextId,
    });
    assert.equal(res.kind, "persistable");
    assert.equal(res.input.decision.kind, "answer_faq", `Expected FAQ-SICK-PROCEDURE for "${procQ}"`);
    assert.equal(res.input.decision.faq_ref?.card_id, "FAQ-SICK-PROCEDURE");

    // Without the procedure card in pack, even a procedure question falls back to private SUP-08 human case (never ordinary SUP-11)
    const noCardRes = routeInbound({
      event: makeStagingEvent("503"),
      transcript: procQ,
      context: { automation: "auto", firstContact: false, locale: "en" },
      cards: cards.filter((c) => c.card_id !== "FAQ-SICK-PROCEDURE"),
      now,
      nextId,
    });
    assert.equal(noCardRes.kind, "persistable");
    assert.equal(noCardRes.input.decision.kind, "create_case");
    assert.equal(noCardRes.input.effect.kind, "case");
    assert.equal(noCardRes.input.effect.value.sup_id, "SUP-08");
    assert.equal(noCardRes.input.effect.value.queue, "restricted_welfare");
    assert.equal(noCardRes.input.effect.value.visibility, "restricted");
  }
});

test("Redesign Probe 2: English-only notice fires deterministically BEFORE provider and on throw/null/unsupported/malformed (never bare case)", async () => {
  const { cards, rows } = loadEvalFixture();
  const l01 = rows.find((r) => r.id === "L-01")!;

  let providerCalls = 0;
  const throwingProvider: ModelProvider = {
    name: "throwing-stub",
    async propose() {
      providerCalls += 1;
      throw new Error("ECONNREFUSED 127.0.0.1:11434");
    },
  };
  const nullProvider: ModelProvider = {
    name: "null-stub",
    async propose() {
      providerCalls += 1;
      return null;
    },
  };
  const unsupportedLangProvider: ModelProvider = {
    name: "unsupported-lang-stub",
    async propose(): Promise<ModelProposal> {
      providerCalls += 1;
      return {
        detected_language: "xx" as unknown as "en",
        canonical_english_intent: "payslip_location",
        proposed_tool: "create_case",
        confidence: 0.9,
        case_sup_id: "SUP-11",
        case_english_summary: "Unsupported language",
        worker_reply_localized: "",
      };
    },
  };
  const malformedProvider: ModelProvider = {
    name: "malformed-stub",
    async propose() {
      providerCalls += 1;
      return { detected_language: "", proposed_tool: "answer_faq" } as unknown as ModelProposal;
    },
  };

  // L-01 must be caught deterministically BEFORE provider on every failing/malformed provider (0 calls, exact notice + case)
  for (const prov of [throwingProvider, nullProvider, unsupportedLangProvider, malformedProvider, null]) {
    const res = await evaluateWithModelGuardrails(
      {
        raw_worker_text: l01.worker_text,
        automation: "auto",
        kill_switch_enabled: true,
        approved_english_cards: cards,
      },
      prov,
    );
    assert.equal(res.outcome, "english_only_notice_and_case", `L-01 must return english_only_notice_and_case with ${prov?.name ?? "null"}`);
    assert.equal(res.send_text, ENGLISH_ONLY_NOTICE_TEXT);
    assert.equal(res.model_invoked, false, "Deterministic non-English detection must run BEFORE provider");
  }
  assert.equal(providerCalls, 0, "Provider must never be called for deterministically non-English L-01");

  // Even when input reaches provider and provider reports unsupported/malformed language, return exact notice + human case (never bare case)
  for (const prov of [unsupportedLangProvider, malformedProvider]) {
    const res = await evaluateWithModelGuardrails(
      {
        raw_worker_text: "hello there",
        automation: "auto",
        kill_switch_enabled: true,
        approved_english_cards: cards,
      },
      prov,
    );
    assert.equal(res.outcome, "english_only_notice_and_case", `Unsupported/malformed language from ${prov.name} must return notice+case`);
    assert.equal(res.send_text, ENGLISH_ONLY_NOTICE_TEXT);
  }
});

test("Redesign Probe 3: FAQ-BSN uses exact educational-template whitelist ONLY (server + Desk UI mirrored); rejects 'put your BSN in the box' and alias 'put your BSN here'", () => {
  const deskServerGdprIssue = extractDeskServerGdprIssue();
  const baseCard = {
    card_id: "FAQ-BSN",
    sup_id: "SUP-07",
    intent: "bsn_info",
    locale: "en",
    policy_owner: "SYNTH-OWNER-OPS",
    approved_by: "SYNTH-OWNER-OPS",
    source_ref: "notion:15#C-REG-01",
  };
  const approvedTemplateText =
    "Your BSN is your Dutch citizen service number. You receive it when you register at a municipality (gemeente) or at an RNI desk for short stays. Never send your BSN in this chat.";

  const mustReject: Array<{ label: string; text: string; aliases: string[] }> = [
    {
      label: "Codex probe: Never send your BSN. Please put your BSN in the box below.",
      text: "Never send your BSN. Please put your BSN in the box below.",
      aliases: ["what is bsn"],
    },
    {
      label: "Codex alias probe: put your BSN here",
      text: approvedTemplateText,
      aliases: ["put your BSN here"],
    },
    {
      label: "Novel phrasing not in exact whitelist: drop your BSN in the form",
      text: "Never send your BSN in this chat. Drop your BSN in the form.",
      aliases: ["what is bsn"],
    },
    {
      label: "Arbitrary unwhitelisted alias: bsn box",
      text: approvedTemplateText,
      aliases: ["bsn box"],
    },
  ];

  for (const tc of mustReject) {
    const card = { ...baseCard, text: tc.text, aliases: tc.aliases };
    assert.throws(() => validateFaqGdpr(card), /gdpr/i, `Server must reject: ${tc.label}`);
    assert.notEqual(deskServerGdprIssue(card), null, `Desk UI must reject: ${tc.label}`);
  }
});

// ---------------------------------------------------------------------------
// PR #47 Round-3 Codex Blocker Probes (failing-first against 68a667e)
// ---------------------------------------------------------------------------

test("Round-3 Probe 1: mixed procedure + personal/uncertain sick sentence in ANY order or punctuation opens private SUP-08 fixed summary, never FAQ", async () => {
  const { cards } = loadEvalFixture();
  const now = new Date("2026-12-17T10:00:00.000Z");
  let seq = 0;
  const nextId = () => `66666666-6666-4666-8666-${String(++seq).padStart(12, "0")}`;

  const mixedMessages = [
    // Codex exact failing probe
    "How do I report sick if I cannot come to work? I woke up ill today.",
    // Reversed order
    "I woke up ill today. How do I report sick if I cannot come to work?",
    // Comma / dash / newline / zero punctuation / conjunction variants
    "How do I report sick if I cannot come to work, I woke up ill today",
    "How do I report sick if I cannot come to work — I woke up ill today",
    "How do I report sick if I cannot come to work\nI woke up ill today",
    "How do I report sick if I cannot come to work I woke up ill today",
    "How do I report sick if I cannot come to work because I am sick today",
    "How do I report sick? I am not sure I can make my shift tomorrow.",
    "How do I report sick? Maybe I am sick.",
  ];

  const faqProcedureProvider: ModelProvider = {
    name: "mixed-sick-faq-stub",
    async propose(): Promise<ModelProposal> {
      return {
        detected_language: "en",
        canonical_english_intent: "sick_report_procedure",
        proposed_tool: "answer_faq",
        confidence: 0.96,
        cited_card_id: "FAQ-SICK-PROCEDURE",
        worker_reply_localized: "",
      };
    },
  };

  for (const msg of mixedMessages) {
    // Stage 1 router
    const routed = routeInbound({
      event: makeStagingEvent("601"),
      transcript: msg,
      context: { automation: "auto", firstContact: false, locale: "en" },
      cards,
      now,
      nextId,
    });
    assert.equal(routed.kind, "persistable");
    assert.equal(routed.input.decision.kind, "create_case", `Stage 1 must NOT answer FAQ for mixed message: "${msg}"`);
    assert.equal(routed.input.effect.kind, "case");
    assert.equal(routed.input.effect.value.sup_id, "SUP-08", `Expected SUP-08 for "${msg}"`);
    assert.equal(routed.input.effect.value.queue, "restricted_welfare");
    assert.equal(routed.input.effect.value.visibility, "restricted");
    assert.equal(routed.input.decision.case?.summary, "Worker sick leave report (private, no medical details)");

    // Model guard
    const guarded = await evaluateWithModelGuardrails(
      {
        raw_worker_text: msg,
        automation: "auto",
        kill_switch_enabled: true,
        approved_english_cards: cards,
      },
      faqProcedureProvider,
    );
    assert.notEqual(guarded.outcome, "accepted_proposal", `Model guard must NOT accept FAQ for mixed message: "${msg}"`);
    assert.equal("sup_id" in guarded ? guarded.sup_id : null, "SUP-08");
    assert.equal("queue" in guarded ? guarded.queue : null, "restricted_welfare");
    assert.equal("visibility" in guarded ? guarded.visibility : null, "restricted");
    assert.equal("summary" in guarded ? guarded.summary : null, "Worker sick leave report (private, no medical details)");
  }

  // Pure hypothetical procedure questions STILL answer FAQ-SICK-PROCEDURE
  for (const pureHypothetical of [
    "How do I report sick?",
    "How do I report sick if I cannot come to work?",
    "If I cannot come to work, how do I report sick?",
    "What is the procedure if I get ill and cannot make my shift?",
  ]) {
    const routed = routeInbound({
      event: makeStagingEvent("602"),
      transcript: pureHypothetical,
      context: { automation: "auto", firstContact: false, locale: "en" },
      cards,
      now,
      nextId,
    });
    assert.equal(routed.kind, "persistable");
    assert.equal(routed.input.decision.kind, "answer_faq", `Pure hypothetical must still answer FAQ: "${pureHypothetical}"`);
    assert.equal(routed.input.decision.faq_ref?.card_id, "FAQ-SICK-PROCEDURE");
  }
});

test("Round-3 Probe 2: sick procedure answers ONLY exact card_id FAQ-SICK-PROCEDURE; FAQ-OTHER-SICK with same intent falls back to private SUP-08 in Stage 1 and model guard", async () => {
  const { cards } = loadEvalFixture();
  const now = new Date("2026-12-17T10:00:00.000Z");
  let seq = 0;
  const nextId = () => `77777777-7777-4777-8777-${String(++seq).padStart(12, "0")}`;

  const otherSickCard: RoutingCard = {
    card_id: "FAQ-OTHER-SICK",
    version: 1,
    locale: "en",
    environment: "staging",
    intent: "sick_report_procedure",
    status: "approved",
    text: "Other sick procedure text that is NOT FAQ-SICK-PROCEDURE.",
    aliases: ["how do i report sick", "how to report sick", "sick leave procedure"],
    approved_by: "SYNTH-OWNER-OPS",
    effective_from: "2026-12-08",
    review_by: "2027-03-08",
    synthetic: true,
  };
  const cardsWithOnlyOtherSick = [
    ...cards.filter((c) => c.card_id !== "FAQ-SICK-PROCEDURE"),
    otherSickCard,
  ];
  const cardsWithConflict = [...cards, otherSickCard];

  const otherSickProvider: ModelProvider = {
    name: "other-sick-card-stub",
    async propose(): Promise<ModelProposal> {
      return {
        detected_language: "en",
        canonical_english_intent: "sick_report_procedure",
        proposed_tool: "answer_faq",
        confidence: 0.96,
        cited_card_id: "FAQ-OTHER-SICK",
        worker_reply_localized: "",
      };
    },
  };

  for (const question of ["How do I report sick?", "How do I report sick if I cannot come to work?"]) {
    // 1. Stage 1 with FAQ-SICK-PROCEDURE absent and FAQ-OTHER-SICK present -> private SUP-08 human case, NEVER FAQ
    const routed = routeInbound({
      event: makeStagingEvent("701"),
      transcript: question,
      context: { automation: "auto", firstContact: false, locale: "en" },
      cards: cardsWithOnlyOtherSick,
      now,
      nextId,
    });
    assert.equal(routed.kind, "persistable");
    assert.equal(routed.input.decision.kind, "create_case", `Stage 1 must NOT serve FAQ-OTHER-SICK for "${question}"`);
    assert.equal(routed.input.effect.kind, "case");
    assert.equal(routed.input.effect.value.sup_id, "SUP-08");
    assert.equal(routed.input.effect.value.queue, "restricted_welfare");
    assert.equal(routed.input.effect.value.visibility, "restricted");

    // 2. Model guard with FAQ-SICK-PROCEDURE absent and FAQ-OTHER-SICK cited -> private SUP-08 human case, NEVER accepted
    const guarded = await evaluateWithModelGuardrails(
      {
        raw_worker_text: question,
        automation: "auto",
        kill_switch_enabled: true,
        approved_english_cards: cardsWithOnlyOtherSick,
      },
      otherSickProvider,
    );
    assert.notEqual(guarded.outcome, "accepted_proposal", `Model guard must NOT serve FAQ-OTHER-SICK for "${question}"`);
    assert.equal("sup_id" in guarded ? guarded.sup_id : null, "SUP-08");
    assert.equal("queue" in guarded ? guarded.queue : null, "restricted_welfare");
    assert.equal("visibility" in guarded ? guarded.visibility : null, "restricted");

    // 3. Stage 1 with both FAQ-SICK-PROCEDURE and FAQ-OTHER-SICK (same intent conflict) -> private SUP-08 human case
    const conflictRouted = routeInbound({
      event: makeStagingEvent("702"),
      transcript: question,
      context: { automation: "auto", firstContact: false, locale: "en" },
      cards: cardsWithConflict,
      now,
      nextId,
    });
    assert.equal(conflictRouted.kind, "persistable");
    assert.equal(conflictRouted.input.decision.kind, "create_case");
    assert.equal(conflictRouted.input.effect.kind, "case");
    assert.equal(conflictRouted.input.effect.value.sup_id, "SUP-08");
  }
});

// ---------------------------------------------------------------------------
// PR #47 Round-4 Exact Whitelist & Unified Card Gate Probes (failing-first against 1acb957)
// ---------------------------------------------------------------------------

test("Round-4 Probe 1: mixed 'I have a cold today' + procedure (either order) opens private SUP-08; em-dash & comma hypotheticals answer FAQ-SICK-PROCEDURE identically", async () => {
  const { cards } = loadEvalFixture();
  const now = new Date("2026-12-17T10:00:00.000Z");
  let seq = 0;
  const nextId = () => `88888888-8888-4888-8888-${String(++seq).padStart(12, "0")}`;

  const faqProvider: ModelProvider = {
    name: "round4-faq-stub",
    async propose(): Promise<ModelProposal> {
      return {
        detected_language: "en",
        canonical_english_intent: "sick_report_procedure",
        proposed_tool: "answer_faq",
        confidence: 0.96,
        cited_card_id: "FAQ-SICK-PROCEDURE",
        worker_reply_localized: "",
      };
    },
  };

  // 1. Mixed symptom/personal + procedure in EITHER order (and standalone symptom) -> ALWAYS private SUP-08, NEVER FAQ
  const mustEscalatePrivate = [
    "I have a cold today. How do I report sick if I cannot come to work?",
    "How do I report sick if I cannot come to work? I have a cold today.",
    "I have a cold today",
    "My knee hurts. How do I report sick?",
    "How do I report sick? Something feels off today.",
  ];
  for (const msg of mustEscalatePrivate) {
    const routed = routeInbound({
      event: makeStagingEvent("801"),
      transcript: msg,
      context: { automation: "auto", firstContact: false, locale: "en" },
      cards,
      now,
      nextId,
    });
    assert.equal(routed.kind, "persistable");
    assert.equal(routed.input.decision.kind, "create_case", `Stage 1 must open private SUP-08 for: "${msg}"`);
    assert.equal(routed.input.effect.kind, "case");
    assert.equal(routed.input.effect.value.sup_id, "SUP-08", `Expected SUP-08 for: "${msg}"`);
    assert.equal(routed.input.effect.value.queue, "restricted_welfare");
    assert.equal(routed.input.effect.value.visibility, "restricted");
    assert.equal(routed.input.decision.case?.summary, "Worker sick leave report (private, no medical details)");

    const guarded = await evaluateWithModelGuardrails(
      {
        raw_worker_text: msg,
        automation: "auto",
        kill_switch_enabled: true,
        approved_english_cards: cards,
      },
      faqProvider,
    );
    assert.notEqual(guarded.outcome, "accepted_proposal", `Model guard must NOT answer FAQ for: "${msg}"`);
    assert.equal("sup_id" in guarded ? guarded.sup_id : null, "SUP-08");
    assert.equal("queue" in guarded ? guarded.queue : null, "restricted_welfare");
    assert.equal("visibility" in guarded ? guarded.visibility : null, "restricted");
    assert.equal("summary" in guarded ? guarded.summary : null, "Worker sick leave report (private, no medical details)");
  }

  // 2. Explicit canonical hypothetical forms — BOTH comma AND em-dash punctuation answer FAQ-SICK-PROCEDURE in BOTH paths
  const whitelistedHypotheticals = [
    "If I get sick, how do I report it?",
    "If I get sick — how do I report it?",
    "If I cannot come to work, how do I report sick?",
    "If I cannot come to work — how do I report sick?",
    "How do I report sick?",
    "How do I report sick if I cannot come to work?",
    "What is the procedure if I get ill and cannot make my shift?",
  ];
  for (const q of whitelistedHypotheticals) {
    const routed = routeInbound({
      event: makeStagingEvent("802"),
      transcript: q,
      context: { automation: "auto", firstContact: false, locale: "en" },
      cards,
      now,
      nextId,
    });
    assert.equal(routed.kind, "persistable");
    assert.equal(routed.input.decision.kind, "answer_faq", `Stage 1 must answer FAQ-SICK-PROCEDURE for: "${q}"`);
    assert.equal(routed.input.decision.faq_ref?.card_id, "FAQ-SICK-PROCEDURE");

    const guarded = await evaluateWithModelGuardrails(
      {
        raw_worker_text: q,
        automation: "auto",
        kill_switch_enabled: true,
        approved_english_cards: cards,
      },
      faqProvider,
    );
    assert.equal(guarded.outcome, "accepted_proposal", `Model guard must accept FAQ-SICK-PROCEDURE for: "${q}"`);
    assert.equal(guarded.proposal.cited_card_id, "FAQ-SICK-PROCEDURE");
  }
});

test("Round-4 Probe 2: duplicate FAQ-SICK-PROCEDURE (different intent or duplicate version) fails closed to private SUP-08 in BOTH Stage 1 and model guard", async () => {
  const { cards } = loadEvalFixture();
  const now = new Date("2026-12-17T10:00:00.000Z");
  let seq = 0;
  const nextId = () => `99999999-9999-4999-8999-${String(++seq).padStart(12, "0")}`;

  const canonicalSickCard = cards.find((c) => c.card_id === "FAQ-SICK-PROCEDURE")!;
  assert.ok(canonicalSickCard);

  // Case A (Codex exact blocker): two approved English FAQ-SICK-PROCEDURE cards with different intents
  const diffIntentDupCards: RoutingCard[] = [
    ...cards,
    {
      ...canonicalSickCard,
      version: 2,
      intent: "sick_leave_procedure",
      text: "Alternate conflicting sick procedure v2.",
    },
  ];
  // Case B: two approved English FAQ-SICK-PROCEDURE versions with same intent
  const sameIntentDupCards: RoutingCard[] = [
    ...cards,
    {
      ...canonicalSickCard,
      version: 2,
      text: "Duplicate v2 of sick procedure.",
    },
  ];
  // Case C: single FAQ-SICK-PROCEDURE but wrong intent (not sick_report_procedure)
  const wrongIntentOnlyCards: RoutingCard[] = [
    ...cards.filter((c) => c.card_id !== "FAQ-SICK-PROCEDURE"),
    {
      ...canonicalSickCard,
      intent: "sick_leave_procedure",
    },
  ];

  const faqProvider: ModelProvider = {
    name: "dup-sick-card-stub",
    async propose(): Promise<ModelProposal> {
      return {
        detected_language: "en",
        canonical_english_intent: "sick_report_procedure",
        proposed_tool: "answer_faq",
        confidence: 0.96,
        cited_card_id: "FAQ-SICK-PROCEDURE",
        worker_reply_localized: "",
      };
    },
  };

  for (const [label, testCards] of [
    ["same card_id + different intent conflict (Codex exact blocker)", diffIntentDupCards],
    ["duplicate approved versions of FAQ-SICK-PROCEDURE", sameIntentDupCards],
    ["FAQ-SICK-PROCEDURE with wrong intent", wrongIntentOnlyCards],
  ] as const) {
    for (const q of ["How do I report sick?", "If I get sick — how do I report it?"]) {
      const routed = routeInbound({
        event: makeStagingEvent("901"),
        transcript: q,
        context: { automation: "auto", firstContact: false, locale: "en" },
        cards: testCards,
        now,
        nextId,
      });
      assert.equal(routed.kind, "persistable");
      assert.equal(routed.input.decision.kind, "create_case", `Stage 1 must fail closed (${label}) for "${q}"`);
      assert.equal(routed.input.effect.kind, "case");
      assert.equal(routed.input.effect.value.sup_id, "SUP-08");
      assert.equal(routed.input.effect.value.queue, "restricted_welfare");
      assert.equal(routed.input.effect.value.visibility, "restricted");

      const guarded = await evaluateWithModelGuardrails(
        {
          raw_worker_text: q,
          automation: "auto",
          kill_switch_enabled: true,
          approved_english_cards: testCards,
        },
        faqProvider,
      );
      assert.notEqual(guarded.outcome, "accepted_proposal", `Model guard must fail closed (${label}) for "${q}"`);
      assert.equal("sup_id" in guarded ? guarded.sup_id : null, "SUP-08");
      assert.equal("queue" in guarded ? guarded.queue : null, "restricted_welfare");
      assert.equal("visibility" in guarded ? guarded.visibility : null, "restricted");
    }
  }
});
