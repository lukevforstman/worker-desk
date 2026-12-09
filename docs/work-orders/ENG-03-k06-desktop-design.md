# ENG-03 proposed work order · Desktop design and K06

**PROPOSED.** Control Room assessment and Luke's authorization are pending. Verified planning baseline `94531e4f0470f60f8e72628c9d812472257ec5e9` includes the accepted Slice 1. At dispatch, pin the approved main SHA and name one exclusive ENG-03 design owner and an independent reviewer.

**Proposed branch** `eng-03/k06-desktop-design`. Own proposed design assets and notes under `desk/design/` and the assignment receipt. Use [K02](../requirements.md), [ADR-003](../adr/ADR-003-stack-hosting-login.md), [frozen states](../../contracts/states.md) and [acceptance scenarios](../../acceptance/acceptance-checklist.md) as design inputs.

## Design deliverable

Provide a versioned mock-up pack with a clickable walkthrough or linked screens, a screen-to-requirement map, and a review receipt. Use fictional staff roles and cases. Show the same role-scoped desk in English and Dutch while keeping the worker content English. Provide desktop-first queue and case layouts plus a phone flow for opening, claiming, replying and resolving. Show which outcomes and permissions are simulated. Server-side authorization, data isolation and control enforcement require separate implementation and tests.

| Design scope | Walkthrough evidence |
| --- | --- |
| SUP-02 and SUP-04 · A2, A9 | One role-scoped desk shows Unassigned, Mine, Waiting and Resolved. Open, claim, reply and resolve. Keep internal notes distinct from replies. Require a confirmed human outcome to resolve and show authorized reopening and history. |
| A4 and A4a–d | Distinguish a suppressed pending FAQ from a reply that already left. Show stale or competing claims, unresolved cases blocking handback, and an explicit authorized handback after every case resolves. |
| A8d–g | Show two staff queue scopes and no restricted details in the unauthorized view. Include invite, authenticator MFA, verification and recovery states, and a denied recovery. Show generic browser notices for the assigned or on-duty staff. |
| A7d · Automation kill switch | Show on, off and unavailable states in the appropriate staff view. Indicate where the authorized admin could manage the control. Show that the off state holds automatic sends while intake, safety case routing and eligible manual replies continue. These are fictional states and role controls. |
| A10 and reply states | Show the service window and a disabled free-form reply at expiry. Distinguish provider acceptance from observed delivery. Show an unknown send awaiting reconciliation. |
| Loading, empty and unsuccessful states | Show initial loading, a loaded empty queue, connection failure with an explicit retry path, and an unsuccessful claim, reply or resolution. Keep case state accurate when the action fails. Distinguish a known failure from a send awaiting reconciliation. |

Review the flows at proposed sizes of 1440 × 900 and 390 × 844. Verify legible text, a visible focus treatment, keyboard order, explicit text labels for state, and reachable controls in each locale. Include simulated negative permissions, the automation off state, a connection failure and an unsuccessful action in the walkthrough. The reviewer records the exact artifact revision, walkthrough evidence, unresolved design questions and proposed exclusions.

**K06 approval gate:** Luke approves the pinned mock-up revision and any recorded exclusions after the independent walkthrough. K06 stays pending until then. Runtime React/Vite, authentication, API behavior and integrated or phone acceptance require separately authorized work. Preserve unresolved real queue ownership, response promises, emergency contacts and retention.
