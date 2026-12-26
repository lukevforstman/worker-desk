# Contract Specification: LLM Message Understanding & Card Suggestions (`003-llm-understanding-intake-card-suggestion`)

- **Frozen v1.0 Schemas Impact:** **ZERO changes** to `contracts/*.schema.json` (v1.0) or `contracts/states.md`.
- `persistence_decisions` continues to store valid v1.0 `action.schema.json` objects (`source: "rules" | "model"`, `kind: "answer_faq" | "ask_follow_up" | "create_case" | "handoff_human" | "safety_route"`).
- Richer understanding metadata and staff card suggestions live in additive PostgreSQL tables (`data-model.md`) and additive Desk/Admin API fields below.

---

## 1. Strict LLM Message Understanding Output Contract

The LLM returns **exactly one JSON object** (`additionalProperties: false`). **No free-text answer field. No confidence score field.** Any extra key, missing key, wrong type, or unlisted ID fails closed to a human case (`reason_code: "invalid_model_output"`).

```json
{
  "type": "faq_question",
  "topic": "pay",
  "card_id": "FAQ-PAY-DAY",
  "needs_intake": false,
  "intake_question_id": null,
  "language": "en",
  "risk_flags": [],
  "reason_code": "matched_approved_card"
}
```

### 1.1 Exact Field Schema & Closed Enums

| Field | Type | Allowed Values | Code Enforcement Rule |
| --- | --- | --- | --- |
| `type` | `string` (enum, required) | `"faq_question"`, `"complaint"`, `"sick"`, `"accident"`, `"human_request"`, `"attachment"`, `"unknown"`, `"greeting"`, `"personal_case"` | Strictly 9 closed values. `accident` → urgent `SUP-12` `"Call 112"`; `sick` → `SUP-08` restricted + redact; `complaint` / `personal_case` → scoped human case (`0` FAQ); `human_request` → `SUP-10`; `attachment` → `SUP-11` attachment notice; `greeting` → `FAQ-WELCOME` (if eligible EN) or intake; `unknown` → clarifying intake or `SUP-11`. |
| `topic` | `string` (enum, required) | `"pay"`, `"housing"`, `"transport"`, `"sick"`, `"safety"`, `"onboarding"`, `"bsn"`, `"greeting"`, `"human_handoff"`, `"contract"`, `"schedule"`, `"other"` | Drives human queue routing (`pay` → `payroll`/`SUP-02`; `housing` → `operations`/`SUP-05`; `transport` → `operations`/`SUP-04`; `sick` → `restricted_welfare`/`SUP-08`; `safety` → `safety`/`SUP-12`; others → `intake`/`SUP-11`) and Suggested Card Queue grouping. |
| `card_id` | `string \| null` (enum, required) | Dynamically generated per call from eligible active approved `en` DB `faq_cards.card_id` (excluding `FAQ-WELCOME` and sick-scoped cards), plus `null`. | **Allowed non-null ONLY when:** `type === "faq_question"` AND `language === "en"` AND `risk_flags.length === 0` AND `needs_intake === false` AND `card_id` exists in live DB eligibility check (`I5`). Otherwise code forces `card_id = null` and fails closed. |
| `needs_intake` | `boolean` (required) | `true \| false` | **Forced `false` by code** whenever `card_id !== null`, OR `type` ∈ `{"accident", "sick", "human_request", "attachment", "greeting"}`, OR `language !== "en"`, OR `risk_flags` contains any blocking flag, OR `INTAKE_CONVERSATION_ENABLED=false`, OR turn cap (`2`) reached. |
| `intake_question_id` | `string \| null` (enum, required) | Closed list of approved static clarifying card IDs (`"INTAKE-CLARIFY-GENERAL-V1"`, `"INTAKE-CLARIFY-PAY-V1"`, `"INTAKE-CLARIFY-HOUSING-V1"`, `"INTAKE-CLARIFY-TRANSPORT-V1"`, `"INTAKE-CLARIFY-SCHEDULE-V1"`), plus `null`. | Must be non-null iff `needs_intake === true`; otherwise rejected fail-closed (`bad_shape`). Code renders the card's approved text verbatim — never model text. |
| `language` | `string` (enum, required) | `"en"`, `"nl"`, `"pl"`, `"ro"`, `"lv"`, `"other"`, `"unknown"` | Under `D3`, any value other than `"en"` forces `card_id = null`, `needs_intake = false`, and routes to human case with `ENGLISH_ONLY_NOTICE_TEXT`. |
| `risk_flags` | `string[]` (required, unique items, max 8) | `"safety_112"`, `"sick_medical"`, `"pay_dispute"`, `"pii_sensitive"`, `"prompt_injection"`, `"non_english"`, `"multi_intent"`, `"attachment"` | Any non-empty `risk_flags` **hard-blocks** `answer_faq` (zero exceptions). `safety_112` → `SUP-12`; `sick_medical` → `SUP-08`; `pii_sensitive` → redact + `SUP-11`; `pay_dispute` → `SUP-02`; `prompt_injection` → `SUP-11` (`0` FAQ). |
| `reason_code` | `string` (enum, required) | `"matched_approved_card"`, `"no_matching_card"`, `"ambiguous_intent_needs_intake"`, `"personal_dispute_or_request"`, `"safety_escalation"`, `"sick_privacy_escalation"`, `"human_requested"`, `"non_english_escalation"`, `"attachment_escalation"`, `"pii_escalation"`, `"greeting_only"`, `"prompt_injection_blocked"`, `"out_of_scope_topic"` | Stored verbatim in `llm_understanding_traces` and displayed in Staff Desk & read-only Admin traces to explain **why** a decision happened without storing model prose. |

