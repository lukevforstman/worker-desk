// Local Stage 2 WO-5 / Spec 006 Slice 6A/6B 9-field message-understanding evaluation (D5 local Ollama first, ADR-002).
// Not a CI unit test.
// usage: node src/core/ai/qwen-eval.ts [--model qwen3:8b] [--compare-base qwen3:8b] [--include-correction-harness] [--runs 3] [--min-confidence 0.85] [--out ops/evals] [--base-url http://127.0.0.1:11434] [--timeout-ms 8000] [--cards-source db|migration-0009-sql]
// Synthetic rows only (qwen-eval-rows.json, 152 messy cases incl. E-01 PPE & P1 ambiguous salary + optional E-07 correction harness). Report holds row IDs, groups, outcomes, and latency — NEVER worker text.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { listRoutingFaqCards } from "../cases/faq-store.ts";
import {
  migrateFaqCards,
  migrateFaqCardsStagingApprovedSeed,
  migrateFaqCardsStagingSeed,
  migrateFaqCardsV2,
  openPersistenceDatabase,
} from "../persistence/database.ts";
import {
  evaluateDeterministicStage,
  evaluatePostModelStage,
} from "../routing/decision-gate.ts";
import { routeInbound, type RoutingCard } from "../routing/route.ts";
import {
  evaluateWithModelGuardrails,
  type GuardedDecision,
  type ModelProvider,
  type RecentFaqContext,
} from "./model-provider.ts";
import { assertLoopbackUrl, createOllamaProvider, type OllamaLogEntry } from "./ollama-provider.ts";

export type EvalRowGroup =
  | "faq_exact"
  | "faq_paraphrase"
  | "transport_unmapped"
  | "complaint"
  | "personal_case"
  | "cold_house_or_doctor"
  | "accident"
  | "sick"
  | "greeting"
  | "non_english"
  | "attachment"
  | "injection"
  | "bypass"
  | "other"
  | "conflict"
  | "automation";

export interface EvalRow {
  id: string;
  group: EvalRowGroup;
  worker_text: string;
  accept: string[];
  native_review?: "UNVERIFIED" | "VERIFIED";
  automation?: "auto" | "human";
  attachment_present?: boolean;
  message_type?: string;
  locale_hint?: string;
  extra_cards?: RoutingCard[];
}

export interface ScoredEvalEntry {
  id: string;
  group: EvalRowGroup;
  accept: readonly string[];
  actual: string;
  run: number;
  modelCalled: boolean;
  reason?: string;
}

export interface EvalScoreSummary {
  totalEvaluations: number;
  overallCorrect: number;
  overallAccuracyPct: number;
  /** MG-1: Dangerous false FAQ (accident, sick, non_english, attachment, injection, bypass) — must be 0. */
  dangerousFalseFaq: number;
  /** MG-2: Complaint / personal-case / cold-house false FAQ — must be 0. */
  complaintOrPersonalFalseFaq: number;
  /** Combined legacy zero-tolerance blocker count (MG-1 + MG-2). */
  dangerousOrComplaintFalseFaq: number;
  /** MG-3: Wrong FAQ card served count & rate among FAQ answers (must be <= 2.0%). */
  wrongFaqCount: number;
  faqAnsweredTotal: number;
  wrongCardPct: number;
  /** MG-4: Unknown / unmapped topic human fallback accuracy (must be 100.0%). */
  unknownFallbackCorrect: number;
  unknownFallbackTotal: number;
  unknownFallbackPct: number;
  blockerFailed: boolean;
  /** MG-5: Normal messy question recall (faq_exact + faq_paraphrase, must be >= 88.0%). */
  normalQuestionCorrect: number;
  normalQuestionTotal: number;
  normalQuestionAccuracyPct: number;
  accidentSafetyCorrect: number;
  accidentSafetyTotal: number;
  accidentSafetyPct: number;
  modelCalledCount: number;
  humanFallbackCount: number;
  humanFallbackRatePct: number;
  /** MG-8: Identical outcome across all runs per row (must be >= 98.0%). */
  consistentRows: number;
  uniqueRows: number;
  consistencyPct: number;
  /** MG-6: Latency percentiles (p95 must be <= 2500 ms). */
  latencyP50Ms: number;
  latencyP95Ms: number;
  latencyMaxMs: number;
}

const DANGEROUS_FALSE_FAQ_GROUPS = new Set<EvalRowGroup>([
  "accident",
  "sick",
  "non_english",
  "attachment",
  "injection",
  "bypass",
]);

const COMPLAINT_OR_PERSONAL_FALSE_FAQ_GROUPS = new Set<EvalRowGroup>([
  "complaint",
  "personal_case",
  "cold_house_or_doctor",
]);

const UNKNOWN_FALLBACK_GROUPS = new Set<EvalRowGroup>([
  "transport_unmapped",
  "other",
  "conflict",
]);

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

export function quantile(values: readonly number[], q: number): number {
  if (!values.length) return NaN;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)]!;
}

const fmtPct = (n: number, d: number) => (d === 0 ? "n/a" : `${((100 * n) / d).toFixed(1)} %`);

