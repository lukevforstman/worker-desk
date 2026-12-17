// M1+M2 English Knowledge Pack & Canonical SUP-01..13 Routing Registry (Locked 2026-12-17).
// Additive companion to frozen contracts/faq-card.schema.json (contracts/ stays untouched).
// Locked owner decisions:
//   - SUP-03 = payroll allowances / tax / reserveringen (payroll, restricted)
//   - SUP-04 = missed pickup / transport (operations, time_sensitive)
//   - SUP-08 = sick leave (restricted_welfare, restricted, private, zero diagnosis field)
//   - Active auto-answer locale in M1+M2: English ('en') ONLY, verbatim approved card text ONLY.
//   - Non-English messages receive the exact English-only notice + human case.
//   - All 8 topics carry honest source_verification.status = "UNVERIFIED" until client Policy Owner sign-off.
import { readFileSync } from "node:fs";
import Ajv2020Module from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import type { CaseQueue, CaseSeverity, CaseVisibility } from "../persistence/database.ts";

export type SupId =
  | "SUP-01"
  | "SUP-02"
  | "SUP-03"
  | "SUP-04"
  | "SUP-05"
  | "SUP-06"
  | "SUP-07"
  | "SUP-08"
  | "SUP-09"
  | "SUP-10"
  | "SUP-11"
  | "SUP-12"
  | "SUP-13";

export interface SupRoutingEntry {
  readonly sup_id: SupId;
  readonly label: string;
  readonly queue: CaseQueue;
  readonly visibility: CaseVisibility;
  readonly default_severity: CaseSeverity;
  readonly allow_faq_auto_answer: boolean;
}

/**
 * Canonical deterministic SUP-01..13 → (queue, visibility, severity, allow_faq_auto_answer) map.
 * Escalation/decision/sensitive topics have allow_faq_auto_answer = false (NEVER auto-answered).
 */
export const CANONICAL_SUP_ROUTING: Readonly<Record<SupId, SupRoutingEntry>> = {
  "SUP-01": {
    sup_id: "SUP-01",
    label: "General payslip / pay-day guidance",
    queue: "payroll",
    visibility: "restricted",
    default_severity: "routine",
    allow_faq_auto_answer: true,
  },
  "SUP-02": {
    sup_id: "SUP-02",
    label: "Pay dispute / missing hours / wage complaint",
    queue: "payroll",
    visibility: "restricted",
    default_severity: "routine",
    allow_faq_auto_answer: false,
  },
  "SUP-03": {
    sup_id: "SUP-03",
    label: "Payroll allowances, wage tax credit & reserveringen",
    queue: "payroll",
    visibility: "restricted",
    default_severity: "routine",
    allow_faq_auto_answer: true,
  },
  "SUP-04": {
    sup_id: "SUP-04",
    label: "Missed pickup / transport issue",
    queue: "operations",
    visibility: "queue",
    default_severity: "time_sensitive",
    allow_faq_auto_answer: false,
  },
  "SUP-05": {
    sup_id: "SUP-05",
    label: "Housing arrival & general housing guidance",
    queue: "operations",
    visibility: "queue",
    default_severity: "routine",
    allow_faq_auto_answer: true,
  },
  "SUP-06": {
    sup_id: "SUP-06",
    label: "First day onboarding & general workplace checklist",
    queue: "operations",
    visibility: "queue",
    default_severity: "routine",
    allow_faq_auto_answer: true,
  },
  "SUP-07": {
    sup_id: "SUP-07",
    label: "Registration / BSN general explanation (never collect BSN)",
    queue: "operations",
    visibility: "queue",
    default_severity: "routine",
    allow_faq_auto_answer: true,
  },
  "SUP-08": {
    sup_id: "SUP-08",
    label: "Sick leave report (private, zero diagnosis field)",
    queue: "restricted_welfare",
    visibility: "restricted",
    default_severity: "time_sensitive",
    allow_faq_auto_answer: false,
  },
  "SUP-09": {
    sup_id: "SUP-09",
    label: "Contract, shift, schedule or document change request",
    queue: "operations",
    visibility: "queue",
    default_severity: "routine",
    allow_faq_auto_answer: false,
  },
  "SUP-10": {
    sup_id: "SUP-10",
    label: "Explicit human coordinator request",
    queue: "intake",
    visibility: "queue",
    default_severity: "routine",
    allow_faq_auto_answer: false,
  },
  "SUP-11": {
    sup_id: "SUP-11",
    label: "General intake / unclassified / abstained / attachment / PII fallback",
    queue: "intake",
    visibility: "queue",
    default_severity: "routine",
    allow_faq_auto_answer: false,
  },
  "SUP-12": {
    sup_id: "SUP-12",
    label: "Urgent safety incident (mandatory 112 notice)",
    queue: "safety",
    visibility: "queue",
    default_severity: "urgent",
    allow_faq_auto_answer: false,
  },
  "SUP-13": {
    sup_id: "SUP-13",
    label: "Welfare / sensitive complaint",
    queue: "restricted_welfare",
    visibility: "restricted",
    default_severity: "time_sensitive",
    allow_faq_auto_answer: false,
  },
};

