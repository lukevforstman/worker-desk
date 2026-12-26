# Spec Kit — Assess: Synthetic Payslip Examples & Explainer Readiness (`004-synthetic-payslip-examples`)

- **Date:** 2026-12-27 (`00:05+01:00`, Europe/Amsterdam)
- **Branch:** `docs/004-flexhub-payslip-knowledge` (Draft PR #71 — docs/planning only)
- **Base (`origin/main`):** `68501d1e90e0c73ce41a85b7e360ab2ea7123634` (live staging `7d79838`, `CLASSIFIER_MODE=off`, `INTAKE_CONVERSATION_ENABLED=false`, WhatsApp frozen)
- **Source of Truth (`VERIFIED` in Git):** [`docs/knowledge/flexhub-payslip.md`](../../docs/knowledge/flexhub-payslip.md) (`43/43` verified structural labels, 10-stage calculation order, 10 anomaly patterns, 3 data tiers — zero personal values).
- **Hard Privacy Rule:** Raw Flexhub payslip PDFs and images are **private source material only** — they must **NEVER** enter Git, Notion, training data, screenshots, or eval rows with real values. Every example in Spec 004 is **100% synthetic**, generated strictly from verified structural labels and layout order.

---

## 1. Current Truth Audit (`VERIFIED` in Repo)

| Capability | Current Status | Evidence | Gap Addressed by Spec 004 |
| --- | --- | --- | --- |
| **Worker Attachment / Upload Gate** | **REAL (hard-blocked)** | `src/core/policy/policy-engine.ts` (`ATTACHMENT_NOTICE_TEXT`), `src/core/routing/route.ts` | Worker images/PDFs are intentionally NOT downloaded or read (`I8`); bot tells workers not to send ID/payslip photos and opens `SUP-11`. **Must stay hard-blocked** until Flextalent4U client DPIA & privacy sign-off completes. |
| **Flexhub Structural Knowledge** | **REAL (docs in Git)** | `docs/knowledge/flexhub-payslip.md`, `specs/003.../payslip-use-cases.md`, `payslip-card-suggestions.md` | Labels, calculation order, and 11 use cases exist in Markdown, but there is **no** reproducible synthetic payslip layout generator or structured OCR/layout test suite. |
| **Synthetic Payslip Generator (`12` templates)** | **MISSING** | Checked `src/`, `fixtures/`, `scripts/` | Zero generator exists to produce watermarked synthetic payslip PDFs/images + expected ground-truth JSON sidecars for testing layout extraction, PII blocking, and anomaly detection safely. |
| **PII Blocker for Document Text** | **PARTIAL (chat text only)** | `desk/faq-gdpr-rules.cjs`, `src/core/policy/policy-engine.ts` | Covers BSN, IBAN, DOB, street address, medical diagnosis, and document prompts in chat text; not yet tested against synthetic payslip OCR/layout blocks containing header identity/candidate/bank fields. |
| **`flexhub-payslip-explainer` Tool / Skill** | **MISSING** | Checked `src/core/`, `.agents/skills/` | Zero deterministic/assisted tool exists to inspect redacted synthetic payslip JSON, flag the 10 anomalies, select safe intake questions, and output draft FAQ card suggestions. |
| **Admin Mirror Image Boundary** | **REAL (`GET`-only, no images)** | `desk/admin/admin.js`, `src/desk/admin-health.ts` | `/admin` never renders raw images/files today; Spec 004 explicitly locks that `/admin` will **never** display raw payslip PDFs/images even if future gated staff tools exist. |

---

## 2. Hard Scope Boundaries (Planning Only)

1. **Zero raw PDFs or images committed** in this PR or any future public repo commit.
2. **Zero live worker upload feature** in Slice 4A or until explicit client DPIA, retention policy, and written approval exist.
3. **Zero changes** to `contracts/**`, `migrations/**`, `desk/**`, `src/**`, `.env*`, or `package-lock.json` in this planning PR.
4. **Every unconfirmed client/privacy requirement** (retention window, Flextalent4U legal approval of real uploads, exact Flexhub PDF font/margins) is marked **`UNVERIFIED`**.
