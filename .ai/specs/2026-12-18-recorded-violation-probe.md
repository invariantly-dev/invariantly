# A recorded violation probe: evidence that a linked test detects a breach of its rule

Extends: .ai/specs/2026-12-14-report-provenance.md
Extends: .ai/specs/2026-12-15-check-report-require-execution.md

Steps of the definition of success (D42): **-4**, "for a rule there is a positive and a negative probe: the test passes on correct code and fails on the right assertion after a deliberate violation", and **-3**, "a changed or weakened test does not silently inherit an earlier confirmation".

**Status: skeleton, design only.** Open questions Q1 to Q9 wait for the owner. No code and no rule changes in this PR.

## 📝 TLDR

A person working alone with AI agents sees "every rule has an active test that ran" and reads it as "the test would catch a breach". Today nothing records that a linked test ever caught one, and nothing shows when a later edit took that ability away. We propose a **probe**: a named, hand-applied deliberate violation of one rule. After the person runs their tests on correct code and on the violation, invariantly reads the two stamped reports and records, **per linked test**, whether it detected the violation, together with a fingerprint of the test. `check` then shows, per linked test, whether that confirmation still applies. invariantly never edits product code and never runs a test.

## 📝 Open Questions

| # | Question | Options | Recommendation |
|---|---|---|---|
| Q1 | How is a probe described? | (a) a new hand-written file `invariants.probes.yaml` beside the registry: id, rule, prose instructions, optional patch file, expected failure per linked test; (b) an optional `probes` field on a rule in `invariants.yaml` (format change); (c) one Markdown file per probe | (a) |
| Q2 | Where is the result kept? | (a) a tool-written, committed `invariants.probes.record.json` beside the registry, written by a new `invariantly probe record`; (b) a sidecar beside the report; (c) inside `invariants.yaml` | (a) |
| Q3 | What is the test fingerprint, and what invalidates it? | (a) SHA-256 of the whole test file, plus files the probe lists by hand (helpers, runner configuration); (b) the text of the test's own declaration only; (c) a static import closure | (a) |
| Q4 | How does a record tell a detection "on the right assertion" from any failure? | (a) optional `expect` text per linked test, compared with the failure message in the report; mismatch is inconclusive; without it the record says "assertion not compared"; (b) any failure counts; (c) the person confirms by hand | (a) |
| Q5 | What does `check` show per linked test? | (a) only when a probe file exists: `confirmed`, `needs re-confirmation`, `not confirmed` (reason `never probed` or `not detected by probe P`), plus one summary line and an additive `probes` field in `--json`; (b) the same but always, also without a probe file; (c) nothing in `check`, only in `probe record` | (a) |
| Q6 | Can any of it fail a job? | (a) advisory only in phase 1; phase 2 adds opt-in `check --require-confirmation` that exits `1` for a linked test of a probed rule in `needs re-confirmation` or `not confirmed`; (b) advisory forever; (c) the flag also fails on `never probed` | (a) |
| Q7 | How is a planted violation kept apart from a real regression? | (a) `stamp --probe <id>` marks the manifest; `check --report` says a marked report is planted and never counts it as evidence, and with `--require-provenance` refuses it; a fixed vocabulary keeps "planted", "detected", "test changed" apart from "failed in a report" and "regression"; (b) wording only, no manifest mark | (a) |
| Q8 | What is the smallest useful first phase? | (a) probe file + `probe record` + advisory states in `check`; (b) a documented manual protocol only, no code; (c) (a) plus the gate | (a) |
| Q9 | One spec or two? | (a) one spec, the gate as phase 2; (b) split the gate into its own spec | (a) |

## 📝 Problem Statement

**Who:** a person working alone with AI agents, who lets an agent write or edit tests and reads invariantly's green line as protection.

**What goes wrong:** `check --report … --require-execution --require-provenance` says each rule has a linked test that ran on this commit. It says nothing about whether that test would fail if the rule were broken, and it gives the same line before and after an edit that removed the assertion that mattered.

### Evidence from a pilot (2026-12-18, CLI 0.0.20)

A manual experiment on a private pilot repository: one approved rule, 11 runs, each on its own commit with a fresh stamped report — correct code and a deliberate violation, each against the full test, a weakened test, the restored test and a safely refactored test.

