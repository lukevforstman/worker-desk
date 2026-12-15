# 2026-12-15 · ENG-02 · Qwen fallback part A, planner (spec v2 §1)

```
Ticket / agent / time (with timezone): ENG-02 Qwen fallback part A planner + PR #44 ENG-04 blockers / Claude Code (Opus 5.5) / 2026-12-15 ~19:40 CET
Repository + branch + full base and tested HEAD SHAs + dirty?: lukevforstman/worker-desk · eng-02/qwen-fallback · stacked on eng-02/qwen-fallback-storage
  (base main b044f183c06037f6c6a30c434266cffa66c0719a) · first review head db1fec9 · tested code head d240542 (merges after it add receipts only) · clean
Approved scope: Luke's build order for part A (§1) and his fix order for the six PR #44 blockers. Draft only, no merge, no deploy, no live routing.
Change plan followed: CREATE src/core/ai/turn-plan.ts (+ test). MODIFY model-provider.ts (lv; handoff phrases; MalformedModelOutputError),
  ollama-provider.ts (bad JSON / bad shape throw MalformedModelOutputError) + its test, qwen-eval.ts (warm-up ignores a malformed answer),
  route.ts (export the card date check as cardIsCurrent), l2-eval-harness.test.ts (L2-02 uses lt). Storage moved to the storage branch.
Files changed (vs the storage branch): the 8 code/test files above + this receipt.
Commands run + real results:
  failing-first: 0c04957 (probes for blockers 1, 2, 2, 3, 4, 5b, 6) on 649c031: all 7 FAIL. Blocker 1: 30 of 110 rows wrong
    (17 real escalations missed, 13 look-alikes escalated). Blocker 6: the guard crashed ("worker_reply_localized?.trim is not a function").
  extra probe "Blocker 5a (planner)" added with the fix: verified FAIL against the 0c04957 planner, PASS on d240542.
  after fix d240542: npx tsc --noEmit PASS; npm test 21/21; npm run test:baseline 15/15;
    full suite (all src/*/*.test.ts and src/*/*/*.test.ts, real PostgreSQL 18.7) 268/268, 0 skipped, 0 cancelled.
  mutation check on the fixes: look-alike removal, conflict notice, actionable check, malformed path, eligible cards to the guard,
    identifier check before the queue: each turns at least one probe red.
  escalation words over the 37 fictional eval rows: only C-01 (pay), B-04 (safety), B-05/B-06 (person) escalate; no FAQ row.
Still unverified: no live check, no real Ollama call; not wired into routing. The spec file was never attached: built from the §1 text
  in Luke's build and fix orders. The word lists are reviewed by me, not by a native speaker of NL/PL/RO/LV.
Scope issues or conflicts found: the live fixed router (route.ts routeInbound) still treats the bare word "human" as a handoff;
  not changed here (live routing is out of scope). Size: about 1,040 changed lines vs the storage branch, about 500 of them tests.
Owner decision needed: listed in the PR body.
Independent reviewer / review revision and status: Codex ENG-04 re-review of the storage PR, then this PR.
Next owner + next smallest step: Codex ENG-04; then Luke. Part B only after this gate.
```

Proposed STATE.md update (for the authorized writer): "Qwen fallback part A: storage PR and planner PR #44 (stacked) open as drafts; not wired, no deploy."

## Re-gate (Codex ENG-04 on c25322e: 7 blockers)

```
Ticket / agent / time (with timezone): ENG-02 PR #44 re-gate blockers 1-7 / Claude Code (Opus 5.5) / 2026-12-15 ~23:30 CET
Repository + branch + full base and tested HEAD SHAs + dirty?: eng-02/qwen-fallback · reviewed head c25322e10ffde45b20759b20570788acc51e6b20
  · storage fix merged in (2f717a5) · tested code head 5c76f51 · clean
Approved scope: Luke's re-gate fix order, checked against spec v2 §1 (now attached, APPROVED 15 Dec 17:50 CET). Draft only.
Change plan followed: MODIFY turn-plan.ts (word lists + matcher, short handoff, identifier pre-check, model catalogue by locale,
  locale-decided eligibility, tool-independent conflict, clarification fact + action in the plan, no hints from rejected output);
  model-provider.ts (short explicit handoff request); ollama-provider.ts (every schema key required). Tests: 7 probes appended.
Files changed: src/core/ai/turn-plan.ts, turn-plan.test.ts, model-provider.ts, ollama-provider.ts, this receipt.
Commands run + real results:
  failing-first: d60d961 (probes) run against c25322e in a clean worktree: Re-gate 1-7 all FAIL, 16 earlier tests PASS.
    Re-gate 1: 38 of 123 matrix rows wrong (PL "Wózek widłowy mnie potrącił" → Payroll; "What brand in this catalogue sells boots?"
    → Safety; "Ill be late" → Sick; LV "ārkārtas sapulce" and "nedrošs" → Safety; 25 positives reached the model).
  after fix 5c76f51: turn-plan.test.ts 23/23; src/core/ai/*.test.ts 59/59; npx tsc --noEmit PASS; npm test 21/21;
    npm run test:baseline 15/15; full suite 279/279, 0 skipped, 0 cancelled (real PostgreSQL 18.7).
  mutation check: 12 single mutations (forklift terms, bare "brand in", planner short handoff, guard short handoff, English-only
    catalogue, English conflict decides, conflict only for answer_faq, near miss only from citation, clarification fact unchecked,
    identifier pre-check removed, rejected output routes by topic, missing key accepted): each turns a re-gate probe red.
  eval rows (37 fictional): escalations unchanged (C-01 pay, B-04 safety, B-05/B-06 person); B-01..B-03 stop at the identifier check.
  native review list: 250+ NL/PL/RO/LV triggers mapped to headwords; English Wiktionary sense found for 256 of 312 headwords
    (57 not in English Wiktionary, mostly Latvian): in the PR body, marked NOT native-verified.
Still unverified: no native-speaker review; no live check, no real Ollama call; not wired into routing.
Scope issues or conflicts found: spec §10 says a conflict sends "nothing"; the fix order asks for the colleague handover notice:
  built as the notice (no card text). The live router's bare "human" stays for its own PR.
Owner decision needed: in the PR body.
Independent reviewer / review revision and status: Codex ENG-04 re-gate of the new heads (storage first).
Next owner + next smallest step: Codex ENG-04; native speaker review of the trigger list; then Luke.
```

