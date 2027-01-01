# Migration plan · D49

[Issue map](2027-01-01-d49-issue-map.md) · [Product Brief](product-brief.md)

## Target and constraints

A reviewer can trace an approved promise to a source, required checks, actual outcomes, revision and any missing evidence. CI can reject an unsupported claim without running application code inside Invariantly. Adding a framework that already exports sufficient evidence requires no new parser or service.

```mermaid
flowchart TD
  A[Specification, ADR, README or code] --> B[Optional AI draft]
  B --> C[Human contract review]
  C --> D[Versioned registry]
  E[Existing isolated CI test job] --> F[Native report and run metadata]
  F --> G[Read-only evidence check]
  D --> G
  H[Separate planted-violation run] --> I[Probe record]
  I --> J[Detection evidence only]
  D --> K[Contract diff against trusted base]
  G --> L[Per-promise outcome and gaps]
  J --> L
  K --> M[PR review]
  L --> M
  E --> M
```

The project's test job, the evidence check and contract review have distinct responsibilities. A failed test job still blocks merge. Keep ordinary reports and planted reports separate. Do not infer genuine provenance from a sidecar alone.

## Proposed evidence rules

| Observation | Result for the affected promise | Required response |
|---|---|---|
| All required checks have unique, current passing evidence | PASS for checked cases | Show cases, scope and limitations |
| A required assertion fails | FAIL | Show failure and counterexample. Do not let another pass hide it |
| Test skipped, absent, ambiguous, excluded or missing a required shard | UNKNOWN | Identify missing case or job. Do not infer success |
| Setup error, interrupted run, unresolved retry conflict | UNKNOWN unless a required failure is established | Preserve attempts and block a green claim |
| Wrong revision, attempt, scope, report digest or planted report | Reject as ordinary evidence | Explain the mismatch. Never substitute a previous report |
| A named probe detects its intended failure | Separate detection result | Retain rule, expected failure and dependency fingerprints. Do not override ordinary results |

Report all gaps even if another check fails. For the proposed strict path, a required UNKNOWN prevents success. Keep current CLI exit codes and JSON output unchanged during comparison. The new result vocabulary is a design proposal. It does not redefine legacy `check`.

## Ordered work and exit criteria

### M0 · Record the decision — planning complete

The owner selected native evidence. D49 supersedes D47. Preserve D42 and D48. Keep the scanner available for compatibility. Mark old parser cases as comparison inputs in planning only. Do not schedule implementation work. Track planning updates separately from implementation.

### Acceptance probes for [D42](product-brief.md#definition-of-success)

| Stage | D42 step | User problem | Acceptance probe |
|---|---|---|---|
| M1 | -6 | The owner cannot tell what a promise covers. | For each promise, have the owner state the consequence of a breach and classify allowed, forbidden and borderline examples. |
| M2 | -5 | A stale Vitest result can hide a missing check. | Start with a valid report. Change the commit, package, job or attempt one at a time. Reject each mismatch. |
| M3 | -5 | A pytest result can be credited to the wrong case. | Run two cases with the same name in different modules. Omit one result. Require UNKNOWN for the missing case. |
| M4 | -4, -3 | A weakened test can retain an earlier confirmation. | Confirm a clean pass and the expected assertion failure on a planted violation. Remove the assertion. Require fresh confirmation. |
| M5 | -2 | A reviewer cannot explain a changed verdict. | Ask an external reviewer to distinguish a fault, a missing report, a weakened test, a safe refactor and an intentional rule change. |
| M6 | -1 | An external developer may still depend on the scanner or the author. | Before retirement, observe an external developer use the native path unaided in a normal PR. |

Record step 0 separately. It requires a real regression of a previously approved promise caught before merge by an unaided external developer through Invariantly while existing CI was green. Keep the reproduction and evidence of the merged fix. Internal comparisons and planted violations cannot satisfy step 0.

### M1 · Establish the contract and baseline — next

