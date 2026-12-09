// ENG-01 synthetic WhatsApp ingress handler (in process, no network).
// Order: verify the raw-body signature, preflight the whole batch, then call the
// injected sinks in input order. HTTP 200 only after every eligible worker event
// has a valid durable receipt and every eligible status was accepted.
import { randomUUID } from "node:crypto";
import { resolveConfig, type MetaAdapterConfig } from "./config.ts";
import { planBatch, type DeliveryObservation, type IgnoredCounts, type InboundEvent, type Transcript } from "./normalize.ts";
import { isValidReceipt } from "./receipt.ts";
import { verifySignature } from "./signature.ts";

export interface InboundSinkInput {
  event: InboundEvent;
  transcript: Transcript | null;
}

export type IngressOutcome =
  | "processed"
  | "invalid_signature"
  | "malformed_envelope"
  | "malformed_candidate"
  | "batch_too_large"
  | "sink_failure"
  | "invalid_receipt"
  | "status_sink_failure";

/** Redacted diagnostic: classifications and counts only. */
export interface IngressDiagnostic {
  event: "meta_ingress";
  outcome: IngressOutcome;
  http_status: number;
  worker_events: number;
  status_observations: number;
  ignored: IgnoredCounts;
  failed_candidate_index: number | null;
}

export interface MetaIngressDeps {
  inboundSink: (input: InboundSinkInput) => Promise<unknown>;
  statusSink: (observation: DeliveryObservation) => Promise<void>;
  diagnostics?: (diagnostic: IngressDiagnostic) => void;
  newEventId?: () => string;
  now?: () => Date;
}

export interface IngressRequest {
  rawBody: Uint8Array;
  signatureHeader: string | undefined;
}

export interface IngressResponse {
  status: 200 | 400 | 401 | 413 | 500;
  outcome: IngressOutcome;
}

const NO_IGNORED: IgnoredCounts = { out_of_scope: 0, staging_sender_not_admitted: 0, non_input: 0 };

export function createMetaIngress(config: MetaAdapterConfig, deps: MetaIngressDeps): (request: IngressRequest) => Promise<IngressResponse> {
  const resolved = resolveConfig(config);
  const context = { newEventId: deps.newEventId ?? randomUUID, now: deps.now ?? (() => new Date()) };

  return async function handle(request) {
    const counts = { worker_events: 0, status_observations: 0 };
    const finish = (status: IngressResponse["status"], outcome: IngressOutcome, ignored: IgnoredCounts, failedIndex: number | null = null): IngressResponse => {
      deps.diagnostics?.({ event: "meta_ingress", outcome, http_status: status, ...counts, ignored, failed_candidate_index: failedIndex });
      return { status, outcome };
    };

    if (!verifySignature(request.rawBody, request.signatureHeader, resolved.appSecret)) {
      return finish(401, "invalid_signature", NO_IGNORED);
    }

    const plan = planBatch(request.rawBody, resolved, context);
    if (!plan.ok) return finish(plan.reason === "batch_too_large" ? 413 : 400, plan.reason, NO_IGNORED);

    for (const [index, candidate] of plan.candidates.entries()) {
      if (candidate.kind === "status") {
        try {
          await deps.statusSink(candidate.observation);
        } catch {
          return finish(500, "status_sink_failure", plan.ignored, index);
        }
        counts.status_observations += 1;
        continue;
      }

      let receipt: unknown;
      try {
        receipt = await deps.inboundSink({ event: candidate.event, transcript: candidate.transcript });
      } catch {
        return finish(500, "sink_failure", plan.ignored, index);
      }
      if (!isValidReceipt(receipt, candidate.event)) return finish(500, "invalid_receipt", plan.ignored, index);
      counts.worker_events += 1;
    }
    return finish(200, "processed", plan.ignored);
  };
}
