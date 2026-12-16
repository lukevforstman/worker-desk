// Worker Desk — Fix 1 worker masking & provenance helpers (single source of truth).
// Enforces:
//   - Strict genuine masked-phone syntax (no raw phones, no over-exposed digits, no non-ASCII/word slices)
//   - Channel & legacy provenance rejection:
//       * Opaque Telegram identities (worker:tg_* or channel "Telegram") NEVER carry a phone mask
//       * Legacy defaultWorkerProfile fabricated masks ("+31 6 **** " + workerRef.slice(0,6).slice(-4).padStart(4,"0"),
//         including numeric-tail collisions like worker_ref="wk1234" -> "+31 6 **** 1234") are rejected
//       * Legacy placeholder strings ("Telegram (opaque)", "WhatsApp (opaque)", "+31 6 **** rker") are rejected
//       * Legacy fabricated display names ("Worker worker", "Worker <ref.slice(0,6)>", "Worker <ref.slice(-6)>",
//         "Worker ··aque", "Worker #...") normalize cleanly to "Worker"
import type { Environment, WorkerLanguage } from "../core/persistence/database.ts";

export type MaskedPhoneRejectionReason =
  | "empty"
  | "opaque_channel_phone"
  | "legacy_fabricated_mask"
  | "invalid_or_raw_phone";

export interface MaskSanitizeContext {
  workerRef?: string | null;
  channel?: "Telegram" | "WhatsApp" | string | null;
  displayName?: string | null;
}

export interface MaskableWorkerProfile {
  worker_ref: string;
  environment: Environment;
  display_name: string;
  language: WorkerLanguage;
  masked_phone: string;
  site_code: string | null;
  pickup_code: string | null;
  housing_code: string | null;
  opt_in_status: "opted_in" | "pending" | "opted_out";
}

