export interface FaqGdprCheckInput {
  card_id: string;
  sup_id?: string;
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

export declare const APPROVED_FAQ_BSN_EDUCATIONAL_TEXTS: readonly string[];
export declare const APPROVED_FAQ_BSN_EDUCATIONAL_ALIASES: readonly string[];
export declare function normalizeForGdpr(raw: string): string;
export declare function qualifiesForFaqBsnEducationalCarveOut(card: {
  card_id: string;
  intent: string;
  text: string;
  aliases?: readonly string[];
}): boolean;
export declare function findFaqUrlParamGdprViolation(
  urlCardId: string,
  urlLocale: string,
): FaqGdprViolation | null;
export declare function findFaqGdprViolation(card: FaqGdprCheckInput): FaqGdprViolation | null;
