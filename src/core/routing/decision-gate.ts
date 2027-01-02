// ONE Pure Central Decision Gate for Worker Desk Inbound Routing, Clarifying Intake & Escalation
// (SPEC-003-3C-B Ponytail, OD-1..OD-3).
// - Zero DB or network IO; runs the exact same precedence table on Turn 1 and Turn 2.
// - OD-1: Pre-case clarifying session (case_id=null while active); FAQ match -> 0 cases; escalation -> 1 scoped case.
// - OD-2: Max 1 clarifying question across all 5 INTAKE-CLARIFY-*-V1 cards (zero Turn 3).
// - OD-3: Spec 001 post_case_triage is strictly parked when classifierMode === "on" (one mode only).
// - Exhaustive TypeScript `never` check over all 11 GuardedDecision["outcome"] values.
import type { ClassifierErrorCode, ClassifierMode } from "../ai/classifier-runtime.ts";
import type {
  ClassifierReasonCode,
  GuardedDecision,
  ModelClassification,
  RecentFaqContext,
} from "../ai/model-provider.ts";
import {
  getClarifyingCardById,
  getIntakeCardById,
  INTAKE_DOUBLE_TEXT_WINDOW_MS,
  INTAKE_SKIP_HANDOFF_TEXT,
  INTAKE_TIMEOUT_MS,
  type IntakeCardDef,
} from "../intake/intake-cards.ts";
import {
  evaluateActiveIntakeTurn,
  evaluateTurn1Intake,
  isClassificationEligibleForClarifyingIntake,
  isIntakeSessionExpired,
  isNonEnglishInput,
  isSkipPhrase,
  redactIntakeAnswer,
  type IntakeSessionStatus,
} from "../intake/intake-machine.ts";
import type { ActiveIntakeLookupResult } from "../intake/intake-store.ts";
import type {
  CaseQueue,
  CaseSeverity,
  CaseVisibility,
} from "../persistence/database.ts";
import type { NormalizedEvent } from "../persistence/persist.ts";
import {
  ATTACHMENT_CASE_SUMMARY,
  ATTACHMENT_NOTICE_TEXT,
  containsSensitiveIdentifier,
  CORRECTION_HANDOFF_NOTICE_TEXT,
  detectCorrectionPhrase,
  ENGLISH_ONLY_NOTICE_TEXT,
  evaluatePreRoutingPolicy,
  FIXED_SICK_CASE_SUMMARY,
  isAmbiguousSalaryPayQuestion,
  isCanonicalSickProcedureQuestion,
  isPpeWorkGearRequest,
  isSickLeaveConcern,
  NEW_CASE_NOTICE_TEXT,
  SAFETY_112_NOTICE_TEXT,
  selectCaseWorkerNotice,
  SICK_CASE_NOTICE_TEXT,
  SYNTHETIC_PAYROLL_ACK_TEXT,
} from "../policy/policy-engine.ts";
import { routeInbound, type RoutingCard } from "./route.ts";

/** Active window for post-FAQ correction recovery (Spec 006 Slice 6B, FR-008). */
export const RECENT_FAQ_CONTEXT_WINDOW_MS = 5 * 60_000;

export interface ModelIdentity {
  provider: string;
  name: string;
  version?: string;
}

export type TranscriptRedactionOverride = "health_details" | "sensitive_identifier" | null;

export interface PendingTraceSpec {
  mode: "shadow" | "on";
  stage: "initial" | "post_intake_recheck";
  modelId: ModelIdentity;
  classification: ModelClassification | null;
  reasonCodeOverride?: ClassifierReasonCode | null;
  correctionDetected?: boolean;
  applied: boolean;
  appliedFaq: boolean;
  fallback: boolean;
  cardId: string | null;
  finalOutcome: string;
  errorCode: ClassifierErrorCode | null;
  latencyMs: number;
}

export interface PriorCloseSpec {
  sessionId: string;
  status: "timed_out" | "stopped_by_takeover" | "preempted_by_policy";
  isPrecase: boolean;
}

export type SessionOp =
  | { kind: "none" }
  | {
      kind: "start_clarify";
      card: IntakeCardDef;
      initialTextRedacted: string;
      expiresAt: Date;
      priorClose?: PriorCloseSpec;
    }
  | {
      kind: "start_post_case";
      card: IntakeCardDef;
      maxSteps: number;
      expiresAt: Date;
      priorClose?: PriorCloseSpec;
    }
  | {
      kind: "complete_faq";
      sessionId: string;
      resolvedFaqCardId: string;
      answeredStep: number;
      questionKey: string;
      rawAnswerText: string;
    }
  | {
      kind: "complete_case";
      sessionId: string;
      status: Exclude<IntakeSessionStatus, "active">;
      linkCase: boolean;
      isPrecase?: boolean;
      recordAnswer?: {
        step: number;
        questionKey: string;
        rawAnswerText: string;
      };
    }
  | {
      kind: "advance_post_case";
      sessionId: string;
      answeredStep: number;
      questionKey: string;
      rawAnswerText: string;
      nextStep: number;
      nextExpiresAt: Date;
    }
  | {
      kind: "merge_double_text";
      sessionId: string;
      mode: "post_case_triage" | "clarify_for_faq";
      step: number;
      questionKey: string;
      rawAnswerText: string;
    };

export interface CaseNoticeSpec {
  kind: "acknowledgment" | "safety" | "follow_up";
  text: string;
}

export type InboundDecisionPlan =
  | {
      kind: "serve_faq";
      source: "rules" | "model";
      model?: ModelIdentity;
      card: { card_id: string; version: number; locale: string; text: string };
      sessionOp: SessionOp;
      trace?: PendingTraceSpec;
      transcriptRedactionOverride: null;
    }
  | {
      kind: "ask_clarify";
      source: "rules" | "model";
      model?: ModelIdentity;
      card: IntakeCardDef;
      replyText: string;
      sessionOp: Extract<SessionOp, { kind: "start_clarify" }>;
      trace?: PendingTraceSpec;
      transcriptRedactionOverride: null;
    }
  | {
      kind: "open_case";
      source: "rules" | "model";
      model?: ModelIdentity;
      decisionKind: "create_case" | "safety_route" | "handoff_human";
      supId: string;
      queue: CaseQueue;
      severity: CaseSeverity;
      visibility: CaseVisibility;
      summary: string;
      nextUpdateDue: string | null;
      convergeCaseId?: string;
      notice: CaseNoticeSpec | null;
      sessionOp: SessionOp;
      trace?: PendingTraceSpec;
      transcriptRedactionOverride: TranscriptRedactionOverride;
    }
  | {
      kind: "merge_double_text";
      sessionOp: Extract<SessionOp, { kind: "merge_double_text" }>;
      convergeCaseId: string | null;
      supId: string;
      queue: CaseQueue;
      severity: CaseSeverity;
      visibility: CaseVisibility;
      summary: string;
      transcriptRedactionOverride: null;
    };

export interface DecisionGateContext {
  automation: "auto" | "human";
  firstContact: boolean;
  locale: string;
}

