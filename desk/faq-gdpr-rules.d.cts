export interface FaqGdprCheckCard {
  card_id: string;
  intent: string;
  locale?: string | null;
  text: string;
  aliases?: readonly string[];
  policy_owner?: string | null;
  approved_by?: string | null;
  source_ref?: string | null;
}

export interface FaqGdprViolation {
  field: string;
  kind: string;
  reason: string;
}

export const APPROVED_FAQ_BSN_EDUCATIONAL_TEXTS: readonly string[];
export const APPROVED_FAQ_BSN_EDUCATIONAL_ALIASES: readonly string[];
export function normalizeDigitsForPolicy(raw: string): string;
export function containsSensitiveIdentifier(raw: string): boolean;
export function normalizeForGdpr(raw: string): string;
export function qualifiesForFaqBsnEducationalCarveOut(card: FaqGdprCheckCard): boolean;
export function findFaqUrlParamGdprViolation(urlCardId: string, urlLocale: string): FaqGdprViolation | null;
export function findFaqGdprViolation(card: FaqGdprCheckCard): FaqGdprViolation | null;
