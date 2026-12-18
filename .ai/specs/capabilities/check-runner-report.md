# Capability: check-runner-report

CI can pass test-runner reports to check whether a linked guarding test ran.

## Requirement: Optional runner reports
The system SHALL accept `--report <path>` on `check` (repeatable), read only those files, detect vitest JSON or JUnit XML from the content, and exit `2` for a missing, unreadable, oversized, unrecognised or malformed report, and for a report that has at least one entry but none that maps to a scanned file.

### Scenario: Malformed report
- WHEN `check --report bad.xml` names a file with a `<!DOCTYPE`
- THEN `check` exits `2`, names the file, and prints no result

### Scenario: Report maps nothing
- WHEN a vitest JSON report with entries is written in a container (`/__w/repo/repo/…`) and `check --report` is run without `--report-root`
- THEN `check` exits `2`, naming the report, its number of entries and a hint to check `--report-root`

### Scenario: Empty report
- WHEN a report has zero entries
- THEN it is valid, puts nothing in scope, gives a `report-empty` warning, and does not change the exit code by itself

### Scenario: Report names a path
- WHEN a report entry names `/etc/passwd` as its file
- THEN no file outside the registry, the scanned tests, the pytest configuration and the named reports is opened, and the entry is unmatched

Source: .ai/specs/2026-12-12-check-runner-report.md

## Requirement: Executed fact per rule
The system SHALL, when given reports, report per rule whether at least one linked test was executed (passed or failed) according to a report whose scope covers the test's family, and SHALL exit `1` for a linked rule with no executed test when none of its counted tests is out of scope or unmatchable.

### Scenario: vitest include excludes the file
- WHEN a rule's only marked test is in a vitest file the runner did not collect, and a vitest JSON report is given
- THEN the rule is in `notExecuted` and `check` exits `1`

### Scenario: Only a pytest report
- WHEN a rule is linked only to vitest tests and only a pytest JUnit report is given
- THEN the rule's executed fact is `unknown` and it does not change the exit code

Source: .ai/specs/2026-12-12-check-runner-report.md

## Requirement: Exit codes of `check`
The system SHALL exit `0` only when the registry is valid, every rule has an active linked test, every marker names a rule, every registry link names exactly one test, and, when reports are given, no linked rule is not executed and, with `--require-execution`, no linked rule lacks an executed test in the supplied reports; `1` when any fails; `2` for usage or file errors, including report errors, `--require-execution` without `--report`, and, with `--require-provenance`, a report whose provenance is missing, does not match, or cannot be checked.

### Scenario: No report
- WHEN `check` runs without `--report`
- THEN stdout, stderr and the exit code are identical to the previous release on the same tree

### Scenario: Partial set, no flag
- WHEN only some families' reports are given, without `--require-execution`
- THEN the exit code is the same as in 0.0.14

Frozen by: `packages/cli/test/check-reports.test.ts` (new `[INV-08]` characterization case of phase 1, step 1: partial report set, exit `0`, with and without `--require-provenance`)

Source: .ai/specs/2026-12-12-check-runner-report.md; .ai/specs/2026-12-14-report-provenance.md; .ai/specs/2026-12-15-check-report-require-execution.md

## Requirement: Coverage of a rule
The system SHALL count a rule as covered when an active test is linked to it.

Frozen by: `packages/cli/test/check.test.ts` (existing `[INV-07]` cases).

Source: .ai/specs/2026-12-12-check-runner-report.md

## Requirement: Report provenance (advisory)
The system SHALL, with `--report`, read for each report the sidecar `<path>.provenance.json` when it exists, compare it with the HEAD commit, the expected run and, for a registry below the work-tree root, the registry's directory, and report the result per report; without `--require-provenance` the result never changes the exit code. It SHALL NOT count as evidence a report whose manifest names a probe: it gets status `planted` and a `report-planted` warning, and its failing entries give no `linked test failed in a report` warning.

### Scenario: Stale report next to the current one (the 0.0.12 reproduction)
- WHEN the reports are `run-B.json` (stamped at HEAD in this run) and `run-A.json` (stamped at the previous commit)
- AND `check` runs in a CI run (`GITHUB_ACTIONS=true` or `--run-id`)
- THEN both count, `run-A.json` gets `report-provenance-mismatch` (`commit`, `run`) and `report-older-than-commit`, the summary says `1 of 2 reports match`, and the exit code is as in 0.0.12

