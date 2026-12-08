# Proof receipt template

Store sanitized receipts in the Notion project. Never include phone numbers, BSUIDs, tokens or message text from a real phone. A screenshot or generated UI is not a receipt for a delivered message.

```
Receipt ID:
Date/time + timezone:
Stage: local fixture | staging fixture | staging phone
Build: repo + exact commit
Scenario: A# (fixture file)
Action:
Expected:
Observed:
Provider refs (redacted): wamid suffix only, e.g. …a1b2
Case / reply refs:
Delivered on tester phone?  yes | no | not applicable
Failures + retry path:
Reviewed by:
Rollback / stop taken:
Next gate + who authorizes it:
```
