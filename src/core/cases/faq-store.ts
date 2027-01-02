// Approved FAQ store, version history, conflict guard, GDPR minimisation, and manual JSON draft-only import.
// One table (faq_cards via migration 0005), validated strictly against frozen contracts/faq-card.schema.json.
// No live Notion API calls, no AI/LLM answering, no auto-approval on import.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import { sql, type Kysely } from "kysely";
import {
  evaluateFaqCardEligibility,
  getFaqExpiryStatus,
  resolveApprovedFaqByIntent,
  type FaqExpiryState,
  type FaqIneligibilityReason,
} from "../faq/faq-resolver.ts";
import type { ClassifierTopic } from "../ai/model-provider.ts";
import { getAllowedTopicsForIntent, isIntentRegisteredInTopicRegistry } from "../faq/topic-card-registry.ts";
import {
  migrateFaqCards,
  type CaseQueue,
  type Environment,
  type FaqStatus,
  type PersistenceDatabase,
} from "../persistence/database.ts";

const require = createRequire(import.meta.url);
const sharedFaqGdpr = require("../../../desk/faq-gdpr-rules.cjs") as {
  normalizeForGdpr: (raw: string) => string;
  findFaqUrlParamGdprViolation: (
    urlCardId: string,
    urlLocale: string,
  ) => { field: string; kind: string; reason: string } | null;
  findFaqGdprViolation: (card: {
    card_id: string;
    intent: string;
    locale?: string | null;
    text: string;
    aliases?: readonly string[];
    policy_owner?: string | null;
    approved_by?: string | null;
    source_ref?: string | null;
  }) => { field: string; kind: string; reason: string } | null;
};

export interface FaqCardContract {
  card_id: string;
  sup_id: string;
  intent: string;
  version: number;
  locale: string;
  status: FaqStatus;
  environment: Environment;
  text: string;
  aliases?: string[];
  policy_owner: string | null;
  approved_by: string | null;
  source_ref: string;
  effective_from: string;
  review_by: string;
  fallback_queue: CaseQueue;
  synthetic: boolean;
}

export interface FaqCardRecord extends FaqCardContract {
  aliases: string[];
  is_current: boolean;
  updated_by: string;
  created_at: string;
  updated_at: string;
}

export interface FaqCardListItem extends FaqCardRecord {
  conflict: boolean;
  conflicting_card_ids: string[];
  history_count: number;
  expiry_status: FaqExpiryState;
  days_until_review: number | null;
  topic_registry_registered: boolean;
  allowed_topics: readonly ClassifierTopic[];
}

export interface FaqConflictSummary {
  environment: Environment;
  intent: string;
  locale: string;
  card_ids: string[];
}

export type ApprovedFaqServeResult =
  | { outcome: "served"; card: FaqCardRecord }
  | { outcome: "none"; card: null; reason?: FaqIneligibilityReason }
  | { outcome: "conflict"; card: null; conflicting_card_ids: string[] };

export class FaqStoreError extends Error {
  readonly code: string;
  readonly httpStatus: number;
  readonly details?: Record<string, unknown>;

  constructor(code: string, httpStatus: number, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "FaqStoreError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = details;
  }
}

const VALID_STATUSES = new Set<FaqStatus>(["draft", "approved", "retired"]);
const VALID_QUEUES = new Set<CaseQueue>(["intake", "operations", "payroll", "safety", "restricted_welfare"]);
const CARD_ID_PATTERN = /^FAQ-[A-Z0-9-]+$/;
const DATE_YMD = /^\d{4}-\d{2}-\d{2}$/;

const faqCardSchema = JSON.parse(
  readFileSync(new URL("../../../contracts/faq-card.schema.json", import.meta.url), "utf8"),
) as Record<string, unknown>;
const addFormats = addFormatsModule as unknown as (ajv: Ajv2020) => Ajv2020;
const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
const validateFaqCardSchema = ajv.compile(faqCardSchema);

// Single canonical GDPR minimisation rule engine shared with Staff Desk UI (desk/faq-gdpr-rules.cjs).
export const normalizeForGdpr = sharedFaqGdpr.normalizeForGdpr;

