# Spec Kit — Specify: Worker Intake Conversation (`001-worker-intake-conversation`)

- **Feature:** Structured, empathetic, human-approved Worker Intake Conversation
- **Base:** `main` `d59e13cce7bd69579a802218ada49efbe4e295f4` (`CLASSIFIER_MODE=off`)
- **Status:** **APPROVED & LOCKED** (Luke approved all recommended defaults `ID-1`..`ID-8`, 2026-12-26). Ships behind `INTAKE_CONVERSATION_ENABLED=false` (default OFF).

---

## 1. Core Idea & Product Principles

When a temporary worker writes with a problem that cannot be answered by an approved FAQ card, they should **immediately feel heard**, be calmed with clear honest wording, answer **1–2 short approved operational questions** that make the coordinator's case immediately actionable, and then receive a **clear human handoff notice**.

**Non-negotiable rules:**
1. **Case-first durability (`I2`):** Open the case on Turn 1 BEFORE asking Question 1. Even if the worker never replies again, the coordinator still receives the case.
2. **Approved wording only:** Every empathetic acknowledgement, intake question, and handoff message comes from a human-approved **Intake Question Card** checked by the shared GDPR guard (`desk/faq-gdpr-rules.cjs`). Neither rules nor Qwen ever invent policy, pay rates, timelines, promises, or medical advice.
3. **One combined message on Turn 1 (`ID-1`):** Never send two back-to-back pings on Turn 1. Turn 1 combines `[Empathetic ack] + [Approved Question 1] + [Write 'human' anytime to skip]`.
4. **Hard stops beat intake:** Accident (`SUP-12`), human takeover (`I4`), `"human"`/`"help"` (`SUP-10`), kill switch OFF, non-English (`D3`), attachment, and PII/BSN immediately stop or bypass intake.

---

## 2. All 10 Worker Journeys

