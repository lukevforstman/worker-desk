# STATE

_Updated 2026-12-26 (Spec Kit 001 Worker Intake Conversation, Luke approved ID-1..ID-8)._

**Truth model:** GitHub is the source of truth for the build. Notion is client presentation only (never build from Notion). Written state in Git survives LLM swaps; mark unverified facts `UNVERIFIED`.

## Verified revisions

- **Stable `main` base:** `d59e13cce7bd69579a802218ada49efbe4e295f4` (`d59e13c`, PR #58 WO-7 dispatch timer 30s merged on top of WO-1a..WO-6 and ENG-00).
- **Live staging server (`srv2175850`):** Deployed to `d59e13c` (2026-12-26, Luke approved; `CLASSIFIER_MODE=off`, `TELEGRAM_ENABLED=true`, migrations `0001`–`0009` applied, `b044f18` rollback backups verified). **Do not deploy** `feature/001-worker-intake-conversation` without explicit Luke approval.
- **Active Draft PR (`feature/001-worker-intake-conversation`):** Spec Kit `001-worker-intake-conversation` (`T-0`..`T-4`), implementing approved decisions `ID-1`..`ID-8` behind `INTAKE_CONVERSATION_ENABLED=false` (default OFF) with `CLASSIFIER_MODE=off`. Includes locked specs under `specs/001-worker-intake-conversation/`, `contracts/states.md` `ID-6` clarification (zero `contracts/*.schema.json` edits), code-owned GDPR-checked synthetic intake cards (`INTAKE-PAY-V1`, `INTAKE-HOUSING-V1`, `INTAKE-TRANSPORT-V1`, `INTAKE-GENERAL-V1`), reversible migration `0010_case_intake_sessions`, atomic `I4` takeover suppression for `faq` + `follow_up`, silent 15m timeout sweep via the 30s dispatch timer, Staff Desk `"Intake summary"` / `"Intake-overzicht"` card (EN/NL, `I7` RBAC), and read-only Admin Health intake counts (EN/NL, zero PII). Pending independent ENG-04 review and Luke merge decision.
- **Applied migrations on live VPS:** `0001` through `0009` (immutable; `0010` additive & reversible in this Draft PR, not deployed).
- **Frozen contracts:** `contracts/*.schema.json` v1.0 — **unchanged**; `contracts/states.md` carries Luke-approved `ID-6` clarification for rules-originated `follow_up` and `I4` suppression (`faq` + `follow_up`).
- **Repository visibility:** Public on GitHub (synthetic data only; zero secrets/tokens/private docs).

## Closed PRs (do not reopen, merge, or continue)

- **PR #44, #45, #47, #48, #49:** Closed by Luke's decision (2026-12-26).

## Approved decisions (Luke, 2026-12-26)

| ID | Decision | Approved direction |
| --- | --- | --- |
| D1 | Worker notice texts | Use Appendix C texts + add one short automation disclosure phrase to `FAQ-WELCOME` |
| D2 | `SUP-08` and `SUP-10` meanings | Keep code mapping (`SUP-08` = restricted sickness/welfare, `SUP-10` = human handoff); update `docs/requirements.md` |
| D3 | Answer language | English-only automated answers for the first test |
| D4 | FAQ cards & review dates | Keep `synthetic: true` for staging, remove unsupported promises from `FAQ-FIRST-DAY`/`FAQ-LOONHEFFINGSKORTING`, set new `review_by` date before `2027-03-08` |
| D5 | Where the model runs | Local Ollama first through the WO-5 eval gate; hosted model only if speed gate fails and ADR-002 #8 privacy/EU approval completes |

## Rebuild plan from `main`

One small PR per slice, failing test first, independent ENG-04 review `PASS` on exact head SHA, Luke merges:

1. **ENG-00 (`5d52965`, PR #50):** MERGED — repo hygiene and root docs refresh.
2. **WO-1a (`6761545`, PR #51):** MERGED — single `policy-engine.ts` (excluding `cold`/`doctor`/`gp`/`huisarts`/`absent`/`absence`), single `faq-resolver.ts`, single GDPR module (`desk/faq-gdpr-rules.cjs`) + `FAQ-BSN` educational whitelist, transcript redaction.
3. **WO-1b (`8efeeb3`, PR #52):** MERGED — fail-closed kill switch (empty/missing row = OFF; inbound & outbound), Telegram 1:1 attachment case+notice gate, `npm test` + GitHub Actions CI covering 100% of unit and PostgreSQL integration tests (4/4 jobs green, incl. Postgres service container).
4. **WO-2 (`11addf8`, PR #53):** MERGED — accident/danger phrases (`SUP-12` urgent + `"Call 112"` text; NL/PL/RO/LV `UNVERIFIED` native review), complaint/personal-problem detection before FAQ, whole-message FAQ matching, strict English-only automated answers.
5. **WO-3 (`7122d6a`, PR #54):** MERGED — universal case notices (`acknowledgment` + `SUP-12` `safety` reply starting `"Call 112"`), single canonical D1 notice texts in `policy-engine.ts`, non-English exact notice, atomic first-contact disclosure once, kill switch holding all automatic replies including `safety`.
6. **WO-4 (`02e8a67`, PR #55):** MERGED — migration `0009` (`FAQ-WELCOME` + v2 cards removing unsupported promises + staggered future `review_by < 2027-03-08`), 30-day expiry warnings in admin health & moderator Desk, eval synced to live DB cards, D2 `SUP-08`/`SUP-10` doc fix.
7. **WO-5 (`0154e3c`, PR #56):** MERGED — strict JSON classifier (`{ type, card_id, topic }`), closed DB card list, zero free text, zero confidence trust, local Ollama `qwen3:8b` 3-run eval PASS (`174/174`, `0` false FAQ, `p95 232 ms`).
8. **WO-6 (`a8b1f42`, PR #57):** MERGED — gated classifier wired OFF by default (`CLASSIFIER_MODE=off`, supports `off | shadow | on`), loopback-only Ollama, kill-switch & takeover override, read-only admin health classifier card.
9. **WO-7 (`d59e13c`, PR #58):** MERGED & DEPLOYED ON STAGING — 30s periodic outbound dispatch + disclosure retry timer, safety-first priority, bounded exponential retry backoff to dead-letter, clean shutdown, and read-only admin health dispatch metrics (classifier remains OFF by default).
10. **Spec Kit 001 (`feature/001-worker-intake-conversation`):** IN REVIEW (Draft PR) — Worker Intake Conversation (`T-0`..`T-4`), Luke-approved `ID-1`..`ID-8`, shipped default OFF (`INTAKE_CONVERSATION_ENABLED=false`), `CLASSIFIER_MODE=off`.

## Open notes / ADR alignment

- D3 resolved: English-only automated answers align with frozen `contracts/states.md` I5 (`en` only, escalate unsupported locales).
- Model-originated `type: "accident"` creates a `kind: "create_case"` (`SUP-12`, urgent, `source: "model"`) with `safety` notice (`"Call 112..."`), preserving frozen `contracts/action.schema.json` (`safety_route` stays `source: "rules"` only).
- Public repo visibility vs `ADR-003` (which states private repo).
