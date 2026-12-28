// RED-first unit tests for PR #73A (SPEC-003-3C-A, OD-4):
// Additive reversible migration 0012_clean_synthetic_faq_prefix cleans the literal "[SYNTHETIC] "
// prefix from seeded staging v2 cards FAQ-PAYSLIP-LOCATION (en/lv) and FAQ-HOUSING-CHECKIN (en/nl)
// via clean v3 rows, preserving v2 history and synthetic=true with zero intake schema changes.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { KNOWN_MIGRATION_IDS } from "../../desk/admin-health.ts";

test("SPEC-003-3C-A: migration 0012_clean_synthetic_faq_prefix is registered, reversible, FAQ-only, and free of literal [SYNTHETIC]", () => {
  assert.equal(
    KNOWN_MIGRATION_IDS.includes("0012_clean_synthetic_faq_prefix"),
    true,
    "KNOWN_MIGRATION_IDS must register 0012_clean_synthetic_faq_prefix",
  );
  assert.ok(KNOWN_MIGRATION_IDS.length >= 12);

  const upPath = new URL("../../../migrations/0012_clean_synthetic_faq_prefix.up.sql", import.meta.url);
  const downPath = new URL("../../../migrations/0012_clean_synthetic_faq_prefix.down.sql", import.meta.url);
  assert.equal(existsSync(upPath), true, "0012 up migration must exist");
  assert.equal(existsSync(downPath), true, "0012 down migration must exist");

  const upSql = readFileSync(upPath, "utf8");
  const downSql = readFileSync(downPath, "utf8");
  assert.equal(upSql.includes("[SYNTHETIC]"), false, "0012 up SQL v3 card texts must NOT contain literal [SYNTHETIC]");
  assert.equal(upSql.includes("case_intake_sessions"), false, "0012 must be strictly FAQ-only (zero intake DDL)");
  assert.equal(downSql.includes("case_intake_sessions"), false, "0012 down must be strictly FAQ-only");
  assert.ok(upSql.includes("FAQ-PAYSLIP-LOCATION"));
  assert.ok(upSql.includes("FAQ-HOUSING-CHECKIN"));
  assert.ok(upSql.includes("seed:migration-0012-clean-synthetic-prefix"));
  assert.ok(downSql.includes("seed:migration-0012-clean-synthetic-prefix"));
});