export function validateFaqUrlParamsPreLookup(urlCardId: string, urlLocale: string): void {
  const violation = sharedFaqGdpr.findFaqUrlParamGdprViolation(urlCardId, urlLocale);
  if (violation) {
    throw new FaqStoreError(
      "gdpr_violation",
      400,
      `GDPR minimisation violation in ${violation.field}: ${violation.reason}.`,
      { violation: violation.kind, field: violation.field },
    );
  }
}

export function validateFaqGdpr(card: {
  card_id: string;
  sup_id: string;
  intent: string;
  locale?: string | null;
  text: string;
  aliases?: readonly string[];
  policy_owner?: string | null;
  approved_by?: string | null;
  source_ref?: string | null;
}): void {
  const violation = sharedFaqGdpr.findFaqGdprViolation(card);
  if (violation) {
    throw new FaqStoreError(
      "gdpr_violation",
      400,
      `GDPR minimisation violation in ${violation.field}: ${violation.reason}.`,
      { violation: violation.kind, field: violation.field },
    );
  }
}

export async function ensureFaqCardsTable(db: Kysely<PersistenceDatabase>): Promise<void> {
  const check = await sql<{ exists: boolean }>`
    SELECT to_regclass('public.faq_cards') IS NOT NULL AS exists
  `.execute(db);
  if (!check.rows[0]?.exists) {
    await migrateFaqCards(db, "up");
  }
}

interface RawFaqRow {
  environment: Environment;
  card_id: string;
  sup_id: string;
  intent: string;
  version: number;
  locale: string;
  status: FaqStatus;
  text: string;
  aliases: string[];
  policy_owner: string | null;
  approved_by: string | null;
  source_ref: string;
  effective_from: string;
  review_by: string;
  fallback_queue: CaseQueue;
  synthetic: boolean;
  is_current: boolean;
  updated_by: string;
  created_at: string;
  updated_at: string;
}