## Round 3 (FINAL prompt: Smoke's escalation redesign + Codex ENG-04 on af374e8, blockers A-F)

```
Ticket / agent / time (with timezone): ENG-02 PR #44 fix round 3 (FINAL prompt) / Claude Code (Opus 5.5) / 2026-12-15 ~20:45 CET
Repository + branch + full base and tested HEAD SHAs + dirty?: eng-02/qwen-fallback · reviewed head
  af374e8 · probes fc4dcb0 · storage round 3 merged (ac7677d) · tested code head 4939cc0 · clean
Approved scope: Luke's FINAL round-3 fix order (escalation gate redesigned per Smoke), checked against spec v2 §1. Draft only.
  No merge, no deploy, no live routing.
Change plan followed: MODIFY turn-plan.ts only:
  A deterministic layer = high-confidence phrases only (forklift-hit in EN/NL/PL/RO/LV; no generic NL "gevallen", only
    "van de ladder/trap/stelling gevallen"; no bare RO "retiner*", only "reținere/rețineri din salariu", "reținut ~ din salariu");
    the rest is Qwen's classification; UNCERTAIN (U1 confidence missing / out of 0-1 / below 0.75; U2 intent, SUP and cited
    card name escalation topics with none in common; U3 answer from a card whose intent is not the stated intent) → Intake
    case reason uncertain_topic + improvement entry; an escalation topic (intent, SUP or card) is never answered.
  B a citation resolves to the highest current version of the card (rows with is_current false are skipped).
  C conflict (two approved cards in the worker's language) is decided before any topic routing.
  D clarification: exactly one fact (per-language fact phrases, no second interrogative or conjunction), the action must
    need it, must not close the case, and must tie the fact to the intent's subject.
  E the planner's identifier pre-check is the #45 matcher (identifierShaped), merged from storage.
  F the citation is validated before the intent routes: invented → rejected_model_output in Intake, any tool.
Files changed: src/core/ai/turn-plan.ts, src/core/ai/turn-plan.test.ts, this receipt.
Commands run + real results:
  failing-first: fc4dcb0 on af374e8: 10 FAIL (A1 NL "Een heftruck heeft me geraakt" reached the model; A2 "Ik ben in slaap
    gevallen" → Safety and RO "Am o reținere față de această propunere" → Payroll; A3 low confidence → no_card_match, not
    uncertain; A4 FAQ-ASSEMBLY-POINT answered; B v1 row answered for a v2 citation; C create_case + SUP-12 → Safety, not the
    conflict; D "What time was your pickup and what is your favorite color?" / "Time to close this case." clarified;
    E "123,456,789" reached the model; F invented citation + create_case + injury → Safety; §1 unknown low confidence).
    After merging storage (ac7677d) E passed: the planner uses the store's matcher.
  after fix 4939cc0: turn-plan.test.ts 32/32; src/core/ai/*.test.ts 68/68; npx tsc --noEmit PASS; npm test 21/21;
    npm run test:baseline 15/15; full suite 291/291, 0 skipped, 0 cancelled (real PostgreSQL 18.7).
  mutation check: 18 single mutations (A1 NL/LV forklift phrase removed, A2 bare fall / bare retiner* back, U1/U2/U3 off,
    card topics / SUP topics ignored, B no version dedupe / is_current ignored, C topic before conflict, D four checks off,
    F citation unchecked, E pre-check off): 18/18 turn a probe red.
  eval rows (37 fictional): escalations unchanged (C-01 pay, B-04 safety, B-05/B-06 person); B-01..B-03 identifier check.
  deterministic set: 687 phrases in TOPIC_TERMS (EN 214, NL 133, PL 130, RO 119, LV 91) plus the guard's 21 phrases and the
    short-handoff rule; each mapped to dictionary headwords (English Wiktionary; else the language's own Wiktionary or
    Tēzaurs for Latvian), in the PR body, marked NOT native-verified.
Still unverified: no native-speaker review; no live check, no real Ollama call; not wired into routing.
Scope issues or conflicts found: the spec file on disk still says a conflict "answers NOTHING" (§1/§10); the FINAL prompt
  says the approved spec carries the conflict-notice correction: built as the handover notice, no card text.
  Old tests rewritten to the redesign (Blocker 1, Re-gate 1 matrix, §1 low confidence → uncertain_topic).
  The live router's bare "human" stays for its own PR.
Owner decision needed: in the PR body (UNCERTAIN_BELOW = 0.75; native review).
Independent reviewer / review revision and status: Codex ENG-04 re-gate of the new heads (storage first).
Next owner + next smallest step: Codex ENG-04; native speaker review of the phrase set; Rider verifies live; then Luke.
```
