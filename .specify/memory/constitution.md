# Flextalent4U Worker Desk Constitution

> **Non-Duplicative Principle:** This constitution binds Spec Kit workflows (`/speckit-*`) to the repository's existing canonical sources of truth. It does **not** copy or replace them. If any summary here ever conflicts with a canonical source below, the canonical source wins — stop and report the conflict to Luke.

## Canonical Sources of Truth

| Authority | Canonical File(s) in Git | Role |
| --- | --- | --- |
| **Build & Agent Rules** | [`AGENTS.md`](../../AGENTS.md) | Truth order, roles/ownership (`ENG-00`–`ENG-04`), evidence marks, protected paths, engineering standards, session receipt |
| **Current State & Decisions** | [`STATE.md`](../../STATE.md) | Verified `main`/staging revisions, closed PRs, Luke decisions (`D1`–`D5`), active work status |
| **Frozen Contracts (v1.0)** | [`contracts/states.md`](../../contracts/states.md), [`contracts/*.schema.json`](../../contracts/) | State machines, invariants `I1`–`I9`, message/case/reply/FAQ/action schemas |
| **Architecture & Acceptance** | [`docs/adr/`](../../docs/adr/), [`docs/requirements.md`](../../docs/requirements.md), [`docs/acceptance.md`](../../docs/acceptance.md) | System boundaries (`ADR-001`..`003`), requirements, acceptance gates |

- **GitHub is the single source of truth for the build.** Notion is client presentation only — never build from Notion.

## Core Principles

### I. Truth Order & Explicit Owner Authority
Follow the truth order in `AGENTS.md` (1. Luke's explicit decision in Git, 2. approved repo docs & frozen `contracts/`, 3. drafts/proposals, 4. agent notes). Luke holds final approval for requirements, contract changes, PR merges, staging/production deploys, and external messages. Label every claim honestly (`VERIFIED`, `REPORTED`, `PROPOSED`, `UNVERIFIED`/`UNKNOWN`).

### II. Frozen Contracts & Immutable Migrations
- `contracts/**` (v1.0) are frozen; changes require an explicit Luke-approved `ENG-00` PR.
- Applied SQL migrations (`migrations/0001`–`0008`, and subsequent deployed migrations tracked in `STATE.md` / `AGENTS.md`) are immutable. New schema changes must be additive, numbered, and reversible (`.up.sql` and `.down.sql`).
- Protected files (`.env`, `package-lock.json`) are never edited by hand.

### III. Safety, Privacy & GDPR Minimisation (NON-NEGOTIABLE)
- Enforce `contracts/states.md` invariants `I6` (urgent safety `SUP-12` bypasses FAQ and models immediately), `I7` (strict server-side queue/scope RBAC for restricted `payroll` and `restricted_welfare` cases), `I8` (minimal data via `text_ref`, redacted transcripts/logs), and `I9` (salted opaque `worker_ref`).
- This repository is **public**: synthetic data only. Zero credentials, tokens, real phone numbers, real worker text, BSN/IBAN/DOB/medical diagnoses, or private handoff docs in specs, code, tests, commits, or logs.

### IV. Deterministic Fail-Closed Automation & Single Policy Source
- Keep one canonical policy engine (`src/core/policy/`), one FAQ resolver (`src/core/faq/`), and one shared GDPR guard (`desk/faq-gdpr-rules.cjs`) — never create duplicate rule copies.
- Enforce `I1` dedupe, `I2` record-before-ack, `I4` human takeover wins, `I5` approved English-only automated answers (`D3`), and fail-closed kill switches.
- AI/classifiers never invent policy, promises, SLAs, or free-text worker answers. New automation capabilities ship disabled by default (`CLASSIFIER_MODE=off` and feature flags OFF) until independently verified and approved by Luke.

### V. Test-First Delivery & Independent Verification
- Every bug fix or feature starts with failing tests (`RED -> GREEN`) in a small, single-slice Draft PR branched from `main`.
- Integration tests run against real disposable PostgreSQL (never database mocks); unit/CI tests must not depend on wall-clock dates or a running LLM.
- Every PR must pass `git diff --check`, `npm run check`, `npm test`, and full GitHub Actions CI on the exact head SHA, followed by independent `ENG-04` review `PASS` before Luke merges.

## Spec Kit Workflow Constraints

- **Integration:** Antigravity (`agy`, `.agents/skills/speckit-*/SKILL.md`) with Python helper scripts (`--script py`).
- **Enabled Bundled Extensions:** `bug` (`speckit-bug-*`) and `assess` (`speckit-assess-*`) only.
- **Spec-First Hygiene:** Specs live in Git (`specs/` or `.specify/assessments/` / `.specify/bugs/`), carry synthetic examples only, and flag conflicts with `AGENTS.md`, `STATE.md`, `docs/adr/`, or `contracts/` before any implementation begins.

## Governance

- This constitution is subordinate to Luke's recorded decisions, `AGENTS.md`, `STATE.md`, and frozen `contracts/`.
- Amendments require an explicit PR reviewed independently and approved by Luke, keeping this document concise and non-duplicative.

**Version**: 1.0.0 | **Ratified**: 2026-12-26 | **Last Amended**: 2026-12-26