### Scenario: Local run, report written before the last commit
- WHEN no `GITHUB_ACTIONS=true` and no `--run-id`, and the only report has no sidecar and started before the HEAD commit
- THEN it counts, no `report-older-than-commit` warning is given, its `olderThanCommit` is `null`, and the exit code is as in 0.0.12

### Scenario: Older report in a CI run
- WHEN `GITHUB_ACTIONS=true` and a report without a sidecar started before the HEAD commit
- THEN it counts with warning `report-older-than-commit`; strict mode refuses it as `missing`

### Scenario: No manifest
- WHEN a report has no sidecar
- THEN its status is `missing`, it counts, and no per-report warning is printed; the summary says provenance was not checked for it

### Scenario: A sibling's report without the flag
- WHEN the registry is in `a`, the report was stamped in `b`, and `--require-provenance` is not given
- THEN it counts, gets `report-provenance-mismatch` with reason `directory`, and the exit code is as on 0.0.19

### Scenario: Planted report in advisory mode
- WHEN `check --report planted.json` is given case 2's report stamped with `--probe`
- THEN no linked test counts as executed from it, one `report-planted` warning is given, and the exit code is that of a check without that report

Frozen by: `packages/cli/test/check-provenance.test.ts`, `packages/cli/test/report-directory.test.ts`; planted: `packages/cli/test/planted-report.test.ts`, `packages/cli/test/planted-report-golden.test.ts`

Source: .ai/specs/2026-12-14-report-provenance.md; directory: .ai/specs/2026-12-17-report-directory-binding.md; planted: .ai/specs/2026-12-18-recorded-violation-probe.md (phase 1a)

## Requirement: A report belongs to a directory
The system SHALL, for a registry below the work-tree root, treat a stamped report as matching only when the directory recorded in its manifest is the registry's directory or lies below it, and SHALL NOT look at the recorded directory for a registry at the root.

### Scenario: The package's own report
- WHEN `check a/invariants.yaml --require-provenance --require-execution` is given the report run and stamped in `a`
- THEN it exits `0` with `Executed: 1 of 1 linked rules`

### Scenario: A sibling's report with identical test ids
- WHEN the same check is given the report run and stamped in `b`, as pytest JUnit, or as Vitest JSON with a shared `--report-root`
- THEN it exits `2`, names the report and both directories, and prints nothing on stdout

### Scenario: Tests run below the registry
- WHEN the registry is in `a` and the report was stamped in `a/backend`
- THEN the directory matches

### Scenario: A report of the whole repository
- WHEN the registry is in `a` and the report was stamped at the root
- THEN strict mode exits `2` and the message names `--scope`

### Scenario: Registry at the root
- WHEN the registry is at the root and the manifest names any directory, or none
- THEN stdout, stderr and the exit code of `check` are those of 0.0.19

### Scenario: Manifest of an older version
- WHEN the registry is in `a` and its own report has a manifest without a directory
- THEN strict mode exits `2`; without the flag there is one warning and the exit code is as on 0.0.19

### Scenario: The GitHub Action's summary
- WHEN the `check --json` document the Action renders has `provenance.directory`
- THEN the *Provenance* line of the job summary and the log names that directory, without control, bidirectional and line-separator characters, and the job result follows the CLI's exit code; without the field, or with `null`, the line is byte-identical to the line before this requirement; a value that is not a string or `null` is *unexpected CLI output* (exit `2`)

Known limit: a registry above another one. A report stamped in `b` also belongs to a registry at the root, or in any directory above `b`, so it can satisfy a rule of that registry that links a test with the same relative path and name.