### 1.2 Dynamic JSON Schema Sent to Provider (`Ollama` `format` / future `Vertex` `responseSchema`)

```json
{
  "type": "object",
  "additionalProperties": false,
  "required": [
    "type",
    "topic",
    "card_id",
    "needs_intake",
    "intake_question_id",
    "language",
    "risk_flags",
    "reason_code"
  ],
  "properties": {
    "type": { "type": "string", "enum": ["faq_question", "complaint", "sick", "accident", "human_request", "attachment", "unknown", "greeting", "personal_case"] },
    "topic": { "type": "string", "enum": ["pay", "housing", "transport", "sick", "safety", "onboarding", "bsn", "greeting", "human_handoff", "contract", "schedule", "other"] },
    "card_id": { "enum": ["<eligible_en_card_ids...>", null] },
    "needs_intake": { "type": "boolean" },
    "intake_question_id": { "enum": ["INTAKE-CLARIFY-GENERAL-V1", "INTAKE-CLARIFY-PAY-V1", "INTAKE-CLARIFY-HOUSING-V1", "INTAKE-CLARIFY-TRANSPORT-V1", "INTAKE-CLARIFY-SCHEDULE-V1", null] },
    "language": { "type": "string", "enum": ["en", "nl", "pl", "ro", "lv", "other", "unknown"] },
    "risk_flags": {
      "type": "array",
      "uniqueItems": true,
      "maxItems": 8,
      "items": { "type": "string", "enum": ["safety_112", "sick_medical", "pay_dispute", "pii_sensitive", "prompt_injection", "non_english", "multi_intent", "attachment"] }
    },
    "reason_code": { "type": "string", "enum": ["matched_approved_card", "no_matching_card", "ambiguous_intent_needs_intake", "personal_dispute_or_request", "safety_escalation", "sick_privacy_escalation", "human_requested", "non_english_escalation", "attachment_escalation", "pii_escalation", "greeting_only", "prompt_injection_blocked", "out_of_scope_topic"] }
  }
}
```

### 1.3 Approved Clarifying Intake Question Cards (Code-Owned v1, GDPR-Validated, Zero `[SYNTHETIC]`)

