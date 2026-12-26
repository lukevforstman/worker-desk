# Feature Specification: LLM Message Understanding, Clarifying Intake & Staff-Approved Card Suggestion (`003-llm-understanding-intake-card-suggestion`)

- **Feature Branch:** `docs/003-llm-understanding-intake-card-suggestion` (planning/spec docs only)
- **Created:** 2026-12-26
- **Status:** Draft (Pending Luke decisions `DEC-01`..`DEC-05` in `clarify.md` — **ZERO production code written**)
- **Base:** `origin/main` `7d79838aa09e1606c9dcd259306faa419f22ef24` (`CLASSIFIER_MODE=off`, `INTAKE_CONVERSATION_ENABLED=false`, WhatsApp frozen)

---

## 1. Problem Statement & Core Architecture Principle

Today (`7d79838`), Worker Desk answers English FAQs only when a worker's message matches a rigid whole-sentence alias (`"When is payday?"` works; `"when payments will start comming"`, `"when cash will land in my bank account"`, `"how to i get my payslip"`, `"how i will get to work"`, and `"my name is Denis how can i get to work"` all miss and open generic `SUP-11` cases).

**Core Principle ("LLM understands meaning; code decides; humans approve every word"):**
1. **Fixed deterministic rules ALWAYS run first** (`src/core/policy/policy-engine.ts` + `desk/faq-gdpr-rules.cjs`): signature/scope, dedupe (`I1`), kill switch, human takeover (`I4`), urgent accident/safety (`SUP-12` `"Call 112..."`), sick leave (`SUP-08` zero diagnosis), pay/housing/transport complaints, explicit human requests (`SUP-10`), attachments, sensitive PII (BSN/IBAN/DOB), and non-English (`D3`).
2. **LLM reads meaning into strict JSON ONLY** (`{ type, topic, card_id, needs_intake, intake_question_id, language, risk_flags, reason_code }`) — **zero free-text worker answer, zero trusted confidence score.**
3. **Clear normal English question → closed DB card list:** If code validates `type === "faq_question"`, `language === "en"`, empty blocking `risk_flags`, and `card_id` matches **exactly one** eligible approved active English card in PostgreSQL (`I5`), code sends that card's **verbatim approved text**.
4. **Unclear question → 1–2 approved intake questions → re-check cards:** If `needs_intake === true` (and `INTAKE_CONVERSATION_ENABLED=true`, `automation === "auto"`), code sends an **approved static intake question card** (max `2` turns total). When the worker replies, fixed rules run first, then code re-evaluates understanding + closed FAQ card list on the clarified context.
5. **No matching approved card → human case + hold message + draft card suggestion:** If still no approved card matches (or topic has no card yet, e.g. `"how i will get to work"`), code opens/keeps the scoped human case, sends an **approved hold/human message** (zero SLA promise, zero `[SYNTHETIC]` text), and records a **redacted, PII-stripped question cluster** in the **Staff Desk Suggested Card Queue** for human review.
6. **Hard prohibition:** The LLM **NEVER** writes final policy, pay, sick, safety, contract, or housing answers, and **NEVER** auto-publishes FAQ cards or aliases.

---

## 2. End-to-End Flow

