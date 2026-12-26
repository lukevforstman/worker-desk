# Spec Kit — Clarify: Owner Decisions Needed (Max 5) (`003-llm-understanding-intake-card-suggestion`)

- **Date:** 2026-12-26
- **Status:** **APPROVED & LOCKED BY LUKE (2026-12-26)** — Luke approved all 5 recommended defaults `DEC-01`..`DEC-05` and authorized Slice 3A (`T3A-01`..`T3A-06`).

---

## 5 Decisions for Luke (with Recommended Defaults)

| ID | Decision Question | Recommended Default | Alternative(s) | Impact if Changed |
| --- | --- | --- | --- | --- |
| **DEC-01** | **Classifier Rollout Mode:** Should Spec 003 always start in **`CLASSIFIER_MODE=shadow`** (recording traces without changing worker replies) before any `on` toggle? | **`shadow` first (Recommended)** — run 128-case offline eval + shadow review, then require explicit Luke sign-off before `CLASSIFIER_MODE=on`. | Jump straight to `on` after offline eval. | Direct `on` risks unverified phrasing drift on live Telegram before staff inspect real shadow traces. |
| **DEC-02** | **Automated Answer & Clarifying Language:** Keep automated FAQ answers and clarifying intake questions **English-only (`D3`)**, routing NL/PL/RO/LV to human coordinators? | **English only (`D3`, Recommended)** — matches frozen `contracts/states.md` `I5` and `STATE.md` `D3`. | Enable NL (or PL/RO/LV) automated answers now. | Multi-language automation requires native-speaker verification of all NL/PL/RO/LV safety/complaint phrases and FAQ cards (currently **`UNVERIFIED`**). |
| **DEC-03** | **Max Clarifying Intake Questions:** How many clarifying questions may the bot ask before opening/keeping a human case + hold message? | **Max `2` for topic clarification (`1` for generic unknown, `0` for sick/accident/non-EN/attachment) (Recommended)** — aligns with locked Spec 001 `ID-2`/`ID-4`. | Strict max `1` across every topic, or `0` (disable clarifying intake completely). | Max `1` is simpler and lower-friction but collects less context on ambiguous pay/housing/transport messages; `0` leaves unclear messages going straight to human without clarification. |
| **DEC-04** | **Card Suggestion Ownership & Governance:** Where do draft FAQ card suggestions live and who can edit/approve/publish them? | **Staff Desk only (`lead`/authorized staff edit + approve + eval-check + publish; `/admin` stays strictly read-only; NEVER auto-publish) (Recommended)**. | Allow auto-adding aliases without human approval, or allow edits from `/admin`. | Violates `I5` ("nothing changes live FAQ without human approval") and breaks `/admin` read-only boundary (`ADR-002` #6). |
| **DEC-05** | **LLM Runtime Path (Local Qwen vs Hosted Vertex/Gemini Later):** Where should the LLM run during development/eval vs future 24/7 live staging? | **Two-step (`D5`, Recommended):** (1) Run **local PC Ollama `qwen3:8b`** for 128-case eval & local shadow now (`€0`, zero external data); (2) Only when 24/7 staging classification is desired, evaluate **EU Vertex AI / Gemini (`europe-west4`)** under the same `ModelProvider` interface AFTER completing `ADR-002 #8` (EU DPA, zero-training/no-retention terms, billing approval). Do **not** run `qwen3:8b` on CPU-only VPS `srv2175850`. | Buy a dedicated GPU VPS for self-hosted Ollama, OR approve EU Vertex AI / Gemini immediately for Slice 3E. | GPU VPS adds fixed monthly hosting cost (`UNVERIFIED`); immediate Vertex AI requires completing `ADR-002 #8` legal/billing checklist before staging code runs live. |

---

## Explicitly Recorded `UNVERIFIED` / External Dependencies (Not Invented)

1. **Flextalent4U client approval of real FAQ wording (`A03`):** All `35` staging cards (and `4` Spec 001 intake cards) remain `synthetic=true`.
2. **Missing Transport / Commute FAQ Card:** Staging DB currently has **zero** card answering `"how do I get to work"`. Needs Flextalent4U-approved transport guidance (or an approved synthetic pilot card for staging test only).
3. **Native-speaker review of NL/PL/RO/LV eval phrases & safety keywords:** Marked `UNVERIFIED — native review required` in `eval-plan.md`.
4. **Formal GDPR retention schedule** for `llm_understanding_traces` and `faq_card_suggestions` (`contracts/states.md` §7 — Privacy owner later).
5. **EU Vertex AI / Gemini DPA, zero-data-retention config, and billing account** (`ADR-002 #8`, `contracts/states.md` §7 — required only if Luke later chooses Option C in `DEC-05`).
