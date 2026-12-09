// ENG-01 synthetic WhatsApp adapter configuration.
// Values are injected by the caller. Runtime environment registration belongs to ENG-00.

export type Environment = "local" | "staging";

export interface MetaAdapterConfig {
  environment: Environment;
  /** App secret used for X-Hub-Signature-256. Tests generate their own material. */
  appSecret: string;
  /** Salt for the opaque worker reference derived from the BSUID. */
  workerRefSalt: string;
  /** Allowlisted WABA ids (entry.id). */
  wabaAllowlist: readonly string[];
  /** Allowlisted phone-number ids mapped to internal inboxes. */
  inboxes: readonly { phoneNumberId: string; inboxId: string }[];
  /**
   * Exact BSUIDs admitted in staging (future META_STAGING_BSUID_ALLOWLIST).
   * Absent, empty or unusable configuration admits no staging worker.
   */
  stagingBsuidAllowlist?: readonly unknown[] | undefined;
}

export interface ResolvedConfig {
  environment: Environment;
  appSecret: string;
  workerRefSalt: string;
  wabas: ReadonlySet<string>;
  inboxByPhoneNumberId: ReadonlyMap<string, string>;
  /** null outside staging. An empty set denies every staging worker. */
  stagingAdmitted: ReadonlySet<string> | null;
}

export class AdapterConfigError extends Error {
  constructor(field: string) {
    super(`Invalid Meta adapter configuration: ${field}`);
    this.name = "AdapterConfigError";
  }
}

const nonBlank = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

export function resolveConfig(config: MetaAdapterConfig): ResolvedConfig {
  if (config.environment !== "local" && config.environment !== "staging") throw new AdapterConfigError("environment");
  if (!nonBlank(config.appSecret)) throw new AdapterConfigError("appSecret");
  if (!nonBlank(config.workerRefSalt)) throw new AdapterConfigError("workerRefSalt");
  if (!config.wabaAllowlist.every(nonBlank)) throw new AdapterConfigError("wabaAllowlist");

  const inboxByPhoneNumberId = new Map<string, string>();
  for (const { phoneNumberId, inboxId } of config.inboxes) {
    if (typeof phoneNumberId !== "string" || !/^[0-9]+$/.test(phoneNumberId) || inboxByPhoneNumberId.has(phoneNumberId)) {
      throw new AdapterConfigError("inboxes.phoneNumberId");
    }
    if (!nonBlank(inboxId)) throw new AdapterConfigError("inboxes.inboxId");
    inboxByPhoneNumberId.set(phoneNumberId, inboxId);
  }

  return {
    environment: config.environment,
    appSecret: config.appSecret,
    workerRefSalt: config.workerRefSalt,
    wabas: new Set(config.wabaAllowlist),
    inboxByPhoneNumberId,
    stagingAdmitted: config.environment === "staging" ? stagingAdmission(config.stagingBsuidAllowlist) : null,
  };
}

// Fail closed: any unusable entry disables staging admission instead of guessing.
function stagingAdmission(list: readonly unknown[] | undefined): ReadonlySet<string> {
  if (!Array.isArray(list) || list.length === 0 || !list.every(nonBlank)) return new Set();
  return new Set(list);
}
