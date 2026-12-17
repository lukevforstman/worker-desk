// Approved FAQ store, version history, conflict guard, GDPR minimisation, and manual JSON draft-only import.
// One table (faq_cards via migration 0005), validated strictly against frozen contracts/faq-card.schema.json.
// No live Notion API calls, no AI/LLM answering, no auto-approval on import.
import { readFileSync } from "node:fs";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import { sql, type Kysely } from "kysely";
import {
  migrateFaqCards,
  type CaseQueue,
  type Environment,
  type FaqStatus,
  type PersistenceDatabase,
} from "../persistence/database.ts";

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
}

export interface FaqConflictSummary {
  environment: Environment;
  intent: string;
  locale: string;
  card_ids: string[];
}

export type ApprovedFaqServeResult =
  | { outcome: "served"; card: FaqCardRecord }
  | { outcome: "none"; card: null }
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

const MONTH_NAMES =
  "(?:january|januari|jan\\.?|february|februari|feb\\.?|march|maart|mar\\.?|mrt\\.?|april|apr\\.?|may|mei|june|juni|jun\\.?|july|juli|jul\\.?|august|augustus|aug\\.?|september|sept\\.?|sep\\.?|october|oktober|oct\\.?|okt\\.?|november|nov\\.?|december|dec\\.?)";

const ORDINAL_DAY = "(?:0?[1-9]|[12]\\d|3[01])(?:st|nd|rd|th|de|ste|e)?";

const SPELLED_MONTH_DOB_RE = new RegExp(
  `\\b${ORDINAL_DAY}(?:[\\s,./-]+(?:of|van)[\\s,./-]+|[\\s,./-]+)${MONTH_NAMES}[\\s,./-]+(?:19|20)\\d{2}\\b` +
    `|\\b${MONTH_NAMES}(?:[\\s,./-]+the[\\s,./-]+|[\\s,./-]+)${ORDINAL_DAY}[\\s,./-]+(?:19|20)\\d{2}\\b` +
    `|\\b(?:19|20)\\d{2}[\\s,./-]+${MONTH_NAMES}[\\s,./-]+${ORDINAL_DAY}\\b`,
  "i",
);

