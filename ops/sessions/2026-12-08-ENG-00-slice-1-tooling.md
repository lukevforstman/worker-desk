# Session receipt · ENG-00 final tooling preparation

- **Ticket / executor / time:** ENG-00 tooling for ENG-02 Slice 1 / Codex / 2026-12-08 23:18 CET. SUP-01 and SUP-02 are future fixture inputs. A3c–g remain pending.
- **Repo / branch:** `lukevforstman/worker-desk` · `eng-00/eng-02-slice-1-tooling`. Luke granted exclusive execution ownership. Independent review is pending.
- **Base and tested tooling:** `ccc58ba047d0451e5d5d723182d106ec6e425b8c` (current main with PR #7 merged) → `42fada36d38176d8149eea27f3d087b481c5145c` (tested manifest and lockfile, clean after commit).
- **Scope and change plan:** MODIFY `package.json` and `package-lock.json`. CREATE this receipt. The existing CI job, test files, Slice 1 work order, frozen contracts and implementation paths are unchanged.
- **Content hashes (SHA-256, local Windows checkout bytes):** `package.json` `e8fcb76d6f7c00591e370dbc386f8e3597ae8bc6d09502fc0c575eef9ff5535e`. `package-lock.json` `5f4ce346025957a2e5e55a5638abc2ce66a7525507aceac89ed97496c26488be`.

## Installed dependencies

| Direct dependency | Resolved | Scope | Declared license |
| --- | --- | --- | --- |
| `kysely` | `0.29.9` | Runtime | MIT |
| `pg` | `8.23.1` | Runtime | MIT |
| `@types/pg` | `8.23.1` | Dev | MIT |
| `@testcontainers/postgresql` | `12.2.2` | Dev | MIT |

**VERIFIED:** The lock has 214 package entries, including 185 new entries. All prior package versions and integrity pins were retained. All resolved tarballs are on the public npm registry and have integrity hashes. License inventory: 134 MIT, 39 Apache-2.0, 22 ISC, 13 BSD-3-Clause, 5 BlueOak-1.0.0, and 1 Unlicense. The three entries without a lockfile license field, `buildcheck@0.0.7`, `cpu-features@0.0.10` and `ssh2@1.17.0`, declare MIT in legacy registry metadata and ship matching MIT license text.

**VERIFIED:** The manifest now supports Node `>=24 <25`, in line with ADR-003 and the existing `.nvmrc`. All 116 declared locked Node engine ranges admit this range. The local run used Node `v24.11.1` and npm `11.6.2`. Lock resolution and the local install used strict engine checking and TLS verification with the Windows system CA store enabled for those shells. The local install skipped dependency lifecycle scripts.

## Security findings

- **VERIFIED:** `npm audit --json` returned exit 1 with **7 moderate affected dependency entries**, no high or critical findings. All seven entries are development-only, on the `@testcontainers/postgresql → testcontainers → archiver` chain.
- **VERIFIED:** The underlying findings were two advisories in `glob@10.5.0` and two in `minimatch@9.0.9`. The affected entries include the upstream wrappers `archiver-utils`, `zip-stream`, `archiver`, `testcontainers` and `@testcontainers/postgresql`. npm also reported `glob@10.5.0` as deprecated. Advisory links: [glob cancellation](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4), [glob ignore handling](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g), [minimatch resource use](https://github.com/advisories/GHSA-g3hv-75wg-m249), [minimatch escaping](https://github.com/advisories/GHSA-c859-jr93-m5j4).
- **VERIFIED:** `npm audit --omit=dev --json` returned exit 0 with zero reported runtime findings. The registry's suggested fix would downgrade the authorized Testcontainers module to `10.10.4`. This PR retains the requested pins and leaves the development findings visible for the merge decision.

## Local compatibility, smoke and test evidence

| Check | Result |
| --- | --- |
| `npm install --package-lock-only --ignore-scripts --no-audit --no-fund --engine-strict --strict-ssl=true` | VERIFIED PASS. Resolved the exact approved pins. |
| `npm ci --ignore-scripts --no-audit --no-fund --engine-strict --strict-ssl=true`, then `npm ls --depth=0` | VERIFIED PASS. The four installed direct versions matched the lockfile. |
| Strict NodeNext compatibility program | VERIFIED PASS. Compiled a temporary program importing Kysely, `PostgresDialect`, `pg.Pool` and `PostgreSqlContainer` using the repo TypeScript settings and `--skipLibCheck false`. |
| Disposable PostgreSQL startup and connection | VERIFIED PASS. Testcontainers started PostgreSQL 18.7 on the local Docker Desktop Linux engine. The mapped port was loopback-only, and `/var/lib/postgresql` was backed by tmpfs. Docker showed no attached bind or ordinary volume. Kysely and `pg` returned `SELECT 1 = 1`. |
| Database image | VERIFIED: `postgres:18.7-alpine` resolved to `postgres@sha256:4239b4eefbca93fc6c8acc998198c6fdccfdf74d1c05f4aebf882998bdc01411`. The smoke started by digest and verified the running image ID against it. |
| Teardown | VERIFIED PASS. The connection pool closed, the named test container was removed, and the temporary program and config were deleted. The retained ENG-00b volume was never attached. |
| `git diff --check`, `npm run check`, `npm test`, `npm run test:baseline` | VERIFIED PASS. Existing suites passed 21/21 and 15/15 with zero skips. The baseline printed its SQLite experimental warning. |
| `npm run test:integration` | VERIFIED discovery gate: invokes `node --test src/core/persistence/slice-1.integration.test.ts` and exits 1 with a missing-file message while the real entry is absent. Existing test commands remain unchanged. No A3c–g result was produced. |

## Handoff

- **PROPOSED dispatch ownership:** Luke designates one exclusive ENG-02 executor for `eng-02/slice-1-persistence` and a separate independent reviewer. The authorized ENG-00 integrator retains root, lockfile and CI ownership, with a sequential handoff to activate the real A3c–g suite in CI after the file exists.
- **Pending:** Independent tooling review, a decision on the dev-only audit findings, Luke's tooling PR merge, named executor and reviewer, and a final dispatch base verified by the Control Room. The actual Slice 1 database suite remains unimplemented.
- **Scope stop:** Return the tooling PR for review. Luke makes the merge decision. ENG-02 implementation remains unstarted.