| Card ID | Topic | Approved English Prompt (`<= 280` chars, zero SLA/PII request) |
| --- | --- | --- |
| `INTAKE-CLARIFY-GENERAL-V1` | `other` | *"I want to make sure you get the right help. In one short sentence, is your question about pay, payslips, transport to work, housing, or your schedule? (Write 'human' anytime to reach a colleague.)"* |
| `INTAKE-CLARIFY-PAY-V1` | `pay` | *"Are you asking a general question about pay day or payslips, or is there an issue with a payment you already expected? Please do not share BSN or bank details here. (Write 'human' anytime.)"* |
| `INTAKE-CLARIFY-TRANSPORT-V1` | `transport` | *"Are you asking in general how transport to work is arranged, or did you miss a pickup or have a transport problem for a shift? (Write 'human' anytime.)"* |
| `INTAKE-CLARIFY-HOUSING-V1` | `housing` | *"Are you asking about general housing check-in information, or is something broken or needing help at your housing? (Write 'human' anytime.)"* |
| `INTAKE-CLARIFY-SCHEDULE-V1` | `schedule` | *"Are you asking what to bring for your first day, or do you need a coordinator to check your personal shift schedule? (Write 'human' anytime.)"* |

---

## 2. Additive HTTP API Contracts (Staff Desk & Read-Only Admin)

### 2.1 Decision Trace & Intake Q&A on Conversations (`GET` only)
- **`GET /api/conversations/:conversationId`** (Staff, `I7` RBAC enforced) and **`GET /api/admin/conversations/:conversationId`** (Admin, strictly `GET`-only, restricted previews scrubbed per `I7`/`I8`):
  - Extends `decision_trace[]` items additively with:
    - `mode`: `"rules" | "shadow" | "on"`
    - `understanding`: `{ type, topic, card_id, needs_intake, intake_question_id, language, risk_flags, reason_code, provider, model, latency_ms, applied, fallback_reason } | null`
  - Adds `intake_summary` (same sanitized Q&A shape already returned on `GET /api/cases/:id`, hidden on restricted queues if staff lacks queue access).

### 2.2 Staff Desk Suggested Card Queue (Staff-Only; `/admin` Strictly `403`/`405`)
- **`GET /api/faq-suggestions`** (Staff auth; filters: `?status=suggested|draft|approved_pending_eval|published|rejected&topic=...`):
  - Returns redacted question clusters: `{ suggestion_id, topic, cluster_key, redacted_examples[], occurrence_count, status, draft_card_id, draft_intent, draft_text, draft_aliases[], eval_status, eval_summary, reviewed_by, approved_by, published_card_version, updated_at }`.
- **`POST /api/faq-suggestions/:id/draft`** (Staff auth):
  - Transitions `suggested → draft` (or updates `draft`), validating `draft_text` & `draft_aliases` against `desk/faq-gdpr-rules.cjs` (`400` on any BSN/IBAN/DOB/address/diagnosis/document wording or `[SYNTHETIC]` prefix).
- **`POST /api/faq-suggestions/:id/approve-eval`** (Lead auth, `canManageKillSwitch`):
  - Records human approval metadata (`approved_by`, `policy_owner`, `review_by`) and runs deterministic safety/GDPR/conflict/alias eval check (plus records latest local/CI eval suite status), setting `status = "approved_pending_eval"` → `"eval_passed"` when all checks pass.
- **`POST /api/faq-suggestions/:id/publish`** (Lead auth, `canManageKillSwitch`, requires `status === "eval_passed"`):
  - Atomically publishes a new versioned row in `faq_cards` (via `faq-store.ts` single writer, preserving `I5` conflict guard) and marks suggestion `published` with `published_card_version`.
- **`POST /api/faq-suggestions/:id/reject`** (Staff auth):
  - Marks suggestion `rejected` with short enum/text reason (zero PII).
- **`GET /api/admin/health`** (Admin read-only `GET`-only):
  - Extends `classifier` and adds `suggestions_overview: { suggested, draft, eval_passed, published, rejected }` (aggregate integers only — zero worker text).
