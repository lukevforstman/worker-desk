# STATE

_Updated 2026-12-26 (WO-1b CI, Postgres integration, fail-closed kill switch & Telegram attachment gate, authorized by Luke)._

**Truth model:** GitHub is the source of truth for the build. Notion is client presentation only (never build from Notion). Written state in Git survives LLM swaps; mark unverified facts `UNVERIFIED`.

## Verified revisions

- **Stable `main` base:** `6761545550021e6d405f70b8454b3aaeefbfc4c5` (`6761545`, PR #51 WO-1a clean core foundation merged on top of PR #50 `5d52965` ENG-00 repo hygiene).
- **Active Draft PR (`wo-1b/ci-integration-gate`):** Fail-closed kill switch, Telegram 1:1 attachment case+notice gate, `npm test` covering all contract + unit suites (including WO-1a & WO-1b), and full GitHub Actions CI gate with Postgres service container + all PostgreSQL integration suites (zero test files outside the gate). Pending independent ENG-04 review and Luke merge decision.
- **Live staging server:** older `b044f183c06037f6c6a30c434266cffa66c0719a` (`b044f18`). **Do not deploy** without explicit Luke approval.
- **Applied migrations:** `0001` through `0008` (immutable; next free migration is `0009`).
- **Frozen contracts:** `contracts/` v1.0 (`inbound-event`, `conversation`, `case`, `reply`, `faq-card`, `action`, `states.md`).
- **Repository visibility:** Public on GitHub (synthetic data only; zero secrets/tokens/private docs).

## Closed PRs (do not reopen, merge, or continue)

- **PR #44, #45, #47, #48, #49:** Closed by Luke's decision (2026-12-26).
- **Reference only:**
  - `origin/eng-02/qwen-fallback` (`12e5369`): phrase list in `src/core/ai/turn-plan.ts` (L65, L156–368) for WO-2 reuse (`NL/PL/RO/LV` phrases remain `UNVERIFIED` by native speakers).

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
3. **WO-1b (`wo-1b/ci-integration-gate`):** IN REVIEW (Draft PR) — fail-closed kill switch (empty/missing row = OFF; inbound & outbound), Telegram 1:1 attachment case+notice gate, `npm test` + GitHub Actions CI covering 100% of unit and PostgreSQL integration tests (including Postgres service container).
4. **WO-2 → WO-7:** Topic phrases + whole-message FAQ match (`WO-2`), universal case + safety 112 notices (`WO-3`), migration `0009` cards + `FAQ-WELCOME` + 30-day expiry health (`WO-4`), classifier refactor + DB-backed 3x eval (`WO-5`), gated classifier wiring off by default (`WO-6`), 30s outbox/disclosure timer (`WO-7`).

## Open conflicts to decide before WO-2

- Non-English auto-FAQ (`cand primesc salariul` / multilingual `FAQ-WELCOME` aliases) vs frozen `contracts/states.md` I5 (`en` only, escalate unsupported locales).
- Model-originated `danger` → `create_case(SUP-12, urgent)` vs `ADR-002` #3 ("never through the model").
- Removing `canonical_english_intent` / `ask_follow_up` in WO-5 vs `contracts/states.md` §6 & `ADR-002` #2/#6 (per-topic unanswered logging).
- Public repo visibility vs `ADR-003` (which states private repo).