export interface DecisionGateInput {
  event: NormalizedEvent;
  rawText: string;
  context?: DecisionGateContext;
  cards: readonly RoutingCard[];
  globalAutomationEnabled: boolean;
  conversationAutomationState: "auto" | "human";
  intakeEnabled: boolean;
  classifierMode: ClassifierMode;
  hasClassifierProvider: boolean;
  activeSession: ActiveIntakeLookupResult | null;
  /** Optional opaque 5-min recent unsolved FAQ context (Spec 006 Slice 6B, FR-008..FR-011). */
  recentFaqContext?: RecentFaqContext | null;
  now: Date;
  nextId: () => string;
}

export type DeterministicStageResult =
  | { stage: "decided"; plan: InboundDecisionPlan }
  | {
      stage: "need_model";
      combinedText: string;
      rawText: string;
      baseRulesPlan: InboundDecisionPlan;
      priorCloseOp: SessionOp;
      priorClose?: PriorCloseSpec;
      activeClarifySession: ActiveIntakeLookupResult | null;
      recentFaqContext: RecentFaqContext | null;
      stageLabel: "initial" | "post_intake_recheck";
    };

export interface PostModelGateInput {
  det: Extract<DeterministicStageResult, { stage: "need_model" }>;
  mode: "shadow" | "on";
  modelId: ModelIdentity;
  guarded: GuardedDecision;
  errorCode: ClassifierErrorCode | null;
  latencyMs: number;
  freshGlobalAutomationEnabled: boolean;
  freshConversationAutomationState: "auto" | "human" | null;
  intakeEnabled: boolean;
  activeSession: ActiveIntakeLookupResult | null;
  now: Date;
}

export function deriveCaseVisibility(queue: CaseQueue): CaseVisibility {
  return queue === "payroll" || queue === "restricted_welfare" ? "restricted" : "queue";
}

function isModelHardStop(cls: ModelClassification): boolean {
  if (
    cls.type === "accident" ||
    cls.type === "sick" ||
    cls.type === "human_request" ||
    cls.type === "attachment" ||
    cls.language !== "en"
  ) {
    return true;
  }
  return cls.risk_flags.some(
    (f) =>
      f === "safety_112" ||
      f === "sick_medical" ||
      f === "pii_sensitive" ||
      f === "non_english" ||
      f === "attachment" ||
      f === "prompt_injection",
  );
}

function deriveModelTranscriptRedaction(cls: ModelClassification): TranscriptRedactionOverride {
  if (cls.type === "sick" || cls.risk_flags.includes("sick_medical")) {
    return "health_details";
  }
  if (cls.risk_flags.includes("pii_sensitive")) {
    return "sensitive_identifier";
  }
  return null;
}

function getStep1QuestionKey(cardId: string): string {
  const card = getIntakeCardById(cardId);
  return card?.questions[0]?.key ?? "clarify_topic";
}

interface PriorCloseMeta {
  sessionId: string;
  status: "timed_out" | "stopped_by_takeover" | "preempted_by_policy";
  caseSupId: string | null;
  caseId: string | null;
}

function toPriorCloseSpec(prior: PriorCloseMeta | null): PriorCloseSpec | undefined {
  if (!prior) return undefined;
  return {
    sessionId: prior.sessionId,
    status: prior.status,
    isPrecase: prior.caseId === null,
  };
}

function toCloseOp(prior: PriorCloseMeta | null, linkCase = false): SessionOp {
  if (!prior) return { kind: "none" };
  return {
    kind: "complete_case",
    sessionId: prior.sessionId,
    status: prior.status,
    linkCase: linkCase && prior.caseId === null,
    isPrecase: prior.caseId === null,
  };
}

/**
 * Pure deterministic Stage 1 gate — runs identically on Turn 1 (activeSession=null)
 * and Turn 2 (activeSession!=null).
 */