- The full test failed on the intended assertion in every violation run, also after restoring and after the safe refactor.
- After weakening one linked test, and then two, the violation was still caught by another linked test of the same rule in a different layer, and in one variant by the coverage gate. No undetected violation was produced at rule level.
- In all 11 runs `check --base … --report … --require-execution --require-provenance` exited `0` with the same *Executed* line. The run with a weakened test and the run with a safely refactored test were indistinguishable.

**Conclusion to design for:** evidence must be kept per linked test, not per rule. A rule can look protected while one of its layers has already lost the ability to detect the breach.

### Measured on 0.0.20 with our own minimal example

Scratch repository outside this one: one rule `INV-01` ("a discount never makes a price negative"), `src/price.ts` and `src/cart.ts`, two linked Vitest tests in two layers (`test/price.test.ts`, unit; `test/cart.test.ts`, through the cart), linked by marker. Each case is its own commit; Vitest JSON report, `stamp`, then `check --base main --report r.json --require-execution --require-provenance`. The violation removes the `Math.max(0, …)` clamp.

| # | Code | Tests | Vitest | `check` | Linked tests in the report |
|---|---|---|---|---|---|
| 1 | correct | full | exit `0` | exit `0` | both passed |
| 2 | violation | full | exit `1` | exit `0`, 2 `linked test failed in a report` warnings | both failed on their assertion (`expected -4 to be +0`, `expected -2 to be 2`) |
| 3 | correct | unit test weakened (the negative case deleted) | exit `0` | exit `0` | both passed |
| 4 | violation | unit test weakened | exit `1` | exit `0`, 1 warning | unit **passed**, cart failed |
| 5 | violation | both weakened | exit `0` | exit `0` | both **passed**: undetected at rule level |
| 6 | correct | unit test refactored safely (table of cases) | exit `0` | exit `0` | both passed |
| 7 | violation | unit test refactored safely | exit `1` | exit `0`, 2 warnings | both failed on their assertion |
| 8 | violation written into a file nothing imports | full | exit `0` | exit `0` | both passed: violation not applied |
| 9 | syntax error in `src/price.ts` | full | exit `1` | exit `1`, `linked but not executed … (absent from reports)` | no test entries; files failed with `Transform failed` |
| 10 | violation that throws instead of returning | full | exit `1` | exit `0`, 2 warnings | both failed with `Error: boom`, not the assertion |
| 11 | correct | unit test moved its assertion into `test/helpers/assert.ts` | exit `0` | exit `0` | both passed |
| 12 | violation | helper emptied, test file **unchanged** since case 11 | exit `1` | exit `0`, 1 warning | unit **passed**, cart failed |

In every case except 9 the *Executed* line was identical: `Executed: 1 of 1 linked rules; 0 not executed; 0 not covered by a report (1 reports, 4 entries, 4 matched)`, and `--base main` printed `✔ no contract change since main`, because editing a test's body is no contract-change reason.

- **Cases 1, 3, 5 and 6** print the same lines (only the commit differs). `check` cannot tell a weakened test from a safe refactor or from a fully weakened rule.
- **Case 5** is the failure step -4 must make visible: the planted violation goes through and nothing says so.
- **Cases 8 and 10** look like 1 and 2 to `check`: "not applied" and "failed for another reason" need their own outcome.
- **Case 12**: the linked test file is byte-identical while its detection is gone. A fingerprint of the test file alone does not see it (Q3).
- **Case 9** is already told apart today (exit `1`, not executed).
- A failing linked test is a warning, never an exit `1`, in `check` (the runner's own exit carries it).

**Evidence limits:** the pilot is one rule in one repository; the minimal example is ours. No external user has run a probe.

## 📝 Proposed Solution (outline, filled in after the answers)

1. The person writes a probe for a rule: what to change, where, and what each linked test should report.
2. They run the tests on correct code, commit the violation, run the tests again, and `stamp` both reports (`--probe <id>` on the second).
3. `invariantly probe record <id> --correct a.json --violation b.json` reads both stamped reports and the two commits from `.git`, and records per linked test: detected, not detected, or nothing (inconclusive), with each test's fingerprint.
4. They revert the violation. `check` compares fingerprints with the work tree and shows the state of each linked test.

Constraints that hold throughout: `check` stays read-only and offline and starts no process; `probe record` writes one file through a temporary file and `rename`, starts no process, makes no network or AI call; nothing is called verified, attested or certified; a probe shows detection of one named violation only, never that a test is sufficient.