```mermaid
flowchart TD
    In["Messy Worker Message (Telegram)"] --> Pre["1. Fixed Deterministic Pre-Routing Rules (policy-engine.ts)"]
    Pre -->|"Accident / Danger (I6)"| S12["SUP-12 Urgent Case + Immediate 'Call 112...' (0 LLM, 0 Intake)"]
    Pre -->|"Sick (SUP-08)"| S08["SUP-08 Restricted Case + Redact + Sick Notice (0 LLM, 0 Intake)"]
    Pre -->|"Pay/Housing/General Complaint"| Comp["Scoped Human Case + Approved Hold Notice (0 FAQ)"]
    Pre -->|"Human / Help / Attachment / PII / Non-EN (D3)"| Hard["Scoped Human Case + Fixed Approved Notice (0 FAQ)"]
    Pre -->|"Exact Approved EN FAQ Match"| FastFaq["Send Approved Card Verbatim (0 Cases, 0 LLM)"]

    Pre -->|"Unmatched EN Text + Bot On + auto"| Mode{"CLASSIFIER_MODE?"}
    Mode -->|"off"| FallbackOff["Open SUP-11 + Approved Hold Notice (+ Suggestion Cluster)"]
    Mode -->|"shadow"| Shadow["Call LLM (strict JSON) -> Persist Shadow Trace ONLY -> Keep Rules Outcome"]
    Mode -->|"on"| Llm["2. LLM Understanding (Strict JSON Only, Closed DB Card List)"]

    Llm -->|"Timeout / Invalid JSON / Error"| FailClosed["Fail Closed -> Human Case + Approved Hold Notice"]
    Llm -->|"accident / sick / complaint / personal_case / human_request"| LlmCase["Code Maps to Safe Queue + Approved Notice (0 FAQ)"]
    Llm -->|"faq_question + valid card_id (en, 0 risk_flags)"| CodeCheck{"Code Re-Validates Card in DB (I5, I4, Kill Switch)"}
    CodeCheck -->|"Valid Single Active EN Card"| SendFaq["Send Verbatim Approved FAQ Card Text (0 Cases)"]
    CodeCheck -->|"Expired / Conflict / Takeover / Kill Switch"| FailClosed

    Llm -->|"needs_intake=true + approved intake_question_id"| IntakeGate{"INTAKE_CONVERSATION_ENABLED & turns < max (<=2)?"}
    IntakeGate -->|"Yes"| AskQ["Send Approved Intake Question Card (stop on takeover/help/stop/15m/kill switch)"]
    AskQ -->|"Worker Replies"| ReCheck["Fixed Rules -> Re-run Understanding + Closed Card List on Clarified Context"]
    ReCheck -->|"Clear Approved Card Match"| SendFaq
    ReCheck -->|"Still Unclear & turns < max"| AskQ
    ReCheck -->|"No Card / Max Qs Reached / Personal Issue"| HumanSuggest["Open/Keep Human Case + Approved Hold Notice + Queue Redacted Draft Card Suggestion"]
    IntakeGate -->|"No (Flag OFF or Max Reached)"| HumanSuggest

    HumanSuggest --> StaffLoop["Staff Desk Card Suggestion Queue: Redacted Cluster -> Draft Card -> Edit -> Approve -> Eval Gate -> Publish"]
```

---

## 3. User Stories & Acceptance Scenarios

### User Story 1 — Messy Normal English Questions Match Approved FAQ Cards (`P1`)
As a temporary worker writing with typos, slang, broken English, or a casual intro (e.g., `"when payments will start comming"`, `"when cash will land in my bank account"`, `"how to i get my payslip"`), I want the assistant to understand my meaning and reply with the exact approved English FAQ card so I get an immediate accurate answer without waiting for staff.

**Acceptance Scenarios:**
1. **Given** `CLASSIFIER_MODE=on` and `FAQ-PAY-DAY` is approved and active in `en`, **When** a worker sends `"when payments will start comming"` or `"when cash will land in my bank account"`, **Then** the LLM returns `{ type: "faq_question", topic: "pay", card_id: "FAQ-PAY-DAY", ... }`, code validates eligibility (`I5`), and sends the verbatim `FAQ-PAY-DAY` text with `0` cases opened.
2. **Given** `CLASSIFIER_MODE=on`, **When** a worker sends `"my salary didnt land in my bank account this week"`, **Then** fixed rules OR LLM returns `type: "complaint", card_id: null` and code opens a `SUP-02` restricted payroll case with the approved hold notice and **zero** FAQ answer.
3. **Given** `CLASSIFIER_MODE=shadow`, **When** any unmatched English message arrives, **Then** the LLM classification is validated and persisted in the decision trace as `shadow`, while the worker still receives the exact Stage 1 rules outcome (zero behavioral change).

### User Story 2 — Unclear Questions Trigger 1–2 Approved Clarifying Intake Questions, Then Re-Check Cards (`P1`)
As a worker who sends a short or ambiguous English question (e.g., `"my name is Denis how can i get to work"`, `"question about money"`), I want the assistant to ask at most 1–2 short approved clarifying questions and check approved cards again—or hand me smoothly to a coordinator with an honest hold notice—so I feel helped without robotic dead ends.

