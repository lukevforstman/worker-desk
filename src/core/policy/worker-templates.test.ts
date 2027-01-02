// Exact approved worker conversation template tests & no-policy-drift guards.
// Proves every worker-facing template:
//   - matches exact approved short plain-English wording (acknowledge concern + clear next step)
//   - contains ZERO fake human/empathy claims, ZERO invented pay/sick/safety/contract/housing policy,
//     ZERO unapproved expected-time/SLA promises, and ZERO sensitive data collection requests
//   - only appends an expected response time when explicitly approved via formatApprovedWorkerNotice
//   - preserves strict safety -> human -> attachment -> PII precedence and After-FAQ Solved/Still need human flow.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  APPROVED_TELEGRAM_CALLBACK_ACKS,
  TELEGRAM_FAQ_SOLVED_CLOSING_TEXT,
  buildAfterFaqKeyboard,
  deriveTelegramCallbackSecret,
} from "../../adapter/telegram/telegram-buttons.ts";
import {
  APPROVED_CLARIFYING_CARDS,
  APPROVED_INTAKE_CARDS,
  INTAKE_SKIP_HANDOFF_TEXT,
  validateAllApprovedIntakeCards,
} from "../intake/intake-cards.ts";
import {
  APPROVED_WORKER_TEMPLATES,
  ENGLISH_ONLY_NOTICE_TEXT,
  HUMAN_HANDOFF_NOTICE_TEXT,
  NEW_CASE_NOTICE_TEXT,
  SAFETY_112_NOTICE_TEXT,
  SICK_CASE_NOTICE_TEXT,
  SYNTHETIC_PAYROLL_ACK_TEXT,
  evaluatePreRoutingPolicy,
  findWorkerTemplateDriftIssues,
  formatApprovedWorkerNotice,
  selectCaseWorkerNotice,
} from "./policy-engine.ts";

test("Exact approved worker notice wording: acknowledges concern, short plain English, clear next step, zero drift", () => {
  assert.equal(
    APPROVED_WORKER_TEMPLATES.safety_112,
    "Call 112 now if someone is hurt or in danger. I also sent your message to a colleague as urgent.",
  );
  assert.equal(
    APPROVED_WORKER_TEMPLATES.sick_private,
    "Thank you for telling us. A colleague will contact you. Please don't send medical details here.",
  );
  assert.equal(
    APPROVED_WORKER_TEMPLATES.human_handoff,
    "We received your request to speak with a colleague. Your message has been sent to our team, and a colleague will reply to you here.",
  );
  assert.equal(
    APPROVED_WORKER_TEMPLATES.payroll_ack,
    "We received your pay question and sent it to our payroll team. A payroll colleague will review it and reply to you here. Please do not share documents, BSN, or bank details here.",
  );
  assert.equal(
    APPROVED_WORKER_TEMPLATES.new_case,
    "We received your message. This automated helper cannot answer this question, so it has been sent to a colleague. A colleague will review it and reply to you here.",
  );
  assert.equal(
    APPROVED_WORKER_TEMPLATES.english_only,
    "Automated answers are currently in English only. A coordinator will help you in your language.",
  );
  assert.equal(
    INTAKE_SKIP_HANDOFF_TEXT,
    "Questions stopped. Your message has been sent straight to a colleague, who will reply to you here.",
  );

  // Every approved policy notice, intake card, clarifying card, and Telegram callback ack passes drift validation.
  for (const [key, text] of Object.entries(APPROVED_WORKER_TEMPLATES)) {
    const issues = findWorkerTemplateDriftIssues(text);
    assert.deepEqual(issues, [], `Approved template '${key}' failed drift check: ${issues.join(", ")}`);
  }
  assert.equal(
    TELEGRAM_FAQ_SOLVED_CLOSING_TEXT,
    "Glad that helped. Send a message anytime if you need more help.",
  );
  assert.deepEqual(findWorkerTemplateDriftIssues(TELEGRAM_FAQ_SOLVED_CLOSING_TEXT), []);
  for (const [key, text] of Object.entries(APPROVED_TELEGRAM_CALLBACK_ACKS)) {
    const issues = findWorkerTemplateDriftIssues(text);
    assert.deepEqual(issues, [], `Approved Telegram ack '${key}' failed drift check: ${issues.join(", ")}`);
  }
  assert.deepEqual(validateAllApprovedIntakeCards(), []);
});

