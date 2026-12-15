// FAQ improvement queue (Qwen fallback spec v2 §1, migration 0009). A question Qwen could not match to exactly one
// approved card is stored for the FAQ policy owner: question verbatim, language, date, near-miss card, reason.
// Nothing here changes a card: a person still approves any new card version. Not wired into routing yet.
import { randomUUID } from "node:crypto";
import type { Kysely, Transaction } from "kysely";
import type { Environment, PersistenceDatabase } from "../persistence/database.ts";
import { containsSensitiveIdentifier } from "../routing/route.ts";
import { normalizeForGdpr } from "./faq-store.ts";

/** Why no approved card was sent. The planner (src/core/ai/turn-plan.ts) builds the draft; this store keeps it. */
export type ImprovementReason =
  | "no_card_match"
  | "conflict"
  | "draft_language"
  | "no_card_in_language"
  | "second_clarification"
  | "rejected_model_output";

export interface ImprovementDraft {
  question: string;
  language: string;
  near_miss_card_id: string | null;
  reason: ImprovementReason;
}

const REASONS: ReadonlySet<ImprovementReason> = new Set([
  "no_card_match",
  "conflict",
  "draft_language",
  "no_card_in_language",
  "second_clarification",
  "rejected_model_output",
]);

export class ImprovementQueueRejected extends Error {}

// Identifier shapes:
// - 9 or more digits, however they are separated. A digit is any character the runtime's own Unicode data calls a
//   decimal digit (\p{Nd}, every script), or a code point it does not know yet (\p{Cn}): a digit set added in a later
//   Unicode version (Tolong Siki, Unicode 17) is unassigned here, so it counts. No range list is written down.
//   Anything that is not a letter or a digit separates: spaces, commas, dots, apostrophes, underscores, colons,
//   semicolons, dashes, slashes, brackets, plus signs, marks, symbols, emoji and invisible characters (BSN in any
//   grouping, phone numbers, account numbers). A letter or a word breaks the run.
// - IBAN-like: 2 letters + 2 digits, then 3 to 8 groups of 1-4 letters/digits, with 10 or more digits in all;
// - passport / ID-document-like: 2 letters, an optional separator, 6 letters/digits and a digit, with 4 or more digits.
// The digit rule is checked on the raw text AND on the text normalised like the FAQ GDPR guard (NFKC, every Unicode
// digit to ASCII): NFKC can turn a symbol into letters ("℡" → "TEL"), so the raw check keeps the store at least as
// strict as migration 0009's CHECK, which applies the same rule in SQL with PostgreSQL's own Unicode classes.
// Dates (15-12-2026), times (14:00) and card codes (A4) stay below these lines. Two numbers that reach 9 digits with
// only separators between them ("week 48 15-12-2026") are refused too: the safe side is a false refusal.
const DIGIT = String.raw`[\p{Nd}\p{Cn}]`;
const SEPARATOR = String.raw`[^\p{L}\p{Nl}\p{Nd}\p{Cn}]`;
const DIGIT_RUN = new RegExp(`${DIGIT}(?:${SEPARATOR}*${DIGIT}){8}`, "u");
const IBAN_LIKE = /\b[A-Z]{2}\d{2}(?:[\s.\-]?[A-Z0-9]{1,4}){3,8}\b/giu;
const DOCUMENT_LIKE = /\b[A-Z]{2}[\s-]?[A-Z0-9]{6}\d\b/giu;
const digits = (m: string) => (m.match(/\d/gu) ?? []).length;

export function identifierShaped(raw: string): boolean {
  const text = normalizeForGdpr(raw);
  if (DIGIT_RUN.test(raw) || DIGIT_RUN.test(text) || containsSensitiveIdentifier(text)) return true;
  for (const m of text.matchAll(IBAN_LIKE)) if (digits(m[0]) >= 10) return true;
  for (const m of text.matchAll(DOCUMENT_LIKE)) if (digits(m[0]) >= 4) return true;
  return false;
}

// System IDs are full of digits by design. Only genuine ones are set aside, as whole tokens: UUIDs (event and case
// IDs, made by randomUUID) and lowercase hex digests of exactly 24, 32 or 64 characters (the adapters' conv-, conv_waha_
// and conv_tg_ IDs) that hold no run of 9 or more digits ANYWHERE. A digest with such a run is not set aside: the run
// is checked like any other text and the ID is refused (about 1 in 10 genuine 24-character digests: the entry is
// skipped, the case still opens). Whatever is left must not carry an identifier (a conversation ID built from a phone
// number, for example).
const UUID = /(?<![0-9A-Za-z])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![0-9A-Za-z])/gu;
const HEX_DIGEST = /(?<![0-9A-Za-z])(?:[0-9a-f]{64}|[0-9a-f]{32}|[0-9a-f]{24})(?![0-9A-Za-z])/gu;
const NINE_DIGITS = /[0-9]{9}/u;