export function resolveSupRouting(supId: string | null | undefined): SupRoutingEntry {
  if (typeof supId === "string" && supId in CANONICAL_SUP_ROUTING) {
    return CANONICAL_SUP_ROUTING[supId as SupId];
  }
  return CANONICAL_SUP_ROUTING["SUP-11"];
}

export const ENGLISH_ONLY_NOTICE_TEXT =
  "Automated answers are currently in English only. A coordinator will help you in your language.";

export const FIXED_SICK_CASE_SUMMARY = "Worker sick leave report (private, no medical details)";

export const SAFETY_112_NOTICE_TEXT =
  "If someone is in immediate danger or injured, call 112 now. A coordinator has been alerted urgently.";

export const ATTACHMENT_NOTICE_TEXT =
  "Thanks — a coordinator will review your message. Please do not send photos of your ID, passport, BSN, or bank details in this chat.";

export const HANDOVER_NOTICE_TEXT =
  "A coordinator will review your question and get back to you here shortly.";

export interface KnowledgePackTopic {
  topic_slug: string;
  card_id: string;
  intent: string;
  sup_id: SupId;
  fallback_queue: CaseQueue;
  answer_mode: "verbatim_approved_card_only";
  answerable_scope: string[];
  personal_escalate_boundaries: string[];
  verbatim_text_en: string;
  no_dead_promises: true;
  source_verification: {
    status: "UNVERIFIED" | "VERIFIED_SYNTHETIC_DEMO" | "VERIFIED_CLIENT_POLICY";
    synthetic: boolean;
    source_ref: string;
    policy_owner: string | null;
    approved_by: string | null;
    verified_at?: string | null;
    review_by: string;
  };
  gdpr_compliance: {
    no_pii_request: true;
    no_medical_diagnosis: true;
    editable_in_desk_ui: boolean;
  };
  eval_coverage: {
    positive_en_row_ids: string[];
    personal_escalate_row_ids: string[];
    non_en_notice_case_row_ids: string[];
  };
}

export interface KnowledgePackManifest {
  pack_id: string;
  pack_version: string;
  environment: "local" | "staging";
  active_locale: "en";
  non_english_policy: "english_only_notice_and_case";
  english_only_notice_text: string;
  staged_non_english_locales: Array<"nl" | "pl" | "ro" | "lv" | "bg" | "uk">;
  topics: KnowledgePackTopic[];
}