test("Exact approved intake & clarifying card templates: zero fake empathy/human phrasing across all 10 cards", () => {
  const allCards = [...APPROVED_INTAKE_CARDS, ...APPROVED_CLARIFYING_CARDS];
  assert.equal(allCards.length, 10);

  for (const card of allCards) {
    const turn1 = card.questions[0]!.prompt;
    assert.ok(
      turn1.startsWith("We received your "),
      `${card.card_id} Turn 1 must acknowledge the worker's concern plainly: ${turn1}`,
    );
    assert.ok(
      turn1.includes("(Write 'human' anytime to skip.)"),
      `${card.card_id} Turn 1 must include exact human skip instruction`,
    );
    assert.ok(
      card.handoff_text.toLowerCase().includes("reply to you here"),
      `${card.card_id} handoff_text must give clear next step`,
    );
    for (const txt of [...card.questions.map((q) => q.prompt), card.handoff_text]) {
      assert.deepEqual(findWorkerTemplateDriftIssues(txt), [], `${card.card_id} failed drift check: ${txt}`);
    }
  }
});

test("No-policy-drift guard rejects fake empathy/human claims, invented policy, unapproved SLA, and sensitive data requests", () => {
  const badSamples: Array<{ label: string; text: string; expectedIssue: string }> = [
    {
      label: "fake empathy I'm sorry",
      text: "I'm sorry to hear about your housing issue. A colleague will reply.",
      expectedIssue: "fake_empathy_or_human_claim",
    },
    {
      label: "fake empathy Sorry to hear",
      text: "Sorry to hear about the missed pickup. Operations has your message.",
      expectedIssue: "fake_empathy_or_human_claim",
    },
    {
      label: "fake human claim",
      text: "As a human coordinator, I understand how you feel and will handle this.",
      expectedIssue: "fake_empathy_or_human_claim",
    },
    {
      label: "invented pay/sick policy promise",
      text: "You are entitled to 70% of your wage while sick and guaranteed sick pay.",
      expectedIssue: "invented_policy_promise",
    },
    {
      label: "invented contract promise",
      text: "Your contract guarantees housing for 6 months after arrival.",
      expectedIssue: "invented_policy_promise",
    },
    {
      label: "invented euro/phone/url policy",
      text: "We will send €200 to your account. Call +31 20 1234567 or visit https://example.test.",
      expectedIssue: "invented_policy_money_url_or_phone",
    },
    {
      label: "unapproved numeric SLA",
      text: "We received your message. A colleague will reply within 2 hours.",
      expectedIssue: "unapproved_sla_promise",
    },
    {
      label: "sensitive BSN request",
      text: "Please send your BSN so payroll can check your payslip.",
      expectedIssue: "sensitive_data_request",
    },
    {
      label: "sensitive IBAN/ID upload request",
      text: "Please upload your passport and share your IBAN here.",
      expectedIssue: "sensitive_data_request",
    },
    {
      label: "sensitive medical diagnosis request",
      text: "Please provide your medical diagnosis before we open a case.",
      expectedIssue: "sensitive_data_request",
    },
    {
      label: "literal [SYNTHETIC] leak",
      text: "[SYNTHETIC] We received your message.",
      expectedIssue: "contains_synthetic_prefix",
    },
  ];

  for (const sample of badSamples) {
    const issues = findWorkerTemplateDriftIssues(sample.text);
    assert.ok(
      issues.includes(sample.expectedIssue),
      `Expected '${sample.expectedIssue}' for ${sample.label}, got: ${JSON.stringify(issues)}`,
    );
  }
});