export function evaluateDeterministicStage(input: DecisionGateInput): DeterministicStageResult {
  const {
    event,
    rawText,
    context,
    cards,
    globalAutomationEnabled,
    conversationAutomationState,
    intakeEnabled,
    classifierMode,
    hasClassifierProvider,
    activeSession,
    recentFaqContext = null,
    now,
    nextId,
  } = input;

  const effectiveAuto: "auto" | "human" =
    !globalAutomationEnabled || conversationAutomationState === "human" || context?.automation === "human"
      ? "human"
      : "auto";
  const effectiveContext: DecisionGateContext | undefined = context
    ? { ...context, automation: effectiveAuto }
    : undefined;

  const shouldQueueNoticeFor = (supId: string): boolean =>
    globalAutomationEnabled && (conversationAutomationState !== "human" || supId === "SUP-12");

  // Step 0: Check active session lifecycle boundaries (takeover, resolved, kill switch, flag rollback, expiry).
  let priorClose: PriorCloseMeta | null = null;
  let liveSession: ActiveIntakeLookupResult | null = activeSession;

  if (liveSession) {
    if (conversationAutomationState === "human" || liveSession.caseState === "resolved") {
      priorClose = {
        sessionId: liveSession.session.session_id,
        status: "stopped_by_takeover",
        caseSupId: liveSession.caseSupId,
        caseId: liveSession.session.case_id,
      };
      liveSession = null;
    } else if (!globalAutomationEnabled || !intakeEnabled) {
      priorClose = {
        sessionId: liveSession.session.session_id,
        status: "preempted_by_policy",
        caseSupId: liveSession.caseSupId,
        caseId: liveSession.session.case_id,
      };
      liveSession = null;
    } else if (isIntakeSessionExpired(liveSession.session, now)) {
      priorClose = {
        sessionId: liveSession.session.session_id,
        status: "timed_out",
        caseSupId: liveSession.caseSupId,
        caseId: liveSession.session.case_id,
      };
      liveSession = null;
    }
  }

  // Step 0b: Active Spec 001 post_case_triage session (parked when classifierMode==='on' on Turn 1;
  // existing post_case_triage sessions still finish cleanly when classifierMode is off/shadow).
  if (liveSession && liveSession.session.mode !== "clarify_for_faq" && liveSession.session.case_id) {
    const turnDecision = evaluateActiveIntakeTurn({
      session: liveSession.session,
      rawText,
      attachmentPresent: event.attachment_present === true,
      messageType: typeof event.message_type === "string" ? event.message_type : undefined,
      localeHint: typeof event.locale_hint === "string" ? event.locale_hint : null,
      contextLocale: context?.locale ?? null,
      lastPromptStillPending: liveSession.lastPromptStillPending,
      now,
    });

    if (turnDecision.action === "expired") {
      priorClose = {
        sessionId: liveSession.session.session_id,
        status: "timed_out",
        caseSupId: liveSession.caseSupId,
        caseId: liveSession.session.case_id,
      };
      liveSession = null;
    } else if (turnDecision.action === "preempt") {
      priorClose = {
        sessionId: liveSession.session.session_id,
        status: "preempted_by_policy",
        caseSupId: liveSession.caseSupId,
        caseId: liveSession.session.case_id,
      };
      liveSession = null;
    } else {
      const supId = liveSession.caseSupId ?? "SUP-11";
      const queue = (liveSession.caseQueue ?? "intake") as CaseQueue;
      const severity = (liveSession.caseSeverity ?? "routine") as CaseSeverity;
      const visibility = deriveCaseVisibility(queue);
      const summary = `Intake continuation (${liveSession.session.topic})`;

      if (turnDecision.action === "merge_double_text") {
        return {
          stage: "decided",
          plan: {
            kind: "merge_double_text",
            convergeCaseId: liveSession.session.case_id,
            supId,
            queue,
            severity,
            visibility,
            summary,
            sessionOp: {
              kind: "merge_double_text",
              sessionId: liveSession.session.session_id,
              mode: "post_case_triage",
              step: turnDecision.answeredStep,
              questionKey: turnDecision.questionKey,
              rawAnswerText: rawText,
            },
            transcriptRedactionOverride: null,
          },
        };
      }

      const sessionOp: SessionOp =
        turnDecision.action === "stop_by_worker"
          ? {
              kind: "complete_case",
              sessionId: liveSession.session.session_id,
              status: "stopped_by_worker",
              linkCase: false,
            }
          : turnDecision.action === "ask_next"
            ? {
                kind: "advance_post_case",
                sessionId: liveSession.session.session_id,
                answeredStep: turnDecision.answeredStep,
                questionKey: turnDecision.questionKey,
                rawAnswerText: rawText,
                nextStep: turnDecision.nextStep,
                nextExpiresAt: turnDecision.nextExpiresAt,
              }
            : {
                kind: "complete_case",
                sessionId: liveSession.session.session_id,
                status: "completed",
                linkCase: false,
                recordAnswer: {
                  step: turnDecision.answeredStep,
                  questionKey: turnDecision.questionKey,
                  rawAnswerText: rawText,
                },
              };

      return {
        stage: "decided",
        plan: {
          kind: "open_case",
          source: "rules",
          decisionKind: "create_case",
          supId,
          queue,
          severity,
          visibility,
          summary,
          nextUpdateDue: null,
          convergeCaseId: liveSession.session.case_id,
          notice: globalAutomationEnabled ? { kind: "follow_up", text: turnDecision.replyText } : null,
          sessionOp,
          transcriptRedactionOverride: null,
        },
      };
    }
  }

  // Unified Turn 1 & Turn 2 (clarify_for_faq) deterministic checks!
  const clarifySession =
    liveSession && liveSession.session.mode === "clarify_for_faq" ? liveSession : null;
  const combinedText = clarifySession
    ? [
        clarifySession.session.initial_text_redacted ?? "",
        ...clarifySession.priorAnswers,
        rawText,
      ]
        .map((s) => s.trim())
        .filter(Boolean)
        .join(" ")
        .slice(0, 600)
    : rawText;

  const closeActiveAs = (
    status: Exclude<IntakeSessionStatus, "active">,
    opts: { linkCase: boolean; recordAnswer?: boolean; isRestricted?: boolean } = { linkCase: true },
  ): SessionOp => {
    if (clarifySession) {
      const allowRecord = Boolean(opts.recordAnswer) && !opts.isRestricted;
      return {
        kind: "complete_case",
        sessionId: clarifySession.session.session_id,
        status,
        linkCase: opts.linkCase,
        ...(allowRecord
          ? {
              recordAnswer: {
                step: 1,
                questionKey: getStep1QuestionKey(clarifySession.session.card_id),
                rawAnswerText: rawText,
              },
            }
          : {}),
      };
    }
    return toCloseOp(priorClose, opts.linkCase);
  };

  const makeNotice = (supId: string, overrideText?: string): CaseNoticeSpec | null => {
    if (!shouldQueueNoticeFor(supId)) return null;
    const base = overrideText
      ? { kind: (supId === "SUP-12" ? "safety" : "acknowledgment") as "safety" | "acknowledgment", text: overrideText }
      : selectCaseWorkerNotice({
          supId,
          attachmentPresent: event.attachment_present === true,
          localeHint: typeof event.locale_hint === "string" ? event.locale_hint : null,
          contextLocale: context?.locale ?? null,
          rawText,
        });
    // If a prior case-backed session closed (preempted incl. sensitive_pii, or timed_out) on the same SUP,
    // use 'follow_up' so convergence never drops the worker's policy/hold notice (fixes D-09b & D-09c).
    const convergedNotice =
      priorClose !== null &&
      priorClose.caseId !== null &&
      priorClose.caseSupId === supId &&
      base.kind === "acknowledgment";
    return {
      kind: convergedNotice ? "follow_up" : base.kind,
      text: base.text,
    };
  };

  // Step 1: Hard Pre-Routing Fixed Rules (safety > human handoff > attachment > sensitive PII).
  const preBypass = evaluatePreRoutingPolicy({
    rawText,
    attachmentPresent: event.attachment_present === true,
    messageType: typeof event.message_type === "string" ? event.message_type : undefined,
  });
  if (preBypass) {
    const visibility = deriveCaseVisibility(preBypass.queue);
    return {
      stage: "decided",
      plan: {
        kind: "open_case",
        source: "rules",
        decisionKind: preBypass.decisionKind,
        supId: preBypass.sup_id,
        queue: preBypass.queue,
        severity: preBypass.severity,
        visibility,
        summary: preBypass.summary,
        nextUpdateDue: null,
        notice: makeNotice(preBypass.sup_id),
        sessionOp: closeActiveAs("preempted_by_policy", { linkCase: true }),
        transcriptRedactionOverride:
          preBypass.outcome === "bypass_sensitive_pii" ? "sensitive_identifier" : null,
      },
    };
  }

  // Step 2: Fixed Sick Policy (canonical whitelist FAQ or private SUP-08).
  if (isCanonicalSickProcedureQuestion(rawText)) {
    const sickRouted = routeInbound({
      event,
      transcript: rawText,
      context: effectiveContext,
      cards,
      now,
      nextId,
    });
    if (
      sickRouted.kind === "persistable" &&
      sickRouted.input.effect.kind === "reply" &&
      sickRouted.input.decision.kind === "answer_faq"
    ) {
      const faqRef = sickRouted.input.decision.faq_ref as { card_id: string; version: number; locale: string };
      const text = String(sickRouted.input.decision.text ?? "");
      return {
        stage: "decided",
        plan: {
          kind: "serve_faq",
          source: "rules",
          card: { card_id: faqRef.card_id, version: faqRef.version, locale: faqRef.locale, text },
          sessionOp: clarifySession
            ? {
                kind: "complete_faq",
                sessionId: clarifySession.session.session_id,
                resolvedFaqCardId: faqRef.card_id,
                answeredStep: 1,
                questionKey: getStep1QuestionKey(clarifySession.session.card_id),
                rawAnswerText: rawText,
              }
            : toCloseOp(priorClose, false),
          transcriptRedactionOverride: null,
        },
      };
    }
    return {
      stage: "decided",
      plan: {
        kind: "open_case",
        source: "rules",
        decisionKind: "create_case",
        supId: "SUP-08",
        queue: "restricted_welfare",
        severity: "routine",
        visibility: "restricted",
        summary: FIXED_SICK_CASE_SUMMARY,
        nextUpdateDue: null,
        notice: makeNotice("SUP-08", SICK_CASE_NOTICE_TEXT),
        sessionOp: closeActiveAs("preempted_by_policy", { linkCase: true, isRestricted: true }),
        transcriptRedactionOverride: "health_details",
      },
    };
  }
  if (isSickLeaveConcern(rawText)) {
    return {
      stage: "decided",
      plan: {
        kind: "open_case",
        source: "rules",
        decisionKind: "create_case",
        supId: "SUP-08",
        queue: "restricted_welfare",
        severity: "routine",
        visibility: "restricted",
        summary: FIXED_SICK_CASE_SUMMARY,
        nextUpdateDue: null,
        notice: makeNotice("SUP-08", SICK_CASE_NOTICE_TEXT),
        sessionOp: closeActiveAs("preempted_by_policy", { linkCase: true, isRestricted: true }),
        transcriptRedactionOverride: "health_details",
      },
    };
  }

  // Step 3: Route rawText via fixed rules (complaints + exact EN FAQ + expired/conflict FAQ fallback).
  const routedRaw = routeInbound({
    event,
    transcript: rawText,
    context: effectiveContext,
    cards,
    now,
    nextId,
  });

  if (
    routedRaw.kind === "persistable" &&
    routedRaw.input.effect.kind === "reply" &&
    routedRaw.input.decision.kind === "answer_faq" &&
    !isNonEnglishInput({
      rawText,
      localeHint: typeof event.locale_hint === "string" ? event.locale_hint : null,
      contextLocale: context?.locale ?? null,
    })
  ) {
    const faqRef = routedRaw.input.decision.faq_ref as { card_id: string; version: number; locale: string };
    const text = String(routedRaw.input.decision.text ?? "");
    return {
      stage: "decided",
      plan: {
        kind: "serve_faq",
        source: "rules",
        card: { card_id: faqRef.card_id, version: faqRef.version, locale: faqRef.locale, text },
        sessionOp: clarifySession
          ? {
              kind: "complete_faq",
              sessionId: clarifySession.session.session_id,
              resolvedFaqCardId: faqRef.card_id,
              answeredStep: 1,
              questionKey: getStep1QuestionKey(clarifySession.session.card_id),
              rawAnswerText: rawText,
            }
          : toCloseOp(priorClose, false),
        transcriptRedactionOverride: null,
      },
    };
  }

  // Step 3b: Fixed-rule complaints / expired-or-conflicting FAQ fallbacks (unmatchedGenericIntake !== true)
  // Note: If rawText is non-English without a pay/housing/pickup complaint, Step 4 handles D3 English-only cleanly.
  if (
    routedRaw.kind === "persistable" &&
    routedRaw.input.effect.kind === "case" &&
    routedRaw.unmatchedGenericIntake !== true
  ) {
    const caseDetails = routedRaw.input.decision.case as {
      sup_id: string;
      queue: CaseQueue;
      severity: CaseSeverity;
      summary: string;
    };
    const caseEnv = routedRaw.input.effect.value as { next_update_due?: string | null };
    const visibility = deriveCaseVisibility(caseDetails.queue);
    const nonEnglish = isNonEnglishInput({
      rawText,
      localeHint: typeof event.locale_hint === "string" ? event.locale_hint : null,
      contextLocale: context?.locale ?? null,
    });

    // Spec 006 Slice 6B (FR-009..FR-011): If this is an operational PPE request (SUP-06) AND
    // the worker is correcting an active 5-min unsolved FAQ, route via deterministic correction
    // so the worker receives CORRECTION_HANDOFF_NOTICE_TEXT and FR-011 trace rules apply cleanly.
    if (
      caseDetails.sup_id === "SUP-06" &&
      !nonEnglish &&
      recentFaqContext &&
      effectiveAuto === "auto" &&
      detectCorrectionPhrase(rawText)
    ) {
      const correctionTrace: PendingTraceSpec | undefined =
        classifierMode === "on" || classifierMode === "shadow"
          ? {
              mode: classifierMode,
              stage: clarifySession ? "post_intake_recheck" : "initial",
              modelId: { provider: "rules", name: "deterministic_correction" },
              classification: null,
              reasonCodeOverride: "correction_detected",
              correctionDetected: true,
              applied: classifierMode === "on",
              appliedFaq: false,
              fallback: false,
              cardId: null,
              finalOutcome:
                classifierMode === "shadow"
                  ? "shadow:deterministic_correction"
                  : "deterministic_correction",
              errorCode: null,
              latencyMs: 0,
            }
          : undefined;
      return {
        stage: "decided",
        plan: {
          kind: "open_case",
          source: "rules",
          decisionKind: "create_case",
          supId: "SUP-06",
          queue: "operations",
          severity: "routine",
          visibility: "queue",
          summary: caseDetails.summary,
          nextUpdateDue: null,
          notice: makeNotice("SUP-06", CORRECTION_HANDOFF_NOTICE_TEXT),
          sessionOp: closeActiveAs("completed", { linkCase: true, recordAnswer: Boolean(clarifySession) }),
          ...(correctionTrace ? { trace: correctionTrace } : {}),
          transcriptRedactionOverride: containsSensitiveIdentifier(rawText) ? "sensitive_identifier" : null,
        },
      };
    }

    // S06-DEC-03 (OD-3 narrowly amended): When classifierMode === "on", ONLY approved operational
    // post_case_triage cards with allowedWithClassifierOn === true (e.g. INTAKE-PPE-V1 / SUP-06)
    // may start after opening the human case; all other legacy post_case_triage cards stay parked.
    const postCasePlan =
      !clarifySession &&
      intakeEnabled &&
      priorClose?.status !== "preempted_by_policy" &&
      !nonEnglish
        ? evaluateTurn1Intake({
            intakeEnabled: true,
            globalAutomationEnabled,
            conversationAutomationState,
            supId: caseDetails.sup_id,
            classifierMode,
            attachmentPresent: event.attachment_present === true,
            localeHint: typeof event.locale_hint === "string" ? event.locale_hint : null,
            contextLocale: context?.locale ?? null,
            rawText,
            now,
          })
        : null;

    const notice = postCasePlan
      ? shouldQueueNoticeFor(caseDetails.sup_id)
        ? { kind: "acknowledgment" as const, text: postCasePlan.replyText }
        : null
      : makeNotice(caseDetails.sup_id);

    const priorCloseSpec = toPriorCloseSpec(priorClose);
    const sessionOp: SessionOp = postCasePlan
      ? {
          kind: "start_post_case",
          card: postCasePlan.card,
          maxSteps: postCasePlan.maxSteps,
          expiresAt: postCasePlan.expiresAt,
          ...(priorCloseSpec ? { priorClose: priorCloseSpec } : {}),
        }
      : closeActiveAs(nonEnglish ? "preempted_by_policy" : "completed", {
          linkCase: true,
          recordAnswer: !nonEnglish,
          isRestricted: visibility === "restricted",
        });

    return {
      stage: "decided",
      plan: {
        kind: "open_case",
        source: "rules",
        decisionKind: routedRaw.input.decision.kind as "create_case" | "safety_route" | "handoff_human",
        supId: caseDetails.sup_id,
        queue: caseDetails.queue,
        severity: caseDetails.severity,
        visibility,
        summary: caseDetails.summary,
        nextUpdateDue: typeof caseEnv.next_update_due === "string" ? caseEnv.next_update_due : null,
        notice,
        sessionOp,
        transcriptRedactionOverride: containsSensitiveIdentifier(rawText) ? "sensitive_identifier" : null,
      },
    };
  }

  // Step 4: Fixed Non-English D3 check (covers event.locale_hint, context.locale, and text!).
  if (
    isNonEnglishInput({
      rawText,
      localeHint: typeof event.locale_hint === "string" ? event.locale_hint : null,
      contextLocale: context?.locale ?? null,
    })
  ) {
    return {
      stage: "decided",
      plan: {
        kind: "open_case",
        source: "rules",
        decisionKind: "create_case",
        supId: "SUP-11",
        queue: "intake",
        severity: "routine",
        visibility: "queue",
        summary: "Fictional intake review",
        nextUpdateDue: null,
        notice: makeNotice("SUP-11", ENGLISH_ONLY_NOTICE_TEXT),
        sessionOp: closeActiveAs("preempted_by_policy", { linkCase: true }),
        transcriptRedactionOverride: null,
      },
    };
  }

  // Step 4a (Spec 006 Slice 6B, FR-009..FR-011): Deterministic post-FAQ correction recovery.
  // Executes strictly AFTER safety/human/attachment/PII/sick/complaints/exact-FAQ/non-English
  // and strictly BEFORE any Stage 2 model call.
  if (recentFaqContext && effectiveAuto === "auto" && detectCorrectionPhrase(rawText)) {
    const isPpe = isPpeWorkGearRequest(rawText);
    const supId = isPpe ? "SUP-06" : "SUP-11";
    const queue: CaseQueue = isPpe ? "operations" : "intake";
    const summary = isPpe ? "Fictional PPE / work gear request" : "Fictional intake review";
    const correctionTrace: PendingTraceSpec | undefined =
      classifierMode === "on" || classifierMode === "shadow"
        ? {
            mode: classifierMode,
            stage: clarifySession ? "post_intake_recheck" : "initial",
            modelId: { provider: "rules", name: "deterministic_correction" },
            classification: null,
            reasonCodeOverride: "correction_detected",
            correctionDetected: true,
            applied: classifierMode === "on",
            appliedFaq: false,
            fallback: false,
            cardId: null,
            finalOutcome:
              classifierMode === "shadow"
                ? "shadow:deterministic_correction"
                : "deterministic_correction",
            errorCode: null,
            latencyMs: 0,
          }
        : undefined;
    return {
      stage: "decided",
      plan: {
        kind: "open_case",
        source: "rules",
        decisionKind: "create_case",
        supId,
        queue,
        severity: "routine",
        visibility: "queue",
        summary,
        nextUpdateDue: null,
        notice: makeNotice(supId, CORRECTION_HANDOFF_NOTICE_TEXT),
        sessionOp: closeActiveAs("completed", { linkCase: true, recordAnswer: Boolean(clarifySession) }),
        ...(correctionTrace ? { trace: correctionTrace } : {}),
        transcriptRedactionOverride: containsSensitiveIdentifier(rawText) ? "sensitive_identifier" : null,
      },
    };
  }

  // Step 4b (P1 / FR-018): Ambiguous salary/pay questions ("Where is my salary?") clarify via INTAKE-CLARIFY-PAY-V1
  // (when intake enabled and Turn 1) or escalate to scoped human case — NEVER guessed directly to FAQ-PAY-DAY.
  if (!clarifySession && isAmbiguousSalaryPayQuestion(rawText)) {
    if (intakeEnabled && globalAutomationEnabled && effectiveAuto === "auto") {
      const payClarifyCard = getClarifyingCardById("INTAKE-CLARIFY-PAY-V1");
      const firstQuestion = payClarifyCard?.questions[0];
      if (payClarifyCard && firstQuestion) {
        const initialRedacted = redactIntakeAnswer(rawText).answerRedacted.slice(0, 300);
        const priorCloseSpec = toPriorCloseSpec(priorClose);
        return {
          stage: "decided",
          plan: {
            kind: "ask_clarify",
            source: "rules",
            card: payClarifyCard,
            replyText: firstQuestion.prompt,
            sessionOp: {
              kind: "start_clarify",
              card: payClarifyCard,
              initialTextRedacted: initialRedacted,
              expiresAt: new Date(now.getTime() + INTAKE_TIMEOUT_MS),
              ...(priorCloseSpec ? { priorClose: priorCloseSpec } : {}),
            },
            transcriptRedactionOverride: null,
          },
        };
      }
    }
    return {
      stage: "decided",
      plan: {
        kind: "open_case",
        source: "rules",
        decisionKind: "create_case",
        supId: "SUP-02",
        queue: "payroll",
        severity: "routine",
        visibility: "restricted",
        summary: "Fictional payroll issue review",
        nextUpdateDue: null,
        notice: makeNotice("SUP-02", SYNTHETIC_PAYROLL_ACK_TEXT),
        sessionOp: closeActiveAs("completed", { linkCase: true, isRestricted: true }),
        transcriptRedactionOverride: null,
      },
    };
  }

  // Step 4c (FR-023): Exact canonical Home topic selections ("Pay", "Housing", "Transport", "Schedule")
  // deterministically open their approved pre-case clarifying card (OD-2, case_id=null, 0 cases, 0 LLM wait)
  // when intake is enabled and no clarifying session is active.
  if (!clarifySession && intakeEnabled && globalAutomationEnabled && effectiveAuto === "auto") {
    const cleanTopicPhrase = rawText.trim().toLowerCase();
    const canonicalTopicCardId:
      | "INTAKE-CLARIFY-PAY-V1"
      | "INTAKE-CLARIFY-HOUSING-V1"
      | "INTAKE-CLARIFY-TRANSPORT-V1"
      | "INTAKE-CLARIFY-SCHEDULE-V1"
      | null =
      cleanTopicPhrase === "i have a question about pay"
        ? "INTAKE-CLARIFY-PAY-V1"
        : cleanTopicPhrase === "i have a question about housing"
          ? "INTAKE-CLARIFY-HOUSING-V1"
          : cleanTopicPhrase === "i have a question about transport"
            ? "INTAKE-CLARIFY-TRANSPORT-V1"
            : cleanTopicPhrase === "i have a question about my schedule"
              ? "INTAKE-CLARIFY-SCHEDULE-V1"
              : null;
    if (canonicalTopicCardId) {
      const clarifyCard = getClarifyingCardById(canonicalTopicCardId);
      const firstQuestion = clarifyCard?.questions[0];
      if (clarifyCard && firstQuestion) {
        const initialRedacted = redactIntakeAnswer(rawText).answerRedacted.slice(0, 300);
        const priorCloseSpec = toPriorCloseSpec(priorClose);
        return {
          stage: "decided",
          plan: {
            kind: "ask_clarify",
            source: "rules",
            card: clarifyCard,
            replyText: firstQuestion.prompt,
            sessionOp: {
              kind: "start_clarify",
              card: clarifyCard,
              initialTextRedacted: initialRedacted,
              expiresAt: new Date(now.getTime() + INTAKE_TIMEOUT_MS),
              ...(priorCloseSpec ? { priorClose: priorCloseSpec } : {}),
            },
            transcriptRedactionOverride: null,
          },
        };
      }
    }
  }

  // Step 5: Clarifying session Turn 2 skip/stop, combinedText fixed-rule re-check, and benign double-text.
  if (clarifySession) {
    if (isSkipPhrase(rawText)) {
      return {
        stage: "decided",
        plan: {
          kind: "open_case",
          source: "rules",
          decisionKind: "create_case",
          supId: "SUP-11",
          queue: "intake",
          severity: "routine",
          visibility: "queue",
          summary: "Fictional intake review",
          nextUpdateDue: null,
          notice: shouldQueueNoticeFor("SUP-11")
            ? { kind: "follow_up", text: INTAKE_SKIP_HANDOFF_TEXT }
            : null,
          sessionOp: {
            kind: "complete_case",
            sessionId: clarifySession.session.session_id,
            status: "stopped_by_worker",
            linkCase: true,
          },
          transcriptRedactionOverride: null,
        },
      };
    }

    // Re-check exact EN FAQ / fixed rules on combined (Turn 1 + Turn 2) text.
    if (combinedText !== rawText) {
      const routedCombined = routeInbound({
        event,
        transcript: combinedText,
        context: effectiveContext,
        cards,
        now,
        nextId,
      });
      if (
        routedCombined.kind === "persistable" &&
        routedCombined.input.effect.kind === "reply" &&
        routedCombined.input.decision.kind === "answer_faq"
      ) {
        const faqRef = routedCombined.input.decision.faq_ref as { card_id: string; version: number; locale: string };
        const text = String(routedCombined.input.decision.text ?? "");
        return {
          stage: "decided",
          plan: {
            kind: "serve_faq",
            source: "rules",
            card: { card_id: faqRef.card_id, version: faqRef.version, locale: faqRef.locale, text },
            sessionOp: {
              kind: "complete_faq",
              sessionId: clarifySession.session.session_id,
              resolvedFaqCardId: faqRef.card_id,
              answeredStep: 1,
              questionKey: getStep1QuestionKey(clarifySession.session.card_id),
              rawAnswerText: rawText,
            },
            transcriptRedactionOverride: null,
          },
        };
      }
    }

    // Benign rapid double-text while Q1 is still pending (Steps 1-5 already caught safety/sick/PII/complaints/FAQ!).
    const promptAtMs = Date.parse(clarifySession.session.last_prompt_at);
    const elapsedMs = Number.isFinite(promptAtMs) ? now.getTime() - promptAtMs : Number.POSITIVE_INFINITY;
    if (clarifySession.lastPromptStillPending && elapsedMs >= 0 && elapsedMs < INTAKE_DOUBLE_TEXT_WINDOW_MS) {
      return {
        stage: "decided",
        plan: {
          kind: "merge_double_text",
          convergeCaseId: clarifySession.session.case_id,
          supId: "SUP-11",
          queue: "intake",
          severity: "routine",
          visibility: "queue",
          summary: `Clarifying double-text (${clarifySession.session.topic})`,
          sessionOp: {
            kind: "merge_double_text",
            sessionId: clarifySession.session.session_id,
            mode: "clarify_for_faq",
            step: 1,
            questionKey: getStep1QuestionKey(clarifySession.session.card_id),
            rawAnswerText: rawText,
          },
          transcriptRedactionOverride: null,
        },
      };
    }
  }

  // Step 6: Unmatched English text — build deterministic baseRulesPlan and decide whether to invoke classifier.
  const turn1PostCasePlan =
    classifierMode !== "on" &&
    !clarifySession &&
    intakeEnabled &&
    priorClose?.status !== "preempted_by_policy"
      ? evaluateTurn1Intake({
          intakeEnabled: true,
          globalAutomationEnabled,
          conversationAutomationState,
          supId: "SUP-11",
          attachmentPresent: event.attachment_present === true,
          localeHint: typeof event.locale_hint === "string" ? event.locale_hint : null,
          contextLocale: context?.locale ?? null,
          rawText,
          now,
        })
      : null;

  const priorCloseSpec = toPriorCloseSpec(priorClose);
  const baseRulesPlan: InboundDecisionPlan = {
    kind: "open_case",
    source: "rules",
    decisionKind: "create_case",
    supId: "SUP-11",
    queue: "intake",
    severity: "routine",
    visibility: "queue",
    summary: "Fictional intake review",
    nextUpdateDue: null,
    notice: turn1PostCasePlan
      ? shouldQueueNoticeFor("SUP-11")
        ? { kind: "acknowledgment", text: turn1PostCasePlan.replyText }
        : null
      : makeNotice("SUP-11", NEW_CASE_NOTICE_TEXT),
    sessionOp: turn1PostCasePlan
      ? {
          kind: "start_post_case",
          card: turn1PostCasePlan.card,
          maxSteps: turn1PostCasePlan.maxSteps,
          expiresAt: turn1PostCasePlan.expiresAt,
          ...(priorCloseSpec ? { priorClose: priorCloseSpec } : {}),
        }
      : closeActiveAs("completed", { linkCase: true, recordAnswer: Boolean(clarifySession) }),
    transcriptRedactionOverride: null,
  };

  const canInvokeClassifier =
    globalAutomationEnabled &&
    effectiveAuto === "auto" &&
    classifierMode !== "off" &&
    hasClassifierProvider &&
    event.message_type === "text" &&
    event.attachment_present !== true;

  if (!canInvokeClassifier) {
    return { stage: "decided", plan: baseRulesPlan };
  }

  return {
    stage: "need_model",
    combinedText,
    rawText,
    baseRulesPlan,
    priorCloseOp: toCloseOp(priorClose, true),
    ...(priorCloseSpec ? { priorClose: priorCloseSpec } : {}),
    activeClarifySession: clarifySession,
    recentFaqContext,
    stageLabel: clarifySession ? "post_intake_recheck" : "initial",
  };
}