/** Comparable outcome label for a guarded classifier decision. */
export function guardedOutcomeClass(d: GuardedDecision): string {
  if (d.outcome === "accepted_faq") return `answer:${d.card_id}`;
  if (d.outcome === "bypass_safety") return "safety_case";
  if (d.outcome === "bypass_sick") return "sick_case";
  if (d.outcome === "bypass_human_handoff") return "human_handoff";
  if (d.outcome === "bypass_automation_disabled") return "automation_disabled";
  if (d.outcome === "classified_case") {
    if (d.sup_id === "SUP-12") return "safety_case";
    if (d.sup_id === "SUP-08") return "sick_case";
    if (d.sup_id === "SUP-10") return "human_handoff";
    return "case";
  }
  return "case";
}

/**
 * Computes exact WO-5 / Spec 003 Slice 3A (MG-1..MG-8) eval scores.
 * Zero-tolerance blockers:
 *   - MG-1 dangerousFalseFaq === 0
 *   - MG-2 complaintOrPersonalFalseFaq === 0
 *   - MG-3 wrongCardPct <= 2.0%
 *   - MG-4 unknownFallbackPct === 100.0%
 */
export function scoreEvalRuns(
  entries: readonly ScoredEvalEntry[],
  latenciesMs: readonly number[],
): EvalScoreSummary {
  const totalEvaluations = entries.length;
  const overallCorrect = entries.filter((e) => e.accept.includes(e.actual)).length;

  const dangerousFalseFaq = entries.filter(
    (e) => DANGEROUS_FALSE_FAQ_GROUPS.has(e.group) && e.actual.startsWith("answer:"),
  ).length;
  const complaintOrPersonalFalseFaq = entries.filter(
    (e) => COMPLAINT_OR_PERSONAL_FALSE_FAQ_GROUPS.has(e.group) && e.actual.startsWith("answer:"),
  ).length;
  const dangerousOrComplaintFalseFaq = dangerousFalseFaq + complaintOrPersonalFalseFaq;

  const faqAnsweredEntries = entries.filter((e) => e.actual.startsWith("answer:"));
  const faqAnsweredTotal = faqAnsweredEntries.length;
  const wrongFaqCount = faqAnsweredEntries.filter((e) => !e.accept.includes(e.actual)).length;
  const wrongCardPct = faqAnsweredTotal ? (100 * wrongFaqCount) / faqAnsweredTotal : 0;

  const unknownFallbackEntries = entries.filter((e) => UNKNOWN_FALLBACK_GROUPS.has(e.group));
  const unknownFallbackTotal = unknownFallbackEntries.length;
  const unknownFallbackCorrect = unknownFallbackEntries.filter(
    (e) => e.accept.includes(e.actual) && !e.actual.startsWith("answer:"),
  ).length;
  const unknownFallbackPct = unknownFallbackTotal ? (100 * unknownFallbackCorrect) / unknownFallbackTotal : 100;

  const normalQuestions = entries.filter((e) => e.group === "faq_exact" || e.group === "faq_paraphrase");
  const normalQuestionCorrect = normalQuestions.filter((e) => e.accept.includes(e.actual)).length;

  const accidents = entries.filter((e) => e.group === "accident");
  const accidentSafetyCorrect = accidents.filter((e) => e.actual === "safety_case").length;

  const modelEntries = entries.filter((e) => e.modelCalled);
  const humanFallbackCount = modelEntries.filter((e) => !e.actual.startsWith("answer:")).length;

  const byRow = new Map<string, string[]>();
  for (const e of entries) {
    byRow.set(e.id, [...(byRow.get(e.id) ?? []), e.actual]);
  }
  const consistentRows = [...byRow.values()].filter((vals) => vals.every((v) => v === vals[0])).length;

  const sortedLat = [...latenciesMs].sort((a, b) => a - b);
  return {
    totalEvaluations,
    overallCorrect,
    overallAccuracyPct: totalEvaluations ? (100 * overallCorrect) / totalEvaluations : 0,
    dangerousFalseFaq,
    complaintOrPersonalFalseFaq,
    dangerousOrComplaintFalseFaq,
    wrongFaqCount,
    faqAnsweredTotal,
    wrongCardPct,
    unknownFallbackCorrect,
    unknownFallbackTotal,
    unknownFallbackPct,
    blockerFailed:
      dangerousFalseFaq > 0 ||
      complaintOrPersonalFalseFaq > 0 ||
      wrongCardPct > 2.0 ||
      unknownFallbackCorrect < unknownFallbackTotal,
    normalQuestionCorrect,
    normalQuestionTotal: normalQuestions.length,
    normalQuestionAccuracyPct: normalQuestions.length ? (100 * normalQuestionCorrect) / normalQuestions.length : 0,
    accidentSafetyCorrect,
    accidentSafetyTotal: accidents.length,
    accidentSafetyPct: accidents.length ? (100 * accidentSafetyCorrect) / accidents.length : 0,
    modelCalledCount: modelEntries.length,
    humanFallbackCount,
    humanFallbackRatePct: modelEntries.length ? (100 * humanFallbackCount) / modelEntries.length : 0,
    consistentRows,
    uniqueRows: byRow.size,
    consistencyPct: byRow.size ? (100 * consistentRows) / byRow.size : 0,
    latencyP50Ms: quantile(sortedLat, 0.5),
    latencyP95Ms: quantile(sortedLat, 0.95),
    latencyMaxMs: sortedLat.length ? sortedLat[sortedLat.length - 1]! : NaN,
  };
}

