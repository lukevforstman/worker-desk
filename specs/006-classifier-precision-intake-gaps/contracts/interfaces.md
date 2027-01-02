# Interface Contracts: Spec 006 (Additive Internal & API Interfaces)

**Branch**: `spec/006-classifier-precision-intake-gaps` | **Date**: 2027-01-02 | **Base**: `baac1dbcebecae35b92db0bfdf11e5a994cf95ae`

> **Frozen Contract Guarantee:** All contracts below are additive internal/bridge/Desk contracts for Spec 006. Root `contracts/*.schema.json` v1.0 (`inbound-event`, `action`, `case`, `reply`, `faq-card`, `conversation`) remain **100% frozen and untouched**.

---

## 1. Strict 9-Field Classifier Understanding Contract (`v2`, `FR-001`, `FR-003`)

```json
{
  "type": "faq_question | complaint | sick | accident | human_request | attachment | unknown | greeting | personal_case",
  "topic": "pay | housing | transport | sick | safety | onboarding | bsn | greeting | human_handoff | contract | schedule | ppe | other",
  "card_id": "<approved_english_card_id> | null",
  "needs_intake": false,
  "intake_question_id": "INTAKE-CLARIFY-GENERAL-V1 | INTAKE-CLARIFY-PAY-V1 | INTAKE-CLARIFY-HOUSING-V1 | INTAKE-CLARIFY-TRANSPORT-V1 | INTAKE-CLARIFY-SCHEDULE-V1 | null",
  "language": "en | nl | pl | ro | lv | other | unknown",
  "risk_flags": ["safety_112 | sick_medical | pay_dispute | pii_sensitive | prompt_injection | non_english | multi_intent | attachment"],
  "reason_code": "matched_approved_card | no_matching_card | ambiguous_intent_needs_intake | personal_dispute_or_request | safety_escalation | sick_privacy_escalation | human_requested | non_english_escalation | attachment_escalation | pii_escalation | greeting_only | prompt_injection_blocked | out_of_scope_topic | low_confidence | topic_card_mismatch | correction_detected",
  "confidence": 0.92
}
```

- **Strict validation (`parseClassification`):** `additionalProperties: false`; `confidence` must be a finite `number` in `[0.0, 1.0]` (`NaN`, `null`, string, `< 0`, `> 1` fail closed).
- **Veto-only enforcement (`S06-DEC-01`):** Model-proposed FAQ auto-serve requires `confidence >= CLASSIFIER_FAQ_MIN_CONFIDENCE` (default `0.85`, bounded `[0.50, 1.00]`) AND Intent/Registry Topic-to-Card Lock pass AND PPE/ambiguous-salary guards pass AND `risk_flags.length === 0` AND `language === "en"` AND no active 5-min recent-FAQ block.

---

## 2. PC Bridge Protocol `v1`/`v2` Negotiation (`FR-005`)

Endpoints (existing Bearer token `LLM_BRIDGE_TOKEN`, outbound HTTPS only, zero worker text logged):

| Endpoint | Request Additions (`v2`) | Response Additions (`v2`) | Compatibility Behavior |
| --- | --- | --- | --- |
| `POST /api/llm-bridge/heartbeat` | Optional `protocol_version?: 1 \| 2` | Returns `protocol_version: 2` alongside existing fields | Old `v1` VPS omits `protocol_version` → new daemon runs `createOllamaProvider({ protocolVersion: 1 })` (strict 8-field schema, zero `bad_shape`); `v2` VPS advertises `protocol_version: 2` → new daemon switches dynamically to `protocolVersion: 2` (strict 9-field schema). |
| `POST /api/llm-bridge/jobs/claim` | Optional `protocol_version?: 1 \| 2` | Returns `protocol_version: 2` and optional `job.input.recent_faq_context?: { previous_bot_card_id: string; previous_bot_topic: string }` (opaque IDs only, zero raw text) | `v1` daemon ignores unknown optional `recent_faq_context`; `v2` daemon forwards opaque context into classifier prompt. |
| `POST /api/llm-bridge/jobs/result` | `protocol_version?: 1 \| 2`; `classification` (9-field in `v2`, 8-field in `v1`) | Existing `{ status, idempotent, outcome }` | If `v2` VPS receives valid 8-field payload (missing `confidence`) from an old `v1` daemon, VPS accepts frame without `100% bad_shape` error, forces `confidence = 0.0` (fail-closed human case + approved notice), and logs redacted `bridge_protocol_v1_upgrade_required`. |

---

## 3. Desk & Admin API Additive Extensions

### 3.1 `GET /api/cases` & `GET /api/admin/health` (`FR-007`, `FR-002`)
- `runtime_status.dispatch` (Desk) & `dispatch` (Admin): adds `bot_only_unknown_count: number` alongside existing `unknown_count: number`.
- `unknown_replies` (in `loadScopedDeskState`): includes both `source: "staff_reply"` (`desk_staff_replies`) and `source: "bot_effect"` (`persistence_effects` joined via `persistence_case_events` → `persistence_cases.queue`), projecting `{ reply_id: pe.effect_id, body: persistence_decisions.envelope->>'text', case_id: pce.case_id, source: "bot_effect" }` so `desk/desk.js:3099-3110` renders and submits them cleanly.
- `GET /api/admin/health` `migrations`: includes `0014_classifier_precision_and_ppe_intake` via `information_schema.columns` probe (`confidence`, `correction_detected`).

