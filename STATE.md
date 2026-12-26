# STATE

_Updated 2026-12-27 (Post-PR #70 Spec 003 Slice 3A merge + Flexhub payslip knowledge pack)._

**Truth model:** GitHub is the source of truth for the build. Notion is client presentation only (never build from Notion). Written state in Git survives LLM swaps; mark unverified facts `UNVERIFIED`.

## Verified revisions

- **Latest merged `main`:** `68501d1e90e0c73ce41a85b7e360ab2ea7123634` (`68501d1`, after PR #68 reality-audit blockers, PR #69 Spec 003 docs, and PR #70 Spec 003 Slice 3A merged).
- **Live staging server (`srv2175850`):** Deployed to **`7d79838aa09e1606c9dcd259306faa419f22ef24`** (`VERIFIED`, 2026-12-26; rollback bundle `20261226T221500Z` for `7f485ae` ready; env-backed fail-closed staff passwords active in `.env` mode `600`; old `joost`/`joost` returns `401`). PR #69 / PR #70 are intentionally **not deployed** yet.
- **Active staging runtime flags (`VERIFIED`):**
  - `CLASSIFIER_MODE=off` (no Ollama on VPS; `0` live classifier calls; Spec 003 Slice 3A evaluated locally on Luke's PC via loopback Ollama `qwen3:8b`)
  - `INTAKE_CONVERSATION_ENABLED=false` (PR #59 merged, migration `0010` applied, `0` live intake sessions)
  - `TELEGRAM_ENABLED=true` (live test channel; Bot `On`; webhook `ok`, `pending_update_count: 0`, no error)
  - WhatsApp **frozen** (`WHATSAPP_TRANSPORT=waha` legacy demo bridge; Meta Cloud API `desk_meta_routes=0` not active; `whatsapp_templates` `4/4` unapproved)
- **Applied migrations on live VPS:** `0001` through `0010` (immutable; `desk_staff_duty` bootstrapped idempotently in `ensureDeskTables`).
- **Live Telegram FAQ proof (`REPORTED` by Luke, 2026-12-26 23:19 CET):** `"When is payday?"` answered automatically over Telegram (`FAQ-PAY-DAY`).
- **Flexhub payslip knowledge source (added in Git):**
  - [`docs/knowledge/flexhub-payslip.md`](docs/knowledge/flexhub-payslip.md) — Anonymized Flexhub portal map, 10-step calculation order, 43/43 verified label catalog, Dutch glossary, health/housing `32` present / `11` absent pattern, anomaly rules, safe intake, data tiers, and `UNVERIFIED` client unknowns (zero personal values).
  - [`specs/003-llm-understanding-intake-card-suggestion/payslip-use-cases.md`](specs/003-llm-understanding-intake-card-suggestion/payslip-use-cases.md) — 11 payroll/payslip worker use cases mapped to Spec 003 understanding + escalation boundaries.
  - [`specs/003-llm-understanding-intake-card-suggestion/payslip-card-suggestions.md`](specs/003-llm-understanding-intake-card-suggestion/payslip-card-suggestions.md) — 10 draft `synthetic: true` / `UNAPPROVED` FAQ card suggestions (zero DB inserts; require client wording approval + staff lead approval + eval gate before publish).
- **Known live gaps (`UNVERIFIED` / `SYNTHETIC` / `MISSING`):**
  - **FAQs (`SYNTHETIC`):** `35/35` current staging FAQ cards (`en: 9, nl: 8, pl: 8, ro: 8, lv: 2`) are `synthetic=true` (not yet Flextalent4U-approved). Under `D3`, only the `9` English cards can be served. **Pending separate cleanup:** `FAQ-PAYSLIP-LOCATION` (`en`/`lv`) and `FAQ-HOUSING-CHECKIN` (`en`/`nl`) v2 DB rows still carry a literal `"[SYNTHETIC] "` prefix in their body text (tracked for separate approved task / Slice 3C).
  - **Notifications (`PARTIAL`):** Browser-tab unread badge, muteable Web Audio chime, and in-app zero-PII urgent pill only. **No off-tab staff alerts** (zero Telegram staff ping, zero email, zero Web Push).
  - **Live Slice 1 table coverage (`UNVERIFIED` live):** `case_tasks=0` and `desk_staff_duty=0` on live staging until post-deploy operator walkthrough.
  - **Next implementation slice:** **Spec 003 Slice 3B** (`T3B-01`–`T3B-06`: additive `migrations/0011`, durable redacted `llm_understanding_traces`, and Conversations / read-only Admin trace UI — keeping `CLASSIFIER_MODE=off` on staging).
- **Frozen contracts:** `contracts/*.schema.json` v1.0 — **unchanged**; `contracts/states.md` carries Luke-approved `ID-6` clarification for rules-originated `follow_up` and `I4` suppression (`faq` + `follow_up`).
- **Repository visibility:** Public on GitHub (synthetic data only; zero secrets, tokens, live staging URLs/IPs, or private docs).

## Closed PRs (do not reopen, merge, or continue)

- **PR #44, #45, #47, #48, #49:** Closed by Luke's decision (2026-12-26).

## Approved decisions (Luke, 2026-12-26)

| ID | Decision | Approved direction |
| --- | --- | --- |
| D1 | Worker notice texts | Use Appendix C texts + add one short automation disclosure phrase to `FAQ-WELCOME` |
| D2 | `SUP-08` and `SUP-10` meanings | Keep code mapping (`SUP-08` = restricted sickness/welfare, `SUP-10` = human handoff); update `docs/requirements.md` |
| D3 | Answer language | English-only automated answers for the first test |
| D4 | FAQ cards & review dates | Keep `synthetic: true` for staging, remove unsupported promises from `FAQ-FIRST-DAY`/`FAQ-LOONHEFFINGSKORTING`, set new `review_by` date before `2027-03-08` |
| D5 | Where the model runs | Local Ollama first through the WO-5 / Spec 003 eval gate; hosted model only if speed gate fails and ADR-002 #8 privacy/EU approval completes |
| GO-002 | Spec 002 Option B | Slice 1 first only (`/`, `/board`, `/cases/:id`, `/conversations`, `/faqs`, Controls drawer 2-step Bot confirm, Close+Handback opt-in, `Now`/`Worker`/`History` accordions, Wait+Tasks, persistent duty, browser alerts). Hold Slices 2–4 until reality blockers close. |
| DEC-01..05 | Spec 003 Defaults | `CLASSIFIER_MODE=shadow` first (`DEC-01`); English-only answers & intake (`DEC-02`); max 2 clarifying intake questions (`1` unknown, `0` sick/accident/non-EN/attachment, `DEC-03`); Staff Desk-only card suggestions with lead approve + eval before publish, `/admin` read-only (`DEC-04`); local PC Ollama `qwen3:8b` now, EU Vertex/Gemini only later after `ADR-002 #8` DPA/no-training/billing approval (`DEC-05`). |

## Merged slices on `main` (PR #50 – PR #70)

One small PR per slice, failing test first, independent ENG-04 review `PASS` on exact head SHA, Luke merges:

1. **PR #50 (`5d52965`):** MERGED — ENG-00 repo hygiene and root docs refresh.
2. **PR #51 (`6761545`):** MERGED — WO-1a single `policy-engine.ts`, single `faq-resolver.ts`, single GDPR module (`desk/faq-gdpr-rules.cjs`), transcript redaction.
3. **PR #52 (`8efeeb3`):** MERGED — WO-1b fail-closed kill switch, Telegram 1:1 attachment gate, CI 4/4 PostgreSQL integration gate.
4. **PR #53 (`11addf8`):** MERGED — WO-2 accident/danger phrases (`SUP-12` `"Call 112"`), complaints before FAQ, D3 English-only gate.
5. **PR #54 (`7122d6a`):** MERGED — WO-3 always-reply case notices, atomic first-contact disclosure, kill switch holding auto replies.
6. **PR #55 (`02e8a67`):** MERGED — WO-4 migration `0009` (`FAQ-WELCOME` + v2 cards + 30-day expiry warnings).
7. **PR #56 (`0154e3c`):** MERGED — WO-5 strict JSON Qwen classifier + local Ollama eval (`174/174` on dev PC; NOT live on VPS).
8. **PR #57 (`a8b1f42`):** MERGED — WO-6 gated classifier wired OFF by default (`CLASSIFIER_MODE=off`), loopback-only Ollama, admin health card.
9. **PR #58 (`d59e13c`):** MERGED — WO-7 30s outbound dispatch timer, safety-first priority, bounded retry backoff, dead-letter telemetry.
10. **PR #59 (`5ea9d58`):** MERGED — Spec Kit 001 Worker Intake Conversation (`INTAKE_CONVERSATION_ENABLED=false` default OFF, migration `0010`, 15m silent timeout sweep, Desk intake summary).
11. **PR #60 (`07b38af`):** MERGED — Spec Kit v1.5.1 adoption + constitution.
12. **PR #61 (`2cb3eed`):** MERGED — Fix `back-to-bot-fails` (open-case handback gating, unsaved category warning, localized EN/NL errors).
13. **PR #62 (`f7bd949`):** MERGED — Admin/Desk mirror Slice 1 (admin-on-desk guard, 401 session reset, `/admin` logout + Desk link, reconcile `provider_message_id`).
14. **PR #63 (`cdbb418`):** MERGED — Admin/Desk mirror Slice 2 (exact timeline: `/start`, disclosure, `STOP`, safety/follow-up/FAQ metadata, dividers, sibling links).
15. **PR #64 (`d2670cb`):** MERGED — Admin/Desk mirror Slice 3 (8s visibility-aware polling preserving drafts/scroll, Desk runtime indicators, `0001`–`0010` migrations, TG/WAHA dead-letter split).
16. **PR #65 (`4fef47a`):** MERGED — Admin/Desk mirror Slice 4 (all conversations incl. bot-only/failed FAQ, read-only Admin Chat Mirror + Bot/LLM trace, `I7`/`I8` RBAC, staff escalate).
17. **PR #66 (`7f485ae`):** MERGED — Spec 002 Slice 1 (clean URL routes, Controls drawer 2-step Bot confirm, Close+Handback modal, inline Reason drawer, `Now`/`Worker`/`History` accordions, Wait popover, Task Cards, persistent `desk_staff_duty`, browser tab alerts).
18. **PR #67 (`e8d31ba`):** MERGED — Spec 002 Slice 1 convergence `T033`–`T036` (`POST /resume` clears `waiting_on`, 390px phone FAQ `open-case` sync, zero-PII urgent pill, Controls closes phone menu).
19. **PR #68 (`7d79838`):** MERGED & DEPLOYED ON STAGING — Reality audit blockers (`A01` env-backed fail-closed staging staff auth + login placeholder removal + `A18` per-IP backoff, `A17` host/IP scrub, `A02` remove `[SYNTHETIC]` from policy-engine worker notices, `A06`/`A12` doc sync).
20. **PR #69 (`4580241`):** MERGED (docs only) — Spec 003 architecture, truth audit, 8-field contract, 128-case eval plan, data model, tasks, and `DEC-01`..`DEC-05`.
21. **PR #70 (`68501d1`):** MERGED (NOT deployed) — Spec 003 Slice 3A (`T3A-01`–`T3A-06`: strict 8-field JSON understanding contract + 130 messy eval cases; local PC Ollama `qwen3:8b` 3-run eval PASS 8/8 gates, `383/390 = 98.2%`, `p95 = 797ms`).

## Open notes / ADR alignment

- D3 resolved: English-only automated answers align with frozen `contracts/states.md` I5 (`en` only, escalate unsupported locales).
- Model-originated `type: "accident"` creates a `kind: "create_case"` (`SUP-12`, urgent, `source: "model"`) with `safety` notice (`"Call 112..."`), preserving frozen `contracts/action.schema.json` (`safety_route` stays `source: "rules"` only).
- Public repo visibility vs `ADR-003` (which states private repo): all staging credentials live strictly in host `.env` (mode `600`, never in repo); live staging hostname/IP are scrubbed from tracked files.