const RAW_WORKER_ID_RE =
  /^(?:worker:[a-z0-9_-]+|wk_[a-z0-9_-]+|conv_[a-z0-9_-]+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const DEFAULT_WORKER_REF_NAME_RE =
  /^(?:worker|medewerker)(?:\s+(?:worker|(?:wk|tg|waha)_[a-z0-9_-]*|#[0-9a-f]{4,}|[0-9a-f]{6,}|··[a-z0-9]+))?$/i;
const LEGACY_OPAQUE_PLACEHOLDER_RE = /\(opaque\)/i;
const LEGACY_FAKE_MASK_NON_DIGIT_TAIL_RE = /^\+31\s+6\s+\*{4}\s+(?!\d{2,4}$)\S+$/;

/**
 * Exact formula previously used by defaultWorkerProfile(workerRef) before Fix 1:
 *   short = workerRef.slice(0, 6)
 *   masked_phone = `+31 6 **** ${short.slice(-4).padStart(4, "0")}`
 */
export function legacyDefaultMaskedPhone(workerRef: string | null | undefined): string {
  const ref = String(workerRef ?? "").trim();
  if (!ref) return "";
  const short = ref.slice(0, 6);
  return `+31 6 **** ${short.slice(-4).padStart(4, "0")}`;
}

/**
 * Returns true for channel/ref identities that never carry a verified phone number
 * (Telegram Bot API provides only opaque chat/user IDs, never phone numbers).
 */
export function isOpaqueNonPhoneRef(workerRef: string | null | undefined): boolean {
  return /^worker:tg_/i.test(String(workerRef ?? "").trim());
}

/**
 * Returns true if displayName matches a legacy fabricated fallback derived from workerRef
 * (old defaultWorkerProfile `Worker ${ref.slice(0, 6)}` or old telegram-store `Worker ${ref.slice(-6)}`).
 */
export function isLegacyDefaultWorkerName(
  raw: string | null | undefined,
  workerRef?: string | null,
): boolean {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return true;
  if (RAW_WORKER_ID_RE.test(trimmed) || DEFAULT_WORKER_REF_NAME_RE.test(trimmed)) return true;
  const ref = String(workerRef ?? "").trim();
  if (!ref) return false;
  const lower = trimmed.toLowerCase();
  const front6 = ref.slice(0, 6).toLowerCase();
  const back6 = ref.slice(-6).toLowerCase();
  if (front6 && (lower === `worker ${front6}` || lower === `medewerker ${front6}`)) return true;
  if (back6.length >= 4 && (lower === `worker ${back6}` || lower === `medewerker ${back6}`)) return true;
  return false;
}

/**
 * Returns true ONLY for a syntactically valid genuine masked phone number:
 *   - allowed phone/mask characters only (+, digits, spaces, (), ., -, *, •)
 *   - at least two mask characters (* or •)
 *   - no contiguous 5+ digit run and at most 7 visible digits total
 *   - ends in 2-4 ASCII digits (e.g. "+31 6 **** 4821")
 * Rejects broken slices ("+31 6 **** rker"), opaque labels ("Telegram (opaque)"),
 * unmasked raw phone numbers ("+31600009999"), and over-exposed masked strings.
 */
export function isGenuineMaskedPhone(
  raw: string | null | undefined,
  ctx?: MaskSanitizeContext,
): boolean {
  return classifyMaskedPhoneRejection(raw, ctx) === null;
}

/**
 * Classifies why a candidate masked_phone value is rejected, or returns null when it is a
 * genuine masked phone with valid provenance. Never echoes raw phone digits.
 */
export function classifyMaskedPhoneRejection(
  raw: string | null | undefined,
  ctx?: MaskSanitizeContext,
): MaskedPhoneRejectionReason | null {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return "empty";

  const ref = String(ctx?.workerRef ?? "").trim();
  const channel = String(ctx?.channel ?? "").trim();

  // 1. Opaque non-phone channels (Telegram) never have phone provenance.
  if (channel === "Telegram" || isOpaqueNonPhoneRef(ref)) {
    return "opaque_channel_phone";
  }

  // 2. Explicit legacy fabricated mask provenance (old defaultWorkerProfile or opaque placeholders).
  if (LEGACY_OPAQUE_PLACEHOLDER_RE.test(trimmed) || LEGACY_FAKE_MASK_NON_DIGIT_TAIL_RE.test(trimmed)) {
    return "legacy_fabricated_mask";
  }
  if (ref) {
    const legacyMask = legacyDefaultMaskedPhone(ref);
    if (legacyMask && trimmed.toLowerCase() === legacyMask.toLowerCase()) {
      return "legacy_fabricated_mask";
    }
    // Also reject tail-sliced fake masks when paired with a blank or legacy ref-derived name.
    const back4 = ref.slice(-4);
    if (
      (!ctx?.displayName || isLegacyDefaultWorkerName(ctx.displayName, ref)) &&
      /^\d{4}$/.test(back4) &&
      trimmed === `+31 6 **** ${back4}`
    ) {
      return "legacy_fabricated_mask";
    }
  }

  // 3. Strict masked-phone syntax & exposure bounds.
  if (!/^[+\d\s().*•-]+$/.test(trimmed)) return "invalid_or_raw_phone";
  if (!/[*•]{2,}/.test(trimmed)) return "invalid_or_raw_phone";
  if (/\d{5,}/.test(trimmed)) return "invalid_or_raw_phone";
  const digitCount = (trimmed.match(/\d/g) ?? []).length;
  if (digitCount > 7) return "invalid_or_raw_phone";
  if (!/(?<!\d)\d{2,4}$/.test(trimmed)) return "invalid_or_raw_phone";

  return null;
}

export function sanitizeMaskedPhone(
  raw: string | null | undefined,
  ctx?: MaskSanitizeContext,
): string {
  const trimmed = String(raw ?? "").trim();
  return classifyMaskedPhoneRejection(trimmed, ctx) === null ? trimmed : "";
}

export function sanitizeWorkerDisplayName(
  raw: string | null | undefined,
  workerRef?: string | null,
): string {
  const trimmed = String(raw ?? "").trim();
  if (isLegacyDefaultWorkerName(trimmed, workerRef)) {
    return "Worker";
  }
  return trimmed;
}

export function sanitizeWorkerProfile<T extends MaskableWorkerProfile>(
  profile: T,
  ctx?: Omit<MaskSanitizeContext, "workerRef" | "displayName">,
): T {
  return {
    ...profile,
    display_name: sanitizeWorkerDisplayName(profile.display_name, profile.worker_ref),
    masked_phone: sanitizeMaskedPhone(profile.masked_phone, {
      workerRef: profile.worker_ref,
      channel: ctx?.channel,
      displayName: profile.display_name,
    }),
  };
}

export function defaultWorkerProfile(
  workerRef: string,
  environment: Environment,
  language: WorkerLanguage = "en",
): MaskableWorkerProfile {
  return {
    worker_ref: workerRef,
    environment,
    display_name: "Worker",
    language,
    masked_phone: "",
    site_code: null,
    pickup_code: null,
    housing_code: null,
    opt_in_status: "opted_in",
  };
}