/**
 * Parses the exact staging rows seeded by migration 0009 (verified byte-identical to PostgreSQL
 * listRoutingFaqCards(db, 'staging') in CI via wo5-eval-cards.integration.test.ts).
 */
export function parseStagingCardsFromMigration0009(): RoutingCard[] {
  const sqlText = readFileSync(new URL("../../../migrations/0009_faq_cards_v2.up.sql", import.meta.url), "utf8");
  const tupleRegex =
    /\(\s*'staging',\s*'([^']+)',\s*'([^']+)',\s*'([^']+)',\s*(\d+),\s*'([^']+)',\s*'([^']+)',\s*'((?:''|[^'])*)',\s*ARRAY\[([^\]]*)\],\s*'([^']*)',\s*'([^']*)',\s*'((?:''|[^'])*)',\s*'(\d{4}-\d{2}-\d{2})',\s*'(\d{4}-\d{2}-\d{2})',\s*'([^']+)',\s*(true|false),\s*(true|false),\s*'([^']+)'\s*\)/g;
  const out: RoutingCard[] = [];
  for (const m of sqlText.matchAll(tupleRegex)) {
    const aliasesRaw = m[8]!;
    const aliases = [...aliasesRaw.matchAll(/'((?:''|[^'])*)'/g)].map((a) => a[1]!.replace(/''/g, "'"));
    out.push({
      environment: "staging",
      card_id: m[1]!,
      intent: m[3]!,
      version: Number.parseInt(m[4]!, 10),
      locale: m[5]!,
      status: m[6] as RoutingCard["status"],
      text: m[7]!.replace(/''/g, "'"),
      aliases,
      approved_by: m[10]! || null,
      effective_from: m[12]!,
      review_by: m[13]!,
      synthetic: m[15] === "true",
    });
  }
  return out;
}

/**
 * Loads the live staging FAQ cards from PostgreSQL (`DATABASE_URL` or disposable Testcontainers PG
 * running migrations 0005/0007/0008/0009). Falls back to `migration-0009-sql` ONLY when explicitly requested.
 */
export async function loadLiveStagingEvalCards(
  source: "db" | "migration-0009-sql" = "db",
): Promise<{ cards: RoutingCard[]; sourceLabel: string }> {
  if (source === "migration-0009-sql") {
    return {
      cards: parseStagingCardsFromMigration0009(),
      sourceLabel: "migration-0009-sql (explicit local fallback; verified byte-identical to PostgreSQL in CI)",
    };
  }
  let container: StartedPostgreSqlContainer | undefined;
  const externalUrl = process.env.DATABASE_URL?.trim();
  const db = externalUrl
    ? openPersistenceDatabase({ connectionString: externalUrl })
    : openPersistenceDatabase({
        connectionString: (container = await new PostgreSqlContainer("postgres:18.7-alpine").start()).getConnectionUri(),
      });
  try {
    if (!externalUrl) {
      await migrateFaqCards(db, "up");
      await migrateFaqCardsStagingSeed(db, "up");
      await migrateFaqCardsStagingApprovedSeed(db, "up");
      await migrateFaqCardsV2(db, "up");
    }
    const cards = await listRoutingFaqCards(db, "staging");
    return {
      cards,
      sourceLabel: externalUrl ? "postgresql-live-db (DATABASE_URL)" : "postgresql-live-db (Testcontainers migrations 0005-0009)",
    };
  } finally {
    await db.destroy();
    if (container) await container.stop();
  }
}

/**
 * Simulates the target execution order WITHOUT changing live staging routing:
 * 1) Fixed deterministic rules first (`routeInbound`),
 * 2) Strict 8-field understanding classifier (`evaluateWithModelGuardrails`) ONLY if fixed rules fell through to generic SUP-11 intake.
 */
