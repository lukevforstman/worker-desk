// Discovers and runs ALL contract tests (test/**/*.test.ts) and ALL non-integration
// unit/UI tests (src/**/*.test.ts excluding *.integration.test.ts) via `node --test`,
// ensuring zero unit test files can fall outside `npm test`.
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join, relative } from "node:path";

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, out);
    } else if (entry.isFile() && entry.name.endsWith(".test.ts") && !entry.name.endsWith(".integration.test.ts")) {
      out.push(relative(process.cwd(), full).replace(/\\/g, "/"));
    }
  }
  return out;
}

const files = [...walk("test"), ...walk("src")].sort();
if (files.length === 0) {
  console.error("No contract or unit test files found.");
  process.exit(1);
}

const extraArgs = process.argv.slice(2);
const result = spawnSync(process.execPath, ["--test", ...extraArgs, ...files], {
  stdio: "inherit",
});
process.exit(result.status ?? 1);