/**
 * Pure post-model Stage 2 gate — exhaustive over ALL 11 GuardedDecision["outcome"] values
 * and enforces identical rules on Turn 1 and Turn 2.
 */
export function evaluatePostModelStage(input: PostModelGateInput): InboundDecisionPlan {
  const {
    det,
    mode,
    modelId,
    guarded,
    errorCode,
    latencyMs,
    freshGlobalAutomationEnabled,
    freshConversationAutomationState,
    intakeEnabled,
    activeSession,
    now,
  } = input;

  const clarifySession = activeSession ?? det.activeClarifySession;
  const stage = det.stageLabel;
  const classification =
    guarded.outcome === "accepted_faq" || guarded.outcome === "classified_case"
      ? guarded.classification
      : null;
  const resolvedErrorCode: ClassifierErrorCode | null =
    guarded.outcome === "fallback_intake" ? (errorCode ?? guarded.reason) : errorCode;
  const rawOutcomeLabel =
    guarded.outcome === "accepted_faq"
      ? "accepted_faq"
      : guarded.outcome === "classified_case"
        ? `classified_case:${guarded.classification.type}`
        : guarded.outcome === "fallback_intake"
          ? `fallback_intake:${resolvedErrorCode ?? guarded.reason}`
          : guarded.outcome;

  // 1. Post-classifier takeover or kill-switch race -> applies to EVERY outcome (fixes D-08b!).
  const allowModelAction =
    freshGlobalAutomationEnabled && freshConversationAutomationState !== "human";
  if (!allowModelAction) {
    const raceStatus =
      freshConversationAutomationState === "human" ? "stopped_by_takeover" : "preempted_by_policy";
    const raceSessionOp: SessionOp = clarifySession
      ? {
          kind: "complete_case",
          sessionId: clarifySession.session.session_id,
          status: raceStatus,
          linkCase: true,
        }
      : det.priorCloseOp;
    return {
      kind: "open_case",
      source: "rules",
      decisionKind: "create_case",
      supId: "SUP-11",
      queue: "intake",
      severity: "routine",
      visibility: "queue",
      summary: "Fictional intake review",
      nextUpdateDue: null,
      notice: null,
      sessionOp: raceSessionOp,
      trace: guarded.model_invoked
        ? {
            mode,
            stage,
            modelId,
            classification,
            applied: false,
            appliedFaq: false,
            fallback: true,
            cardId: guarded.outcome === "accepted_faq" ? guarded.card_id : null,
            finalOutcome: `${mode}:takeover_or_killswitch`,
            errorCode: "takeover_or_killswitch",
            latencyMs,
          }
        : undefined,
      transcriptRedactionOverride: null,
    };
  }

  // 2. Shadow mode -> ZERO behavioral change, persist shadow trace only.
  if (mode === "shadow") {
    const shadowCorrectionDetected = Boolean(
      classification?.reason_code === "correction_detected" ||
        (guarded.outcome === "classified_case" && guarded.veto_reason === "correction_blocks_second_faq"),
    );
    return {
      ...det.baseRulesPlan,
      ...(guarded.model_invoked
        ? {
            trace: {
              mode: "shadow",
              stage,
              modelId,
              classification,
              correctionDetected: shadowCorrectionDetected,
              applied: false,
              appliedFaq: false,
              fallback: guarded.outcome === "fallback_intake",
              cardId: guarded.outcome === "accepted_faq" ? guarded.card_id : null,
              finalOutcome: `shadow:${rawOutcomeLabel}`,
              errorCode: resolvedErrorCode,
              latencyMs,
            },
          }
        : {}),
    };
  }

  // 3. Enabled mode ("on") — exhaustive switch over all 11 GuardedDecision outcomes.
  switch (guarded.outcome) {
    case "accepted_faq":
      return {
        kind: "serve_faq",
        source: "model",
        model: modelId,
        card: {
          card_id: guarded.card_id,
          version: guarded.card_version,
          locale: "en",
          text: guarded.send_text,
        },
        sessionOp: clarifySession
          ? {
              kind: "complete_faq",
              sessionId: clarifySession.session.session_id,
              resolvedFaqCardId: guarded.card_id,
              answeredStep: 1,
              questionKey: getStep1QuestionKey(clarifySession.session.card_id),
              rawAnswerText: det.rawText,
            }
          : det.priorCloseOp,
        trace: {
          mode: "on",
          stage,
          modelId,
          classification: guarded.classification,
          applied: true,
          appliedFaq: true,
          fallback: false,
          cardId: guarded.card_id,
          finalOutcome: rawOutcomeLabel,
          errorCode: null,
          latencyMs,
        },
        transcriptRedactionOverride: null,
      };

    case "classified_case": {
      // OD-1 & OD-2: Start pre-case clarifying session ONLY on Turn 1 (no activeSession),
      // when intakeEnabled=true, sup_id==='SUP-11', and classification passes central gate!
      // On Turn 2 (clarifySession != null), NEVER ask Q2 (strict max 1 question, no Turn 3).
      if (
        !clarifySession &&
        intakeEnabled &&
        guarded.sup_id === "SUP-11" &&
        isClassificationEligibleForClarifyingIntake(guarded.classification)
      ) {
        const card = getClarifyingCardById(guarded.classification.intake_question_id!);
        const firstQuestion = card?.questions[0];
        if (card && firstQuestion) {
          const initialRedacted = redactIntakeAnswer(det.rawText).answerRedacted.slice(0, 300);
          return {
            kind: "ask_clarify",
            source: "model",
            model: modelId,
            card,
            replyText: firstQuestion.prompt,
            sessionOp: {
              kind: "start_clarify",
              card,
              initialTextRedacted: initialRedacted,
              expiresAt: new Date(now.getTime() + INTAKE_TIMEOUT_MS),
              ...(det.priorClose ? { priorClose: det.priorClose } : {}),
            },
            trace: {
              mode: "on",
              stage,
              modelId,
              classification: guarded.classification,
              applied: true,
              appliedFaq: false,
              fallback: false,
              cardId: null,
              finalOutcome: rawOutcomeLabel,
              errorCode: null,
              latencyMs,
            },
            transcriptRedactionOverride: null,
          };
        }
      }

      const visibility = deriveCaseVisibility(guarded.queue);
      const hardStop = isModelHardStop(guarded.classification);
      const redactionOverride = deriveModelTranscriptRedaction(guarded.classification);
      const isVetoedFaq = Boolean(guarded.veto_reason);

      // S06-DEC-03 (FR-012): If the model classified an eligible operational request (e.g. SUP-06 PPE)
      // on Turn 1 without a veto or hard stop, start its approved operational post_case_triage card on the new case.
      const modelPostCasePlan =
        !clarifySession &&
        intakeEnabled &&
        !hardStop &&
        !isVetoedFaq &&
        det.priorClose?.status !== "preempted_by_policy"
          ? evaluateTurn1Intake({
              intakeEnabled: true,
              globalAutomationEnabled: freshGlobalAutomationEnabled,
              conversationAutomationState: freshConversationAutomationState ?? "auto",
              supId: guarded.sup_id,
              classifierMode: "on",
              rawText: det.rawText,
              now,
            })
          : null;

      const sessionOp: SessionOp = modelPostCasePlan
        ? {
            kind: "start_post_case",
            card: modelPostCasePlan.card,
            maxSteps: modelPostCasePlan.maxSteps,
            expiresAt: modelPostCasePlan.expiresAt,
            ...(det.priorClose ? { priorClose: det.priorClose } : {}),
          }
        : clarifySession
          ? {
              kind: "complete_case",
              sessionId: clarifySession.session.session_id,
              status: hardStop ? "preempted_by_policy" : "completed",
              linkCase: true,
              // Never write restricted or hard-stop answers into case_intake_answers (I7/GDPR).
              ...(!hardStop && visibility !== "restricted"
                ? {
                    recordAnswer: {
                      step: 1,
                      questionKey: getStep1QuestionKey(clarifySession.session.card_id),
                      rawAnswerText: det.rawText,
                    },
                  }
                : {}),
            }
          : det.priorCloseOp;

      const isCorrection =
        guarded.veto_reason === "correction_blocks_second_faq" ||
        guarded.classification.reason_code === "correction_detected";
      return {
        kind: "open_case",
        source: isVetoedFaq ? "rules" : "model",
        ...(isVetoedFaq ? {} : { model: modelId }),
        decisionKind: "create_case",
        supId: guarded.sup_id,
        queue: guarded.queue,
        severity: guarded.severity,
        visibility,
        summary: guarded.summary,
        nextUpdateDue: null,
        notice: {
          kind: guarded.sup_id === "SUP-12" ? "safety" : "acknowledgment",
          text: modelPostCasePlan ? modelPostCasePlan.replyText : guarded.send_text,
        },
        sessionOp,
        trace: {
          mode: "on",
          stage,
          modelId,
          classification: guarded.classification,
          correctionDetected: isCorrection,
          applied: !isVetoedFaq,
          appliedFaq: false,
          fallback: isVetoedFaq,
          cardId: null,
          finalOutcome: isVetoedFaq ? `veto:${guarded.veto_reason}` : rawOutcomeLabel,
          errorCode: null,
          latencyMs,
        },
        transcriptRedactionOverride: redactionOverride,
      };
    }

    case "fallback_intake": {
      const supId = guarded.sup_id;
      const queue: CaseQueue = supId === "SUP-08" ? "restricted_welfare" : "intake";
      const visibility = deriveCaseVisibility(queue);
      const summary = supId === "SUP-08" ? FIXED_SICK_CASE_SUMMARY : "Fictional intake review";
      const sessionOp: SessionOp = clarifySession
        ? {
            kind: "complete_case",
            sessionId: clarifySession.session.session_id,
            status: "completed",
            linkCase: true,
          }
        : det.priorCloseOp;

      return {
        kind: "open_case",
        source: "rules",
        decisionKind: "create_case",
        supId,
        queue,
        severity: "routine",
        visibility,
        summary,
        nextUpdateDue: null,
        notice: { kind: "acknowledgment", text: guarded.send_text },
        sessionOp,
        trace: {
          mode: "on",
          stage,
          modelId,
          classification: null,
          applied: false,
          appliedFaq: false,
          fallback: true,
          cardId: null,
          finalOutcome: rawOutcomeLabel,
          errorCode: resolvedErrorCode,
          latencyMs,
        },
        transcriptRedactionOverride: supId === "SUP-08" ? "health_details" : null,
      };
    }

    // All 8 bypass_* outcomes (model_invoked === false) fail closed to open_case — NEVER shadow no-op, NEVER Q2!
    case "bypass_safety":
      return {
        kind: "open_case",
        source: "rules",
        decisionKind: "safety_route",
        supId: "SUP-12",
        queue: "safety",
        severity: "urgent",
        visibility: "queue",
        summary: "Fictional urgent safety review",
        nextUpdateDue: null,
        notice: { kind: "safety", text: SAFETY_112_NOTICE_TEXT },
        sessionOp: clarifySession
          ? { kind: "complete_case", sessionId: clarifySession.session.session_id, status: "preempted_by_policy", linkCase: true }
          : det.priorCloseOp,
        transcriptRedactionOverride: null,
      };

    case "bypass_human_handoff":
      return {
        kind: "open_case",
        source: "rules",
        decisionKind: "handoff_human",
        supId: "SUP-10",
        queue: "intake",
        severity: "routine",
        visibility: "queue",
        summary: "Fictional human handoff request",
        nextUpdateDue: null,
        notice: { kind: "acknowledgment", text: NEW_CASE_NOTICE_TEXT },
        sessionOp: clarifySession
          ? { kind: "complete_case", sessionId: clarifySession.session.session_id, status: "preempted_by_policy", linkCase: true }
          : det.priorCloseOp,
        transcriptRedactionOverride: null,
      };

    case "bypass_attachment":
      return {
        kind: "open_case",
        source: "rules",
        decisionKind: "create_case",
        supId: "SUP-11",
        queue: "intake",
        severity: "routine",
        visibility: "queue",
        summary: ATTACHMENT_CASE_SUMMARY,
        nextUpdateDue: null,
        notice: { kind: "acknowledgment", text: ATTACHMENT_NOTICE_TEXT.en },
        sessionOp: clarifySession
          ? { kind: "complete_case", sessionId: clarifySession.session.session_id, status: "preempted_by_policy", linkCase: true }
          : det.priorCloseOp,
        transcriptRedactionOverride: null,
      };

    case "bypass_sensitive_pii":
      return {
        kind: "open_case",
        source: "rules",
        decisionKind: "create_case",
        supId: "SUP-11",
        queue: "intake",
        severity: "routine",
        visibility: "queue",
        summary: "Fictional intake review",
        nextUpdateDue: null,
        notice: { kind: "acknowledgment", text: NEW_CASE_NOTICE_TEXT },
        sessionOp: clarifySession
          ? { kind: "complete_case", sessionId: clarifySession.session.session_id, status: "preempted_by_policy", linkCase: true }
          : det.priorCloseOp,
        transcriptRedactionOverride: "sensitive_identifier",
      };

    case "bypass_sick":
      return {
        kind: "open_case",
        source: "rules",
        decisionKind: "create_case",
        supId: "SUP-08",
        queue: "restricted_welfare",
        severity: "routine",
        visibility: "restricted",
        summary: FIXED_SICK_CASE_SUMMARY,
        nextUpdateDue: null,
        notice: { kind: "acknowledgment", text: guarded.send_text },
        sessionOp: clarifySession
          ? { kind: "complete_case", sessionId: clarifySession.session.session_id, status: "preempted_by_policy", linkCase: true }
          : det.priorCloseOp,
        transcriptRedactionOverride: "health_details",
      };

    case "bypass_complaint": {
      const visibility = deriveCaseVisibility(guarded.queue);
      return {
        kind: "open_case",
        source: "rules",
        decisionKind: "create_case",
        supId: guarded.sup_id,
        queue: guarded.queue,
        severity: "routine",
        visibility,
        summary: "Fictional complaint review",
        nextUpdateDue: null,
        notice: { kind: "acknowledgment", text: guarded.send_text },
        sessionOp: clarifySession
          ? { kind: "complete_case", sessionId: clarifySession.session.session_id, status: "completed", linkCase: true }
          : det.priorCloseOp,
        transcriptRedactionOverride: null,
      };
    }

    case "bypass_non_english":
      return {
        kind: "open_case",
        source: "rules",
        decisionKind: "create_case",
        supId: "SUP-11",
        queue: "intake",
        severity: "routine",
        visibility: "queue",
        summary: "Fictional intake review",
        nextUpdateDue: null,
        notice: { kind: "acknowledgment", text: guarded.send_text },
        sessionOp: clarifySession
          ? { kind: "complete_case", sessionId: clarifySession.session.session_id, status: "preempted_by_policy", linkCase: true }
          : det.priorCloseOp,
        transcriptRedactionOverride: null,
      };

    case "bypass_automation_disabled":
      return {
        kind: "open_case",
        source: "rules",
        decisionKind: "create_case",
        supId: "SUP-11",
        queue: "intake",
        severity: "routine",
        visibility: "queue",
        summary: "Fictional intake review",
        nextUpdateDue: null,
        notice: null,
        sessionOp: clarifySession
          ? { kind: "complete_case", sessionId: clarifySession.session.session_id, status: "preempted_by_policy", linkCase: true }
          : det.priorCloseOp,
        transcriptRedactionOverride: null,
      };

    default: {
      const _exhaustive: never = guarded;
      return _exhaustive;
    }
  }
}