- Product owner and maintainer review the [39 approved rules](https://github.com/invariantly-dev/invariantly/blob/7f4d009/invariants.yaml). The registry has no explicit tests lists. Capture marker links, including inherited suite markers. Use existing CI artifacts when available. Record missing artifacts as gaps.
- For each rule record source, current statement, expected test identities, required cases, allowed alternatives, job, scope and reviewer. Flag missing sources and rules with only example coverage. Do not derive the expected set only from the report being evaluated.
- Specify identity using runner, project, relative module, suite, case and parameter identity when available. Compare names exactly. Never match by approximate title. Decide how to treat retries, matrix jobs and intentional exclusions.
- Identify compatibility obligations for INV-05 through INV-08, INV-28/29 and INV-34 through INV-39. In particular a run report may omit an unknown marker in an excluded file. Preserve the legacy diagnostic until its replacement or explicit contract revision.
- **Exit** — 39 distinct reviewed rows, no silent exclusions, written failure matrix and named required jobs. Resolve blocking questions before implementation. This inventory is not yet a PASS.

### M2 · Compare Vitest evidence on Invariantly — after M1

- Reuse the [CI report and stamp](https://github.com/invariantly-dev/invariantly/blob/7f4d009/.github/workflows/ci.yml), report reader and current provenance checks. Separate evidence evaluation from source discovery. Read the registry and artifacts only. Do not activate a new required check.
- Compare legacy and native results per rule on the same revision. Include all seven scanner cases in the [issue map](2027-01-01-d49-issue-map.md). Inspect duplicate titles, parameterized tests, inherited markers, skips, setup errors, missing shards, changed statements and stale reports.
- A native result may correctly disagree with the legacy path. Use the actual runner and reviewed expectation as the reference. Require an explanation and a disposition for every difference.
- **Exit** — account for 39/39 rules, zero unexplained differences, zero false passes in the agreed challenge cases, no source scanner fallback. An UNKNOWN counts as accounted for only if documented. It blocks cutover for a required rule.

### M3 · Verify portability with pytest — after M2

- Select an existing Python project with approved promises. Run pytest in its own job in a later authorized pilot. Start with JUnit XML. Compare class, module and parameter identities against actual collection. Verify deselection, skips, xfail, setup failures and duplicate names.
- A pytest marker may be absent from JUnit XML. Prefer an explicit reviewed registry link. If required information is still lost, specify a minimal native reporter that exports collected IDs and outcomes. Do not parse Python or reimplement pytest configuration.
- **Exit** — the same evaluator works on Vitest and pytest artifacts. Demonstrate a passing case, a true failure and insufficient evidence in each. Record the supported report variants and the exact boundary of unsupported inputs.

### M4 · Prove sensitivity and protect the contract — after M2, before cutover

- Use the existing probe mechanism. Establish a clean passing baseline. Plant a named violation only in a separate disposable worktree under D48. Compare the intended failure with the actual failure. Verify that a setup crash alone cannot confirm detection.
- Demonstrate a missing assertion, an altered requirement, a deleted test and a missing report job. Distinguish broken product behavior from insufficient evidence. Preserve prior checks on registry changes, stable IDs and contract paths.
- Keep generated tests optional. Under R06/R09, require detection evidence before calling a generated test verified. Keep AI outside the CI verdict. No automatic application repair.
- **Exit** — each challenge has an independently reviewed outcome. No planted report can pass as ordinary execution. Resolve the symlink safety boundary in #239 before relying on affected worktrees.

### M5 · Controlled adoption — after M2, M3 and M4

- Run both paths on the same artifacts. Keep the legacy checks and native test jobs required. Record discrepancies, user effort, runtime, false passes and missing evidence separately. Include an external user for the D42 evaluation.
- Prepare the compatibility matrix for CLI flags, exit codes, JSON, registry v0, Action inputs, report scope, link behavior and probe history. Update schema and format documentation together if needed. Require human contract review, release notes and a migration guide before changing defaults.
- **Exit** — no unresolved required coverage gaps, no unexplained loss of diagnostics, and reviewed rollback instructions. Record D42 separately as achieved or pending. A pilot cannot establish product success by itself.

### M6 · Retire the scanner by explicit decision only

Remove active reliance on the scanner only after M5 and owner approval. Retain the last compatible release and original evidence. On a false pass, unexplained coverage loss or public contract regression, stop promotion, restore the previous required checks and retain both artifact sets. A scanner rollback cannot repair missing test evidence. Keep affected changes blocked until reviewed.

## Extension policy

| Need | First choice | Add only if the need is demonstrated |
|---|---|---|
| TypeScript or JavaScript | Vitest JSON or an existing Jest report | Native reporter for missing case identity, fast-check for properties |
| Python | pytest JUnit XML | Native pytest hook for missing metadata, Hypothesis for properties |
| Dependency boundaries | Existing project lint job | Import Linter or dependency-cruiser, with rule-specific evidence |
| API or UI behavior | Existing integration reports | Schemathesis or Playwright output for specific approved promises |
| Other ecosystems | Existing CI artifact with sufficient identity and outcome | One documented evidence mapping. Reject ambiguous records |

No default tool installation, custom language grammar, parallel test runner, hosted panel or new mandatory AI dependency. A green lint job alone cannot establish a business promise. Evaluate the smallest real example before adding a new integration.
