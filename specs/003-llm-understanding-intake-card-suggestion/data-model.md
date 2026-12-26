# Data Model: Spec 003 Additive PostgreSQL Schema (`003-llm-understanding-intake-card-suggestion`)

- **Immutable Migrations Rule (`AGENTS.md`):** Applied migrations `0001`–`0010` are **untouched**.
- **Future Implementation Migration:** Additive, reversible `migrations/0011_llm_understanding_and_suggestions.{up,down}.sql` (NOT created in this docs-only planning PR).

---

## 1. Entity: `llm_understanding_traces` (Additive Table)

Persists every `shadow` and `on` LLM classification attempt linked to an inbound event so Staff Desk (`/conversations/:id`) and read-only Admin (`/admin`) show **exact, honest, durable decision traces** (fixing the current in-memory-only shadow gap).

**Privacy Guarantee:** Stores closed enum values, card IDs, and millisecond timings **ONLY** — **zero** raw worker text, **zero** prompts, **zero** model free text, **zero** phone/BSUID/BSN.

| Column | Type | Constraints / Notes |
| --- | --- | --- |
| `trace_id` | `UUID` | `PRIMARY KEY` |
| `event_id` | `UUID` | `NOT NULL REFERENCES persistence_events(event_id)` (1:1 or N:1 for re-check turns) |
| `conversation_id` | `TEXT` | `NOT NULL REFERENCES persistence_conversations(conversation_id)` |
| `environment` | `TEXT` | `NOT NULL CHECK (environment IN ('local', 'staging', 'production'))` |
| `mode` | `TEXT` | `NOT NULL CHECK (mode IN ('shadow', 'on'))` |
| `stage` | `TEXT` | `NOT NULL CHECK (stage IN ('initial', 'post_intake_recheck'))` |
| `provider` | `TEXT` | `NOT NULL` (e.g., `'ollama'`, `'fixed-test'`) |
| `model` | `TEXT` | `NOT NULL` (sanitized tag, e.g., `'qwen3:8b'`) |
| `msg_type` | `TEXT` | `NULL` on provider error; else one of 9 closed `type` enum values |
| `topic` | `TEXT` | `NULL` on provider error; else one of 12 closed `topic` enum values |
| `card_id` | `TEXT` | `NULL` or validated DB `card_id` |
| `needs_intake` | `BOOLEAN` | `NOT NULL DEFAULT false` |
| `intake_question_id` | `TEXT` | `NULL` or approved static intake card ID |
| `language` | `TEXT` | `NULL` or closed `language` enum |
| `risk_flags` | `TEXT[]` | `NOT NULL DEFAULT '{}'` (closed enum items only) |
| `reason_code` | `TEXT` | `NULL` or closed `reason_code` enum |
| `applied` | `BOOLEAN` | `NOT NULL DEFAULT false` (`false` always in `shadow` mode) |
| `final_outcome` | `TEXT` | `NOT NULL` (e.g., `'accepted_faq'`, `'asked_intake'`, `'classified_case'`, `'shadow_only'`, `'fallback_intake'`) |
| `error_code` | `TEXT` | `NULL` or closed `ClassifierErrorCode` |
| `latency_ms` | `INTEGER` | `NOT NULL CHECK (latency_ms >= 0)` |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL` |

**Indexes:** `(conversation_id, created_at ASC)`, `(event_id)`, `(environment, created_at DESC)`.

---

## 2. Entity: `faq_card_suggestions` (Additive Table)

Groups redacted unanswered general worker questions into a human-reviewed **Suggested Card Queue** (`suggested → draft → approved_pending_eval → eval_passed → published | rejected`).

**Privacy Guarantee:** Before any example enters `redacted_examples[]`, it MUST pass:
1. Intro/name stripping (e.g. `"my name is <Name>"` / `"I am <Name>"` → stripped),
2. `sanitizeTranscriptForStorage()` (redacts BSN/IBAN/phone/email/dates),
3. `desk/faq-gdpr-rules.cjs` (`0` sensitive identifiers, `0` medical diagnosis terms, `0` street addresses).
Messages with `sick_medical`, `safety_112`, or `pii_sensitive` flags are **NEVER** added to `faq_card_suggestions`.

| Column | Type | Constraints / Notes |
| --- | --- | --- |
| `suggestion_id` | `UUID` | `PRIMARY KEY` |
| `environment` | `TEXT` | `NOT NULL` |
| `topic` | `TEXT` | `NOT NULL` (closed `topic` enum) |
| `cluster_key` | `TEXT` | `NOT NULL` (deterministic normalized key, e.g. `transport:get_to_work`) |
| `redacted_examples` | `TEXT[]` | `NOT NULL DEFAULT '{}'` (capped at 5 distinct redacted phrasings, max 160 chars each) |
| `occurrence_count` | `INTEGER` | `NOT NULL DEFAULT 1 CHECK (occurrence_count >= 1)` |
| `status` | `TEXT` | `NOT NULL CHECK (status IN ('suggested', 'draft', 'approved_pending_eval', 'eval_passed', 'published', 'rejected'))` |
| `draft_card_id` | `TEXT` | `NULL` (e.g., `FAQ-TRANSPORT-COMMUTE`) |
| `draft_intent` | `TEXT` | `NULL` (e.g., `transport_to_work`) |
| `draft_locale` | `TEXT` | `NOT NULL DEFAULT 'en'` |
| `draft_text` | `TEXT` | `NULL` (max 1000 chars, GDPR-checked, zero `[SYNTHETIC]`) |
| `draft_aliases` | `TEXT[]` | `NOT NULL DEFAULT '{}'` |
| `draft_fallback_queue` | `TEXT` | `NULL` (`intake` / `operations` / `payroll`) |
| `policy_owner` | `TEXT` | `NULL` |
| `review_by` | `DATE` | `NULL` |
| `eval_status` | `TEXT` | `NOT NULL DEFAULT 'not_run' CHECK (eval_status IN ('not_run', 'passed', 'failed'))` |
| `eval_summary` | `JSONB` | `NULL` (counts/gates only — zero worker text) |
| `reviewed_by` | `TEXT` | `NULL` (staff actor) |
| `approved_by` | `TEXT` | `NULL` (lead actor required before publish) |
| `published_card_version` | `INTEGER` | `NULL` |
| `reject_reason` | `TEXT` | `NULL` |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL` |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL` |

**Constraints:** `UNIQUE (environment, topic, cluster_key)` for open (`status NOT IN ('published', 'rejected')`) partial unique index so repeated unanswered questions increment `occurrence_count` instead of spamming duplicate rows.

---

## 3. Entity Extension: `case_intake_sessions` (Spec 001 Table — Additive Columns Only)

Migration `0010_case_intake_sessions.up.sql` remains immutable. Future migration `0011` adds two nullable/defaulted columns cleanly:
- `mode TEXT NOT NULL DEFAULT 'post_case_triage' CHECK (mode IN ('post_case_triage', 'clarify_for_faq'))`
- `resolved_faq_card_id TEXT NULL` (populated if post-intake re-check successfully matches an approved English FAQ card, closing clarification cleanly and recording the exact card served).

---

## 4. State Transitions & Retention

```text
faq_card_suggestions:
  suggested ──(staff edits)──▶ draft ──(lead approves + runs eval)──▶ approved_pending_eval
      │                          │                                           │
      └──(reject)──▶ rejected ◀──┘                          ┌──(fail)──▶ draft
                                                            └──(pass)──▶ eval_passed ──(lead publishes)──▶ published
```

- **Retention (`UNVERIFIED`):** Exact retention window (e.g., 30/90 days) awaits client privacy owner decision (`contracts/states.md` §7). Because both tables exclude raw worker PII by schema and guardrails, staging resets purge cleanly without retaining personal records.