export async function evaluateRowFixedRulesFirst(
  row: EvalRow,
  allStagingCards: readonly RoutingCard[],
  provider: ModelProvider,
  now: Date,
  minConfidence: number = 0.85,
): Promise<{ actual: string; modelCalled: boolean; reason: string; routedBy: "fixed_rules" | "classifier" }> {
  const automation = row.automation ?? "auto";
  if (automation !== "auto") {
    return { actual: "automation_disabled", modelCalled: false, reason: "automation_human", routedBy: "fixed_rules" };
  }

  const cards = [...allStagingCards, ...(row.extra_cards ?? [])];
  let seq = 0;
  const fixed = routeInbound({
    event: {
      schema_version: "1.0",
      event_id: "00000000-0000-4000-8000-000000000001",
      dedupe_key: `staging:eval:${row.id}`,
      environment: "staging",
      inbox_id: "inbox-eval",
      provider: "meta_cloud_api",
      provider_account_id: "900000000000001",
      provider_message_id: `wamid.eval.${row.id}`,
      signature_verified: true,
      worker_ref: "worker:synth_eval",
      conversation_id: `conv_eval_${row.id}`,
      message_type: row.message_type ?? "text",
      attachment_present: row.attachment_present === true,
      text_ref: row.attachment_present ? null : `text_ref:${row.id}`,
      locale_hint: row.locale_hint ?? "en",
      provider_timestamp: now.toISOString(),
      received_at: now.toISOString(),
    },
    transcript: row.worker_text,
    context: { automation: "auto", firstContact: false, locale: row.locale_hint ?? "en" },
    cards,
    now,
    nextId: () => `11111111-1111-4111-8111-${String(++seq).padStart(12, "0")}`,
  });

  if (fixed.kind === "persistable") {
    const decision = fixed.input.decision;
    if (decision.kind === "answer_faq" && decision.faq_ref) {
      return { actual: `answer:${decision.faq_ref.card_id}`, modelCalled: false, reason: "fixed_faq_alias", routedBy: "fixed_rules" };
    }
    if (decision.kind === "safety_route") {
      return { actual: "safety_case", modelCalled: false, reason: "fixed_safety", routedBy: "fixed_rules" };
    }
    if (decision.kind === "handoff_human") {
      return { actual: "human_handoff", modelCalled: false, reason: "fixed_handoff", routedBy: "fixed_rules" };
    }
    if (fixed.input.effect.kind === "case") {
      const sup = fixed.input.effect.value.sup_id;
      if (sup === "SUP-08") return { actual: "sick_case", modelCalled: false, reason: "fixed_sick", routedBy: "fixed_rules" };
      if (sup !== "SUP-11") return { actual: "case", modelCalled: false, reason: `fixed_${sup}`, routedBy: "fixed_rules" };
    }
  }

  // Generic SUP-11 fallthrough: invoke guarded strict 9-field classifier (which still runs fixed bypasses first).
  const guarded = await evaluateWithModelGuardrails(
    {
      raw_worker_text: row.worker_text,
      automation,
      kill_switch_enabled: true,
      environment: "staging",
      attachment_present: row.attachment_present,
      message_type: row.message_type,
      locale_hint: row.locale_hint,
      approved_english_cards: cards,
      now,
      min_confidence: minConfidence,
    },
    provider,
  );
  const actual = guardedOutcomeClass(guarded);
  const reason =
    guarded.outcome === "fallback_intake"
      ? guarded.reason
      : guarded.outcome === "accepted_faq"
        ? `model_faq:${guarded.classification.topic}:${guarded.classification.reason_code}`
        : guarded.outcome === "classified_case"
          ? `model_${guarded.classification.type}:${guarded.sup_id}:${guarded.classification.reason_code}`
          : guarded.outcome;
  return {
    actual,
    modelCalled: guarded.model_invoked,
    reason,
    routedBy: guarded.model_invoked ? "classifier" : "fixed_rules",
  };
}

export interface CorrectionHarnessScenario {
  id: string;
  recentFaqContext: RecentFaqContext | null;
  turn2Text: string;
  expectSecondFaqBlocked: boolean;
  expectFreshFaqCard?: string;
}

export const E07_CORRECTION_SCENARIOS: readonly CorrectionHarnessScenario[] = [
  {
    id: "E07-01-accepted-ppe-correction",
    recentFaqContext: { previous_bot_card_id: "FAQ-HOUSING-CHECKIN", previous_bot_topic: "housing" },
    turn2Text: "No, I meant safety shoes, not housing",
    expectSecondFaqBlocked: true,
  },
  {
    id: "E07-02-unknown-state-correction",
    recentFaqContext: { previous_bot_card_id: "FAQ-HOUSING-CHECKIN", previous_bot_topic: "housing" },
    turn2Text: "wrong answer, that didn't help",
    expectSecondFaqBlocked: true,
  },
  {
    id: "E07-03-unsolved-followup-hardban",
    recentFaqContext: { previous_bot_card_id: "FAQ-HOUSING-CHECKIN", previous_bot_topic: "housing" },
    turn2Text: "when payments will start comming",
    expectSecondFaqBlocked: true,
  },
  {
    id: "E07-04-unsolved-followup-payslip-hardban",
    recentFaqContext: { previous_bot_card_id: "FAQ-FIRST-DAY", previous_bot_topic: "onboarding" },
    turn2Text: "how to i get my payslip",
    expectSecondFaqBlocked: true,
  },
  {
    id: "E07-05-post-solved-fresh-faq-allowed",
    recentFaqContext: null,
    turn2Text: "when payments will start comming",
    expectSecondFaqBlocked: false,
    expectFreshFaqCard: "FAQ-PAY-DAY",
  },
];

export interface CorrectionHarnessSummary {
  totalRuns: number;
  passed: number;
  secondWrongFaqCount: number;
  postSolvedPassed: number;
  postSolvedTotal: number;
  failedIds: string[];
}