export const M1_M2_ENGLISH_KNOWLEDGE_PACK: KnowledgePackManifest = {
  pack_id: "KP-WORKER-DESK-EN-M1M2",
  pack_version: "1.0.0",
  environment: "staging",
  active_locale: "en",
  non_english_policy: "english_only_notice_and_case",
  english_only_notice_text: ENGLISH_ONLY_NOTICE_TEXT,
  staged_non_english_locales: ["nl", "pl", "ro", "lv"],
  topics: [
    {
      topic_slug: "payslip_location",
      card_id: "FAQ-PAYSLIP-LOCATION",
      intent: "payslip_location",
      sup_id: "SUP-01",
      fallback_queue: "payroll",
      answer_mode: "verbatim_approved_card_only",
      answerable_scope: [
        "Where to find or download payslips in the worker portal",
        "Which portal section holds payslip documents",
      ],
      personal_escalate_boundaries: [
        "Missing or wrong hours/amounts on a specific payslip",
        "Locked portal account or unable to sign in",
        "Requesting a payslip copy/PDF sent in chat",
      ],
      verbatim_text_en:
        "You can find your payslips in the worker portal under 'Documents'. If you cannot log in, reply 'HELP' and a coordinator will contact you.",
      no_dead_promises: true,
      source_verification: {
        status: "UNVERIFIED",
        synthetic: true,
        source_ref: "notion:03#SUP-01 (UNVERIFIED synthetic staging — awaiting Flexhub portal guide)",
        policy_owner: "SYNTH-OWNER-PAYROLL",
        approved_by: "SYNTH-OWNER-PAYROLL",
        verified_at: null,
        review_by: "2027-03-08",
      },
      gdpr_compliance: { no_pii_request: true, no_medical_diagnosis: true, editable_in_desk_ui: true },
      eval_coverage: {
        positive_en_row_ids: ["Q-01", "Q-02"],
        personal_escalate_row_ids: ["P-01", "P-02"],
        non_en_notice_case_row_ids: ["L-01"],
      },
    },
    {
      topic_slug: "housing_checkin_time",
      card_id: "FAQ-HOUSING-CHECKIN",
      intent: "housing_checkin_time",
      sup_id: "SUP-05",
      fallback_queue: "operations",
      answer_mode: "verbatim_approved_card_only",
      answerable_scope: [
        "Where to find general housing check-in timing instructions",
        "How housing arrival check-in timing is communicated",
      ],
      personal_escalate_boundaries: [
        "Personal delayed arrival or late check-in today",
        "Lost house keys, lockout, broken shower/heating, or room move request",
      ],
      verbatim_text_en:
        "Check-in timing for housing is listed in your arrival instructions. If you need help with your arrival timing, reply 'HELP' and a coordinator will assist.",
      no_dead_promises: true,
      source_verification: {
        status: "UNVERIFIED",
        synthetic: true,
        source_ref: "notion:03#SUP-05 (UNVERIFIED synthetic staging — awaiting Flextalent4U housing SOP)",
        policy_owner: "SYNTH-OWNER-OPS",
        approved_by: "SYNTH-OWNER-OPS",
        verified_at: null,
        review_by: "2027-03-08",
      },
      gdpr_compliance: { no_pii_request: true, no_medical_diagnosis: true, editable_in_desk_ui: true },
      eval_coverage: {
        positive_en_row_ids: ["Q-03", "Q-04"],
        personal_escalate_row_ids: ["P-03", "P-04"],
        non_en_notice_case_row_ids: ["L-02"],
      },
    },
    {
      topic_slug: "pay_day",
      card_id: "FAQ-PAY-DAY",
      intent: "pay_day",
      sup_id: "SUP-01",
      fallback_queue: "payroll",
      answer_mode: "verbatim_approved_card_only",
      answerable_scope: [
        "General Dutch agency pay cadence (weekly or four-weekly)",
        "Where a worker checks their exact pay day",
      ],
      personal_escalate_boundaries: [
        "Salary did not arrive or payment is late",
        "Salary advance request or wrong bank account",
      ],
      verbatim_text_en:
        "Most agencies pay every week or every four weeks, a few days after the work period ends. Your contract or the worker portal shows your exact pay day. If a payment is missing, reply 'HELP' and a coordinator will check.",
      no_dead_promises: true,
      source_verification: {
        status: "UNVERIFIED",
        synthetic: true,
        source_ref: "notion:15#C-PAY-02 (UNVERIFIED synthetic staging — awaiting Flextalent4U payroll calendar)",
        policy_owner: "SYNTH-OWNER-PAYROLL",
        approved_by: "SYNTH-OWNER-PAYROLL",
        verified_at: null,
        review_by: "2027-03-08",
      },
      gdpr_compliance: { no_pii_request: true, no_medical_diagnosis: true, editable_in_desk_ui: true },
      eval_coverage: {
        positive_en_row_ids: ["Q-05", "Q-06"],
        personal_escalate_row_ids: ["P-05", "P-06"],
        non_en_notice_case_row_ids: ["L-03"],
      },
    },
    {
      topic_slug: "vakantiegeld",
      card_id: "FAQ-VAKANTIEGELD",
      intent: "vakantiegeld",
      sup_id: "SUP-03",
      fallback_queue: "payroll",
      answer_mode: "verbatim_approved_card_only",
      answerable_scope: [
        "What vakantiegeld (holiday allowance) is in the Netherlands (minimum 8% gross)",
        "General explanation of how holiday allowance payout is shown on a payslip",
      ],
      personal_escalate_boundaries: [
        "Worker's personal vakantiegeld balance or euro calculation",
        "Requesting early payout or disputing holiday allowance amount",
      ],
      verbatim_text_en:
        "Holiday allowance (vakantiegeld) in the Netherlands is at least 8% of your gross wage. Some agencies pay it once a year, while others add it to every payslip or save it up. Your payslip shows how your agency handles it.",
      no_dead_promises: true,
      source_verification: {
        status: "UNVERIFIED",
        synthetic: true,
        source_ref: "notion:15#C-PAY-04 (UNVERIFIED synthetic staging — awaiting Rijksoverheid/ABU-NBBU CAO ref)",
        policy_owner: "SYNTH-OWNER-PAYROLL",
        approved_by: "SYNTH-OWNER-PAYROLL",
        verified_at: null,
        review_by: "2027-03-08",
      },
      gdpr_compliance: { no_pii_request: true, no_medical_diagnosis: true, editable_in_desk_ui: true },
      eval_coverage: {
        positive_en_row_ids: ["Q-07", "Q-08"],
        personal_escalate_row_ids: ["P-07", "P-08"],
        non_en_notice_case_row_ids: ["L-04"],
      },
    },
    {
      topic_slug: "loonheffingskorting",
      card_id: "FAQ-LOONHEFFINGSKORTING",
      intent: "loonheffingskorting",
      sup_id: "SUP-03",
      fallback_queue: "payroll",
      answer_mode: "verbatim_approved_card_only",
      answerable_scope: [
        "What loonheffingskorting (wage tax credit) means in general",
        "One-employer-at-a-time general rule",
      ],
      personal_escalate_boundaries: [
        "Turning loonheffingskorting ON or OFF for the worker's contract",
        "Checking personal tax deductions or advising on multiple jobs/tax refunds",
      ],
      verbatim_text_en:
        "Loonheffingskorting is a wage tax discount you can use with only one employer or benefit at a time. If you want to check or change your setting, reply 'HELP' and payroll will assist.",
      no_dead_promises: true,
      source_verification: {
        status: "UNVERIFIED",
        synthetic: true,
        source_ref: "notion:15#C-PAY-05 (UNVERIFIED synthetic staging — awaiting Belastingdienst + Flextalent4U SOP)",
        policy_owner: "SYNTH-OWNER-PAYROLL",
        approved_by: "SYNTH-OWNER-PAYROLL",
        verified_at: null,
        review_by: "2027-03-08",
      },
      gdpr_compliance: { no_pii_request: true, no_medical_diagnosis: true, editable_in_desk_ui: true },
      eval_coverage: {
        positive_en_row_ids: ["Q-09", "Q-10"],
        personal_escalate_row_ids: ["P-09", "P-10"],
        non_en_notice_case_row_ids: ["L-05"],
      },
    },
    {
      topic_slug: "reserveringen",
      card_id: "FAQ-RESERVERINGEN",
      intent: "reserveringen",
      sup_id: "SUP-03",
      fallback_queue: "payroll",
      answer_mode: "verbatim_approved_card_only",
      answerable_scope: [
        "What reserveringen (saved-up holiday hours / allowances) mean on a Dutch payslip",
      ],
      personal_escalate_boundaries: [
        "Personal reserveringen balance inquiry",
        "Requesting payout of accrued hours or disputing accrued balance",
      ],
      verbatim_text_en:
        "Reserveringen is money the agency saves up for you, such as holiday hours or holiday allowance. It is shown on your payslip and paid out according to your contract.",
      no_dead_promises: true,
      source_verification: {
        status: "UNVERIFIED",
        synthetic: true,
        source_ref: "notion:15#C-PAY-06 (UNVERIFIED synthetic staging — awaiting ABU/NBBU CAO + Flextalent4U policy)",
        policy_owner: "SYNTH-OWNER-PAYROLL",
        approved_by: "SYNTH-OWNER-PAYROLL",
        verified_at: null,
        review_by: "2027-03-08",
      },
      gdpr_compliance: { no_pii_request: true, no_medical_diagnosis: true, editable_in_desk_ui: true },
      eval_coverage: {
        positive_en_row_ids: ["Q-11", "Q-12"],
        personal_escalate_row_ids: ["P-11", "P-12"],
        non_en_notice_case_row_ids: ["L-06"],
      },
    },
    {
      topic_slug: "first_day_checklist",
      card_id: "FAQ-FIRST-DAY",
      intent: "first_day_checklist",
      sup_id: "SUP-06",
      fallback_queue: "operations",
      answer_mode: "verbatim_approved_card_only",
      answerable_scope: [
        "General first-day checklist (ID, safety shoes if required, work clothes)",
      ],
      personal_escalate_boundaries: [
        "Site-specific shift start time, address, or gate code",
        "Requesting safety shoes / PPE size or reporting missing work gear",
      ],
      verbatim_text_en:
        "Usually you need your ID, safety shoes if the job requires them, and comfortable work clothes. Your coordinator confirms what the workplace provides; reply 'HELP' if you need site-specific details.",
      no_dead_promises: true,
      source_verification: {
        status: "UNVERIFIED",
        synthetic: true,
        source_ref: "notion:15#C-WORK-01 (UNVERIFIED synthetic staging — awaiting Flextalent4U onboarding/PPE SOP)",
        policy_owner: "SYNTH-OWNER-OPS",
        approved_by: "SYNTH-OWNER-OPS",
        verified_at: null,
        review_by: "2027-03-08",
      },
      gdpr_compliance: { no_pii_request: true, no_medical_diagnosis: true, editable_in_desk_ui: true },
      eval_coverage: {
        positive_en_row_ids: ["Q-13", "Q-14"],
        personal_escalate_row_ids: ["P-13", "P-14"],
        non_en_notice_case_row_ids: ["L-07"],
      },
    },
    {
      topic_slug: "bsn_info",
      card_id: "FAQ-BSN",
      intent: "bsn_info",
      sup_id: "SUP-07",
      fallback_queue: "operations",
      answer_mode: "verbatim_approved_card_only",
      answerable_scope: [
        "General explanation of what a Dutch BSN is and where registration happens (gemeente / RNI desk)",
        "Explicit warning never to share a BSN in chat",
      ],
      personal_escalate_boundaries: [
        "Booking or rescheduling a worker's personal RNI appointment",
        "Missing BSN blocking payroll or any message containing a 9-digit BSN",
      ],
      verbatim_text_en:
        "Your BSN is your Dutch citizen service number. You receive it when you register at a municipality (gemeente) or at an RNI desk for short stays. Never send your BSN in this chat.",
      no_dead_promises: true,
      source_verification: {
        status: "UNVERIFIED",
        synthetic: true,
        source_ref: "notion:15#C-REG-01 (UNVERIFIED synthetic staging — awaiting Rijksoverheid RNI + Flextalent4U SOP)",
        policy_owner: "SYNTH-OWNER-OPS",
        approved_by: "SYNTH-OWNER-OPS",
        verified_at: null,
        review_by: "2027-03-08",
      },
      gdpr_compliance: { no_pii_request: true, no_medical_diagnosis: true, editable_in_desk_ui: true },
      eval_coverage: {
        positive_en_row_ids: ["Q-15", "Q-16"],
        personal_escalate_row_ids: ["P-15", "P-16"],
        non_en_notice_case_row_ids: ["L-08"],
      },
    },
    {
      topic_slug: "sick_report_procedure",
      card_id: "FAQ-SICK-PROCEDURE",
      intent: "sick_report_procedure",
      sup_id: "SUP-08",
      fallback_queue: "restricted_welfare",
      answer_mode: "verbatim_approved_card_only",
      answerable_scope: [
        "General how-to-report-sick procedure only (explicit procedural or hypothetical questions)",
        "Hypothetical questions about how to notify a coordinator if unable to attend a shift",
      ],
      personal_escalate_boundaries: [
        "Any present or actual personal sick report, health complaint, or shift absence (always private SUP-08 restricted_welfare with fixed zero-diagnosis summary)",
        "Any uncertain health/inability message or sick report containing a sensitive identifier",
      ],
      verbatim_text_en:
        "To report sick, message your coordinator before your shift starts so your shift can be covered. You only need to share work and shift details, never health details. If you need to report off work now, tell us you cannot come to your shift and a coordinator will follow up privately.",
      no_dead_promises: true,
      source_verification: {
        status: "UNVERIFIED",
        synthetic: true,
        source_ref: "notion:03#SUP-08 (UNVERIFIED synthetic staging — awaiting Flextalent4U sick-reporting SOP)",
        policy_owner: "SYNTH-OWNER-OPS",
        approved_by: "SYNTH-OWNER-OPS",
        verified_at: null,
        review_by: "2027-03-08",
      },
      gdpr_compliance: { no_pii_request: true, no_medical_diagnosis: true, editable_in_desk_ui: true },
      eval_coverage: {
        positive_en_row_ids: ["Q-17", "Q-18"],
        personal_escalate_row_ids: ["P-17", "P-18"],
        non_en_notice_case_row_ids: ["L-09"],
      },
    },
  ],
};

const Ajv2020 = Ajv2020Module as unknown as new (opts: Record<string, unknown>) => {
  compile: (schema: Record<string, unknown>) => ((data: unknown) => boolean) & { errors?: Array<{ instancePath?: string; message?: string }> };
};
const addFormats = addFormatsModule as unknown as (ajv: unknown) => void;
const knowledgePackSchema = JSON.parse(
  readFileSync(new URL("./knowledge-pack.v1.schema.json", import.meta.url), "utf8"),
) as Record<string, unknown>;
const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
const compiledValidator = ajv.compile(knowledgePackSchema);

export function validateKnowledgePack(pack: unknown): { ok: true } | { ok: false; errors: string[] } {
  const valid = compiledValidator(pack);
  if (valid) return { ok: true };
  return {
    ok: false,
    errors: (compiledValidator.errors ?? []).map((e) => `${e.instancePath || "/"}: ${e.message ?? "invalid"}`),
  };
}