function normalizeRow(r: RawFaqRow): FaqCardRecord {
  return {
    environment: r.environment,
    card_id: r.card_id,
    sup_id: r.sup_id,
    intent: r.intent,
    version: Number(r.version),
    locale: r.locale,
    status: r.status,
    text: r.text,
    aliases: Array.isArray(r.aliases) ? r.aliases : [],
    policy_owner: r.policy_owner,
    approved_by: r.approved_by,
    source_ref: r.source_ref,
    effective_from: r.effective_from,
    review_by: r.review_by,
    fallback_queue: r.fallback_queue,
    synthetic: Boolean(r.synthetic),
    is_current: Boolean(r.is_current),
    updated_by: r.updated_by,
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

function toContractObject(card: FaqCardContract): FaqCardContract {
  return {
    card_id: card.card_id,
    sup_id: card.sup_id,
    intent: card.intent,
    version: card.version,
    locale: card.locale,
    status: card.status,
    environment: card.environment,
    text: card.text,
    ...(card.aliases !== undefined ? { aliases: card.aliases } : {}),
    policy_owner: card.policy_owner,
    approved_by: card.approved_by,
    source_ref: card.source_ref,
    effective_from: card.effective_from,
    review_by: card.review_by,
    fallback_queue: card.fallback_queue,
    synthetic: card.synthetic,
  };
}

export function detectFaqConflicts(cards: readonly FaqCardRecord[]): FaqConflictSummary[] {
  const byIntentLocale = new Map<string, FaqCardRecord[]>();
  for (const c of cards) {
    if (!c.is_current || c.status !== "approved") continue;
    const key = `${c.environment}\n${c.intent}\n${c.locale}`;
    const list = byIntentLocale.get(key) ?? [];
    list.push(c);
    byIntentLocale.set(key, list);
  }
  const conflicts: FaqConflictSummary[] = [];
  for (const list of byIntentLocale.values()) {
    if (list.length > 1) {
      const sortedIds = list.map((c) => c.card_id).sort();
      conflicts.push({
        environment: list[0]!.environment,
        intent: list[0]!.intent,
        locale: list[0]!.locale,
        card_ids: sortedIds,
      });
    }
  }
  return conflicts.sort((a, b) => `${a.intent}:${a.locale}`.localeCompare(`${b.intent}:${b.locale}`));
}

export async function listFaqCards(
  db: Kysely<PersistenceDatabase>,
  environment: Environment,
  options: { now?: Date } = {},
): Promise<{
  cards: FaqCardListItem[];
  conflicts: FaqConflictSummary[];
  servable_count: number;
  total_count: number;
  expiring_soon_count: number;
  expired_count: number;
}> {
  await ensureFaqCardsTable(db);
  const evaluationNow = options.now ?? new Date();
  const currentRes = await sql<RawFaqRow>`
    SELECT
      environment, card_id, sup_id, intent, version, locale, status, text, aliases,
      policy_owner, approved_by, source_ref,
      effective_from::text AS effective_from,
      review_by::text AS review_by,
      fallback_queue, synthetic, is_current, updated_by,
      created_at::text AS created_at,
      updated_at::text AS updated_at
    FROM faq_cards
    WHERE environment = ${environment} AND is_current = true
    ORDER BY intent ASC, locale ASC, card_id ASC
  `.execute(db);

  const histRes = await sql<{ card_id: string; locale: string; cnt: string }>`
    SELECT card_id, locale, COUNT(*)::text AS cnt
    FROM faq_cards
    WHERE environment = ${environment}
    GROUP BY card_id, locale
  `.execute(db);
  const histCounts = new Map(histRes.rows.map((r) => [`${r.card_id}\n${r.locale}`, Number(r.cnt)]));

  const current = currentRes.rows.map(normalizeRow);
  const conflicts = detectFaqConflicts(current);
  const conflictMap = new Map(conflicts.map((c) => [`${c.intent}\n${c.locale}`, c.card_ids]));

  const cards: FaqCardListItem[] = current.map((c) => {
    const groupIds = c.status === "approved" ? conflictMap.get(`${c.intent}\n${c.locale}`) : undefined;
    const isConflict = Boolean(groupIds && groupIds.length > 1);
    const expiry = getFaqExpiryStatus(c, evaluationNow);
    const allowedTopics = getAllowedTopicsForIntent(c.intent);
    return {
      ...c,
      conflict: isConflict,
      conflicting_card_ids: isConflict ? groupIds!.filter((id) => id !== c.card_id) : [],
      history_count: histCounts.get(`${c.card_id}\n${c.locale}`) ?? 1,
      expiry_status: expiry.status,
      days_until_review: expiry.days_until_review,
      topic_registry_registered: isIntentRegisteredInTopicRegistry(c.intent),
      allowed_topics: allowedTopics ?? [],
    };
  });

  const servable_count = cards.filter(
    (c) =>
      !c.conflict &&
      evaluateFaqCardEligibility(c, { now: evaluationNow, environment, requireSynthetic: false }).eligible,
  ).length;
  const expiring_soon_count = cards.filter(
    (c) => c.status === "approved" && c.expiry_status === "expiring_soon",
  ).length;
  const expired_count = cards.filter(
    (c) => c.status === "approved" && c.expiry_status === "expired",
  ).length;
  return {
    cards,
    conflicts,
    servable_count,
    total_count: cards.length,
    expiring_soon_count,
    expired_count,
  };
}

export async function getFaqCardHistory(
  db: Kysely<PersistenceDatabase>,
  lookup: { environment: Environment; card_id: string; locale: string },
): Promise<FaqCardRecord[]> {
  await ensureFaqCardsTable(db);
  const res = await sql<RawFaqRow>`
    SELECT
      environment, card_id, sup_id, intent, version, locale, status, text, aliases,
      policy_owner, approved_by, source_ref,
      effective_from::text AS effective_from,
      review_by::text AS review_by,
      fallback_queue, synthetic, is_current, updated_by,
      created_at::text AS created_at,
      updated_at::text AS updated_at
    FROM faq_cards
    WHERE environment = ${lookup.environment}
      AND card_id = ${lookup.card_id}
      AND locale = ${lookup.locale}
    ORDER BY version DESC
  `.execute(db);
  return res.rows.map(normalizeRow);
}

/**
 * Approved-only serving guard (delegates to single shared faq-resolver.ts):
 *   - Draft, retired, and expired/inactive cards are NEVER returned.
 *   - Conflicting approved cards (same environment + intent + locale) FAIL CLOSED (never auto-picked).
 */
export async function getApprovedFaqAnswer(
  db: Kysely<PersistenceDatabase>,
  lookup: { environment: Environment; intent: string; locale: string; now?: Date },
): Promise<ApprovedFaqServeResult> {
  await ensureFaqCardsTable(db);
  const res = await sql<RawFaqRow>`
    SELECT
      environment, card_id, sup_id, intent, version, locale, status, text, aliases,
      policy_owner, approved_by, source_ref,
      effective_from::text AS effective_from,
      review_by::text AS review_by,
      fallback_queue, synthetic, is_current, updated_by,
      created_at::text AS created_at,
      updated_at::text AS updated_at
    FROM faq_cards
    WHERE environment = ${lookup.environment}
      AND intent = ${lookup.intent}
      AND locale = ${lookup.locale}
      AND is_current = true
      AND status = 'approved'
    ORDER BY card_id ASC
  `.execute(db);

  const normalizedRows = res.rows.map(normalizeRow);
  const resolved = resolveApprovedFaqByIntent(normalizedRows, {
    environment: lookup.environment,
    intent: lookup.intent,
    locale: lookup.locale,
    now: lookup.now ?? new Date(),
    requireSynthetic: false,
    allowSickProcedure: false,
  });

  if (resolved.outcome === "served") {
    return { outcome: "served", card: resolved.card };
  }
  if (resolved.outcome === "conflict") {
    return {
      outcome: "conflict",
      card: null,
      conflicting_card_ids: resolved.conflicting_card_ids,
    };
  }
  if (resolved.outcome === "ineligible") {
    return { outcome: "none", card: null, reason: resolved.reason };
  }
  return { outcome: "none", card: null };
}

export async function listServableApprovedFaqs(
  db: Kysely<PersistenceDatabase>,
  environment: Environment,
  options: { now?: Date } = {},
): Promise<FaqCardListItem[]> {
  const evaluationNow = options.now ?? new Date();
  const { cards } = await listFaqCards(db, environment, { now: evaluationNow });
  return cards.filter(
    (c) =>
      !c.conflict &&
      evaluateFaqCardEligibility(c, { now: evaluationNow, environment, requireSynthetic: false }).eligible,
  );
}

/**
 * Loads current FAQ cards strictly scoped to the requested environment from PostgreSQL
 * for inbound routing (never returns cards from another environment).
 */
export async function listRoutingFaqCards(
  db: Kysely<PersistenceDatabase>,
  environment: Environment,
): Promise<FaqCardRecord[]> {
  const { cards } = await listFaqCards(db, environment);
  return cards;
}

export interface UpdateFaqCardInput {
  environment: Environment;
  card_id: string;
  locale: string;
  actor: string;
  /** Optional card_id supplied in request body — validated (GDPR + schema + match) before any write. */
  requested_card_id?: unknown;
  /** Optional locale supplied in request body — validated (GDPR + match) before any write. */
  requested_locale?: unknown;
  /** Optional intent supplied in request body — validated (GDPR + schema) before any write. */
  intent?: unknown;
  /** Optional source_ref supplied in request body — validated (GDPR + schema) before any write. */
  source_ref?: unknown;
  text?: string;
  status?: FaqStatus;
  policy_owner?: string | null;
  approved_by?: string | null;
  review_by?: string;
  fallback_queue?: CaseQueue;
  aliases?: string[];
  at?: string;
}

function cleanOptionalOwner(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  if (typeof val !== "string") {
    throw new FaqStoreError("invalid_input", 400, "Owner fields must be strings or null.");
  }
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export async function updateFaqCard(
  db: Kysely<PersistenceDatabase>,
  input: UpdateFaqCardInput,
): Promise<FaqCardRecord> {
  // Pre-lookup GDPR guard: reject prohibited values in URL :cardId / :locale
  // (and supplied non-carve-out body fields) BEFORE any database read or write.
  // Exact canonical "FAQ-BSN" proceeds to full candidate-card educational-template validation below.
  validateFaqUrlParamsPreLookup(input.card_id, input.locale);
  if (typeof input.requested_locale === "string" && input.requested_locale.trim()) {
    validateFaqGdpr({ card_id: "", sup_id: "", intent: "", locale: input.requested_locale, text: "" });
  }
  if (typeof input.requested_card_id === "string" && input.requested_card_id.trim()) {
    if (normalizeForGdpr(input.requested_card_id) !== "FAQ-BSN") {
      validateFaqGdpr({ card_id: input.requested_card_id, sup_id: "", intent: "", text: "" });
    }
  }
  const isCanonicalBsnCard = normalizeForGdpr(input.card_id) === "FAQ-BSN";
  if (!isCanonicalBsnCard) {
    validateFaqGdpr({
      card_id: input.card_id,
      sup_id: "",
      intent: typeof input.intent === "string" ? input.intent : "",
      locale: input.locale,
      text: typeof input.text === "string" ? input.text : "",
      aliases: Array.isArray(input.aliases)
        ? input.aliases.filter((a): a is string => typeof a === "string")
        : undefined,
      policy_owner: typeof input.policy_owner === "string" ? input.policy_owner : null,
      approved_by: typeof input.approved_by === "string" ? input.approved_by : null,
      source_ref: typeof input.source_ref === "string" ? input.source_ref : null,
    });
  } else {
    // Even for FAQ-BSN, policy_owner / approved_by / source_ref NEVER have any BSN carve-out.
    validateFaqGdpr({
      card_id: "",
      sup_id: "",
      intent: "",
      locale: input.locale,
      text: "",
      policy_owner: typeof input.policy_owner === "string" ? input.policy_owner : null,
      approved_by: typeof input.approved_by === "string" ? input.approved_by : null,
      source_ref: typeof input.source_ref === "string" ? input.source_ref : null,
    });
  }

  await ensureFaqCardsTable(db);
  const nowIso = input.at ?? new Date().toISOString();

  return db.transaction().execute(async (trx) => {
    const curRes = await sql<RawFaqRow>`
      SELECT
        environment, card_id, sup_id, intent, version, locale, status, text, aliases,
        policy_owner, approved_by, source_ref,
        effective_from::text AS effective_from,
        review_by::text AS review_by,
        fallback_queue, synthetic, is_current, updated_by,
        created_at::text AS created_at,
        updated_at::text AS updated_at
      FROM faq_cards
      WHERE environment = ${input.environment}
        AND card_id = ${input.card_id}
        AND locale = ${input.locale}
        AND is_current = true
      FOR UPDATE
    `.execute(trx);

    const currentRow = curRes.rows[0];
    if (!currentRow) {
      throw new FaqStoreError("not_found", 404, "FAQ card not found.");
    }
    const current = normalizeRow(currentRow);

    // Blocker 1 (Round 2): Validate supplied body card_id / intent / source_ref BEFORE any write
    // (never silently drop them and persist other fields).
    let checkedCardId = current.card_id;
    if (input.requested_card_id !== undefined) {
      if (typeof input.requested_card_id !== "string" || !input.requested_card_id.trim()) {
        throw new FaqStoreError("invalid_card_id", 400, "card_id must be a non-empty string matching ^FAQ-[A-Z0-9-]+$.");
      }
      checkedCardId = input.requested_card_id.trim();
    }

    let checkedLocale = current.locale;
    if (input.requested_locale !== undefined) {
      if (typeof input.requested_locale !== "string" || !input.requested_locale.trim()) {
        throw new FaqStoreError("invalid_locale", 400, "locale must be a non-empty string.");
      }
      checkedLocale = input.requested_locale.trim();
    }

    let nextIntent = current.intent;
    if (input.intent !== undefined) {
      if (typeof input.intent !== "string" || !input.intent.trim()) {
        throw new FaqStoreError("invalid_intent", 400, "intent must be a non-empty string.");
      }
      nextIntent = input.intent.trim();
    }

    let nextSourceRef = current.source_ref;
    if (input.source_ref !== undefined) {
      if (typeof input.source_ref !== "string" || !input.source_ref.trim()) {
        throw new FaqStoreError("invalid_source_ref", 400, "source_ref must be a non-empty string.");
      }
      nextSourceRef = input.source_ref.trim();
    }

    const nextStatus = input.status ?? current.status;
    if (!VALID_STATUSES.has(nextStatus)) {
      throw new FaqStoreError("invalid_status", 400, "Status must be draft, approved, or retired.");
    }
    const nextText = input.text !== undefined ? input.text : current.text;
    if (typeof nextText !== "string" || !nextText.trim() || nextText.length > 1024) {
      throw new FaqStoreError("invalid_text", 400, "FAQ text must be a non-empty string up to 1024 characters.");
    }
    const nextPolicyOwner =
      input.policy_owner !== undefined ? cleanOptionalOwner(input.policy_owner) : current.policy_owner;
    const nextApprovedBy =
      input.approved_by !== undefined ? cleanOptionalOwner(input.approved_by) : current.approved_by;
    const nextReviewBy = input.review_by !== undefined ? input.review_by.trim() : current.review_by;
    if (!DATE_YMD.test(nextReviewBy)) {
      throw new FaqStoreError("invalid_date", 400, "review_by must be a valid YYYY-MM-DD date.");
    }
    const nextFallbackQueue = input.fallback_queue ?? current.fallback_queue;
    if (!VALID_QUEUES.has(nextFallbackQueue)) {
      throw new FaqStoreError("invalid_queue", 400, "Invalid fallback_queue.");
    }
    const nextAliases =
      input.aliases !== undefined
        ? input.aliases.filter((a) => typeof a === "string" && a.trim().length > 0).map((a) => a.trim())
        : current.aliases;

    // Requirement 8 + Round 2-4 GDPR minimisation enforced on ALL fields (including
    // supplied card_id, locale, intent, source_ref, text, aliases, policy_owner, approved_by) BEFORE any DB write.
    validateFaqGdpr({
      card_id: checkedCardId,
      sup_id: current.sup_id,
      intent: nextIntent,
      locale: checkedLocale,
      text: nextText,
      aliases: nextAliases,
      policy_owner: nextPolicyOwner,
      approved_by: nextApprovedBy,
      source_ref: nextSourceRef,
    });

    if (input.requested_card_id !== undefined) {
      if (!CARD_ID_PATTERN.test(checkedCardId)) {
        throw new FaqStoreError("invalid_card_id", 400, "card_id must match frozen schema pattern ^FAQ-[A-Z0-9-]+$.");
      }
      if (checkedCardId !== current.card_id) {
        throw new FaqStoreError("invalid_card_id", 400, "card_id in body must match the target card_id.");
      }
    }

    if (input.requested_locale !== undefined && checkedLocale !== current.locale) {
      throw new FaqStoreError("invalid_locale", 400, "locale in body must match the target locale.");
    }

    // Requirement 2: Approving REQUIRES both policy_owner and approved_by non-empty strings.
    if (nextStatus === "approved" && (!nextPolicyOwner || !nextApprovedBy)) {
      throw new FaqStoreError(
        "approval_metadata_required",
        400,
        "Approving an FAQ card requires both policy_owner and approved_by to be set.",
      );
    }

    // Requirement 5: Conflict guard — block saving as approved if another current approved card shares intent + locale.
    if (nextStatus === "approved") {
      const peers = await sql<{ card_id: string }>`
        SELECT card_id
        FROM faq_cards
        WHERE environment = ${current.environment}
          AND intent = ${nextIntent}
          AND locale = ${current.locale}
          AND is_current = true
          AND status = 'approved'
          AND card_id <> ${current.card_id}
        ORDER BY card_id ASC
        FOR UPDATE
      `.execute(trx);
      if (peers.rows.length > 0) {
        const peerIds = peers.rows.map((p) => p.card_id);
        throw new FaqStoreError(
          "faq_conflict",
          409,
          `Conflict: another approved FAQ card already exists for ${nextIntent} (${current.locale}): ${peerIds.join(", ")}. Retire the conflicting card first.`,
          { conflicting_card_ids: peerIds },
        );
      }
    }

    // Requirement 3: Bump version by +1 on every approved edit (or approval/retirement of an approved card),
    // keeping old version intact in history — never overwritten in place.
    const mustBumpVersion = current.status === "approved" || nextStatus === "approved";
    const nextVersion = mustBumpVersion ? current.version + 1 : current.version;

    const candidateContract = toContractObject({
      card_id: current.card_id,
      sup_id: current.sup_id,
      intent: nextIntent,
      version: nextVersion,
      locale: current.locale,
      status: nextStatus,
      environment: current.environment,
      text: nextText,
      aliases: nextAliases,
      policy_owner: nextPolicyOwner,
      approved_by: nextApprovedBy,
      source_ref: nextSourceRef,
      effective_from: current.effective_from,
      review_by: nextReviewBy,
      fallback_queue: nextFallbackQueue,
      synthetic: current.synthetic,
    });
    if (!validateFaqCardSchema(candidateContract)) {
      throw new FaqStoreError("schema_validation_failed", 400, "FAQ card violates frozen faq-card.schema.json.", {
        schema_errors: validateFaqCardSchema.errors ?? [],
      });
    }

    if (mustBumpVersion) {
      await sql`
        UPDATE faq_cards
        SET is_current = false
        WHERE environment = ${current.environment}
          AND card_id = ${current.card_id}
          AND locale = ${current.locale}
          AND version = ${current.version}
      `.execute(trx);

      const ins = await sql<RawFaqRow>`
        INSERT INTO faq_cards (
          environment, card_id, sup_id, intent, version, locale, status, text, aliases,
          policy_owner, approved_by, source_ref, effective_from, review_by, fallback_queue,
          synthetic, is_current, updated_by, created_at, updated_at
        )
        VALUES (
          ${current.environment}, ${current.card_id}, ${current.sup_id}, ${nextIntent},
          ${nextVersion}, ${current.locale}, ${nextStatus}, ${nextText}, ${nextAliases},
          ${nextPolicyOwner}, ${nextApprovedBy}, ${nextSourceRef},
          ${current.effective_from}::date, ${nextReviewBy}::date, ${nextFallbackQueue},
          ${current.synthetic}, true, ${input.actor}, ${nowIso}::timestamptz, ${nowIso}::timestamptz
        )
        RETURNING
          environment, card_id, sup_id, intent, version, locale, status, text, aliases,
          policy_owner, approved_by, source_ref,
          effective_from::text AS effective_from,
          review_by::text AS review_by,
          fallback_queue, synthetic, is_current, updated_by,
          created_at::text AS created_at,
          updated_at::text AS updated_at
      `.execute(trx);
      return normalizeRow(ins.rows[0]!);
    }

    const upd = await sql<RawFaqRow>`
      UPDATE faq_cards
      SET
        intent = ${nextIntent},
        source_ref = ${nextSourceRef},
        status = ${nextStatus},
        text = ${nextText},
        aliases = ${nextAliases},
        policy_owner = ${nextPolicyOwner},
        approved_by = ${nextApprovedBy},
        review_by = ${nextReviewBy}::date,
        fallback_queue = ${nextFallbackQueue},
        updated_by = ${input.actor},
        updated_at = ${nowIso}::timestamptz
      WHERE environment = ${current.environment}
        AND card_id = ${current.card_id}
        AND locale = ${current.locale}
        AND version = ${current.version}
      RETURNING
        environment, card_id, sup_id, intent, version, locale, status, text, aliases,
        policy_owner, approved_by, source_ref,
        effective_from::text AS effective_from,
        review_by::text AS review_by,
        fallback_queue, synthetic, is_current, updated_by,
        created_at::text AS created_at,
        updated_at::text AS updated_at
    `.execute(trx);
    return normalizeRow(upd.rows[0]!);
  });
}

/**
 * Manual Notion Sync v1 (offline JSON file import):
 *   - Validates EVERY card against frozen contracts/faq-card.schema.json + GDPR rules.
 *   - Rejects the WHOLE file if ANY card fails (zero partial imports).
 *   - Imports ONLY as status='draft' with approved_by=null (never auto-approves).
 */
export async function importFaqCardsJson(
  db: Kysely<PersistenceDatabase>,
  input: {
    rawJson: string | unknown;
    environment: Environment;
    actor: string;
    at?: string;
  },
): Promise<{ imported: FaqCardRecord[]; count: number }> {
  await ensureFaqCardsTable(db);
  const nowIso = input.at ?? new Date().toISOString();

  let parsed: unknown;
  if (typeof input.rawJson === "string") {
    try {
      parsed = JSON.parse(input.rawJson);
    } catch {
      throw new FaqStoreError("invalid_json", 400, "Import file is not valid JSON.");
    }
  } else {
    parsed = input.rawJson;
  }

  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new FaqStoreError("invalid_import_shape", 400, "Import JSON must be a non-empty array of FAQ cards.");
  }

  const seenKeys = new Set<string>();
  const validated: FaqCardContract[] = [];
  const errors: Array<{ index: number; error: string; code?: string }> = [];

  for (let i = 0; i < parsed.length; i += 1) {
    const item = parsed[i];
    if (!validateFaqCardSchema(item)) {
      const msg = (validateFaqCardSchema.errors ?? []).map((e) => `${e.instancePath || "/"} ${e.message ?? "invalid"}`).join("; ");
      errors.push({ index: i, error: `Schema invalid: ${msg}`, code: "import_validation_failed" });
      continue;
    }
    const card = item as unknown as FaqCardContract;
    if (!card.text.trim()) {
      errors.push({ index: i, error: "FAQ text must not be blank.", code: "import_validation_failed" });
      continue;
    }
    if (card.environment !== input.environment) {
      errors.push({
        index: i,
        error: `Environment mismatch: card is '${card.environment}' but desk is '${input.environment}'.`,
        code: "import_validation_failed",
      });
      continue;
    }
    try {
      validateFaqGdpr(card);
    } catch (err) {
      errors.push({
        index: i,
        error: err instanceof Error ? err.message : "GDPR violation",
        code: err instanceof FaqStoreError ? err.code : "gdpr_violation",
      });
      continue;
    }
    const key = `${card.card_id}\n${card.locale}`;
    if (seenKeys.has(key)) {
      errors.push({ index: i, error: "Duplicate card_id and locale in import file.", code: "import_validation_failed" });
      continue;
    }
    seenKeys.add(key);
    validated.push(card);
  }

  if (errors.length > 0) {
    const allGdpr = errors.every((e) => e.code === "gdpr_violation");
    throw new FaqStoreError(
      allGdpr ? "gdpr_violation" : "import_validation_failed",
      400,
      `Import rejected whole file (${errors.length} card error(s)): ${errors[0]!.error}`,
      { errors },
    );
  }

  return db.transaction().execute(async (trx) => {
    const imported: FaqCardRecord[] = [];
    for (const card of validated) {
      const existingRes = await sql<{ version: number }>`
        SELECT version
        FROM faq_cards
        WHERE environment = ${input.environment}
          AND card_id = ${card.card_id}
          AND locale = ${card.locale}
          AND is_current = true
        FOR UPDATE
      `.execute(trx);

      const existing = existingRes.rows[0];
      let nextVersion = 1;
      if (existing) {
        nextVersion = Number(existing.version) + 1;
        await sql`
          UPDATE faq_cards
          SET is_current = false
          WHERE environment = ${input.environment}
            AND card_id = ${card.card_id}
            AND locale = ${card.locale}
            AND version = ${existing.version}
        `.execute(trx);
      }

      const aliases = Array.isArray(card.aliases) ? card.aliases : [];
      // Force status = 'draft' and approved_by = null on import — NEVER auto-approve!
      const ins = await sql<RawFaqRow>`
        INSERT INTO faq_cards (
          environment, card_id, sup_id, intent, version, locale, status, text, aliases,
          policy_owner, approved_by, source_ref, effective_from, review_by, fallback_queue,
          synthetic, is_current, updated_by, created_at, updated_at
        )
        VALUES (
          ${input.environment}, ${card.card_id}, ${card.sup_id}, ${card.intent},
          ${nextVersion}, ${card.locale}, 'draft', ${card.text}, ${aliases},
          ${card.policy_owner}, NULL, ${card.source_ref},
          ${card.effective_from}::date, ${card.review_by}::date, ${card.fallback_queue},
          ${card.synthetic}, true, ${input.actor}, ${nowIso}::timestamptz, ${nowIso}::timestamptz
        )
        RETURNING
          environment, card_id, sup_id, intent, version, locale, status, text, aliases,
          policy_owner, approved_by, source_ref,
          effective_from::text AS effective_from,
          review_by::text AS review_by,
          fallback_queue, synthetic, is_current, updated_by,
          created_at::text AS created_at,
          updated_at::text AS updated_at
      `.execute(trx);
      imported.push(normalizeRow(ins.rows[0]!));
    }
    return { imported, count: imported.length };
  });
}