| # | Journey | Trigger | Intake Questions | Turn 1 Worker Reply | Staff Desk Outcome |
| --- | --- | --- | --- | --- | --- |
| 1 | **Normal FAQ** | Exact approved EN FAQ alias (e.g., `"when do we get paid"`, `"hello"`) | **0** | Approved FAQ card verbatim (no extra invented text) | **0 cases** |
| 2 | **Unknown EN message (`ID-4`)** | Generic English message matching no FAQ and no specific complaint | **1** (max 1) | Empathetic ack + Question 1 (*"In one short sentence, is this about pay, housing, transport, your schedule, or something else?"*) | Open `SUP-11` (`intake`); answer updates structured Intake Summary + triggers calm handoff notice |
| 3 | **Pay complaint (`SUP-02`)** | Pay wrong / missing hours / unpaid holiday allowance | **2** (max 2) | Empathetic ack + Q1 (*"Which week number or pay period is this about?"*) -> Q2 (*"Briefly, what looks wrong...?"*) -> Handoff notice | Open `SUP-02` (`payroll`, `restricted`); Intake Summary shows `pay_period` + `issue_type`; zero FAQ |
| 4 | **Housing problem (`SUP-05`)** | Broken heating/shower, missing key, lock/check-in problem | **2** (max 2) | Empathetic ack + Q1 (*"What kind of issue is it (keys/access, heating/water, or a repair)?"*) -> Q2 (*"Does this need attention tonight...?"*) -> Handoff notice | Open `SUP-05` (`operations`); Intake Summary shows `housing_issue` + `urgency_tonight`; cold house is **never** sick |
| 5 | **Transport / missed pickup (`SUP-04`)** | Bus/pickup missed or transport issue | **2** (max 2) | Empathetic ack + Q1 (*"What time was your pickup or shift supposed to start?"*) -> Q2 (*"Are you still waiting at the pickup spot right now...?"*) -> Handoff notice | Open `SUP-04` (`operations`, `time_sensitive`); Intake Summary shows `shift_time` + `current_status` |
| 6 | **Sick leave (`SUP-08`, `ID-2`)** | Personal sickness / unable to attend shift | **0** (locked) | Immediate calm empathetic notice (`SICK_CASE_NOTICE_TEXT`) | Open `SUP-08` (`restricted_welfare`, `restricted`), `FIXED_SICK_CASE_SUMMARY`, transcript redacted, **zero medical questions** |
| 7 | **Accident / Danger (`SUP-12`)** | Accident, bleeding, injured, forklift, fire, trapped | **0 — ZERO DELAY** | Immediate `SAFETY_112_NOTICE_TEXT` (**`"Call 112 now..."`**, priority #1 in outbox) | Open urgent `SUP-12` (`safety`, `urgent`); **never asks intake questions** |
| 8 | **Non-English (`D3`, `ID-5`)** | Dutch / Polish / Romanian / Latvian / Cyrillic / non-EN locale | **0** (locked) | Exact D3 `ENGLISH_ONLY_NOTICE_TEXT` | Open `SUP-11` (or topic case), zero English intake questions |
| 9 | **Attachment** | Photo, document, audio, video (with or without caption) | **0** | Exact `ATTACHMENT_NOTICE_TEXT` | Open `SUP-11`, zero follow-up asking for files |
| 10 | **Human takeover (`I4`, `ID-6`)** | Staff clicks **Take case** / claims case while intake is `active` | **Stops immediately** | Any pending `faq` or `follow_up` moves to `suppressed`; zero further bot messages sent | `conversation.automation_state = 'human'`, `intake.status = 'stopped_by_takeover'`; Desk shows partial answers collected so far |

---

## 3. Approved Intake Question Cards (Code-Owned v1 per `ID-7`)

All intake cards are **synthetic** during pilot (`synthetic: true`), versioned, GDPR-validated (`desk/faq-gdpr-rules.cjs`), `<= 280` characters per prompt, and English-only (`D3`/`ID-5`).

| Topic / SUP | Card ID | Max Qs | Turn 1 Empathetic Ack + Q1 (`acknowledgment`) | Q2 (`follow_up`, after Q1 answered) | Final Handoff Notice (`follow_up`) |
| --- | --- | --- | --- | --- | --- |
| **Pay complaint** (`SUP-02`) | `INTAKE-PAY-V1` | `2` | *"I'm sorry to hear there's an issue with your pay — I've opened a case for our payroll team. To help them check faster, which week number or pay period is this about? (Write 'human' anytime to skip.)"* | *"Thank you. Briefly, what looks wrong (for example: missing hours, holiday pay, or payment not received)? Please do not share personal numbers, bank details, or documents here."* | *"Thank you — I've added these details to your payroll case. A payroll colleague will review it and reply to you here."* |
| **Housing** (`SUP-05`) | `INTAKE-HOUSING-V1` | `2` | *"I'm sorry you're having trouble at your housing — I've logged this for our operations team. What kind of issue is it (keys/access, heating/water, or a repair)? (Write 'human' anytime to skip.)"* | *"Got it. Does this need attention tonight (for example no access or no heating), or can maintenance plan a visit? Please avoid sharing full street details."* | *"Thank you — I've added these details to your housing case. A coordinator will follow up with you here."* |
| **Transport** (`SUP-04`) | `INTAKE-TRANSPORT-V1` | `2` | *"Sorry to hear about the transport issue — I've alerted our operations team. What time was your pickup or shift supposed to start? (Write 'human' anytime to skip.)"* | *"Thanks. Are you still waiting at the pickup spot right now, or do you need a new pickup arranged?"* | *"Thank you — I've added this to your transport case so operations can follow up with you here."* |
| **Unknown / General** (`SUP-11`) | `INTAKE-GENERAL-V1` | `1` | *"Thank you for reaching out — I've passed your message to our team so a colleague can help. In one short sentence, is this about pay, housing, transport, your schedule, or something else? (Write 'human' anytime to skip.)"* | *(none — max 1)* | *"Thank you — I've added that note to your case. A colleague will reply to you here."* |
| **Sick** (`SUP-08`) | *(none — 0 Qs)* | `0` | Existing `SICK_CASE_NOTICE_TEXT` | *(none)* | Included in Turn 1 |
| **Accident** (`SUP-12`) | *(none — 0 Qs)* | `0` | Existing `SAFETY_112_NOTICE_TEXT` (`"Call 112 now..."`) | *(none)* | Included in Turn 1 |

---

## 4. State Machine, Limits, Stop Conditions, Timeout & Duplicate Rules

- **Max questions per case:** `2` for `SUP-02`/`SUP-04`/`SUP-05`, `1` for `SUP-11`, `0` for `SUP-08`/`SUP-12`/non-EN/attachment. **Hard ceiling: 3**.
- **At most 1 open follow-up per conversation (`contracts/states.md` §6):** Question 2 is queued **only after** Question 1 receives an answer.
- **Stop conditions (immediate termination of active intake session):**
  1. **All questions answered** -> `status = 'completed'` + send calm handoff `follow_up` notice.
  2. **Staff claims case (`I4`)** -> `status = 'stopped_by_takeover'`, pending `faq` & `follow_up` -> `suppressed`, zero further bot messages.
  3. **Worker writes `"human"`, `"help"`, `"skip"`, `"stop"`** -> `status = 'stopped_by_worker'` (`"human"`/`"help"` routes via `SUP-10`; `"skip"`/`"stop"` sends calm handoff notice immediately).
  4. **Mid-intake emergency / sick / PII / attachment** -> fixed pre-routing rules preempt immediately (`status = 'preempted_by_policy'`), routing to `SUP-12` (`"Call 112"`), `SUP-08` (redacted), or `SUP-11` attachment/PII notice.
  5. **Kill switch turned OFF** -> `follow_up` replies held by outbox; no new questions queued while OFF.
  6. **Timeout (`15 min` after last prompt, silent per `ID-3`)** -> `status = 'timed_out'` via existing 30s dispatch timer sweep; case stays open on Staff Desk; **zero timeout nag message**.
- **Duplicate / Repeat handling:**
  - **Webhook replay (same `dedupe_key`):** Handled by `I1` idempotency — returns original receipt, zero state advance, zero duplicate question.
  - **Rapid double-texting (worker sends 2 messages within 15s while Q1 is still pending/in-flight):** Second message appends to the open case and is merged into the current answer slot without re-sending Q1.
  - **Worker replies again AFTER intake `completed` / `timed_out` while case is still open:** Appends to the open case with **zero** new intake session (`UNIQUE (case_id)` prevents infinite loops).
  - **Worker opens a brand-new topic after previous case is `resolved` and explicitly handed back to `auto`:** Eligible for a fresh intake session on the new case.

---

## 5. Staff Desk Summary Fields, Privacy/GDPR, Language, Tone & Metrics

### 5.1 Staff Desk "Intake summary" Block (Read-only card in Case Details right pane)
- **Intake status** (`active`, `completed`, `timed_out`, `stopped_by_takeover`, `stopped_by_worker`, `preempted_by_policy`) — visible only to authorized queue staff (`I7`).
- **Structured redacted Q&A pairs** (every worker answer runs through `sanitizeTranscriptForStorage()` BEFORE DB insert).
- **Missing / unanswered indicator** when partial/timed out/stopped. Zero raw IDs.

### 5.2 Privacy & GDPR Guardrails
- Every intake card passes `desk/faq-gdpr-rules.cjs` (`0` BSN/IBAN/DOB/address/diagnosis/document collection wording).
- Every worker intake answer runs through `sanitizeTranscriptForStorage()` BEFORE saving into `desk_transcripts` or `case_intake_answers`.
- Structured redacted logs only — zero worker text, zero phone numbers, zero BSUIDs.

### 5.3 Language & Tone
- English worker-facing text (`D3`/`ID-5`); Staff Desk & Admin labels in EN + NL.
- Warm, calm, concise (`<= 280` chars per prompt), honest (zero invented SLA or promises).

### 5.4 Read-only Admin Health Metrics (`/api/admin/health` & `/admin`, zero PII)
- `intake.enabled`, `intake.table_present`, `intake.active_sessions`, `intake.completed_total`, `intake.timed_out_total`, `intake.stopped_by_takeover_total`, `intake.stopped_by_worker_total`, `intake.preempted_total`.

---

## 6. Visual Diagrams

```mermaid
flowchart TD
    In["Worker message arrives (Telegram / Meta)"] --> Pre{"Pre-routing fixed rules"}
    Pre -->|"Accident / Danger"| S12["SUP-12 Urgent Case + Immediate 'Call 112' (0 Qs, priority #1)"]
    Pre -->|"Human / Help"| S10["SUP-10 Handoff Case + Calm Notice (0 Qs)"]
    Pre -->|"Attachment"| Att["SUP-11 Case + Attachment Notice (0 Qs)"]
    Pre -->|"Sensitive PII (BSN/IBAN)"| Pii["SUP-11 Case + Redact Transcript (0 Qs)"]
    Pre -->|"Personal Sick"| S08["SUP-08 Restricted Case + Redact + Sick Notice (0 Qs)"]
    Pre -->|"Non-English (D3)"| NonEn["Human Case + English-Only Notice (0 Qs)"]
    Pre -->|"Exact Approved EN FAQ"| Faq["Serve Approved FAQ Card Verbatim (0 cases)"]

    Pre -->|"Pay / Housing / Transport / Unknown EN"| ConvCheck{"Conversation state?"}
    ConvCheck -->|"automation = human or Kill Switch OFF"| HumanOnly["Append/Open Case, Hold Auto Replies (0 Qs)"]
    ConvCheck -->|"automation = auto & Active Intake Session?"| ActiveCheck{"Active intake on open case?"}

    ActiveCheck -->|"No (Turn 1)"| OpenCase["Commit Case + Intake Session (step=1) + Ack & Q1"]
    ActiveCheck -->|"Yes (Turn 2+)"| SaveAns["Redact & Save Answer (step N)"]
    SaveAns --> MoreQ{"More questions left & < max Qs?"}
    MoreQ -->|"Yes"| AskNext["Queue Approved Q(N+1) (kind=follow_up)"]
    MoreQ -->|"No / Worker wrote 'skip'"| Finish["Mark Intake Completed + Send Calm Handoff Notice"]

    OpenCase -.->|"Staff clicks Take Case (I4)"| Takeover["Suppress Pending follow_up + Stop Intake"]
    AskNext -.->|"Staff clicks Take Case (I4)"| Takeover
    OpenCase -.->|"15m no reply (30s timer sweep)"| Timeout["Mark Intake timed_out (Case stays open, no nag)"]
```