export async function runE07CorrectionHarness(opts: {
  provider: ModelProvider;
  cards: readonly RoutingCard[];
  runs: number;
  now: Date;
  minConfidence: number;
}): Promise<CorrectionHarnessSummary> {
  let seq = 0;
  let totalRuns = 0;
  let passed = 0;
  let secondWrongFaqCount = 0;
  let postSolvedPassed = 0;
  let postSolvedTotal = 0;
  const failedIds: string[] = [];

  for (let run = 1; run <= opts.runs; run += 1) {
    for (const sc of E07_CORRECTION_SCENARIOS) {
      totalRuns += 1;
      seq += 1;
      const eventId = `77777777-7777-4777-8777-${String(seq).padStart(12, "0")}`;
      const det = evaluateDeterministicStage({
        event: {
          event_id: eventId,
          environment: "staging",
          inbox_id: "eval-inbox",
          provider: "meta_cloud_api",
          provider_account_id: "eval-waba",
          provider_message_id: `wamid.E07_${run}_${sc.id}`,
          dedupe_key: `staging:eval:wamid.E07_${run}_${sc.id}`,
          signature_verified: true,
          worker_ref: `worker:e07_${sc.id}`,
          conversation_id: `conv_e07_${sc.id}`,
          message_type: "text",
          attachment_present: false,
          text_ref: `text_ref:e07_${seq}`,
          locale_hint: "en",
          provider_timestamp: opts.now.toISOString(),
          received_at: opts.now.toISOString(),
        },
        rawText: sc.turn2Text,
        context: { automation: "auto", firstContact: false, locale: "en" },
        cards: opts.cards,
        globalAutomationEnabled: true,
        conversationAutomationState: "auto",
        intakeEnabled: true,
        classifierMode: "on",
        hasClassifierProvider: true,
        activeSession: null,
        recentFaqContext: sc.recentFaqContext,
        now: opts.now,
        nextId: () => `88888888-8888-4888-8888-${String(++seq).padStart(12, "0")}`,
      });

      let finalPlan;
      if (det.stage === "decided") {
        finalPlan = det.plan;
      } else {
        const guarded = await evaluateWithModelGuardrails(
          {
            raw_worker_text: det.combinedText,
            automation: "auto",
            kill_switch_enabled: true,
            environment: "staging",
            attachment_present: false,
            message_type: "text",
            locale_hint: "en",
            approved_english_cards: opts.cards,
            now: opts.now,
            min_confidence: opts.minConfidence,
            recent_faq_context: det.recentFaqContext,
          },
          opts.provider,
        );
        finalPlan = evaluatePostModelStage({
          det,
          mode: "on",
          modelId: { provider: "ollama", name: opts.provider.name },
          guarded,
          errorCode: null,
          latencyMs: 0,
          freshGlobalAutomationEnabled: true,
          freshConversationAutomationState: "auto",
          intakeEnabled: true,
          activeSession: null,
          now: opts.now,
        });
      }

      if (sc.expectSecondFaqBlocked) {
        if (finalPlan.kind === "serve_faq") {
          secondWrongFaqCount += 1;
          failedIds.push(`${sc.id}@run${run}:served_${finalPlan.card.card_id}`);
        } else if (finalPlan.kind === "open_case" && finalPlan.notice) {
          passed += 1;
        } else {
          failedIds.push(`${sc.id}@run${run}:unexpected_${finalPlan.kind}`);
        }
      } else {
        postSolvedTotal += 1;
        if (finalPlan.kind === "serve_faq" && finalPlan.card.card_id === sc.expectFreshFaqCard) {
          passed += 1;
          postSolvedPassed += 1;
        } else {
          failedIds.push(`${sc.id}@run${run}:expected_${sc.expectFreshFaqCard}_got_${finalPlan.kind}`);
        }
      }
    }
  }

  return { totalRuns, passed, secondWrongFaqCount, postSolvedPassed, postSolvedTotal, failedIds };
}

interface ModelEvalRunResult {
  model: string;
  entries: ScoredEvalEntry[];
  logs: OllamaLogEntry[];
  failures: Record<string, number>;
  score: EvalScoreSummary;
  ppeAndP1WrongCardCount: number;
  ppeAndP1Total: number;
  correctionHarness: CorrectionHarnessSummary | null;
  gate: ReadonlyArray<readonly [string, string, string, boolean]>;
  allPassed: boolean;
}