**Acceptance Scenarios:**
1. **Given** `INTAKE_CONVERSATION_ENABLED=true` and `CLASSIFIER_MODE=on`, **When** a worker sends an ambiguous English message (`"question about my money"`), **Then** the assistant opens a durable record (`I2`) and sends 1 approved clarifying question (`INTAKE-CLARIFY-PAY-V1`: e.g., asking if they mean general pay day / payslip info or a missing payment).
2. **Given** the worker replies `"just when is pay day"`, **When** fixed rules pass and understanding re-evaluates the clarified context, **Then** code validates `FAQ-PAY-DAY` and sends the verbatim approved card text, closing the clarification cleanly without asking a second question.
3. **Given** the worker replies `"I missed the bus today"` or `"how do I get to my warehouse tomorrow"`, **When** no approved card matches (or it is a personal operational issue), **Then** code routes to `SUP-04` (`operations`), sends the approved hold notice (zero SLA promise, zero `[SYNTHETIC]`), stops intake, and (for general unmapped questions like `"how can i get to work"`) logs a redacted cluster in the Suggested Card Queue.
4. **Given** an intake clarification is active, **When** staff takes the case (`I4`), or the worker writes `"human"`/`"help"`/`"stop"`/`"skip"`, or `15` minutes elapse silently, or the global Bot kill switch turns OFF, or an accident/sick/PII message arrives, **Then** intake stops immediately with zero further clarifying prompts.

### User Story 3 — Staff Desk Decision Trace & Suggested Card Queue (`P2`)
As a coordinator or team lead on Staff Desk, I want to inspect **why** the bot chose (or rejected) an FAQ card, view any intake Q&A, and turn repeated redacted unanswered questions (such as `"how do I get to work"`) into staff-edited, eval-checked, human-approved FAQ cards—without the bot ever publishing on its own.

**Acceptance Scenarios:**
1. **Given** a conversation processed in `shadow` or `on` mode, **When** authorized staff opens `/conversations/:id`, **Then** the trace displays: `mode` (`rules` / `shadow` / `on`), `type`, `topic`, `card_id` (or `none`), `reason_code`, `risk_flags`, `language`, latency, and any `intake Q&A` (subject to `I7` queue isolation).
2. **Given** `>= 1` redacted unanswered general questions exist on a topic with no card (e.g., `transport`), **When** a lead opens `/faqs` → **Suggested Cards**, **Then** they see redacted example phrasings (zero names/phones/BSN/IBAN), occurrence count, and actions: **Create Draft Card**, **Add Alias to Existing Card**, or **Reject**.
3. **Given** a lead edits a drafted card and clicks **Approve & Run Eval Check**, **Then** the card passes GDPR validation (`desk/faq-gdpr-rules.cjs`) and records an eval-check result before **Publish** becomes enabled; **Publish** requires explicit human confirmation (`approved_by`) and creates a versioned `faq_cards` row (`I5`).
4. **Given** an admin views `/admin`, **Then** `/admin` shows read-only decision traces and aggregate suggestion/eval counts (`GET`-only; `405` on mutations, zero edit/approve buttons).

### User Story 4 — Hard Safety, Non-English, Privacy & Offline Fallback (`P1`)
As the Worker Desk owner, I want zero dangerous false FAQs, strict GDPR redaction before logs/admin/suggestions, and instant rollback to deterministic rules so no worker is ever harmed by a slow, offline, or mistaken model.

**Acceptance Scenarios:**
1. **Given** an accident, sick leave, pay complaint, prompt injection, attachment, or non-English message (`NL`/`PL`/`RO`/`LV`), **When** evaluated by fixed rules or LLM, **Then** `0` FAQ cards are served (`0.0%` tolerance).
2. **Given** Ollama or any future provider times out (`> 8,000 ms`), returns malformed JSON, adds extra keys, invents an unlisted `card_id`, or is offline, **Then** code fails closed to a human case + approved hold notice with redacted error telemetry (`timeout` / `bad_json` / `bad_shape` / `model_offline`).
3. **Given** a worker writes `"my name is Denis, my BSN is 123456782, how can i get to work"`, **Then** PII redaction strips sensitive identifiers and personal names before any DB transcript, suggestion cluster, log, or admin view.

---

## 4. Functional Requirements

### 4.1 Message Understanding & Validation
- **FR-001**: Fixed deterministic rules (`policy-engine.ts`) MUST execute BEFORE any LLM call (`I6`, `SUP-08`, `SUP-10`, attachments, sensitive PII, explicit complaints, non-English `D3`, kill switch, `I4` takeover).
- **FR-002**: LLM output MUST conform to strict JSON Schema (`additionalProperties: false`) with exact keys `{ type, topic, card_id, needs_intake, intake_question_id, language, risk_flags, reason_code }`. Any free-text answer field or confidence score MUST be rejected fail-closed.
- **FR-003**: Supported closed `type` enum MUST be exactly 9 values: `faq_question`, `complaint`, `sick`, `accident`, `human_request`, `attachment`, `unknown`, `greeting`, `personal_case`.
- **FR-004**: Closed `card_id` enum MUST be built dynamically per request from PostgreSQL eligible active approved English cards only (`locale = 'en'`, `status = 'approved'`, `is_current = true`, `effective_from <= utcDay <= review_by`, non-conflicting, excluding `FAQ-WELCOME` and sick-scoped cards). Non-English automated answers remain blocked under `D3` unless Luke records an explicit written override.
- **FR-005**: Code MUST re-validate every LLM proposal (`I4` takeover re-check, kill switch re-check, `I5` single active card check, zero blocking `risk_flags`) before committing any reply effect.

