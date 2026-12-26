# STATE

_Updated 2026-12-26 (WO-6 Connect Qwen classifier switched OFF, authorized by Luke)._

**Truth model:** GitHub is the source of truth for the build. Notion is client presentation only (never build from Notion). Written state in Git survives LLM swaps; mark unverified facts `UNVERIFIED`.

## Verified revisions

- **Stable `main` base:** `0154e3ca255587f5cb88c67ca52437854718026f` (`0154e3c`, PR #56 WO-5 Qwen classifier eval merged on top of PR #55 `02e8a67` WO-4, PR #54 `7122d6a` WO-3, PR #53 `11addf8` WO-2, PR #52 `8efeeb3` WO-1b, PR #51 `6761545` WO-1a, and PR #50 `5d52965` ENG-00).
- **Active Draft PR (`wo-6/connect-classifier-off`):** Wires the strict Qwen classifier into `stage1-pipeline.ts` and `vps-start.ts` **switched OFF by default (`CLASSIFIER_MODE=off`)**, supporting `off | shadow | on` (shadow/off only in production until Luke enables), loopback-only Ollama URL validation with zero hosted fallback, kill-switch and takeover (`I4`) override, `source: "model"` persistence compliance with frozen `contracts/action.schema.json`, and read-only classifier mode/model/latency/last-error telemetry on `/api/admin/health` & `/admin`. Pending independent ENG-04 review and Luke merge decision.
- **Live staging server:** older `b044f183c06037f6c6a30c434266cffa66c0719a` (`b044f18`). **Do not deploy** without explicit Luke approval.
- **Applied migrations on live VPS:** `0001` through `0008` (immutable; `0009` merged on `main`, pending deploy approval; WO-6 adds zero migrations).
- **Frozen contracts:** `contracts/` v1.0 (`inbound-event`, `conversation`, `case`, `reply`, `faq-card`, `action`, `states.md`) — unchanged.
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
8. **WO-6 (`wo-6/connect-classifier-off`):** IN REVIEW (Draft PR) — gated classifier wired OFF by default (`CLASSIFIER_MODE=off`, supports `off | shadow | on`), loopback-only Ollama, kill-switch & takeover override, read-only admin health classifier card.
9. **WO-7:** 30s outbox & disclosure retry timer (`src/vps-start.ts`).

## Open notes / ADR alignment

- D3 resolved: English-only automated answers align with frozen `contracts/states.md` I5 (`en` only, escalate unsupported locales).
- Model-originated `type: "accident"` creates a `kind: "create_case"` (`SUP-12`, urgent, `source: "model"`) with `safety` notice (`"Call 112..."`), preserving frozen `contracts/action.schema.json` (`safety_route` stays `source: "rules"` only).
- Public repo visibility vs `ADR-003` (which states private repo).