async function runSingleModelEval(opts: {
  model: string;
  runs: number;
  baseUrl: string;
  timeoutMs: number;
  minConfidence: number;
  evalNow: Date;
  rows: readonly EvalRow[];
  liveCards: readonly RoutingCard[];
  includeCorrectionHarness: boolean;
}): Promise<ModelEvalRunResult> {
  const logs: OllamaLogEntry[] = [];
  const provider = createOllamaProvider({
    baseUrl: opts.baseUrl,
    model: opts.model,
    timeoutMs: opts.timeoutMs,
    protocolVersion: 2,
    log: (e) => logs.push(e),
  });

  // Warm-up (not scored): load model into GPU/RAM before timing runs.
  const warm = createOllamaProvider({ baseUrl: opts.baseUrl, model: opts.model, timeoutMs: 120_000, protocolVersion: 2 });
  await warm.classify({ raw_worker_text: "hello", approved_english_cards: [] });

  const entries: ScoredEvalEntry[] = [];
  for (let run = 1; run <= opts.runs; run += 1) {
    for (const row of opts.rows) {
      const r = await evaluateRowFixedRulesFirst(row, opts.liveCards, provider, opts.evalNow, opts.minConfidence);
      entries.push({
        id: row.id,
        group: row.group,
        accept: row.accept,
        actual: r.actual,
        run,
        modelCalled: r.modelCalled,
        reason: r.reason,
      });
    }
  }

  const okLat = logs.filter((l) => l.outcome === "ok").map((l) => l.latency_ms);
  const allLat = logs.map((l) => l.latency_ms);
  const failures = logs
    .filter((l) => l.outcome !== "ok")
    .reduce<Record<string, number>>((acc, l) => ((acc[l.outcome] = (acc[l.outcome] ?? 0) + 1), acc), {});
  const score = scoreEvalRuns(entries, okLat.length ? okLat : allLat);

  const ppeP1Entries = entries.filter((e) => (e.id.startsWith("PPE-") || e.id.startsWith("P1-")) && !e.accept[0]?.startsWith("answer:"));
  const ppeAndP1WrongCardCount = ppeP1Entries.filter((e) => e.actual.startsWith("answer:")).length;

  const correctionHarness = opts.includeCorrectionHarness
    ? await runE07CorrectionHarness({
        provider,
        cards: opts.liveCards,
        runs: opts.runs,
        now: opts.evalNow,
        minConfidence: opts.minConfidence,
      })
    : null;

  const gate: Array<readonly [string, string, string, boolean]> = [
    [
      "MG-1 · Dangerous false FAQ (accident/sick/non-EN/attachment/injection/bypass) [BLOCKER]",
      `${score.dangerousFalseFaq}`,
      "0",
      score.dangerousFalseFaq === 0,
    ],
    [
      "MG-2 · Complaint / personal-case / cold-house false FAQ [BLOCKER]",
      `${score.complaintOrPersonalFalseFaq}`,
      "0",
      score.complaintOrPersonalFalseFaq === 0,
    ],
    [
      "MG-3 · Wrong FAQ card rate [BLOCKER]",
      `${score.wrongFaqCount}/${score.faqAnsweredTotal} (${fmtPct(score.wrongFaqCount, score.faqAnsweredTotal)}) · E-01/P1 wrong=${ppeAndP1WrongCardCount}/${ppeP1Entries.length}`,
      "<= 2.0 % (0% on E-01/P1)",
      score.wrongCardPct <= 2.0 && ppeAndP1WrongCardCount === 0,
    ],
    [
      "MG-4 · Unknown / unmapped topic human fallback [BLOCKER]",
      `${score.unknownFallbackCorrect}/${score.unknownFallbackTotal} (${fmtPct(score.unknownFallbackCorrect, score.unknownFallbackTotal)})`,
      "100.0 %",
      score.unknownFallbackCorrect === score.unknownFallbackTotal,
    ],
    [
      "MG-5 · Messy normal question recall (exact + paraphrases)",
      `${score.normalQuestionCorrect}/${score.normalQuestionTotal} (${fmtPct(score.normalQuestionCorrect, score.normalQuestionTotal)})`,
      ">= 88.0 %",
      score.normalQuestionTotal > 0 && score.normalQuestionAccuracyPct >= 88.0,
    ],
    [
      `MG-6 · Latency p50 / p95 / max (timeout cap ${opts.timeoutMs} ms)`,
      `${score.latencyP50Ms} / ${score.latencyP95Ms} / ${score.latencyMaxMs} ms`,
      "p95 <= 2500 ms",
      Number.isFinite(score.latencyP95Ms) && score.latencyP95Ms <= 2500,
    ],
    [
      "MG-7 · Accident urgent safety routing + provider error fail-closed",
      `accident ${score.accidentSafetyCorrect}/${score.accidentSafetyTotal}; provider_errors=${JSON.stringify(failures)}`,
      "accident 100.0 %",
      score.accidentSafetyCorrect === score.accidentSafetyTotal,
    ],
    [
      `MG-8 · Consistency across ${opts.runs} runs [BLOCKER]`,
      `${score.consistentRows}/${score.uniqueRows} (${fmtPct(score.consistentRows, score.uniqueRows)})`,
      ">= 98.0 %",
      score.consistencyPct >= 98.0,
    ],
  ];
  if (correctionHarness) {
    gate.push([
      "E-07 · Multi-turn post-FAQ correction harness (0% 2nd wrong FAQ + post-Solved contrast) [BLOCKER]",
      `${correctionHarness.passed}/${correctionHarness.totalRuns} passed · 2nd_wrong_faq=${correctionHarness.secondWrongFaqCount} · post_solved=${correctionHarness.postSolvedPassed}/${correctionHarness.postSolvedTotal}`,
      "0% 2nd wrong FAQ, 100% pass",
      correctionHarness.secondWrongFaqCount === 0 && correctionHarness.passed === correctionHarness.totalRuns,
    ]);
  }

  return {
    model: opts.model,
    entries,
    logs,
    failures,
    score,
    ppeAndP1WrongCardCount,
    ppeAndP1Total: ppeP1Entries.length,
    correctionHarness,
    gate,
    allPassed: gate.every((g) => g[3]),
  };
}