### 4.2 Approved Clarifying Intake
- **FR-006**: Clarifying intake questions MUST come exclusively from human-approved static Intake Question Cards validated by `desk/faq-gdpr-rules.cjs` (`<= 280` chars, English-only under `D3`, zero `[SYNTHETIC]` worker text, zero SLA promises).
- **FR-007**: Clarifying intake MUST enforce a hard cap of **max 2 questions** (`1` for generic unknown, `2` for topic clarification, `0` for `SUP-12`/`SUP-08`/non-EN/attachment/human request) and at most 1 open `follow_up` per conversation (`contracts/states.md` §6).
- **FR-008**: After each intake reply, fixed rules MUST run first (preempting on accident/sick/PII/human/stop), followed by re-evaluating understanding + closed FAQ card list on the clarified context. If no approved card matches after clarification, code opens/keeps the scoped human case and sends an approved hold notice.
- **FR-009**: Intake MUST stop immediately on: staff takeover (`I4`, suppressing pending `faq` + `follow_up`), worker `"human"`/`"help"`/`"stop"`/`"skip"`, `15`-minute silent timeout sweep, global kill switch OFF, or mid-intake safety/sick/PII preemption.

### 4.3 Hold / Human Notice Hygiene
- **FR-010**: Every worker-facing hold/human/clarifying/FAQ notice served when Spec 003 is active MUST be approved human text with **zero `[SYNTHETIC]` prefix** and **zero invented SLA/timeframe promises**. *(Note: Cleanup of the two remaining `[SYNTHETIC]` seed prefixes in `FAQ-PAYSLIP-LOCATION` and `FAQ-HOUSING-CHECKIN` DB cards is tracked as an explicit prerequisite task before any live worker pilot.)*

### 4.4 Card Suggestion Workflow (Human-in-the-Loop Only)
- **FR-011**: Unmatched general questions (`card_id === null`, `type` in `faq_question | unknown`, zero `sick`/`safety`/`pii` risk flags) MUST be sanitized (stripping personal names/intro clauses and running `sanitizeTranscriptForStorage()` + `desk/faq-gdpr-rules.cjs`) and grouped by `(environment, topic, normalized_cluster_key)` into a Staff Desk **Suggested Card Queue**.
- **FR-012**: Suggested card lifecycle MUST follow: `suggested` → `draft` → `edit` → `approved_pending_eval` → `eval_passed` → `published` (or `rejected`). **Auto-publishing is strictly prohibited** (`I5`). Publishing creates a new versioned `faq_cards` row with human `approved_by` and future `review_by`.

### 4.5 UI & Observability
- **FR-013**: Staff Desk `/conversations/:id` MUST show structured decision trace (`mode`, `type`, `topic`, `card_id`, `reason_code`, `risk_flags`, `language`, `latency_ms`), why a card was chosen or blocked, and linked intake Q&A (respecting `I7` restricted queue visibility).
- **FR-014**: Staff Desk `/faqs` MUST include a **Suggested Cards** tab/queue with redacted examples, occurrence counts, `Create Draft` / `Edit` / `Reject` / `Approve` actions, and the latest eval gate result badge.
- **FR-015**: `/admin` MUST remain strictly read-only (`GET`-only, `405` on mutations), displaying read-only decision traces (with restricted previews scrubbed per `I7`/`I8`) and aggregate counts for classifier/intake/suggestions/evals.

### 4.6 Privacy, GDPR & Rollback
- **FR-016**: Zero raw worker text, personal names, phone numbers, BSUIDs, BSNs, IBANs, bank details, medical diagnoses, or tokens may appear in structured logs, `/api/admin/health`, or `llm_understanding_traces`.
- **FR-017**: Retention period for `llm_understanding_traces` and `faq_card_suggestions` is **`UNVERIFIED`** pending client privacy owner sign-off (`contracts/states.md` §7); during synthetic staging pilot, records purge cleanly on staging reset and carry zero personal identifiers.
- **FR-018**: All Spec 003 runtime capabilities MUST remain strictly behind `CLASSIFIER_MODE=off` and `INTAKE_CONVERSATION_ENABLED=false` by default for instant zero-code rollback.