const GDPR_RULES: ReadonlyArray<{ kind: string; pattern: RegExp; reason: string }> = [
  { kind: "bsn", pattern: /\b(bsn|burgerservicenummer)\b/i, reason: "BSN reference is forbidden" },
  { kind: "bsn", pattern: /(?<!\d)(?:\d[-.\s]?){9}(?!\d)/, reason: "BSN-like 9-digit number is forbidden" },
  { kind: "iban", pattern: /\biban\b/i, reason: "IBAN reference is forbidden" },
  { kind: "iban", pattern: /\b[A-Z]{2}\s?\d{2}(?:[\s-]?[A-Z0-9]{2,4}){3,7}\b/i, reason: "IBAN-like account number is forbidden" },
  { kind: "dob", pattern: /\b(date\s+of\s+birth|dob|geboortedatum|born\s+on|geboren\s+op)\b/i, reason: "Date of birth reference is forbidden" },
  {
    kind: "dob",
    pattern: /\b(?:19|20)\d{2}[-/.]\d{1,2}[-/.]\d{1,2}\b|\b\d{1,2}[-/.]\d{1,2}[-/.](?:19|20)\d{2}\b/,
    reason: "Date of birth pattern (1900-2099) is forbidden",
  },
  {
    kind: "dob",
    pattern: SPELLED_MONTH_DOB_RE,
    reason: "Spelled-out month birth date (EN/NL, 1900-2099) is forbidden",
  },
  { kind: "exact_address", pattern: /\b[1-9]\d{3}\s?[A-Z]{2}\b/, reason: "Exact postal code/address is forbidden" },
  {
    kind: "exact_address",
    pattern:
      /\b(?:[A-Za-z]{2,}\s+)?[A-Za-z]{2,}(?:straat|laan|weg|plein|gracht|dijk|kade|singel|hof|steeg)\s+\d+[A-Za-z]?\b|\b[A-Za-z]{2,}(?:[\s-][A-Za-z]{2,}){0,2}\s+(?:street|st|road|rd|avenue|ave|lane|ln|drive|dr|boulevard|blvd)\s+\d+[A-Za-z]?\b/i,
    reason: "Exact street-name-first address is forbidden",
  },
  {
    kind: "exact_address",
    pattern:
      /\b\d+[A-Za-z]?\s+[A-Za-z]{2,}(?:[\s-][A-Za-z]{2,}){0,2}(?:straat|laan|weg|plein|gracht|dijk|kade|singel|hof|steeg|\s+(?:street|st|road|rd|avenue|ave|lane|ln|drive|dr|boulevard|blvd|straat|laan|weg|plein|gracht|dijk|kade))\b/i,
    reason: "Exact number-first street address is forbidden",
  },
  {
    kind: "diagnosis",
    pattern:
      /\b(diagnosis|diagnose|gediagnosticeerd|medical\s+condition|medische\s+aandoening|disease|ziektebeeld|symptoms?|symptomen|prescription|recept|medication|medicatie|medicijnen|icd-?10|cancer|diabetes|depression|anxiety|covid|influenza|flu|migraine|asthma|pneumonia|bronchitis|fracture|epilepsy|allergy|infection|surgery|operatie|hospitali[sz]ed|opgenomen\s+in\s+het\s+ziekenhuis)\b/i,
    reason: "Medical diagnosis or clinical detail is forbidden",
  },
  {
    kind: "diagnosis",
    pattern:
      /\b(?:i\s+have|i['’]ve\s+got|diagnosed\s+with|suffering\s+from|i\s+suffer\s+from|treated\s+for|ill\s+with|sick\s+with)\s+(?:a\s+|an\s+|the\s+)?[A-Za-z][A-Za-z0-9'-]{2,}|\b(?:ik\s+heb(?:\s+last\s+van)?|gediagnosticeerd\s+met|lijd(?:t|en)?\s+aan|ziek\s+door|behandeld\s+voor)\s+(?:een\s+|de\s+|het\s+)?[A-Za-z][A-Za-z0-9'-]{2,}/i,
    reason: "Named medical condition or illness phrasing is forbidden",
  },
  {
    kind: "payslip_document",
    pattern:
      /\b(?:upload|attach|attachment|send|share|copy|scan|photo(?:graph)?|picture|pic|image|pdf|stuur|sturen|uploaden|foto|kopie|bijlage)\b.{0,40}\b(?:payslips?|loonstro(?:ok|ken))\b|\b(?:payslips?|loonstro(?:ok|ken))\b.{0,40}\b(?:upload|attach|attachment|send|share|copy|scan|photo(?:graph)?|picture|pic|image|pdf|stuur|sturen|uploaden|foto|kopie|bijlage)\b|\b(?:payslips?|loonstro(?:ok|ken))\s*(?:document|file|bestand)\b|\b(?:payslips?|loonstrook)\.(?:pdf|png|jpe?g|docx?)\b/i,
    reason: "Payslip document upload, photo, or copy request is forbidden",
  },
  {
    kind: "id_copy",
    pattern:
      /\b(passport|paspoort|id[\s-]?card|identiteitskaart|identity\s+document|identiteitsbewijs|id[\s-]?copy|kopie\s+id|copy\s+of\s+(?:your\s+)?id|driver'?s?\s+licen[cs]e|rijbewijs|residence\s+permit|verblijfsvergunning)\b|\b(?:upload|attach|attachment|send|share|copy|scan|photo(?:graph)?|picture|pic|image|pdf|stuur|sturen|uploaden|foto|kopie|bijlage)\b.{0,40}\b(?:id|identiteit)\b|\b(?:id|identiteit)\b.{0,40}\b(?:upload|attach|attachment|send|share|copy|scan|photo(?:graph)?|picture|pic|image|pdf|stuur|sturen|uploaden|foto|kopie|bijlage)\b/i,
    reason: "ID copy, photo, or identity document reference is forbidden",
  },
];

// Enforced unconditionally on EVERY card (not only sick cards).
const SICK_NATURE_CAUSE_RULE =
  /\b(what\s+made\s+you\s+(?:unwell|sick|ill)|what\s+is\s+wrong(?:\s+with\s+you)?|why\s+are\s+you\s+(?:sick|ill|unwell|off\s+sick)|what\s+(?:illness|sickness|condition)\s+do\s+you\s+have|what\s+illness|cause\s+of\s+(?:sickness|illness)|nature\s+of\s+(?:sickness|illness)|reason\s+for\s+(?:sickness|illness)|oorzaak(?:\s+van\s+(?:de\s+)?ziekte)?|aard\s+van\s+de\s+ziekte|wat\s+heb\s+je|welke\s+klachten|klachten)\b/i;

// Exact educational-template whitelist ONLY for FAQ-BSN (intent bsn_info):
// Zero blacklist regexes — ONLY the exact approved educational-warning texts and exact approved
// educational lookup aliases below may carry the literal word "BSN" / "burgerservicenummer".
// Any other BSN instruction, collection request, alias, or 9-digit number is rejected fail-closed.
const APPROVED_FAQ_BSN_EDUCATIONAL_TEXTS: readonly string[] = [
  "Your BSN is your Dutch citizen service number. You receive it when you register at a municipality (gemeente) or at an RNI desk for short stays. Never send your BSN in this chat.",
  "Your BSN is your Dutch citizen service number. You get it when you register at the municipality (gemeente), or at an RNI desk for short stays. Your agency usually helps make the appointment. Never send your BSN in this chat.",
  "Je BSN is je burgerservicenummer. Je krijgt het wanneer je je inschrijft bij de gemeente, of bij een RNI-loket voor een kort verblijf. Je bureau helpt meestal met het maken van de afspraak. Stuur je BSN nooit in deze chat.",
  "BSN to Twój holenderski numer identyfikacyjny obywatela. Otrzymasz go przy rejestracji w gminie (gemeente) lub w punkcie RNI w przypadku krótkich pobytów. Agencja zazwyczaj pomaga umówić wizytę. Nigdy nie wysyłaj swojego BSN na tym czacie.",
  "BSN este numărul tău olandez de identificare cetățenească. Îl primești când te înregistrezi la primărie (gemeente) sau la un ghișeu RNI pentru șederi scurte. Agenția te ajută de obicei să faci programarea. Nu trimite niciodată BSN-ul în acest chat.",
];

const APPROVED_FAQ_BSN_EDUCATIONAL_ALIASES: readonly string[] = [
  "what is bsn",
  "how to get bsn",
  "burgerservicenummer",
  "wat is bsn",
  "hoe krijg ik een bsn",
  "co to jest bsn",
  "jak uzyskać bsn",
  "jak uzyskac bsn",
  "ce este bsn",
  "cum obțin bsn",
  "cum obtin bsn",
];

let cachedApprovedBsnTexts: ReadonlySet<string> | null = null;
let cachedApprovedBsnAliases: ReadonlySet<string> | null = null;

function getApprovedBsnTextSet(): ReadonlySet<string> {
  if (!cachedApprovedBsnTexts) {
    cachedApprovedBsnTexts = new Set(APPROVED_FAQ_BSN_EDUCATIONAL_TEXTS.map((t) => normalizeForGdpr(t).toLowerCase()));
  }
  return cachedApprovedBsnTexts;
}

function getApprovedBsnAliasSet(): ReadonlySet<string> {
  if (!cachedApprovedBsnAliases) {
    cachedApprovedBsnAliases = new Set(APPROVED_FAQ_BSN_EDUCATIONAL_ALIASES.map((a) => normalizeForGdpr(a).toLowerCase()));
  }
  return cachedApprovedBsnAliases;
}

export function qualifiesForFaqBsnEducationalCarveOut(card: {
  card_id: string;
  intent: string;
  text: string;
  aliases?: readonly string[];
}): boolean {
  const normId = normalizeForGdpr(card.card_id);
  const normIntent = normalizeForGdpr(card.intent);
  if (normId !== "FAQ-BSN" || normIntent !== "bsn_info") return false;
  const normText = normalizeForGdpr(card.text).toLowerCase();
  if (!getApprovedBsnTextSet().has(normText)) return false;
  const allowedAliases = getApprovedBsnAliasSet();
  for (const alias of card.aliases ?? []) {
    const normAlias = normalizeForGdpr(alias).toLowerCase();
    if (!normAlias) continue;
    if (!allowedAliases.has(normAlias)) return false;
  }
  return true;
}
// policy_owner / approved_by must be a role/name, never a number-shaped value.
const OWNER_NUMBER_SHAPED_RULE = /^[\d\s._+-]+$|(?:\d[\s._-]?){6,}/;

// Build complete Unicode General_Category=Decimal_Number (Nd) -> ASCII 0-9 lookup table
// covering all 76 Unicode decimal digit scripts (Arabic-Indic, Extended Arabic-Indic,
// Devanagari, Bengali, Thai, Lao, Fullwidth, Mathematical, etc.).
function buildUnicodeNdDigitMap(): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  const isNd = /^\p{Nd}$/u;
  let offset = 0;
  for (let cp = 0; cp <= 0x1ffff; cp += 1) {
    const ch = String.fromCodePoint(cp);
    if (isNd.test(ch)) {
      map.set(ch, String(offset));
      offset = (offset + 1) % 10;
    } else if (offset !== 0) {
      offset = 0;
    }
  }
  return map;
}

const UNICODE_ND_DIGIT_MAP = buildUnicodeNdDigitMap();
const UNICODE_ND_RE = /\p{Nd}/gu;

/**
 * Normalises Unicode NFKC (full-width digits/letters/punctuation), EVERY Unicode Nd decimal
 * digit (Arabic-Indic, Extended Arabic-Indic, Devanagari, Bengali, Thai, Lao, etc.) to ASCII 0-9,
 * Unicode dashes to '-', and all line breaks / tabs / Unicode spaces to a single ASCII space
 * BEFORE any GDPR identifier, address, diagnosis, or multiline document rule executes.
 */
export function normalizeForGdpr(raw: string): string {
  return raw
    .normalize("NFKC")
    .replace(UNICODE_ND_RE, (ch) => UNICODE_ND_DIGIT_MAP.get(ch) ?? ch)
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/[\s\u00A0\u2000-\u200B\u3000]+/g, " ")
    .trim();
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
  const fields: Array<{ field: string; value: string }> = [
    { field: "card_id", value: card.card_id },
    { field: "intent", value: card.intent },
    { field: "text", value: card.text },
    ...(card.aliases ?? []).map((value, idx) => ({ field: `aliases[${idx}]`, value })),
  ];
  if (typeof card.locale === "string" && card.locale.trim()) {
    fields.push({ field: "locale", value: card.locale });
  }
  if (typeof card.policy_owner === "string" && card.policy_owner.trim()) {
    fields.push({ field: "policy_owner", value: card.policy_owner });
  }
  if (typeof card.approved_by === "string" && card.approved_by.trim()) {
    fields.push({ field: "approved_by", value: card.approved_by });
  }
  if (typeof card.source_ref === "string" && card.source_ref.trim()) {
    fields.push({ field: "source_ref", value: card.source_ref });
  }

  for (const ownerField of ["policy_owner", "approved_by"] as const) {
    const val = card[ownerField];
    if (typeof val === "string") {
      const normalizedOwner = normalizeForGdpr(val);
      if (normalizedOwner && OWNER_NUMBER_SHAPED_RULE.test(normalizedOwner)) {
        throw new FaqStoreError(
          "gdpr_violation",
          400,
          `GDPR minimisation violation in ${ownerField}: must be a role or name, never a number-shaped value.`,
          { violation: "number_shaped_owner", field: ownerField },
        );
      }
    }
  }

  const allowEducationalBsnWord = qualifiesForFaqBsnEducationalCarveOut(card);

  for (const { field, value } of fields) {
    const normalized = normalizeForGdpr(value);
    if (!normalized) continue;
    // Normalize underscores to spaces in a companion copy so snake_case intents/IDs (e.g. collect_iban_details)
    // still trigger word-boundary GDPR rules.
    const candidates = normalized.includes("_") ? [normalized, normalized.replace(/_/g, " ")] : [normalized];
    for (const candidate of candidates) {
      for (const rule of GDPR_RULES) {
        if (
          allowEducationalBsnWord &&
          rule.kind === "bsn" &&
          rule.reason === "BSN reference is forbidden" &&
          (field === "card_id" || field === "intent" || field === "text" || field.startsWith("aliases["))
        ) {
          continue;
        }
        if (rule.pattern.test(candidate)) {
          throw new FaqStoreError("gdpr_violation", 400, `GDPR minimisation violation in ${field}: ${rule.reason}.`, {
            violation: rule.kind,
            field,
          });
        }
      }
      if (SICK_NATURE_CAUSE_RULE.test(candidate)) {
        throw new FaqStoreError(
          "gdpr_violation",
          400,
          `GDPR minimisation violation in ${field}: cards must never ask for or include medical nature or cause of sickness.`,
          { violation: "sick_nature_or_cause", field },
        );
      }
    }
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
): Promise<{
  cards: FaqCardListItem[];
  conflicts: FaqConflictSummary[];
  servable_count: number;
  total_count: number;
}> {
  await ensureFaqCardsTable(db);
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
    return {
      ...c,
      conflict: isConflict,
      conflicting_card_ids: isConflict ? groupIds!.filter((id) => id !== c.card_id) : [],
      history_count: histCounts.get(`${c.card_id}\n${c.locale}`) ?? 1,
    };
  });

  const servable_count = cards.filter((c) => c.status === "approved" && !c.conflict).length;
  return { cards, conflicts, servable_count, total_count: cards.length };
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
 * Approved-only serving guard:
 *   - Draft and retired cards are NEVER returned.
 *   - Conflicting approved cards (same environment + intent + locale) FAIL CLOSED (never auto-picked).
 */
export async function getApprovedFaqAnswer(
  db: Kysely<PersistenceDatabase>,
  lookup: { environment: Environment; intent: string; locale: string },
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

  if (res.rows.length === 0) {
    return { outcome: "none", card: null };
  }
  if (res.rows.length > 1) {
    return {
      outcome: "conflict",
      card: null,
      conflicting_card_ids: res.rows.map((r) => r.card_id),
    };
  }
  return { outcome: "served", card: normalizeRow(res.rows[0]!) };
}

export async function listServableApprovedFaqs(
  db: Kysely<PersistenceDatabase>,
  environment: Environment,
): Promise<FaqCardListItem[]> {
  const { cards } = await listFaqCards(db, environment);
  return cards.filter((c) => c.status === "approved" && !c.conflict);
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
  // Pre-lookup GDPR guard: reject prohibited values in URL card_id / locale
  // (and supplied body fields) BEFORE any database read or write.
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
  if (typeof input.requested_card_id === "string" && input.requested_card_id.trim()) {
    validateFaqGdpr({ card_id: input.requested_card_id, sup_id: "", intent: "", text: "" });
  }
  if (typeof input.requested_locale === "string" && input.requested_locale.trim()) {
    validateFaqGdpr({ card_id: "", sup_id: "", intent: "", locale: input.requested_locale, text: "" });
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