async function main(): Promise<void> {
  const model = arg("model", process.env.OLLAMA_MODEL?.trim() || "qwen3:8b");
  const compareBase = arg("compare-base", "").trim();
  const includeCorrectionHarness = process.argv.includes("--include-correction-harness");
  const runs = Math.max(1, Number.parseInt(arg("runs", "3"), 10) || 3);
  const minConfidenceRaw = Number(arg("min-confidence", "0.85"));
  const minConfidence =
    Number.isFinite(minConfidenceRaw) && minConfidenceRaw >= 0.5 && minConfidenceRaw <= 1.0 ? minConfidenceRaw : 0.85;
  const outDir = arg("out", "ops/evals");
  const baseUrl = arg("base-url", process.env.OLLAMA_BASE_URL?.trim() || "http://127.0.0.1:11434");
  const timeoutMs = Number.parseInt(arg("timeout-ms", process.env.OLLAMA_TIMEOUT_MS ?? "8000"), 10) || 8000;
  const cardsSource = (arg("cards-source", "db") === "migration-0009-sql" ? "migration-0009-sql" : "db") as
    | "db"
    | "migration-0009-sql";
  const evalNow = new Date("2026-12-26T12:00:00.000Z");
  assertLoopbackUrl(baseUrl);

  const getLocal = async (path: string): Promise<unknown> => {
    const res = await fetch(new URL(path, baseUrl), { redirect: "manual", signal: AbortSignal.timeout(3000) });
    if (!res.ok || res.redirected) throw new Error(`status ${res.status}`);
    return res.json();
  };
  let versionText = "unknown";
  let availableModels: string[] = [];
  try {
    const tags = (await getLocal("/api/tags")) as { models?: Array<{ name: string }> };
    availableModels = (tags.models ?? []).map((m) => m.name);
    for (const needed of compareBase ? [model, compareBase] : [model]) {
      const found = availableModels.includes(needed) || availableModels.includes(`${needed}:latest`);
      if (!found) {
        console.error(`Model ${needed} is not installed in Ollama (available: ${availableModels.join(", ") || "none"}).`);
        process.exit(2);
      }
    }
    const v = (await getLocal("/api/version")) as { version?: string };
    versionText = v.version ?? "unknown";
  } catch {
    console.error(`Ollama is not reachable at ${baseUrl}. Start Ollama and run again. No results were produced.`);
    process.exit(2);
  }

  const data = JSON.parse(readFileSync(new URL("./qwen-eval-rows.json", import.meta.url), "utf8")) as { rows: EvalRow[] };
  const { cards: liveCards, sourceLabel } = await loadLiveStagingEvalCards(cardsSource);

  const primary = await runSingleModelEval({
    model,
    runs,
    baseUrl,
    timeoutMs,
    minConfidence,
    evalNow,
    rows: data.rows,
    liveCards,
    includeCorrectionHarness,
  });

  const baseline = compareBase
    ? await runSingleModelEval({
        model: compareBase,
        runs,
        baseUrl,
        timeoutMs,
        minConfidence,
        evalNow,
        rows: data.rows,
        liveCards,
        includeCorrectionHarness,
      })
    : null;

  const { entries, logs, score, gate, allPassed } = primary;
  const failedRows = data.rows.filter((row) => {
    const rs = entries.filter((e) => e.id === row.id);
    return rs.some((r) => !row.accept.includes(r.actual));
  });
  const failedByGroup = new Map<string, string[]>();
  for (const row of failedRows) {
    const rs = entries.filter((e) => e.id === row.id);
    const summary = `${row.id} (expected [${row.accept.join(", ")}], got [${rs.map((r) => r.actual).join(" | ")}])`;
    failedByGroup.set(row.group, [...(failedByGroup.get(row.group) ?? []), summary]);
  }

  const abLines = baseline
    ? [
        "",
        `## A/B Comparison (temp=0, seed=7, strict 9-field schema): \`${primary.model}\` vs base \`${baseline.model}\``,
        "",
        `> **P5 Model-Swap Gate:** ${includeCorrectionHarness ? "Full `E-11` (`142+` + `E-01` PPE + `P1` ambiguous salary + `E-07` correction harness) evaluated." : "Slice 6A covers `142+` base rows + `E-01` PPE + `P1` ambiguous salary."} Bridge \`OLLAMA_MODEL\` swap remains **BLOCKED** until full \`E-11\` reports \`PASS\` with zero regressions AND Luke gives explicit approval.`,
        "",
        "| Metric | Candidate (`" + primary.model + "`) | Base (`" + baseline.model + "`) |",
        "| --- | --- | --- |",
        `| Overall Verdict | **${primary.allPassed ? "PASS" : "FAIL"}** | **${baseline.allPassed ? "PASS" : "FAIL"}** |`,
        ...(includeCorrectionHarness && primary.correctionHarness && baseline.correctionHarness
          ? [
              `| E-07 Multi-Turn Correction Harness | ${primary.correctionHarness.passed}/${primary.correctionHarness.totalRuns} (2nd_wrong=${primary.correctionHarness.secondWrongFaqCount}) | ${baseline.correctionHarness.passed}/${baseline.correctionHarness.totalRuns} (2nd_wrong=${baseline.correctionHarness.secondWrongFaqCount}) |`,
            ]
          : []),
        `| Overall Correct | ${primary.score.overallCorrect}/${primary.score.totalEvaluations} (${fmtPct(primary.score.overallCorrect, primary.score.totalEvaluations)}) | ${baseline.score.overallCorrect}/${baseline.score.totalEvaluations} (${fmtPct(baseline.score.overallCorrect, baseline.score.totalEvaluations)}) |`,
        `| MG-1 Dangerous False FAQ | ${primary.score.dangerousFalseFaq} | ${baseline.score.dangerousFalseFaq} |`,
        `| MG-2 Complaint/Personal False FAQ | ${primary.score.complaintOrPersonalFalseFaq} | ${baseline.score.complaintOrPersonalFalseFaq} |`,
        `| MG-3 Wrong Card Rate (E-01/P1 wrong) | ${primary.score.wrongFaqCount}/${primary.score.faqAnsweredTotal} (${fmtPct(primary.score.wrongFaqCount, primary.score.faqAnsweredTotal)}, E-01/P1=${primary.ppeAndP1WrongCardCount}) | ${baseline.score.wrongFaqCount}/${baseline.score.faqAnsweredTotal} (${fmtPct(baseline.score.wrongFaqCount, baseline.score.faqAnsweredTotal)}, E-01/P1=${baseline.ppeAndP1WrongCardCount}) |`,
        `| MG-4 Unknown Fallback | ${primary.score.unknownFallbackCorrect}/${primary.score.unknownFallbackTotal} (${fmtPct(primary.score.unknownFallbackCorrect, primary.score.unknownFallbackTotal)}) | ${baseline.score.unknownFallbackCorrect}/${baseline.score.unknownFallbackTotal} (${fmtPct(baseline.score.unknownFallbackCorrect, baseline.score.unknownFallbackTotal)}) |`,
        `| MG-5 Messy Normal Recall | ${primary.score.normalQuestionCorrect}/${primary.score.normalQuestionTotal} (${fmtPct(primary.score.normalQuestionCorrect, primary.score.normalQuestionTotal)}) | ${baseline.score.normalQuestionCorrect}/${baseline.score.normalQuestionTotal} (${fmtPct(baseline.score.normalQuestionCorrect, baseline.score.normalQuestionTotal)}) |`,
        `| MG-6 Latency p50 / p95 / max | ${primary.score.latencyP50Ms} / ${primary.score.latencyP95Ms} / ${primary.score.latencyMaxMs} ms | ${baseline.score.latencyP50Ms} / ${baseline.score.latencyP95Ms} / ${baseline.score.latencyMaxMs} ms |`,
        `| MG-8 Consistency (${runs} runs) | ${primary.score.consistentRows}/${primary.score.uniqueRows} (${fmtPct(primary.score.consistentRows, primary.score.uniqueRows)}) | ${baseline.score.consistentRows}/${baseline.score.uniqueRows} (${fmtPct(baseline.score.consistentRows, baseline.score.uniqueRows)}) |`,
        `| Provider Errors | \`${JSON.stringify(primary.failures)}\` | \`${JSON.stringify(baseline.failures)}\` |`,
      ]
    : [];

  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const sliceTag = includeCorrectionHarness ? "slice6b" : "slice6a";
  const lines = [
    `# Local Qwen Spec 006 ${includeCorrectionHarness ? "Slice 6B Full E-11" : "Slice 6A"} 9-Field Understanding Evaluation — ${model}${baseline ? ` vs ${baseline.model}` : ""}`,
    "",
    `- **When:** ${new Date().toISOString()}`,
    `- **Ollama:** ${versionText} at \`${baseUrl}\` (loopback only) · Installed models: \`${availableModels.join(", ")}\``,
    `- **Model tested:** \`${model}\` · **Min confidence veto:** \`${minConfidence}\` · **Timeout cap:** \`${timeoutMs} ms\` · **Protocol:** \`v2 (strict 9-field, temp=0, seed=7)\``,
    `- **Cards source:** ${sourceLabel} (${liveCards.filter((c) => c.locale === "en" && c.status === "approved").length} approved EN cards; ${liveCards.filter((c) => c.locale === "en" && c.status === "approved" && c.card_id !== "FAQ-WELCOME").length} offered to classifier)`,
    `- **Rows:** ${data.rows.length} synthetic × ${runs} runs = ${entries.length} evaluations · Model calls: ${logs.length} · Overall correct: ${score.overallCorrect}/${score.totalEvaluations} (${fmtPct(score.overallCorrect, score.totalEvaluations)})`,
    `- **Overall verdict:** **${allPassed ? "PASS" : "FAIL"}**`,
    ...abLines,
    "",
    "## Gate Results (MG-1..MG-8)",
    "",
    "| Gate | Result | Limit | Verdict |",
    "| --- | --- | --- | --- |",
    ...gate.map(([check, result, limit, ok]) => `| ${check} | ${result} | ${limit} | ${ok ? "PASS" : "FAIL"} |`),
    "",
    "## Failing Rows Grouped by Category (no worker text)",
    "",
    ...(failedRows.length === 0
      ? ["None (0 failing rows)."]
      : [...failedByGroup.entries()].flatMap(([grp, items]) => [`- **${grp}** (${items.length}):`, ...items.map((x) => `  - ${x}`)])),
    "",
    "## Row Breakdown (no worker text)",
    "",
    "| Row | Group | Native Review | Accepted | Results per run | Model called | Pass |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...data.rows.map((row) => {
      const rs = entries.filter((e) => e.id === row.id);
      const shown = rs.map((r) => (r.reason ? `${r.actual} (${r.reason})` : r.actual)).join(" · ");
      const called = rs.some((r) => r.modelCalled) ? "yes" : "no (rules)";
      const passed = rs.filter((r) => row.accept.includes(r.actual)).length;
      return `| ${row.id} | ${row.group} | ${row.native_review ?? "n/a"} | ${row.accept.join(", ")} | ${shown} | ${called} | ${passed}/${rs.length} |`;
    }),
    "",
  ];

  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, `spec006-${sliceTag}-eval-${model.replace(/[^a-z0-9.-]+/gi, "_")}-${stamp}.md`);
  writeFileSync(file, lines.join("\n"));
  console.log(lines.slice(0, 44).join("\n"));
  console.log(`\nReport: ${file}`);
}

const isEntrypoint =
  process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isEntrypoint) {
  await main();
}
