// Single canonical GDPR minimisation and sensitive-identifier module shared by BOTH
// server (src/core/policy/policy-engine.ts, src/core/cases/faq-store.ts) and
// Staff Desk browser UI (desk/desk.js via /faq-gdpr-rules.js). Zero duplicated rule copies.
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.WorkerDeskFaqGdpr = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const MONTH_NAMES =
    "(?:january|januari|jan\\.?|february|februari|feb\\.?|march|maart|mar\\.?|mrt\\.?|april|apr\\.?|may|mei|june|juni|jun\\.?|july|juli|jul\\.?|august|augustus|aug\\.?|september|sept\\.?|sep\\.?|october|oktober|oct\\.?|okt\\.?|november|nov\\.?|december|dec\\.?)";

  const ORDINAL_DAY = "(?:0?[1-9]|[12]\\d|3[01])(?:st|nd|rd|th|de|ste|e)?";

  const SPELLED_MONTH_DOB_RE = new RegExp(
    `\\b${ORDINAL_DAY}(?:[\\s,./-]+(?:of|van)[\\s,./-]+|[\\s,./-]+)${MONTH_NAMES}[\\s,./-]+(?:19|20)\\d{2}\\b` +
      `|\\b${MONTH_NAMES}(?:[\\s,./-]+the[\\s,./-]+|[\\s,./-]+)${ORDINAL_DAY}[\\s,./-]+(?:19|20)\\d{2}\\b` +
      `|\\b(?:19|20)\\d{2}[\\s,./-]+${MONTH_NAMES}[\\s,./-]+${ORDINAL_DAY}\\b`,
    "i",
  );

  const BSN_KEYWORD_RULE = {
    kind: "bsn",
    pattern: /\b(bsn|burgerservicenummer)\b/i,
    reason: "BSN reference is forbidden",
  };

  const GDPR_RULES = [
    BSN_KEYWORD_RULE,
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

  // policy_owner / approved_by must be a role/name, never a number-shaped value.
  const OWNER_NUMBER_SHAPED_RULE = /^[\d\s._+-]+$|(?:\d[\s._-]?){6,}/;

  // Exact educational-template whitelist ONLY for FAQ-BSN (intent bsn_info):
  // Only the exact approved educational-warning texts and exact approved educational lookup aliases
  // below may carry the literal word "BSN" / "burgerservicenummer". Any other BSN instruction,
  // collection request, alias, or 9-digit number is rejected fail-closed.
  const APPROVED_FAQ_BSN_EDUCATIONAL_TEXTS = [
    "Your BSN is your Dutch citizen service number. You receive it when you register at a municipality (gemeente) or at an RNI desk for short stays. Never send your BSN in this chat.",
    "Your BSN is your Dutch citizen service number. You get it when you register at the municipality (gemeente), or at an RNI desk for short stays. Your agency usually helps make the appointment. Never send your BSN in this chat.",
    "Je BSN is je burgerservicenummer. Je krijgt het wanneer je je inschrijft bij de gemeente, of bij een RNI-loket voor een kort verblijf. Je bureau helpt meestal met het maken van de afspraak. Stuur je BSN nooit in deze chat.",
    "BSN to Twój holenderski numer identyfikacyjny obywatela. Otrzymasz go przy rejestracji w gminie (gemeente) lub w punkcie RNI w przypadku krótkich pobytów. Agencja zazwyczaj pomaga umówić wizytę. Nigdy nie wysyłaj swojego BSN na tym czacie.",
    "BSN este numărul tău olandez de identificare cetățenească. Îl primești când te înregistrezi la primărie (gemeente) sau la un ghișeu RNI pentru șederi scurte. Agenția te ajută de obicei să faci programarea. Nu trimite niciodată BSN-ul în acest chat.",
  ];

  const APPROVED_FAQ_BSN_EDUCATIONAL_ALIASES = [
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

  const UNICODE_ND_RE = /\p{Nd}/gu;
  const UNICODE_ND_SINGLE = /^\p{Nd}$/u;

  function unicodeNdToAscii(ch) {
    let cp = ch.codePointAt(0);
    let n = 0;
    while (cp > 0 && UNICODE_ND_SINGLE.test(String.fromCodePoint(cp - 1))) {
      cp -= 1;
      n += 1;
    }
    return String(n % 10);
  }

  function normalizeDigitsForPolicy(raw) {
    return String(raw ?? "").normalize("NFKC").replace(UNICODE_ND_RE, unicodeNdToAscii);
  }

  function containsSensitiveIdentifier(raw) {
    const value = normalizeDigitsForPolicy(raw);
    return (
      /\b\d{9}\b/u.test(value) ||
      /\b\d{3}([ .-])\d{3}\1\d{3}\b/u.test(value) ||
      /\bNL\d{2}\s*[A-Z]{4}(?:\s*\d){10}\b/iu.test(value) ||
      /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/iu.test(value) ||
      /\b[A-Z]{2}\d{2}(?: [A-Z0-9]{4}){2,7} [A-Z0-9]{3,4}\b/iu.test(value) ||
      /\b[A-Z]{2}\d{7}\b/iu.test(value)
    );
  }

  /**
   * Normalises Unicode NFKC (full-width digits/letters/punctuation), EVERY Unicode Nd decimal
   * digit (Arabic-Indic, Extended Arabic-Indic, Devanagari, Bengali, Thai, Lao, etc.) to ASCII 0-9,
   * Unicode dashes to '-', and all line breaks / tabs / Unicode spaces to a single ASCII space
   * BEFORE any GDPR identifier, address, diagnosis, or multiline document rule executes.
   */
  function normalizeForGdpr(raw) {
    return normalizeDigitsForPolicy(raw)
      .replace(/[\u2010-\u2015\u2212]/g, "-")
      .replace(/[\s\u00A0\u2000-\u200B\u3000]+/g, " ")
      .trim();
  }

  const APPROVED_BSN_TEXT_SET = new Set(
    APPROVED_FAQ_BSN_EDUCATIONAL_TEXTS.map((t) => normalizeForGdpr(t).toLowerCase()),
  );
  const APPROVED_BSN_ALIAS_SET = new Set(
    APPROVED_FAQ_BSN_EDUCATIONAL_ALIASES.map((a) => normalizeForGdpr(a).toLowerCase()),
  );

  function qualifiesForFaqBsnEducationalCarveOut(card) {
    const normId = normalizeForGdpr(card.card_id);
    const normIntent = normalizeForGdpr(card.intent);
    if (normId !== "FAQ-BSN" || normIntent !== "bsn_info") return false;
    const normText = normalizeForGdpr(card.text).toLowerCase();
    if (!APPROVED_BSN_TEXT_SET.has(normText)) return false;
    const aliases = Array.isArray(card.aliases) ? card.aliases : [];
    for (const alias of aliases) {
      const normAlias = normalizeForGdpr(alias).toLowerCase();
      if (!normAlias) continue;
      if (!APPROVED_BSN_ALIAS_SET.has(normAlias)) return false;
    }
    return true;
  }

  const BSN_CARVE_OUT_FIELDS = new Set(["card_id", "intent", "text"]);

  function isBsnCarveOutField(field) {
    return BSN_CARVE_OUT_FIELDS.has(field) || field === "aliases" || field.startsWith("aliases[");
  }

  /**
   * Pre-lookup URL parameter GDPR check: ALWAYS validates :locale with zero carve-out,
   * and validates :cardId for everything except exact canonical "FAQ-BSN" (which is then
   * strictly validated against the full educational whitelist once body + DB row are loaded).
   */
  function findFaqUrlParamGdprViolation(urlCardId, urlLocale) {
    const localeIssue = findFaqGdprViolation({
      card_id: "",
      intent: "",
      locale: urlLocale,
      text: "",
    });
    if (localeIssue) return localeIssue;
    if (normalizeForGdpr(urlCardId) === "FAQ-BSN") {
      return null;
    }
    return findFaqGdprViolation({
      card_id: urlCardId,
      intent: "",
      locale: "",
      text: "",
    });
  }

  /**
   * Evaluates ALL card fields against GDPR minimisation rules.
   * Returns null if valid, or `{ field, kind, reason }` for the first violation.
   */
  function findFaqGdprViolation(card) {
    for (const ownerField of ["policy_owner", "approved_by"]) {
      const val = card[ownerField];
      if (typeof val === "string") {
        const normalizedOwner = normalizeForGdpr(val);
        if (normalizedOwner && OWNER_NUMBER_SHAPED_RULE.test(normalizedOwner)) {
          return {
            field: ownerField,
            kind: "number_shaped_owner",
            reason: "must be a role or name, never a number-shaped value",
          };
        }
      }
    }

    const allowBsnKeyword = qualifiesForFaqBsnEducationalCarveOut(card);

    const fields = [
      { field: "card_id", value: card.card_id },
      { field: "intent", value: card.intent },
      { field: "text", value: card.text },
      ...(Array.isArray(card.aliases) ? card.aliases : []).map((value, idx) => ({
        field: `aliases[${idx}]`,
        value,
      })),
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

    for (const { field, value } of fields) {
      const normalized = normalizeForGdpr(value);
      if (!normalized) continue;
      const candidates = normalized.includes("_") ? [normalized, normalized.replace(/_/g, " ")] : [normalized];
      for (const candidate of candidates) {
        for (const rule of GDPR_RULES) {
          if (rule === BSN_KEYWORD_RULE && allowBsnKeyword && isBsnCarveOutField(field)) {
            continue;
          }
          if (rule.pattern.test(candidate)) {
            return { field, kind: rule.kind, reason: rule.reason };
          }
        }
        if (SICK_NATURE_CAUSE_RULE.test(candidate)) {
          return {
            field,
            kind: "sick_nature_or_cause",
            reason: "cards must never ask for or include medical nature or cause of sickness",
          };
        }
      }
    }
    return null;
  }

  return {
    APPROVED_FAQ_BSN_EDUCATIONAL_TEXTS,
    APPROVED_FAQ_BSN_EDUCATIONAL_ALIASES,
    normalizeDigitsForPolicy,
    containsSensitiveIdentifier,
    normalizeForGdpr,
    qualifiesForFaqBsnEducationalCarveOut,
    findFaqUrlParamGdprViolation,
    findFaqGdprViolation,
  };
});
