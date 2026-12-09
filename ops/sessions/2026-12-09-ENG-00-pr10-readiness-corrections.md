# Session receipt · ENG-00 PR #10 readiness corrections

- **Assignment / writer / time:** ENG-00 targeted specification corrections / Codex / 2026-12-09, 01:19 CET (Europe/Amsterdam). PR #10 on `eng-00/slice-1-closure`, with a clean reviewed head `16eaddd1ead4b162b1101b309425221dc3223e7d` over accepted Slice 1 main `94531e4f0470f60f8e72628c9d812472257ec5e9`.
- **REPORTED Control Room assessment at the reviewed head:** Slice 1 closure technical PASS. ENG-02 Slice 2 and ENG-01 conditional PASS. ENG-03 PASS for design direction. The correction revision awaits Control Room reassessment and Luke's decision. Future feature executors and independent reviewers await dispatch.
- **Authorized change plan:** MODIFY the three proposed work orders and CREATE this receipt. Post the Slice 1 checklist handoff to the authorized ENG-04 role. Codex remains the ENG-00 writer. Implementation, frozen contracts, shared state and acceptance paths are outside this correction.

| Order | Targeted specification delta |
| --- | --- |
| ENG-02 Slice 2 | Inclusive UTC effective/review days, deterministic multi-intent intake fallback, synthetic identifier rejection and real PostgreSQL integration checks for both supported pairs. Safety and handoff remain decision-only with no durability acknowledgment. Case-plus-acknowledgment and safety/handoff persistence require a separate order. |
| ENG-01 | Proposed per-POST 1,000-candidate cap, signed scope negatives, mandatory BSUID and malformed-batch checks. Preflight before either sink. Reject invalid durable receipts and preserve the original keys and earlier commits when retrying after a sink failure. |
| ENG-03 K06 | Fictional kill-switch, loading, empty, connection failure and unsuccessful-action states. Separate simulated permissions from future server-side enforcement. |

**VERIFIED local checks:** `git diff --check`, relative work-order link paths and `npm run check` passed. Implementation, dependency, CI, contract and acceptance paths match main. The Slice 1 closure record and runtime exception match the reviewed PR #10 revision. [PR checks](https://github.com/lukevforstman/worker-desk/pull/10/checks)

**VERIFIED checklist handoff:** [PR #10 discussion](https://github.com/lukevforstman/worker-desk/pull/10#issuecomment-7535756935) requests a checklist-only follow-up from the authorized independent ENG-04 writer, with the exact accepted head, merge, review receipt, main logs and Slice 1-only exception. ENG-04 acknowledgement and the checklist revision are pending.

**PROPOSED dispatch:** With one executor, assign ENG-02 Slice 2 first. Recommend Codex for continuity with the accepted persistence boundary. With a second executor, assign ENG-01 in parallel with exclusive adapter ownership. Assign ENG-03 to a design executor for the K06 mock-up order only. Luke names the owners and independent reviewers and authorizes each pinned dispatch. Control Room confirms readiness.

**Outstanding:** Review the proposed UTC date policy, synthetic fallback and identifier fixture recipes, and the adapter's aggregate cap and receipt seam before dispatch. First-contact wording and integration, multi-effect and safety/handoff persistence, and K06 approval have their own gates. Stage 1 acceptance and deployment readiness remain open.