Frozen by: `packages/cli/test/report-directory.test.ts`, `packages/cli/test/report-directory-golden.test.ts`, `packages/cli/test/action.test.ts` (the Action's *Provenance* line)

Source: .ai/specs/2026-12-17-report-directory-binding.md

## Requirement: Required provenance
The system SHALL, with `--require-provenance`, refuse with exit `2` every report whose provenance status is not `match`, now including `planted`, name each with its reasons in one run, and print no `--json` document.

### Scenario: Mixed set
- WHEN `--require-provenance` and one of two reports belongs to another commit
- THEN exit `2`, the message names that report and `commit <x> ≠ HEAD <y>`; no rule is reported as executed

### Scenario: Re-run of failed jobs
- WHEN the manifest says run `102`, attempt `1`, and `check` runs in run `102`, attempt `2`, at the same commit
- THEN the report matches

### Scenario: Flag without reports
- WHEN `--require-provenance` without `--report`
- THEN exit `2` (usage error)

### Scenario: Planted report
- WHEN `--require-provenance` and a report stamped with `--probe INV-01-no-clamp`
- THEN exit `2`, the message names the report and the probe (`a probe report is not evidence for this commit`)

Frozen by: `packages/cli/test/check-provenance.test.ts`; planted: `packages/cli/test/planted-report.test.ts`

Source: .ai/specs/2026-12-14-report-provenance.md; planted: .ai/specs/2026-12-18-recorded-violation-probe.md (phase 1a)

## Requirement: Stamping a report
The system SHALL, for `invariantly stamp <report>…`, write one sidecar per report, binding its SHA-256 to HEAD, the run and one directory of the work tree (the current directory, or the one `--scope` names), refuse a report whose own start time is earlier than the HEAD commit time, refuse to re-label the same report bytes for another commit, run, attempt or directory, or for a directory below the root when the existing manifest records none, and write nothing else. With `--probe <id>` it SHALL record the probe id in the manifest; the probe id joins commit, run, attempt and directory in the identity that may not be re-labelled.

### Scenario: Stale file left on a persistent workspace
- WHEN the report at the stamped path was written before HEAD was committed
- THEN exit `2` and no sidecar is written

### Scenario: Named directory
- WHEN `stamp b.xml --scope packages/b` runs at the root
- THEN the manifest has `"directory": "packages/b"`

### Scenario: Unusable directory
- WHEN `--scope` is empty, repeated, missing on disk, outside the work tree, or behind a symbolic link inside it
- THEN exit `2`, and no sidecar is written for any report

### Scenario: Probe mark
- WHEN `stamp planted.json --probe INV-01-no-clamp` runs
- THEN the manifest has `"probe": "INV-01-no-clamp"`, and stamping the same bytes again without `--probe` exits `2`

Frozen by: `packages/cli/test/stamp.test.ts`

Source: .ai/specs/2026-12-14-report-provenance.md; directory: .ai/specs/2026-12-17-report-directory-binding.md; probe: .ai/specs/2026-12-18-recorded-violation-probe.md (phase 1a)

## Requirement: Required execution
The system SHALL, with `--report` and `--require-execution`, report every rule that has an active linked test and no linked test executed (passed or failed) in the supplied reports as a not-covered problem, with its reasons (`no-report-for-family`, `unmatchable`), and exit `1`. Without the flag, such a rule does not change the exit code.

### Scenario: Only some families reported (the 0.0.14 report)
- WHEN 54 rules are linked, the supplied reports execute tests of 12 of them, the other 42 are linked only to tests of a family no supplied report covers, and `check --report … --require-execution` runs
- THEN `check` exits `1`, names each of the 42 rules with reason `no-report-for-family`, and `--json` has `ok: false` and 42 `notCovered[]` entries

### Scenario: Same set without the flag
- WHEN the same reports are passed without `--require-execution`
- THEN the exit code is `0`, the human output is identical to 0.0.14, and a `--json` document differs only by the added `notCovered` and `executionRequired: false`

### Scenario: Provenance refusal wins
- WHEN `--require-provenance` and `--require-execution` are both given and one report has no sidecar
- THEN `check` exits `2` with only the refusal message, prints no `--json` document, and judges no coverage

### Scenario: Empty report for a family
- WHEN a family's only supplied report has zero entries and `--require-execution` is given
- THEN the `report-empty` warning is given and every rule linked only to that family is not covered with reason `no-report-for-family` (exit `1`)

### Scenario: Only unmatchable links
- WHEN a rule's only active linked test has a non-literal title, a report of its family is supplied, and `--require-execution` is given
- THEN the rule is not covered with reason `unmatchable` (exit `1`)

### Scenario: Template in an unreported family
- WHEN a rule's only active linked test is a pytest `parametrize` (or vitest `.each`) test, no report of its family is supplied, and `--require-execution` is given
- THEN the rule is not covered with reason `no-report-for-family`, not `unmatchable` (exit `1`)

### Scenario: Every rule executed
- WHEN every linked rule has a test executed in a supplied report and `--require-execution` is given
- THEN `check` exits `0` and `notCovered` is empty

### Scenario: Flag without reports
- WHEN `check --require-execution` runs without `--report`
- THEN `check` exits `2` with a usage error

Source: .ai/specs/2026-12-15-check-report-require-execution.md
