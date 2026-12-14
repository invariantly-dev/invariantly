# `check --report` provenance: refuse evidence from another commit or another CI run

Extends: .ai/specs/2026-12-12-check-runner-report.md
Extends: .ai/specs/2026-12-06-github-action-check.md

Source: owner decision D34 (2026-12-14) in `.ai/specs/product-brief.md`, planned step (1): report provenance for `check --report`. Design authority: D34, D27, D29, R03, D13 in the brief; amendment A3 of the `--report` spec (2026-12-13); `BACKWARD_COMPATIBILITY.md` §2–§4 and §7; `AGENTS.md`; the code of `@invariantly/cli` 0.0.12 (`report.ts`, `check.ts`, `index.ts`, `git.ts`, `action.yml`, `action/run.mjs`; INV-04, INV-05, INV-06, INV-08, INV-10, INV-23).

**Status: implemented 2026-12-14** (phases 1–4: PRs #142, #143, #145, #146; released in `@invariantly/cli` 0.0.13). Q7 confirmed on real GitHub Actions re-runs on 2026-12-14 (see Q7 and *Phase 4*). *Status at design time:* design only. No source change, no contract path touched by the design PR. The questions in *Open questions* were **answered 2026-12-14; phase 1 may start.** Q1–Q7, Q9 and Q10 as recommended; Q8 as (a) with one change (the `report-older-than-commit` warning only when a CI run identity is known). The owner's answers are recorded as D35 in the product brief. The implementation touches contract paths (`check.ts`, `report.ts`, `git.ts`, `action.yml`, `action/run.mjs`, a new `stamp.ts`), the `--json` shape and exit codes, so each implementation PR is a `contract-change` PR that a maintainer approves.

## 📝 Open questions (answered 2026-12-14; phase 1 may start)

The design was written to follow each recommendation; an answer other than the recommendation changes the sections named in *Consequence*. The owner answered all ten on 2026-12-14 (column *Owner answer*; D35 in the product brief). The sections below already follow the answers, including the change to Q8.

| # | Question | Options | Recommendation | Consequence | Why it is the owner's call | Owner answer |
|---|---|---|---|---|---|---|
| Q1 | **Where does provenance come from?** Neither vitest JSON nor JUnit XML carries a commit or a CI run (see *Where provenance can come from*). | (a) a **manifest** written next to each report by the test step, binding the report's SHA-256 to the commit and run; (b) the report's own **timestamps** compared with the commit time; (c) **CI environment variables** only; (d) CLI options `--commit` / `--run-id` only; (e) an identity embedded in the report (JUnit suite name, pytest `record_testsuite_property`). | **(a) as the evidence, (b) as an advisory warning without setup, (c)/(d) only as the *expected* side.** | (a) needs one new command (Q2) and one documented file format. (b) needs `check --report` to read the HEAD commit from `.git`. Choosing (b) alone leaves cross-commit reports from a later run undetected (measured: *Measured*, case 6). | It adds a file format users write and a step to their CI. | 2026-12-14: **as recommended**: (a) manifest as the evidence, (b) timestamps as an advisory warning, (c)/(d) environment and options as the expected side. |
| Q2 | **Who writes the manifest?** | (a) a new command `invariantly stamp <report>…`; (b) a flag on `check` (`check --stamp`); (c) no command: the format is documented and users write it with their own script. | **(a)**, plus (c): the format is documented so any CI can write it without Node. | A new command in `index.ts`, `--help`, `docs/commands.md`, a new contract path `packages/cli/src/stamp.ts` and a new rule (INV-28, *Proposed rules*). (b) mixes a writing step into a read-only command (INV-03 spirit, INV-23). (c) alone makes every user hash and escape JSON in shell, on Windows too. | AGENTS.md: adding a CLI command is Ask First; it is a new writing command. | 2026-12-14: **as recommended**: new command `invariantly stamp`, manifest format documented. |
| Q3 | **Strict mode exit code.** With `--require-provenance`, a report whose provenance is missing or does not match: exit `1` or exit `2`? | (a) exit `2`; (b) exit `1` with the result document. | **(a) exit `2`.** | No `--json` document on that exit, as for every file error today; the message names each refused report and why. | Exit codes are a contract (INV-04, INV-08; `BACKWARD_COMPATIBILITY.md` §2). | 2026-12-14: **as recommended**: exit `2`. |
| Q4 | **Default mode.** | (a) advisory by default, strict with `--require-provenance` (CLI) and `require-provenance: true` (Action); (b) strict by default for the CLI; (c) strict by default for the Action only. | **(a)**, revisited at 0.1. | Existing `check --report` invocations keep their exit codes; they only gain warnings (open enum). An evidence-oriented user (D34) turns strict on with one flag or input. | Default behaviour of a gate is a product decision (D29 solo builders vs D34 evidence teams). | 2026-12-14: **as recommended**: advisory by default; strict with `--require-provenance` / `require-provenance: true`; revisit at 0.1. |
| Q5 | **Advisory mode and a definite mismatch.** A manifest exists and says the report belongs to another commit or run, but strict mode is off. | (a) the report still counts, with warning `report-provenance-mismatch`; (b) its evidence is dropped, with the same warning. | **(a)**. | The 0.0.12 false green stays possible without `--require-provenance`, but it is no longer silent: one warning per report, one summary line, one Action note. (b) could flip an existing green to red without a new flag once a user adds `stamp`. | It decides whether a warning-only default may still confirm execution. | 2026-12-14: **as recommended**: the report is counted, with warning `report-provenance-mismatch`. |
| Q6 | **Expected run identity.** Where does `check` learn which CI run it is in? | (a) from `GITHUB_RUN_ID` / `GITHUB_RUN_ATTEMPT` when `GITHUB_ACTIONS=true`, overridable with `--run-id <id>` (and `--run-attempt <n>`); (b) only from `--run-id`, never from the environment. | **(a)**. | Zero configuration on GitHub; other CI systems pass `--run-id "$CI_PIPELINE_ID"` (or similar) to both `stamp` and `check`. The CLI reads three named variables and nothing else from the environment; none is a credential. | It makes the CLI's result depend on its environment, which it does not today. | 2026-12-14: **as recommended**: `GITHUB_RUN_ID` / `GITHUB_RUN_ATTEMPT` when `GITHUB_ACTIONS=true`, overridable with `--run-id` / `--run-attempt`. |
| Q7 | **Re-runs.** GitHub's *Re-run failed jobs* re-runs only failed jobs; a test job that passed in attempt 1 can feed an invariantly job in attempt 2. | (a) same run id, manifest attempt ≤ current attempt; (b) same run id and same attempt. | **(a)**. | (b) turns every partial re-run red until all jobs re-run. The commit check still applies, and a re-run has the same commit. | It decides how strict "the same CI run" is. | 2026-12-14: **as recommended**: same run id, manifest attempt ≤ current attempt. **Confirmed 2026-12-14** on real re-runs: (1) *Re-run all jobs* on this repository's `main`, run 49351153548: attempt 2 keeps the run id; `stamp` wrote attempt 2 and `check --require-provenance` passed. (2) Cross-job case in a private pilot repository: reports stamped in attempt 1 by the test job, only the checking job re-run as attempt 2; result `Provenance: required; 2 of 2 reports match … attempt 2`, 54 of 54 linked rules executed. |
| Q8 | **Timestamp heuristic.** Should `check --report` warn when a report's own start time is earlier than the HEAD commit's committer time? | (a) yes, advisory warning `report-older-than-commit`, tolerance 0; (b) yes, with a tolerance (for example 5 minutes); (c) no heuristic. | **(a)**. | Catches the common stale-file case with no setup (measured: 3 of 4 cross-commit cases). Also warns, wrongly, when tests ran before a docs-only commit (measured: case 8); it is a warning only. | It adds a warning that can be wrong to every `--report` run, and makes `check --report` read `.git`. | 2026-12-14: **(a), with one change**: `report-older-than-commit` is given only when a CI run identity is known (`GITHUB_ACTIONS=true` or `--run-id`). In a local run without a run identity it is not given, because "run tests, then commit" is the normal local order and would warn every time. `stamp`'s own stale-file guard stays as specified. |
| Q9 | **`--json` shape** (Ask First, INV-04 / INV-08 contract). | (a) as in *`--json`*: `reports[].provenance` and a top-level `provenance` object, present only with `--report`; (b) different names. | **(a)**. | Additive, `schemaVersion` stays `1`; documents without `--report` stay byte-identical. | New fields become §3 surfaces that are hard to rename. | 2026-12-14: **as recommended**. |
| Q10 | **Uncommitted local changes.** Locally, a report can be produced from a work tree that differs from HEAD. | (a) not detected; documented limit (provenance binds to HEAD, not to the work tree); (b) read the git index to detect a dirty tree. | **(a)**. | Locally, strict mode can accept a report of an edited, uncommitted tree as belonging to HEAD. In CI the work tree is the checkout. (b) needs an index reader in `git.ts` (new parsing code in a contract path). | Scope; it widens what `git.ts` reads. | 2026-12-14: **as recommended**: not detected; documented limit. |

## 📝 TLDR

`check --report` (0.0.8+) combines evidence across every report it is given: a test counts as executed when **any** report shows it passed or failed (spec of 2026-12-12, *Scope*; amendment A1). Nothing in a vitest JSON or JUnit XML report says which commit or which CI run produced it. So a report from an earlier run, passed next to the current one, turns a correct *not executed* into *executed*: exit `0`, no warning (reproduced below on 0.0.12, in a scratch project and on this repository). Today the only mitigation is a sentence in the docs (A3).

This spec proposes **report provenance**: a small manifest written next to each report by the test step (`invariantly stamp`), recording the report's SHA-256, the commit (read from `.git`) and the CI run. `check --report` compares it with the commit it is checking and the run it is in. By default a mismatch, or (in a CI run) a report older than the HEAD commit, is a **warning** and the exit code is unchanged; with `--require-provenance` (Action input `require-provenance: true`) any report that does not belong to this commit and this run is refused with exit `2`, and execution is not confirmed. Provenance is a consistency check against mistakes, **not** tamper-proofing.

## 📝 Problem Statement

- **Evidence is a union, and reports carry no identity.** `check` attributes report entries to scanned tests and lets an executed entry in any report win (`check.ts`; spec of 2026-12-12, *Scope*, A1). `report.ts` reads only `testResults[].name`, `assertionResults[]` and JUnit `testcase`/`testsuite` structure; nothing it reads, and nothing the formats contain, names a commit or a run.
- **Reproduced on 0.0.12, minimal project** (scratch directory outside the repository; CLI built from this tree at `c175348`, `node packages/cli/dist/index.js --version` → `0.0.12`; vitest 5.1.2, Node 22.23.5). Commit A: one rule `INV-01`, one test `it("[INV-01] pays a refund at most once", …)`; `vitest run --reporter=json --outputFile=$R/run-A.json`. Commit B: the same test becomes `it.skipIf(!process.env.REFUND_DB)(…)`, a runtime skip the static scan cannot see; `vitest run --reporter=json --outputFile=$R/run-B.json`. Then, at commit B:

  ```text
  $ invariantly check --report run-B.json
  ✖ invariants.yaml: 1 problem(s) (1 test file(s))
  ✖ INV-01: linked but not executed: test/refund.test.ts::[INV-01] pays a refund at most once (skipped in reports)
  Executed: 0 of 1 linked rules; 1 not executed; 0 not covered by a report (1 reports, 2 entries, 2 matched)
  exit 1

  $ invariantly check --report run-B.json --report run-A.json
  ✔ invariants.yaml: 1 rule(s), each with an active test (1 test file(s))
  Executed: 1 of 1 linked rules; 0 not executed; 0 not covered by a report (2 reports, 4 entries, 4 matched)
  exit 0

  $ invariantly check --report run-B.json --report run-A.json --json   # selected fields
  {"ok":true,"notExecuted":[],"ruleFacts":[{"id":"INV-01","path":"/rules/0","linked":true,"executed":"yes"}],
   "links":[{"test":"[INV-01] pays a refund at most once","execution":"passed"}],"warnings":[]}
  ```

  The order of the flags does not matter (`--report run-A.json --report run-B.json`: exit `0`). The stale report alone (`--report run-A.json` at commit B) also gives exit `0`.
- **Reproduced on this repository** (*Measured*, cases 1–3): with the only `[INV-01]` test made a runtime skip, `check --report B.json` exits `1` (26 of 27 rules executed), and `check --report B.json --report A.json`, A being the report of the previous commit, exits `0` (27 of 27, 2,284 entries, no warning).
- **How a stale report reaches `check`, in practice** (mistakes, not attacks): a fixed report path in a persistent workspace (self-hosted runner, a developer's machine) where the test step crashed before writing; a report restored from a cache or downloaded from another run's artifacts; a report committed to the repository once and never removed; a CI step that passes "all `*.json` under `reports/`" to the Action.
- **Why it matters now (D34).** D34 adds a second target group: teams that must show evidence for a release, starting with dual-use software suppliers. For them a green `check --report` will be read as "each rule's test ran on this release's commit". A false *executed* is worse than no report: it is evidence that is wrong. A false *not executed* (a missing shard) is loud and safe by comparison. Provenance removes the silent direction.
- **Evidence limits:** two reproductions built for this spec, no user report of the mistake in the wild, no interview with anyone who reviews release evidence (D34 records that as unproven).

## 📝 Proposed Solution

### Where provenance can come from (Q1)

What the formats really contain, checked on real output:

| Source | Contains | Commit? | Run? | Time? |
|---|---|---|---|---|
| vitest 5.1.2 JSON (`--reporter=json`) | top level: `numTotal…` counters, `snapshot`, `startTime` (epoch ms), `success`, `testResults[]`; per file: `startTime`, `endTime`, `status`, `message`, `name`; per assertion: `ancestorTitles`, `fullName`, `status`, `title`, `duration`, `failureMessages`, `meta`, `tags`, `benchmarks` | no | no | yes: `startTime`, UTC epoch ms |
| vitest 5.1.2 JUnit (`--reporter=junit`) | `<testsuites name tests failures errors time>`; per `<testsuite>`: `name`, `timestamp="2026-12-14T14:08:06.026Z"`, `hostname`, counters | no | no | yes: per suite, ISO 8601 with `Z` |
| pytest 9.2.0 JUnit (committed fixtures `packages/cli/test/fixtures/reports/pytest/*.xml`) | `<testsuite name="pytest" errors failures skipped tests time timestamp="2026-12-12T20:19:38.225003+01:00" hostname>` | no | no | yes: one suite, ISO 8601 with local offset |
| Other JUnit writers | `timestamp` is optional in the de-facto schema; Ant-style writers omit the offset | no | no | sometimes, sometimes without a time zone |

Options compared:

- **(b) Report timestamps.** Free, no setup. A report whose start time is earlier than the HEAD commit's committer time cannot have been produced from that commit in CI (the checkout comes first). It cannot see a report produced **after** the commit from **another** commit (a concurrent run, a later run on `main` downloaded into a branch's job: measured case 6), a re-used report from an earlier run of the same commit, or a timestamp without a time zone; and it wrongly flags a report produced before a commit that changed nothing under test (measured case 8). Good as an advisory hint; not evidence.
- **(c) CI environment variables** (`GITHUB_SHA`, `GITHUB_RUN_ID`, `GITHUB_RUN_ATTEMPT`). They tell `check` which commit and run **it** is in, never which ones produced a report. They are the *expected* side of a comparison and need a claim side. `GITHUB_SHA` on `pull_request` is the merge commit, which is also what `actions/checkout` checks out by default; reading HEAD from `.git` gives the same commit in that setup and the right one when a workflow checks out another ref, so `check` uses HEAD and does not need `GITHUB_SHA`.
- **(d) `--commit` / `--run-id` options.** Same role as (c), for CI systems other than GitHub and for tests: the expected side. Useful, not sufficient.
- **(e) Identity embedded in the report.** pytest can add `<properties>` through `record_testsuite_property` (test code) and rename the suite with `-o junit_suite_name=…`; vitest's JUnit reporter has a `suiteName` option; vitest JSON has no free field. Three mechanisms, one per format, none for vitest JSON, and each puts invariantly's identity into the user's test configuration. Rejected.
- **(a) A manifest written by the test step.** A small JSON file next to each report, written right after the tests by `invariantly stamp` (Q2), recording the report's SHA-256 and size, the HEAD commit, the CI run, and the report's own start time. The hash binds the claim to exactly these bytes; the commit and run come from the job that ran the tests. Works for every report format, needs no change to the test runner, and is the only option that can answer "this report belongs to this commit **and** this CI run".

**Recommendation (Q1):** (a) as the evidence; (b) as an advisory warning that needs no setup; (c)/(d) as the expected side. Reasons: only (a) covers the run half of the goal and the cross-commit case (b) misses; (b) catches the most common stale-file case for users who never adopt `stamp`; (c)/(d) are needed anyway to know what to compare against.

### The manifest

`stamp` writes `<report path>.provenance.json` (a *sidecar*) for each report named on its command line. Format, version 1 (documented in `docs/commands.md`; it is a CLI file, not part of the registry format):

```json
{
  "invariantlyProvenance": 1,
  "commit": "9dbfde515a2aac7d847e3f5c2dc79f6ecd992976",
  "run": { "provider": "github", "id": "102", "attempt": "1" },
  "report": { "sha256": "145f1083…", "bytes": 422838, "startTime": "2026-12-14T14:11:09.614Z" },
  "stampedAt": "2026-12-14T14:12:01.000Z",
  "tool": "@invariantly/cli@0.1.0"
}
```

- `run` is `null` outside CI (no `GITHUB_ACTIONS=true` and no `--run-id`). `provider` is `github` for the environment variables and `cli` for `--run-id`.
- `startTime` is the report's own start time (vitest JSON `startTime`; the earliest JUnit `testsuite` `timestamp` that has a time zone), or `null`.
- Nothing else is recorded: no host name (JUnit writes one; the manifest does not copy it), no user name, no environment dump, no credential (`AGENTS.md`, *Never*).
- Unknown keys are ignored when reading; an unknown `invariantlyProvenance` version is a mismatch with the reason `unsupported manifest version`.

**`invariantly stamp <report>… [--run-id <id>] [--run-attempt <n>]`** (name: Q2):

- Reads each named report with the same limits as `check --report` (`readReport` rules: regular file, 64 MiB, UTF-8, format by content; a malformed report is exit `2`), hashes the bytes it read, reads HEAD from the `.git` of the current directory with `git.ts` (no `git` process, as `check --base` already does), and the run from Q6.
- **Guard against stamping a stale file:** when the report has a start time and it is earlier than the HEAD commit's committer time, `stamp` refuses it (exit `2`, `report started <t> before HEAD was committed <c>`). This catches the "test step crashed, old file left in place" case on a persistent workspace (measured case 4). A report without a start time is stamped with `startTime: null`.
- Writes each sidecar through a temporary file in the same directory and `rename` (as `apply` does), overwriting an older sidecar. Writes nothing else. Runs no test, starts no process, opens no network connection, reads no credential, makes no AI call (so it may run in CI: R03, D13).
- Exit `0` when every report was stamped; `2` for any usage or file error (nothing is written for any report when one fails).

### What `check --report` checks

**Expected identity**, computed once: `commit` = HEAD of the repository containing the registry, read from `.git` with `git.ts` (not found or unborn: `null`); `run` = Q6 (`GITHUB_RUN_ID` / `GITHUB_RUN_ATTEMPT` when `GITHUB_ACTIONS=true`, else `--run-id` / `--run-attempt`, else `null`).

**Per report**, after it is read (the sidecar path is derived from the path given on the command line, never from report content; the sidecar is read with the same untrusted-file rules and a 64 KiB limit):

| `provenance.status` | When | Advisory (default) | Strict (`--require-provenance`) |
|---|---|---|---|
| `match` | sidecar present; `sha256` equals the bytes read; `commit` equals the expected commit; when a run is expected, `run.id` equals it and `run.attempt` ≤ the expected attempt (Q7) | counted | counted |
| `mismatch` | sidecar present, any of the above fails (`reasons[]`: `hash`, `commit`, `run`, `attempt`, `unsupported manifest version`, `malformed manifest`) | counted, warning `report-provenance-mismatch` (Q5) | **refused** |
| `missing` | no sidecar | counted; no warning (only the summary line), so existing `--report` users are not flooded | **refused** |
| `unchecked` | no expected commit (no `.git`, unborn HEAD) | counted, warning `report-provenance-unchecked` | **refused** (exit `2`: provenance cannot be established) |

**Timestamp heuristic** (Q8, answered 2026-12-14 as (a) with one change), independent of the sidecar and only when an expected commit **and an expected run** exist (`GITHUB_ACTIONS=true`, or `--run-id`): a report whose start time is earlier than the HEAD committer time gives warning `report-older-than-commit` (both times in the message). Without a run identity (a local run) the heuristic is not evaluated: locally, "run tests, then commit" is the normal order, so a report older than HEAD is expected and the warning would fire on almost every run. It never refuses a report, also in strict mode (where the manifest already decides). `stamp`'s own stale-file guard (*The manifest*) is unchanged and applies locally too.

Without a run expected (a local run), `run` is not compared: provenance binds to the commit only (*Local run*).

### Sets of reports (stale, mixed, empty, partial)

- **Stale set** (every report from another commit or run): advisory: every report counted, one `report-provenance-mismatch` warning each (and, in a CI run, `report-older-than-commit` where the report predates HEAD), exit as today (the false green stays possible, now visible). Strict: exit `2`, the message lists every refused report and its reasons (every problem in one run, as INV-01 asks of validation).
- **Mixed set** (some current, some stale): advisory: as above, a warning per stale report. Strict: exit `2`. Strict mode never drops the stale reports and computes facts from the rest: a partial result would look like a verdict on the code when it is a verdict on the pipeline.
- **Empty set:** `--require-provenance` without any `--report` is a usage error (exit `2`), like `--report-root` without `--report`. A report with **zero entries** (`report-empty`) still needs provenance in strict mode: an empty report from another run is as wrong as a full one.
- **Partial set** (a shard or a job's report not passed): provenance cannot detect a missing report; it proves only that each given report is current. That case stays as in 0.0.12: the missing tests are *absent* and their rules fail (exit `1`), a loud false red, not a silent false green. A sidecar that is present for some reports and missing for others is the *mixed* case: strict refuses the reports without one.

### Exit codes (Q3, Q4)

- Without `--require-provenance`: exit codes unchanged in every case. Only warnings and one summary line are added, and only with `--report`.
- With `--require-provenance`: any report whose status is not `match` → exit `2`, no `--json` document (as for every file error today), stderr names each refused report: `run-A.json: provenance mismatch: commit c175348 ≠ HEAD 9dbfde5; run 101 ≠ 102`.
- **Why `2`, not `1`.** Exit `1` means "the registry or its tests fail a promise" (INV-04, INV-08): a CI user who sees it looks for a missing or skipped test. A stale report says nothing about the code; it is an input that cannot be used, exactly like a malformed report or a report that maps nothing (Q13 of the `--report` spec, exit `2`). Using `1` would also reuse an exit code for a new condition, which `BACKWARD_COMPATIBILITY.md` §2 lists as breaking, while exit `2` for a new file error under a new flag is the reading already accepted for Q13. Cost: exit `2` prints no `--json` document, so the Action shows the CLI's message in its *could not run* section rather than a rendered *Execution* section. That is acceptable: the fix is in the pipeline, and the message says which report and why.
- **Why advisory by default (Q4).** Strict by default would turn every existing `check --report` invocation without `stamp` into exit `2` (§2: breaking) and would demand a new CI step from solo builders (D29) who mostly run `check --report` locally. D34's evidence users need strictness and get it with one flag or input; the Action's evidence example sets it. Revisit for 0.1.

### `--json` (Q9; Ask First: INV-04 / INV-08 contract)

`schemaVersion` stays `1`. Every field below is present **only** with `--report`; without it the document is byte-identical to 0.0.12's.

- Top level `provenance`: `{ "required": boolean, "commit": string | null, "run": { "provider": "github" | "cli", "id": string, "attempt": string } | null }`: the expected identity.
- Each `reports[]` entry gains `provenance`: `{ "status": "match" | "mismatch" | "missing" | "unchecked", "commit": string | null, "run": object | null, "reasons": string[], "startTime": string | null, "olderThanCommit": boolean | null }`. `olderThanCommit` is `null` when the heuristic is not evaluated: no start time, no expected commit, or no run identity (Q8). `status` and `reasons` are open enums. `commit` and `run` are copied from the sidecar (absent sidecar: `null`).
- `warnings[].code` gains `report-provenance-mismatch`, `report-provenance-unchecked`, `report-older-than-commit` (open enum, compatible under §3).
- Strict refusal: exit `2`, no document.
- The Action's `invalidExecution` validates the new fields only when they are present, so an older Action keeps rendering a newer CLI's document (unknown fields are already ignored).

### Human output

- One warning line per `report-provenance-mismatch` / `report-older-than-commit` / `report-provenance-unchecked`: `⚠ run-A.json: report from another commit (c175348, HEAD is 9dbfde5); its evidence still counts (use --require-provenance to refuse it)`.
- The summary gains one line after the *Executed* line: `Provenance: 1 of 2 reports match this commit and run; 1 mismatch` or `Provenance: not checked for 2 reports (no manifest; see invariantly stamp)` or, in strict mode, `Provenance: required; 2 of 2 reports match`.

### Local run without CI (Q6, Q10)

- No `GITHUB_ACTIONS=true`, no `--run-id`: the expected run is `null` and only the commit is compared. `stamp` locally writes `run: null`.
- Advisory default: a report without a sidecar counts as in 0.0.12, with no warning. The timestamp heuristic is **not** evaluated without a run identity (Q8 answer): "run tests, then commit" is the normal local order, so a report written before the last commit gets no `report-older-than-commit` warning. A sidecar still decides: a stamped report from another commit gets `report-provenance-mismatch`.
- `stamp` keeps its stale-file guard locally: a report whose start time is earlier than HEAD's commit time is refused (exit `2`). So for strict mode locally the order is "commit, then run tests, then stamp"; a report produced before the last commit must be produced again. That is the intended cost of binding a report to a commit.
- Strict locally (`--require-provenance`): every report needs a sidecar whose commit is HEAD. The usual local flow is `vitest run --reporter=json --outputFile=r.json && invariantly stamp r.json && invariantly check --report r.json --require-provenance`.
- **Limit (Q10):** uncommitted edits are invisible: a report produced from an edited work tree is stamped and accepted as HEAD's. Not a problem in CI (the work tree is the checkout); documented for local use.
- Outside a git repository: no expected commit: status `unchecked` (warning; strict: exit `2`). *Amended 2026-12-14, phase 2 implementation (PR #143):* `unchecked` applies to a report with a usable sidecar; a report without a sidecar is `missing` (no per-report warning) also outside a repository, and a sidecar whose hash or run differs is `mismatch` even without an expected commit. Strict mode refuses all three alike.

### GitHub Action

- **New input `require-provenance`** (`"true"` / `"false"`, default `"false"`), passed only through `env:` (`INV_REQUIRE_PROVENANCE: ${{ inputs.require-provenance }}`), never interpolated into a script (INV-10). `run.mjs` adds `--require-provenance` when the value is `true`; any other value except `false` and empty is a diagnostic (exit `2`). Requires `reports`.
- **What the Action passes automatically:** nothing new on the command line for the run identity. `run.mjs` already starts the CLI with `childEnv(env)`, which keeps `GITHUB_ACTIONS`, `GITHUB_RUN_ID` and `GITHUB_RUN_ATTEMPT` (none matches the credential filter), so the CLI reads them under Q6. The commit is read from the checkout's `.git` (the Action already needs `actions/checkout`; `fetch-depth` does not matter for HEAD). If Q6 is answered (b), `run.mjs` passes `--run-id "$GITHUB_RUN_ID" --run-attempt "$GITHUB_RUN_ATTEMPT"` from its own environment instead.
- **The Action does not stamp.** Stamping belongs to the job that ran the tests, right after them, in the same job, before the reports are uploaded as artifacts (the sidecars travel with them). `docs/github-action.md` shows: `- run: npx --yes @invariantly/cli@<version> stamp "$RUNNER_TEMP/vitest.json"` with `if: ${{ !cancelled() }}`. D34 step (3) (an Action that does not download from npm) will change how that line obtains the CLI; this spec does not depend on it.
- **Summary:** the *Execution* section gains the provenance line and, per report, `match` / `mismatch (reasons)` / `no manifest`. A strict refusal appears in *could not run* with the CLI's message.

### Threat model: consistency, not tamper-proofing

Provenance catches **mistakes**: a wrong path, a cache, an old artifact, a crashed test step, a report from another commit or run. It does **not** prove that a report is genuine. Reports and their sidecars are plain files written by the user's own CI; anyone (or any agent) who can write a report can write a matching sidecar, or edit the report's `startTime` and run `stamp` on it. Measured case 7 shows exactly that: an old report with its `startTime` rewritten passes `stamp`, the heuristic and strict mode, and 0.0.12 confirms every rule from it. The manifest is not signed; a signature would need a key, and invariantly never asks for, reads or stores credentials (`SECURITY.md`; R02). Documentation and CLI output must not call provenance "verified", "attested" or "tamper-proof". Stronger guarantees (CI-native artifact attestations, signing by the CI platform) are out of scope and would be a separate decision; the evidence export of D34 step (4) must state the same limit. As in the 2026-12-12 spec (*Risks*), weak or edited tests stay the job of R09 (verify).

## 📝 Delta

### Capability: check-runner-report

#### ADDED Requirement: Report provenance (advisory)

With `--report`, `check` reads, for each report, the sidecar `<path>.provenance.json` when it exists, compares it with the HEAD commit and the expected run, and reports the result per report; without `--require-provenance` the result never changes the exit code.

##### Scenario: Stale report next to the current one (the 0.0.12 reproduction)
- **WHEN** the reports are `run-B.json` (stamped at HEAD in this run) and `run-A.json` (stamped at the previous commit)
- **AND** `check` runs in a CI run (`GITHUB_ACTIONS=true` or `--run-id`)
- **THEN** both count, `run-A.json` gets `report-provenance-mismatch` (`commit`, `run`) and `report-older-than-commit`, the summary says `1 of 2 reports match`, and the exit code is as in 0.0.12.

##### Scenario: Local run, report written before the last commit
- **WHEN** no `GITHUB_ACTIONS=true` and no `--run-id`, and the only report has no sidecar and started before the HEAD commit
- **THEN** it counts, no `report-older-than-commit` warning is given, its `olderThanCommit` is `null`, and the exit code is as in 0.0.12 (Q8).

##### Scenario: Older report in a CI run
- **WHEN** `GITHUB_ACTIONS=true` and a report without a sidecar started before the HEAD commit
- **THEN** it counts with warning `report-older-than-commit`; strict mode refuses it as `missing`.

##### Scenario: No manifest
- **WHEN** a report has no sidecar
- **THEN** its status is `missing`, it counts, and no per-report warning is printed; the summary says provenance was not checked for it.

#### ADDED Requirement: Required provenance

With `--require-provenance`, `check` refuses with exit `2` every report whose provenance status is not `match`, names each with its reasons in one run, and prints no `--json` document.

##### Scenario: Mixed set
- **WHEN** `--require-provenance` and one of two reports belongs to another commit
- **THEN** exit `2`, the message names that report and `commit <x> ≠ HEAD <y>`; no rule is reported as executed.

##### Scenario: Re-run of failed jobs
- **WHEN** the manifest says run `102`, attempt `1`, and `check` runs in run `102`, attempt `2`, at the same commit
- **THEN** the report matches (Q7).

##### Scenario: Flag without reports
- **WHEN** `--require-provenance` without `--report`
- **THEN** exit `2` (usage error).

#### ADDED Requirement: Stamping a report

`invariantly stamp <report>…` writes one sidecar per report, binding its SHA-256 to HEAD and the run, refuses a report whose own start time is earlier than the HEAD commit time, and writes nothing else.

##### Scenario: Stale file left on a persistent workspace
- **WHEN** the report at the stamped path was written before HEAD was committed
- **THEN** exit `2` and no sidecar is written.

#### MODIFIED Requirement: Exit codes of `check`

Exit `2` also covers, with `--require-provenance`, a report whose provenance is missing, does not match, or cannot be checked.

## 📝 Architecture

```mermaid
flowchart LR
  T[test step] --> R[report file]
  T --> S[invariantly stamp<br/>new: stamp.ts]
  R --> S
  G[.git HEAD<br/>git.ts, read-only] --> S
  S --> P[report.provenance.json]
  R --> C[check --report<br/>report.ts + check.ts]
  P --> C
  G --> C
  E[GITHUB_RUN_ID / ATTEMPT<br/>or --run-id] --> S
  E --> C
  C --> O[index.ts output<br/>+ provenance fields]
  O --> A[action/run.mjs<br/>+ require-provenance]
```

Takeaway: the claim (sidecar) is written by the job that ran the tests; the expected identity is computed by the job that checks; both read HEAD the same way, through `git.ts`, without running `git`.

- **New module `packages/cli/src/stamp.ts`** (manifest writing) and a pure `provenance.ts` or a section of `report.ts` (manifest parsing and comparison). `stamp.ts` joins `contract_paths` (it writes files).
- **`report.ts`:** return the SHA-256 of the bytes read and the report's start time with the entries (it already holds the bytes; hashing 423 KB costs 0.13 ms, *Measured*).
- **`git.ts`:** `parseCommit` already reads the committer time (`git.ts`, used by `mergeBase`); `readCommit` drops it today. Expose it. `check --report` opens `.git` for the first time without `--base`: INV-23's boundary test gains `.git/HEAD`, the refs and the HEAD commit object as allowed reads.
- **`check.ts` / `index.ts`:** flags `--require-provenance`, `--run-id`, `--run-attempt`; the comparison; warnings; summary line; `--json` fields; exit `2`.
- **Contract paths the implementation touches** (not this PR): `packages/cli/src/report.ts`, `check.ts`, `git.ts`, new `stamp.ts`, `invariants.yaml`, `action.yml`, `action/run.mjs`. Also changed, not contract paths: `index.ts`, `docs/commands.md`, `docs/github-action.md`, `SECURITY.md` (threat model paragraph), `BACKWARD_COMPATIBILITY.md` §2–§4, `.github/workflows/ci.yml`. **Not touched:** `schema/**`, the registry format, `validate.ts`, `base.ts`, agent commands.

## 📝 Edge Cases & Failure Scenarios

- **Pull request merge commit:** test job and check job of one run check out the same merge commit (`GITHUB_SHA` is fixed per run), so the commits match. A workflow that checks out the PR head in one job and the merge commit in another gets a `commit` mismatch: correct, the reports belong to different trees.
- **Matrix jobs** (Node 22 and 24, as in this repository's CI): each job stamps its own report; the run id is the same, so both match. Passing both is fine.
- **Report regenerated after stamping:** `hash` mismatch.
- **Report copied or renamed:** the sidecar must be copied with it (`a.json` → `a.json.provenance.json`); `check` looks only next to the path it was given. Artifact upload of the directory keeps both.
- **Same path given twice:** read once (as today), provenance checked once.
- **Path spelled differently through a symlink:** sidecar looked up next to each spelling; both must exist (strings, not `realpath`, as today).
- **JUnit with several suites and timestamps:** the earliest suite timestamp with a time zone is the start time; a suite without a time zone makes the start time `null` (heuristic silent).
- **Clock skew:** the heuristic compares the runner's clock (report) with the committer's clock (commit). On GitHub the merge commit is created before the run starts; locally both use one clock. Not measured in CI (*Measured*, not covered). Advisory only.
- **Shallow clone:** HEAD and its commit object are always present after `actions/checkout`; `fetch-depth` does not matter.
- **`.git` is a file (worktree, submodule):** `git.ts` already follows `gitdir:`; unsupported repository formats (reftable, SHA-256) give `unchecked` with the `git.ts` reason, not exit `2`, unless strict.
- **Detached HEAD:** normal in CI; HEAD resolves to a commit.

## 📝 Risks & Impact Review

- **False sense of evidence (the main risk, D34).** Users may read *provenance match* as proof. Mitigation: *Threat model* section copied into `SECURITY.md` and `docs/commands.md`; output wording says "matches this commit and run", never "verified".
- **Advisory default keeps the 0.0.12 false green possible** (Q4, Q5): now with a warning. A user who ignores warnings is no worse off than today.
- **New CI step friction:** `stamp` must run in the test job. Without it, strict mode refuses every report. The Action summary and the exit-`2` message say what to add.
- **False warnings from the heuristic** (Q8): measured case 8. Wording says "older than the HEAD commit", not "stale". The owner's Q8 answer removes the most frequent source, local "run tests, then commit", by evaluating the heuristic only when a CI run identity is known.
- **Environment dependence** (Q6): the same command gives a different result inside and outside GitHub Actions. Mitigation: the expected identity is printed in the summary and in `--json` `provenance`.
- **New writing command:** `stamp` writes next to files the user names. Mitigation: only the sidecar path, temp file + `rename`, refuses non-regular report files, new rule INV-28.

## 📝 Decisions in play

- **Relies on:** D34 (second target group; provenance is planned step (1)), D27 (linked ≠ verified: provenance adds trust in *executed*, not *verified*), D29 (solo builders: advisory default, one flag), R03 and D13 (no AI in CI: `stamp` and `check` call none), R02 / INV-11 spirit (no credentials: no signing), amendment A3 of the `--report` spec (documentation-only mitigation, which this spec turns into a check).
- **Proposes to supersede:** nothing in the brief. A3 stays as documentation and gains a pointer to `stamp`.

## 📝 Backward compatibility

- **`check` without `--report`:** unchanged (INV-23).
- **`check --report` without the new flags:** same exit codes; new warning codes (open enum, §3), one new summary line (§7), new `--json` fields only with `--report` (§3, additive).
- **New flags `--require-provenance`, `--run-id`, `--run-attempt` and command `stamp`:** compatible under §4. An older CLI given them exits `2` (unknown option / command), which is loud.
- **Exit `2` for a refused report:** reachable only with the new flag (Q3).
- **Action:** new optional input; an older pinned Action given `require-provenance` warns about an unexpected input and ignores it (GitHub behaviour), so provenance is silently not required; `docs/github-action.md` states the minimum version, and the summary's provenance line shows whether it was required.
- **Registry format:** unchanged.

## 📝 Proposed rules (Ask First; maintainer approval needed in the implementation PRs; re-check the next unused id before committing)

- **INV-08, re-worded** (exact text to be proposed in phase 3): the exit-`2` clause gains "and, with `--require-provenance`, a report whose provenance manifest is missing, does not match the checked commit and run, or cannot be checked".
- **INV-23, re-worded:** "… opens no path named inside a report; besides the named reports it opens only the sidecar `<report>.provenance.json` next to each named path and, with `--report`, the repository's `.git` to read HEAD …".
- **INV-28, new** (next unused id at the time of writing; INV-27 is the highest): "`invariantly stamp` writes only `<report>.provenance.json` next to each named report, through a temporary file and `rename`, records only the report's hash, size and start time, the HEAD commit and the CI run, refuses a report that started before the HEAD commit, and starts no process, opens no network connection and reads no credential."
- **INV-10, re-worded:** the input list gains `require-provenance`, still only through `env:`.

## 📝 Non-goals

- Signing, attestation, or any cryptographic proof of origin (*Threat model*).
- Detecting a missing shard or job report (stays a loud false red).
- Detecting uncommitted local edits (Q10).
- Reading CI provider APIs to confirm a run (no network, INV-06).
- Embedding identity into reports or shipping a vitest reporter or pytest plugin.
- The per-release evidence export (D34 step (4)); it will consume the provenance fields defined here.

## 📋 Measured: the proposal run by hand on this repository

Date 2026-12-14. Throwaway script `provenance.mjs` (about 70 lines) in a scratch directory **outside** the repository, never committed; it implements the manifest rule of this spec (stamp with the stale-file guard; check with hash, commit, run id, attempt ≤) and the timestamp heuristic (tolerance 0). It uses `git rev-parse` and `git cat-file` for HEAD and the committer time; the implementation would use `git.ts`. Repository: a `git clone --no-hardlinks` of this worktree at `c175348` (0.0.12) into the scratch directory `$T/clone`; CLI 0.0.12 built from this tree; vitest 5.1.2; Node 22.23.5; Linux arm64.

**Setup**

```bash
# A = c175348 (0.0.12), committed 2026-12-14T09:59:16Z
pnpm install --frozen-lockfile
pnpm --filter @invariantly/cli test --reporter=dot --reporter=json --outputFile.json="$T/m/A.json"
#   27 files, 1,115 tests passed, 48 s; A.json 422,949 bytes, startTime 2026-12-14T14:10:10.522Z
# B = probe commit 9dbfde5: the only [INV-01] test becomes it.skipIf(!process.env.INV_PROBE)(…), committed 14:11:05Z
pnpm --filter @invariantly/cli test --reporter=dot --reporter=json --outputFile.json="$T/m/B.json"
#   1,114 passed, 1 skipped; B.json 422,838 bytes, startTime 14:11:09.614Z
# C = probe commit 728e5ec: one line appended to docs/status.md, no test change, committed 14:12:06Z
node provenance.mjs stamp . "$T/m/A.json" 101 1   # at A, as CI run 101
node provenance.mjs stamp . "$T/m/B.json" 102 1   # at B, as CI run 102
```

**The 0.0.12 problem on this repository** (real CLI, at B):

```text
$ invariantly check --report B.json
✖ invariants.yaml: 1 problem(s) (28 test file(s))
✖ INV-01: linked but not executed: packages/cli/test/validate.test.ts::validate > [INV-01] rejects duplicate ids and names both places (skipped in reports)
Executed: 26 of 27 linked rules; 1 not executed; 0 not covered by a report (1 reports, 1,142 entries, 1,141 matched)
exit 1
$ invariantly check --report B.json --report A.json
✔ invariants.yaml: 27 rule(s), each with an active test (28 test file(s))
Executed: 27 of 27 linked rules; 0 not executed; 0 not covered by a report (2 reports, 2,284 entries, 2,282 matched)
exit 0
$ invariantly check --report A.json
Executed: 27 of 27 linked rules; 0 not executed; 0 not covered by a report (1 reports, 1,142 entries, 1,141 matched)
exit 0
```

(Each run also prints one `report-entries-unmatched` warning for an entry of `doctor.test.ts`; unrelated to this spec.)

**What the proposed rule decides** (`node provenance.mjs check . <run> <attempt> <reports…>`):

| # | At | Expected run | Reports | Should be | Heuristic (advisory) | Manifest | Strict result | 0.0.12 |
|---|---|---|---|---|---|---|---|---|
| 1 | B | 102/1 | B | accept | B fresh (+5 s) | match | pass | exit 1 (correct) |
| 2 | B | 102/1 | B + A | refuse A | A older by 54 s → warn | A mismatch (commit, run) | **exit 2**, 1 of 2 refused | **exit 0, no warning** |
| 3 | B | 102/1 | A | refuse A | A older by 54 s → warn | A mismatch (commit, run) | **exit 2** | **exit 0** |
| 4 | B | 102/1 | copy of A, stamped at B | refuse | — | `stamp` refused: started 14:10:10Z before HEAD committed 14:11:05Z; without a sidecar: `missing` | **exit 2** | exit 0 |
| 5 | B | 103/1 | B (artifact of run 102) | refuse | fresh → silent | mismatch (run) | **exit 2** | exit 1 |
| 6 | A | 105/1 | A + B (B newer, other commit) | refuse both | both fresh (+15,055 s, +15,114 s) → **silent** | A mismatch (run), B mismatch (commit, run) | **exit 2**, 2 of 2 refused | — |
| 7 | B | 102/1 | B + A with `startTime` rewritten, then stamped at B | refuse (tamper) | fresh → silent | **match** | **pass** | exit 0 |
| 8 | C | 104/1 | B (tests unchanged since) | accept by content, refuse by rule | older by 56 s → warn | mismatch (commit, run) | exit 2 | exit 1 |
| 9 | B | 102/2 | B (re-run of the check job) | accept | fresh | match (attempt 1 ≤ 2) | pass | exit 1 |
| 10 | B | none (local) | B | accept | not evaluated (no run identity, Q8 answer; measured: fresh, so no warning either way) | match (commit only) | pass | exit 1 |

**Result, in numbers:**

- Cross-commit stale reports (cases 2, 3, 4, 6): manifest rule **4 of 4** refused; timestamp heuristic **3 of 4** warned (it misses case 6, a report newer than the commit from another commit); 0.0.12 **0 of 4** noticed anything, and in cases 2 and 3 confirmed `INV-01` as executed.
- Same-commit report from another run (case 5): manifest refuses; heuristic cannot see it.
- Correct reports (cases 1, 9, 10): **3 of 3** accepted by both; **0** false refusals.
- False warnings: the heuristic warned once on a report whose tests had not changed (case 8, docs-only commit); the manifest rule refuses it by design (a report belongs to one commit; CI re-runs tests per commit anyway).
- **Effect of the owner's Q8 answer** (heuristic only with a CI run identity): every case in the table except 10 was measured with an expected run (101–105), so cases 1–9 decide exactly as recorded, and the numbers above stand. Case 10, the only local case, is unaffected in outcome: its report was fresh, so it gave no warning before and gives none now; only its heuristic cell changes from *fresh* to *not evaluated*. **No measured case changes its result.** Not measured: the case the answer is aimed at, a local report written before a later commit (it would have warned under the original (a) and is now silent).
- Tamper (case 7): **not caught** by either, as the threat model says.
- Cost: SHA-256 of a 422,838-byte report 0.13 ms (mean of 100); the whole throwaway check, including two `git` processes, 2.3–3.7 ms per invocation; sidecar 332 bytes.

**Not covered by this measurement:** a real GitHub Actions run (no CI clock skew, no merge commit, no artifact transfer, no *Re-run failed jobs* behaviour observed: Q7's reading of GitHub's re-run behaviour is from its documented semantics, to be confirmed in phase 4 on this repository's CI); pytest (not installed on the measuring machine; JUnit timestamps were read from the committed pytest 9.2.0 fixtures); jest JSON (`startTime` assumed, not checked); any repository other than this one and the scratch project.

## 📋 Phasing

Each phase is one PR. All four touch contract paths and are **`contract-change`** PRs that a maintainer approves. Q1–Q10 were answered on 2026-12-14 (D35), so phase 1 may start; each phase still needs a maintainer's approval as a `contract-change` PR.

- **Phase 1, manifest and `stamp`** — **Status: implemented** (PR #142, released in 0.0.13) (`contract-change`: new `stamp.ts` in `contract_paths`, `git.ts` exposes committer time, `report.ts` returns hash and start time): `invariantly stamp`, the manifest format in `docs/commands.md`, INV-28. No change to `check`.
- **Phase 2, advisory provenance in `check --report`** — **Status: implemented** (PR #143, released in 0.0.13) (`contract-change`: `check.ts`, `report.ts`): sidecar reading, expected identity (Q6), statuses, timestamp heuristic (Q8), warnings, summary line, `--json` fields (Q9), INV-23 re-worded. Exit codes unchanged.
- **Phase 3, `--require-provenance`** — **Status: implemented** (PR #145, released in 0.0.13) (`contract-change`: `check.ts`; `index.ts` flags): strict mode, exit `2` (Q3), INV-08 re-worded. May be merged into phase 2 if the maintainer prefers one PR.
- **Phase 4, Action and dogfooding** — **Status: implemented** (PR #146, released in 0.0.13; Q7 confirmed 2026-12-14) (`contract-change`: `action.yml`, `action/run.mjs`): `require-provenance` input, summary, INV-10 re-worded; `.github/workflows/ci.yml` runs `stamp` after the test step and the Action with `require-provenance: true`; confirm Q7's re-run behaviour on a real re-run; `docs/github-action.md` example with the stamp step.

## 📋 Implementation Plan

### Phase 1: manifest and `stamp`

1. Characterize: golden outputs of every existing command stay byte-identical (`--help` excepted).
2. `git.ts`: return committer time from `readCommit`; tests on the existing git fixtures.
3. `stamp.ts`: read via `readReport`, hash, HEAD, run (Q6), stale-file guard, temp + `rename`. `[INV-28]` tests: writes only the sidecar (fs trace), refuses a FIFO and an oversized report, refuses a report older than HEAD, `run: null` outside CI, no network module loaded, no child process.
4. `index.ts`: command, flags, `--help`; `docs/commands.md`; INV-28 in `invariants.yaml` (maintainer approves).

### Phase 2: advisory provenance

1. Characterize `check --report` without sidecars: same exit codes as 0.0.12 on every report fixture.
2. Fixture: the measurement's scenario as a synthetic project with recorded vitest JSON and JUnit reports at two commits (a small git fixture), plus pytest JUnit from the existing fixtures.
3. Comparison, statuses, heuristic, warnings, summary, `--json`. `[INV-23]` boundary test with the new allowed reads. `[INV-08]` tests: every case of the *Measured* table in advisory mode keeps 0.0.12's exit code and adds the expected warnings.

### Phase 3: strict mode

1. `--require-provenance`, `--run-id`, `--run-attempt`; usage errors. `[INV-08]` CLI tests against `dist/`: the *Measured* table's strict column, exit `2` with every refused report named, no document.

### Phase 4: Action and dogfooding

1. Input, env, `run.mjs`, summary. `[INV-10]` tests: input only via `env:`, invalid value diagnostic, summary lines.
2. `ci.yml`: `stamp` after the test step (`if: ${{ !cancelled() }}`), `pnpm run check --report … --require-provenance`, Action with `require-provenance: true`. Node 22 and 24, no AI.
3. Record one real re-run of failed jobs on this repository and confirm or correct Q7. *Done 2026-12-14:* Q7 confirmed (see the Q7 row): *Re-run all jobs* on `main`, run 49351153548, attempt 2 kept the run id and `check --require-provenance` passed; the cross-job case (test job's reports stamped in attempt 1, only the checking job re-run as attempt 2) was confirmed in a private pilot repository: 2 of 2 reports matched, 54 of 54 linked rules executed.