/** True when `id` is a system ID the queue may store: its shape, and nothing identifier-shaped once genuine IDs are set aside. */
export function isSystemId(id: unknown): id is string {
  if (typeof id !== "string" || !/^[A-Za-z0-9_:-]{1,160}$/u.test(id)) return false;
  const rest = id
    .replace(UUID, "x")
    .replace(HEX_DIGEST, (m) => (/[a-f]/u.test(m) && !NINE_DIGITS.test(m) ? "x" : m));
  return !identifierShaped(rest);
}

export interface ImprovementQueueInput {
  environment: Environment;
  conversation_id: string;
  source_event_id: string;
  /** Required: every entry belongs to the case that took the question. */
  case_id: string;
  draft: ImprovementDraft;
}

export interface ImprovementEntry {
  entry_id: string;
  environment: Environment;
  conversation_id: string;
  source_event_id: string;
  case_id: string;
  question: string;
  language: string;
  near_miss_card_id: string | null;
  reason: ImprovementReason;
  created_at: string;
}

/** Records one entry per inbound event. A replay of the same event returns the first entry and adds nothing. */
export async function recordImprovement(
  db: Kysely<PersistenceDatabase> | Transaction<PersistenceDatabase>,
  input: ImprovementQueueInput,
  nextId: () => string = randomUUID,
): Promise<{ status: "recorded" | "replay"; entry_id: string }> {
  // Every field is checked before anything is written.
  const { draft } = input;
  if (typeof input.case_id !== "string" || !input.case_id.trim()) throw new ImprovementQueueRejected("an entry needs its case");
  for (const [field, id] of [["case_id", input.case_id], ["conversation_id", input.conversation_id], ["source_event_id", input.source_event_id]] as const) {
    if (!isSystemId(id)) throw new ImprovementQueueRejected(`${field} is not a system ID`);
  }
  const question = typeof draft.question === "string" ? draft.question.trim() : "";
  if (!question || Array.from(question).length > 4096) throw new ImprovementQueueRejected("question must be 1 to 4096 characters");
  if (identifierShaped(draft.question)) throw new ImprovementQueueRejected("question contains an identifier-shaped value");
  if (!REASONS.has(draft.reason)) throw new ImprovementQueueRejected("unknown reason");
  if (typeof draft.language !== "string" || (!/^[a-z]{2}$/u.test(draft.language) && draft.language !== "unknown")) {
    throw new ImprovementQueueRejected("bad language");
  }
  if (draft.near_miss_card_id !== null &&
    (typeof draft.near_miss_card_id !== "string" || !/^FAQ-[A-Z0-9-]+$/u.test(draft.near_miss_card_id) || identifierShaped(draft.near_miss_card_id))) {
    throw new ImprovementQueueRejected("bad near-miss card id");
  }

  const entry_id = nextId();
  const inserted = await db
    .insertInto("faq_improvement_queue")
    .values({
      entry_id,
      environment: input.environment,
      conversation_id: input.conversation_id,
      source_event_id: input.source_event_id,
      case_id: input.case_id,
      question: draft.question,
      language: draft.language,
      near_miss_card_id: draft.near_miss_card_id,
      reason: draft.reason,
    })
    .onConflict((oc) => oc.columns(["environment", "source_event_id"]).doNothing())
    .returning("entry_id")
    .executeTakeFirst();
  if (inserted) return { status: "recorded", entry_id: inserted.entry_id };

  const existing = await db
    .selectFrom("faq_improvement_queue")
    .select("entry_id")
    .where("environment", "=", input.environment)
    .where("source_event_id", "=", input.source_event_id)
    .executeTakeFirstOrThrow();
  return { status: "replay", entry_id: existing.entry_id };
}

/** Newest first, for the FAQ policy owner's review. */
export async function listImprovements(
  db: Kysely<PersistenceDatabase>,
  environment: Environment,
  limit = 100,
): Promise<ImprovementEntry[]> {
  const rows = await db
    .selectFrom("faq_improvement_queue")
    .selectAll()
    .where("environment", "=", environment)
    .orderBy("created_at", "desc")
    .orderBy("entry_id")
    .limit(Math.max(1, Math.min(500, Math.trunc(limit))))
    .execute();
  return rows.map((r) => ({
    entry_id: r.entry_id,
    environment: r.environment,
    conversation_id: r.conversation_id,
    source_event_id: r.source_event_id,
    case_id: r.case_id,
    question: r.question,
    language: r.language,
    near_miss_card_id: r.near_miss_card_id,
    reason: r.reason as ImprovementReason,
    created_at: new Date(r.created_at as Date | string).toISOString(),
  }));
}
