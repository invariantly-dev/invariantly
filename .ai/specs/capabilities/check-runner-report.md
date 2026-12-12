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
The system SHALL exit `0` only when the registry is valid, every rule has an active linked test, every marker names a rule, every registry link names exactly one test, **and, when reports are given, no linked rule is not executed**; `1` when any fails; `2` for usage or file errors, including report errors.

### Scenario: No report
- WHEN `check` runs without `--report`
- THEN stdout, stderr and the exit code are identical to the previous release on the same tree

Frozen by: `packages/cli/test/cli.test.ts` (existing `[INV-08]` cases) plus the golden-output characterization tests of phase 1, step 1.

Source: .ai/specs/2026-12-12-check-runner-report.md

## Requirement: Coverage of a rule
The system SHALL count a rule as covered when an active test is linked to it.

Frozen by: `packages/cli/test/check.test.ts` (existing `[INV-07]` cases).

Source: .ai/specs/2026-12-12-check-runner-report.md