### 3.2 `POST /api/replies/:id/reconcile` (`FR-007`)
- **Request:** `{ resolution: "accepted" | "failed", provider_message_id?: string | null }` (unchanged shape).
- **Behavior:** Validates `:id` as a valid UUID first (returning `404`/`400`, never PG `22P02` `500` on `::uuid` cast), then resolves `:id` against `desk_staff_replies.reply_id` OR bot `persistence_effects.effect_id` (`kind = 'reply'`).
  - Enforces `pc.queue IN staff.allowedQueues` when `pce.case_id IS NOT NULL`, or `"intake" IN staff.allowedQueues` when `pce.case_id IS NULL`.
  - When `resolution === "accepted"`, enforces `provider_message_id` matches `/^wamid\./` (returns `400 invalid_input` otherwise).
  - Updates `persistence_effects.envelope` (`state`, `provider_message_id`, appends `history` entry with `source: "reconciliation"`), updates `desk_staff_replies` if staff-authored, records `persistence_audit_log`, and clears alert immediately.

### 3.3 `GET /api/conversations` & `GET /api/conversations/:id` (`FR-020`, `FR-021`)
- `GET /api/conversations` adds:
  - Top-level `automation_enabled: boolean` (so `/conversations` renders `Bot paused` accurately even before `/board` loads — `FR-020`).
  - `counts.solved: number` (within `I7` `allowedQueues`).
  - Per-conversation item fields: `has_solved_feedback: boolean`, `solved_at: string | null` (projected from `desk_telegram_updates.received_at` where `effect_kind = 'callback_solved'`).
- `GET /api/conversations/:id` (and Admin read-only mirror via `buildConversationMirrorData`) adds redacted timeline items `{ id: "cb_solved:" + update_id, kind: "callback_solved", at: received_at, outcome: "solved" }` ordered deterministically in `sortTimelineDeterministic()` with `TIMELINE_CAUSAL_RANK.callback_solved = 4.5` (after `faq: 4`, before `acknowledgment: 5`).

### 3.4 `GET /api/faqs` & `GET /api/faqs/gaps` (`FR-004`, `FR-015`)
- `GET /api/faqs`: adds `topic_registry_registered: boolean` and `allowed_topics: string[]` per card so `/faqs` surfaces an explicit staff warning for any card whose `intent` is not registered in the canonical topic registry (`FR-004(1)`).
- `GET /api/faqs/gaps` (Staff Desk `GET`-only, `I7`-scoped; zero raw worker text, zero PII):
  ```json
  {
    "gaps": [
      {
        "topic": "ppe",
        "reason_code": "no_matching_card",
        "occurrence_count": 4,
        "correction_count": 1,
        "last_seen_at": "2027-01-01T21:00:00.000Z"
      }
    ],
    "excluded_restricted": true
  }
  ```
  - Always excludes `topic = 'sick'`, `'sick_medical' = ANY(risk_flags)`, and `pc.queue = 'restricted_welfare'`.
  - Enforces `COALESCE(pc.queue, derived_topic_queue) IN staff.allowedQueues` (incl. `safety`, `payroll` for `pay`, `intake` for unlinked `COALESCE(t.case_id, pce.case_id) IS NULL`).

---

## 4. Per-`(card_id, step)` Telegram Inline Keyboards (`FR-013`, `FR-019`)

- `telegram-buttons.ts` adds `buildIntakeStepKeyboard(cardId, step, ctx)` supporting `("INTAKE-PPE-V1", 1..3)`:
  - Step 1 (Item): `[Safety shoes | Helmet | Gloves]` / `[High-vis vest | Other | Talk to a person]`
  - Step 2 (Size): `[S / 38-40 | M / 41-42 | L / 43-44]` / `[XL / 45+ | Other | Talk to a person]`
  - Step 3 (Needed by): `[Today / tomorrow | This week | Next week]` / `[Other | Talk to a person]`
- Every button action uses compact signed `wd1:<action>:<ts36>:<sig20>` (`<= 44` bytes, strictly `<= 64`-byte Telegram limit, max `3` buttons/row).
- Stale/superseded `faq_solved` / `faq_human` callbacks (`FR-019`) compare **`verified.issuedAtSec`** (`ts36` whole-second timestamp from `telegram-buttons.ts:336,384`) using the strict **`(verified.issuedAtSec + 1) * 1000`** ms cutoff (`eventMs > (verified.issuedAtSec + 1) * 1000`, preventing same-second false-stale rejections) against latest conversation turn/open case/active intake/prior `callback_solved`, returning `ack_clear` with `APPROVED_TELEGRAM_CALLBACK_ACKS.{expired,already_handled,takeover}` and zero DB side effects.

---

## 5. Custom `worker-desk-qwen` vs Base `qwen3:8b` A/B Eval CLI Contract (`FR-022`, `E-11`)

- Command: `node src/core/ai/qwen-eval.ts --model worker-desk-qwen --compare-base qwen3:8b --runs 3 --out ops/evals` (add `--include-correction-harness` from Slice 6B).
- **Slice Split (`B3`):** Slice 6A adds `--compare-base` covering `142+` base rows + `E-01` PPE + `P1` ambiguous salary (`temp=0`, exact 9-field schema); Slice 6B adds the `E-07` multi-turn correction harness (`--include-correction-harness`) into the same A/B runner.
- Enforces `temperature = 0, seed = 7`, exact 9-field schema, and outputs side-by-side `PASS`/`FAIL` verdict across `MG-1`..`MG-8`, schema validity, wrong-card rate, unknown fallback, latency (`p50`/`p95`/`max`), and (from Slice 6B) `E-07` (`0%` second wrong FAQ).
- Bridge `OLLAMA_MODEL` swap is blocked until the **full** `E-11` gate (including Slice 6B `E-07`) reports `PASS` with zero regressions AND Luke approves explicitly.