test("Expected time slot: omitted when unapproved, appended only when explicitly approved and drift-free", () => {
  // Default / null -> exact approved template with zero invented time
  assert.equal(formatApprovedWorkerNotice(NEW_CASE_NOTICE_TEXT), NEW_CASE_NOTICE_TEXT);
  assert.equal(formatApprovedWorkerNotice(NEW_CASE_NOTICE_TEXT, { approvedExpectedTime: null }), NEW_CASE_NOTICE_TEXT);

  // Explicitly approved expected time -> appended cleanly
  const withApprovedTime = formatApprovedWorkerNotice(HUMAN_HANDOFF_NOTICE_TEXT, {
    approvedExpectedTime: {
      approved: true,
      text: "A colleague usually replies within 1 working day.",
    },
  });
  assert.equal(
    withApprovedTime,
    `${HUMAN_HANDOFF_NOTICE_TEXT} A colleague usually replies within 1 working day.`,
  );

  // Unapproved drift inside expected time (fake empathy, PII request, invented policy) -> throws fail-closed
  assert.throws(
    () =>
      formatApprovedWorkerNotice(NEW_CASE_NOTICE_TEXT, {
        approvedExpectedTime: { approved: true, text: "I'm sorry for the wait, reply in 2 hours." },
      }),
    /unapproved_expected_time:fake_empathy_or_human_claim/,
  );
  assert.throws(
    () =>
      formatApprovedWorkerNotice(NEW_CASE_NOTICE_TEXT, {
        approvedExpectedTime: { approved: true, text: "Send your BSN while you wait." },
      }),
    /unapproved_expected_time:sensitive_data_request/,
  );
});

test("Safety, human handoff, attachment, and PII gates remain strictly first alongside Solved / Still need human", () => {
  // 1. Pre-routing gate order: safety (SUP-12) > human (SUP-10) > attachment (SUP-11) > PII (SUP-11)
  assert.equal(
    evaluatePreRoutingPolicy({ rawText: "Someone fell and is bleeding, human please, BSN 123456789", attachmentPresent: true })
      ?.sup_id,
    "SUP-12",
  );
  assert.equal(
    evaluatePreRoutingPolicy({ rawText: "human", attachmentPresent: true })?.sup_id,
    "SUP-10",
  );
  assert.equal(
    evaluatePreRoutingPolicy({ rawText: "my bsn is 123456789", attachmentPresent: true })?.outcome,
    "bypass_attachment",
  );
  assert.equal(
    evaluatePreRoutingPolicy({ rawText: "my bsn is 123456789", attachmentPresent: false })?.outcome,
    "bypass_sensitive_pii",
  );

  // 2. Notice selection order: safety > attachment > sick > payroll > non-English > human handoff > default
  assert.equal(selectCaseWorkerNotice({ supId: "SUP-12", rawText: "ongeluk" }).text, SAFETY_112_NOTICE_TEXT);
  assert.equal(selectCaseWorkerNotice({ supId: "SUP-08", rawText: "I am sick" }).text, SICK_CASE_NOTICE_TEXT);
  assert.equal(selectCaseWorkerNotice({ supId: "SUP-02", rawText: "My pay is wrong" }).text, SYNTHETIC_PAYROLL_ACK_TEXT);
  assert.equal(selectCaseWorkerNotice({ supId: "SUP-10", rawText: "human" }).text, HUMAN_HANDOFF_NOTICE_TEXT);
  assert.equal(
    selectCaseWorkerNotice({ supId: "SUP-10", localeHint: "nl", rawText: "ik wil een medewerker" }).text,
    ENGLISH_ONLY_NOTICE_TEXT,
  );
  assert.equal(selectCaseWorkerNotice({ supId: "SUP-11", rawText: "General question" }).text, NEW_CASE_NOTICE_TEXT);

  // 3. After-FAQ keyboard always offers exact Solved / Still need human buttons
  const kb = buildAfterFaqKeyboard({
    signingSecret: deriveTelegramCallbackSecret("test-secret", "test-salt"),
    scope: {
      environment: "local",
      inboxId: "synthetic-inbox-one",
      workerRef: "worker:tg_0001",
      conversationId: "conv_tg_0001",
    },
    issuedAt: new Date("2026-12-28T06:30:00.000Z"),
  });
  assert.deepEqual(
    kb.inline_keyboard.map((row) => row.map((b) => b.text)),
    [["Solved", "Still need human"]],
  );
});
