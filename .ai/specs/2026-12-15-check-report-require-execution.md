# `check --report --require-execution`: fail when a linked rule has no execution evidence in the supplied reports

Extends: .ai/specs/2026-12-12-check-runner-report.md
Extends: .ai/specs/2026-12-14-report-provenance.md
Extends: .ai/specs/2026-12-06-github-action-check.md

Source: `docs/status.md`, *Available since 0.0.13: report provenance → Still planned*: "Completeness of the report set". Design authority: D34, D35, D27, R03, D13 in `.ai/specs/product-brief.md`; `BACKWARD_COMPATIBILITY.md` §2–§4 and §7; `AGENTS.md`; the code of `@invariantly/cli` 0.0.14 (`check.ts` `applyRunnerEvidence`, `index.ts` `printExecutionSummary`, `action.yml`, `action/run.mjs`; INV-04, INV-08, INV-10, INV-23).

**Status: answered 2026-12-15 (D37); phase 0 and phase 1 shipped in `@invariantly/cli` 0.0.15; phase 2 (Action input) in implementation.** The spec PR changed no source file and no contract path. The implementation touches contract paths (`check.ts`, `action.yml`, `action/run.mjs`, `invariants.yaml`), adds a flag, an exit-`1` condition under that flag, `--json` fields and an Action input. Each implementation PR is therefore a `contract-change` PR that a maintainer approves, and phase 1 starts only after the owner has answered the *Open questions* (the design below follows each recommendation).

## 📝 TLDR

With `check --report`, a linked rule whose tests appear in **no supplied report** is counted as *not covered by a report*, and the exit code stays `0`. This also happens with `--require-provenance`, because provenance judges only the reports that were passed. When a CI job's report is never passed to `check` (forgotten in the workflow, an artifact that did not upload, a job that was skipped), the check stays green. Reported on 0.0.14: 12 of 54 linked rules executed, 42 not covered, exit `0`.

Proposed (future behaviour): an opt-in flag **`--require-execution`** on `check --report`, and the matching Action input **`require-execution`**. With the flag, every rule that has at least one active linked test and no executed entry in the supplied reports is a problem. `check` exits `1` and names each such rule with its reason. Without the flag, output and exit codes stay as they are today. `--json` gains additive fields only. Planned later, not part of this spec: a list of required CI jobs, a policy for several attempts of the same job, and job or suite-part identifiers in the manifest.

## 📝 Open questions (answered 2026-12-15; phase 1 may start)

The owner answered all six on 2026-12-15, each as recommended (column *Owner answer*; D37 in the product brief). The *Recommendation* and *Consequence* columns are kept as written before the answers; the design below follows them.

| # | Question | Options | Recommendation | Consequence | Why it is the owner's call | Owner answer |
|---|---|---|---|---|---|---|
| Q1 | **Flag and input name.** | (a) `--require-execution` / `require-execution`; (b) `--require-complete-reports` / `require-complete-reports`; (c) `--require-coverage` / `require-coverage`; (d) `--strict-reports`. | **(a)**. | It mirrors `--require-provenance` (each `--require-*` flag turns an advisory fact into a failure). It names what is demanded: execution evidence for every linked rule. (b) names only one cause (a missing report), but the flag also fires on unmatchable tests (Q5). (c) collides with *code coverage* and with this repository's own meaning of "covered" (a rule with an active linked test, INV-07). | A new flag is a §4 surface that is hard to rename (AGENTS.md: adding a CLI flag is Ask First). | 2026-12-15: **(a)**, as recommended. |
| Q2 | **Exit code for a rule without execution evidence under the flag.** | (a) exit `1`, with the result document; (b) exit `2`, with no document, like a `--require-provenance` refusal. | **(a) exit `1`.** | This is a verdict on named rules, computed from every supplied report with nothing dropped. It is the same kind of finding as *linked but not executed*, which already exits `1` (INV-08). `--json` keeps its document, so the Action can list every rule. Exit `2` means "an input is unusable, nothing was checked" (INV-04). It suits provenance, where a refused report would make every result meaningless, but not a per-rule gap, and it would hide the per-rule list. | Exit codes are a contract (INV-04, INV-08; `BACKWARD_COMPATIBILITY.md` §2). | 2026-12-15: **(a)**, as recommended. |
| Q3 | **Do rules with status `proposed` or `to-confirm` count?** | (a) yes, every rule regardless of `status`; (b) only `approved` rules; (c) a separate option. | **(a)**. | The same as the static check (a `proposed` rule without an active test already exits `1`) and as *not executed* (counted for every status today). Only the advisory `rules-not-approved` line looks at status. (b) would add, in a gate, a first meaning of `status` beyond that advisory line. A team that does not want a draft rule gated has the same lever as today: do not link it, or keep it out of `invariants.yaml` until it is reviewed. | It decides what a status means for a gate; `status` is part of the registry format (§1). | 2026-12-15: **(a)**, as recommended. |
| Q4 | **Should the Action turn this on together with `require-provenance: true`?** | (a) no: a separate input, default `"false"`; (b) yes: `require-provenance: true` implies it; (c) on by default whenever `reports` is set. | **(a)**. | Existing workflows with `require-provenance: true` keep their job result (`BACKWARD_COMPATIBILITY.md` §7: changing the job-result mapping is breaking). The two inputs catch different mistakes: a wrong report and a missing report. The docs' two-job example sets both, so a workflow meant to produce evidence turns both on in one place. | Default behaviour of a gate is a product decision (D29 solo builders vs D34 evidence teams, as in D35 Q4). | 2026-12-15: **(a)**, as recommended. |
| Q5 | **Do rules whose active linked tests are all *unmatchable* (non-literal title, an ambiguous entry, a template with no attributable entry) in a family that *was* reported count under the flag?** (In an unreported family the reason is always `no-report-for-family`.) | (a) yes, with their own reason `unmatchable`; (b) no: the flag judges only missing reports (`no-report-for-family`); (c) a second flag later. | **(a)**. | A green result under the flag then means "every linked rule has a test that a supplied report shows as run", with no exception the user has to remember. The cost: a repository whose rules rely only on `.each` templates or non-literal titles cannot pass until it links one literal-title test per rule. The reason says so. With (b), a rule whose only test has a non-literal title passes even when no report for it was supplied. That is the gap this flag closes. | It decides how strict the gate is for code patterns the matcher cannot attribute (the 2026-12-13 amendments). | 2026-12-15: **(a)**, as recommended. |
| Q6 | **`--json` additions** (Ask First: §3). | (a) as in *`--json`* below: `notCovered[]` and `executionRequired`, present whenever `--report` is given; (b) present only with the flag; (c) other names. | **(a)**. | Additive; `schemaVersion` stays `1`; documents without `--report` stay byte-identical. With (a), the Action and other consumers can show the per-rule reasons as notes in default mode too. | New fields become §3 surfaces that are hard to rename. | 2026-12-15: **(a)**, as recommended. |

## 📝 Problem Statement

- **What "not covered" means today.** `applyRunnerEvidence` (`check.ts`) gives each active link an execution: `passed`, `failed`, `skipped`, `absent`, `out-of-scope` or `unmatchable`. A rule is `executed: "yes"` when any link passed or failed. It is `"unknown"` when none ran and at least one link is `out-of-scope` (no supplied report has a matched entry of that test's family, JavaScript or Python) or `unmatchable`. Otherwise it is `"no"`. Only `"no"` goes to `notExecuted[]` and sets exit `1`. `"unknown"` is the summary's *not covered by a report* and never changes the exit code (capability `check-runner-report`, scenario *Only a pytest report*).
- **Within a family, a missing report is already caught. Across families, and for unmatchable tests, it is not.** Measured on 0.0.14 in a scratch project (CLI built from this tree at `13483c5`; a hand-written JUnit report and `stamp`, no CI run):

  | Setup | Result |
  |---|---|
  | `INV-01` vitest, `INV-02` and `INV-03` pytest; only the vitest report supplied | `Executed: 1 of 3 linked rules; 0 not executed; 2 not covered by a report`, **exit `0`** |
  | the same report, stamped, with `--require-provenance` | `Provenance: required; 1 of 1 reports match this commit`, the same line, **exit `0`** |
  | the same, plus an empty JUnit report (zero entries) | warning `report has no entries`, 2 not covered, **exit `0`** |
  | `INV-03` moved to a second vitest file whose report is not supplied | `✖ INV-03: linked but not executed: … (absent from reports)`, **exit `1`** |

  The last row shows that once one report of a family is matched, the whole family is in scope. A missing shard of that family then makes its tests `absent`, which already fails. The gap is (1) a whole family with no supplied or non-empty report, (2) a rule whose tests span families where only one family was reported, and (3) unmatchable tests.
- **Reported on 0.0.14** by the maintainer on a pilot repository (not named here): with only some of the run's reports supplied, `Executed: 12 of 54 linked rules; … 42 not covered by a report`, exit `0`, also with `--require-provenance`. Nothing tells the job that 42 rules had no evidence, except a number in a summary line.
- **Why provenance does not close it.** `--require-provenance` refuses a report that does not belong to this commit and run (D35). It says nothing about reports that were never passed. The docs already warn "For each family you include, pass every shard's report and every job's report". That is a sentence, not a check, as A3 was before provenance.

## 📝 Proposed Solution

### Alternatives considered

| Option | Why it lost (or why it is later) |
|---|---|
| **Opt-in `--require-execution`** (chosen) | Smallest new surface. It reuses facts `check` already computes (`ruleFacts[].executed`), leaves every existing invocation unchanged (§2, §4), and needs no configuration. |
| Make *not covered* fail by default with `--report` | Changes the result of existing invocations, including deliberate partial local runs (§2: reusing `1` for a new condition is breaking). |
| A list of required CI jobs, or `--expect-reports N` | It answers "did every job send its report?" exactly, but needs job identities that reports and manifests do not carry today, plus a configuration surface. A bare count is brittle: a shard count changes, or an empty report still counts as one. **Later step** (see *Non-goals*), best designed with job identifiers in the manifest. |
| Per-link strictness (every linked test of a rule must run) | Stricter than the rule-level fact that `check` reports today (one executed test makes the rule executed). It would turn every rule with one environment-only test red. Not asked for. |
| Strictness per family (`--require-execution=javascript`) | Lets a partial run be strict for what it covers. A partial run can already leave the flag off. **Later**, if asked for. |

### What `--require-execution` checks

With `--report` and `--require-execution`, after the static check and execution evidence are computed exactly as today, every rule with `linked: true` and `executed: "unknown"` is a **not-covered problem**. Its reasons, from its active links (a rule can have both):

| Reason | When | What the user does |
|---|---|---|
| `no-report-for-family` | at least one active linked test belongs to a family (`javascript` or `python`) of which no supplied report has a matched entry, including when that family's only report has zero entries. This holds whatever the test's own execution is: today `check.ts` marks a parameterized or ambiguous test `unmatchable` before it looks at the family's scope, so the reason is derived from the family, not from `execution` | pass that family's reports (every shard and job) |
| `unmatchable` | at least one active linked test is `unmatchable` (non-literal title, ambiguous entry, template with no attributable entry; see the 2026-12-13 amendments) **and its family is in scope** | link a test with a literal title that no template in its file can render, or rename the ambiguous tests |

`ok` becomes `false` when the not-covered list is non-empty, so `check` exits `1`.

Under the flag, every situation behaves like this:

| Situation | Today (and without the flag) | With `--require-execution` |
|---|---|---|
| Rule with no link at all, or only source-skipped tests | exit `1`: no active test (static check) | unchanged; not a not-covered problem (`linked: false`) |
| Active links, report shows all skipped | exit `1`: *not executed (skipped in reports)* | unchanged |
| Active links, family in scope, none in any report | exit `1`: *not executed (absent from reports)* | unchanged |
| Any active linked test passed or failed | executed; a failure is a `report-test-failed` warning | unchanged (failing tests are the test job's business) |
| Every active link `out-of-scope` | not covered, exit `0` | **exit `1`**, reason `no-report-for-family` |
| Mix of `absent` and `out-of-scope` | not covered (`unknown`), exit `0` | **exit `1`**, reason `no-report-for-family` |
| Only `unmatchable` links in a reported family, or `unmatchable` plus `absent` | not covered, exit `0`; `N linked tests could not be matched` | **exit `1`**, reason `unmatchable` (Q5) |
| A `.each` / `parametrize` test in a family with no supplied report | not covered, exit `0` (its execution is `unmatchable`) | **exit `1`**, reason `no-report-for-family`, not `unmatchable` |
| Family's only report has zero entries | warning `report-empty`, family not in scope, exit `0` | **exit `1`**, reason `no-report-for-family` |
| Ambiguous report entries | each ambiguous entry counts for no test (warning `report-entry-ambiguous`); a link left with no evidence is `unmatchable` | as the row above |
| Rule with status `proposed` / `to-confirm` | counted like any rule | counted like any rule (Q3) |

### Order and exit codes (Q2)

1. Usage errors: exit `2`. This includes `--require-execution` without `--report` (`--require-execution works only with --report`), the same as `--require-provenance`. Other commands reject the flag as an unknown option.
2. Report file errors (unreadable, malformed, over 64 MiB): exit `2`, as today.
3. With `--require-provenance`, any refused report: exit `2`, *nothing was checked*. **Coverage is not judged**, because the refusal comes before the registry is checked and before reports are matched, exactly as today. A run with both flags and one unstamped report prints only the refusal.
4. A nonempty report that maps to no scanned test file: exit `2`, as today (raised while reports are matched).
5. Static check and execution as today; with the flag, not-covered rules. Exit `1` when any problem exists, `0` otherwise.

`--require-execution` adds a condition to exit `1` only for invocations that pass it. Every existing invocation keeps its exit code (§2 *For the opt-in `check --report` invocation*; §4 *new flags that leave existing invocations unchanged*). It reads no new file, no environment variable and no network, so INV-23's list of what `check --report` opens is unchanged.

### Human output

With the flag and not-covered rules, stderr carries one line per rule after the *not executed* lines (the same position and format), then the summary lines in this order: `Executed: …`, `N linked tests could not be matched to a report entry` (when any), the new `Execution: …` line, then `Provenance: …`:

```text
✖ invariants.yaml: 2 problem(s) (2 test file(s))
✖ INV-02: linked but not covered by a report: no supplied report has python tests: tests/test_price.py::test_discount_limit
✖ INV-03: linked but not covered by a report: no supplied report has python tests: tests/test_price.py::test_total_non_negative
Executed: 1 of 3 linked rules; 0 not executed; 2 not covered by a report (1 reports, 1 entries, 1 matched)
Execution: required; 2 linked rules not covered by a report
Provenance: required; 1 of 1 reports match this commit (a02bac3); run not compared
```

An `unmatchable` reason reads `no report entry can be matched to its tests: test/orders.test.ts:12`. A rule with both reasons gets one line listing both, each with its tests. With the flag and nothing missing, the extra line reads `Execution: required; every linked rule covered by a report`. Without the flag, human output is byte-identical to 0.0.14. The wording is not a contract (§3).

### `--json` (Q6)

Present whenever `--report` is given (additive, `schemaVersion` stays `1`; documents without `--report` stay byte-identical):

- `notCovered[]`: `{ "id", "path", "reasons": [] }` for each rule with `linked: true` and `executed: "unknown"`, in registry order. `path` is the rule's JSON-pointer-like location, as in `notExecuted[]`. `reasons` is an open set (today `no-report-for-family`, `unmatchable`): ignore values you do not know. The tests behind each reason are already in `links[]` (`execution`).
- `executionRequired`: `true` with the flag, `false` without it. The Action uses it to detect a CLI that ignored or predates the flag, as it does with `provenance.required`.

`ok` is `false` under the flag when `notCovered[]` is non-empty. Nothing is renamed or removed.

### GitHub Action (Q4)

- New input `require-execution`: `"true"` or `"false"` (default `"false"`). It reaches the script only through `env:` as `INV_REQUIRE_EXECUTION`, like `INV_REQUIRE_PROVENANCE`. `"false"` or empty leaves it off. Any other value (`yes`, `True`, ` true`) fails the job with exit `2` before anything is installed. `"true"` without `reports` fails with exit `2` (`require-execution requires reports`).
- `run.mjs` passes `--require-execution` to the CLI. When the CLI document lacks `executionRequired: true` although the input was set, the result is *unexpected CLI output* (exit `2`), mirroring the `provenance.required` check.
- Summary: in the *Execution* section, after the *not executed* list, a *Not covered by a report* list (rule, reason, tests). It is headed as failing with the input, and as notes without it (ending `(set require-execution: true to fail on them)`). The line `Execution: required; …` follows the `Executed:` line.
- Job result: exit `1` from the CLI fails the job, as today. `require-provenance` is unchanged and independent. The two-job example in `docs/github-action.md` sets both inputs.
- Minimum-version note, as for `require-provenance`: an older Action reference warns about an unexpected input and ignores it. The summary then has no `Execution: required` line.

### Deliberately partial local runs

A developer who runs one family's tests locally runs `check --report vitest.json` without the flag and gets today's result: the not-covered rules are counted, not failed. The flag is meant for the CI job that collects every report of the run. The docs say so next to the flag.

### What a green result under the flag does and does not mean

With `--require-execution` (and `--require-provenance`), exit `0` means: every rule has an active linked test, and for every linked rule at least one of those tests appears as executed (passed or failed) in the reports that were supplied, stamped for this commit, and for this run when a run identity is known (in CI, or with `--run-id`). It does **not** mean that every test job of the run sent its report. A job whose tests are all also run elsewhere, or a shard whose rules each have another executed test, can still be missing unnoticed. Only a list of required jobs (later) can close that. It is not a proof that the reports are genuine (D35), and invariantly does not claim to meet any release-evidence or certification requirement.

## 📝 Delta

### Capability: check-runner-report

#### ADDED Requirement: Required execution
The system SHALL, with `--report` and `--require-execution`, report every rule that has an active linked test and no linked test executed (passed or failed) in the supplied reports as a not-covered problem, with its reasons (`no-report-for-family`, `unmatchable`), and exit `1`. Without the flag, such a rule does not change the exit code.

##### Scenario: Only some families reported (the 0.0.14 report)
- WHEN 54 rules are linked, the supplied reports execute tests of 12 of them, the other 42 are linked only to tests of a family no supplied report covers, and `check --report … --require-execution` runs
- THEN `check` exits `1`, names each of the 42 rules with reason `no-report-for-family`, and `--json` has `ok: false` and 42 `notCovered[]` entries

##### Scenario: Same set without the flag
- WHEN the same reports are passed without `--require-execution`
- THEN the exit code is `0`, the human output is identical to 0.0.14, and a `--json` document differs only by the added `notCovered` and `executionRequired: false`

##### Scenario: Provenance refusal wins
- WHEN `--require-provenance` and `--require-execution` are both given and one report has no sidecar
- THEN `check` exits `2` with only the refusal message, prints no `--json` document, and judges no coverage

##### Scenario: Empty report for a family
- WHEN a family's only supplied report has zero entries and `--require-execution` is given
- THEN the `report-empty` warning is given and every rule linked only to that family is not covered with reason `no-report-for-family` (exit `1`)

##### Scenario: Only unmatchable links
- WHEN a rule's only active linked test has a non-literal title, a report of its family is supplied, and `--require-execution` is given
- THEN the rule is not covered with reason `unmatchable` (exit `1`)

##### Scenario: Template in an unreported family
- WHEN a rule's only active linked test is a pytest `parametrize` (or vitest `.each`) test, no report of its family is supplied, and `--require-execution` is given
- THEN the rule is not covered with reason `no-report-for-family`, not `unmatchable` (exit `1`)

##### Scenario: Every rule executed
- WHEN every linked rule has a test executed in a supplied report and `--require-execution` is given
- THEN `check` exits `0` and `notCovered` is empty

##### Scenario: Flag without reports
- WHEN `check --require-execution` runs without `--report`
- THEN `check` exits `2` with a usage error

#### MODIFIED Requirement: Exit codes of `check`
The system SHALL exit `0` only when the registry is valid, every rule has an active linked test, every marker names a rule, every registry link names exactly one test, and, when reports are given, no linked rule is not executed and, with `--require-execution`, no linked rule lacks an executed test in the supplied reports; `1` when any fails; `2` for usage or file errors, including report errors, `--require-execution` without `--report`, and, with `--require-provenance`, a report whose provenance is missing, does not match, or cannot be checked.

##### Scenario: No report
- WHEN `check` runs without `--report`
- THEN stdout, stderr and the exit code are identical to the previous release on the same tree

##### Scenario: Partial set, no flag
- WHEN only some families' reports are given, without `--require-execution`
- THEN the exit code is the same as in 0.0.14

Frozen by: `packages/cli/test/check-reports.test.ts` (new `[INV-08]` characterization case of phase 1, step 1: partial report set, exit `0`, with and without `--require-provenance`)

### Capability: github-action-check

#### ADDED Requirement: Required execution input
The system SHALL accept the input `require-execution` (`"true"`, `"false"` or empty), pass it to the CLI only through `env:` as `--require-execution`, refuse any other value and `"true"` without `reports` with exit `2`, and fail the job when the CLI reports a not-covered rule (exit `1`).

##### Scenario: Missing pytest report in CI
- WHEN `reports` names only the vitest reports of a run whose rules are partly linked to pytest tests, and `require-execution: "true"`
- THEN the job fails and the summary lists each not-covered rule with reason and tests

##### Scenario: Input off
- WHEN the same workflow runs with `require-execution` unset
- THEN the job result is the same as today and the not-covered rules appear as notes

##### Scenario: Invalid value
- WHEN `require-execution: "yes"`
- THEN the job fails with exit `2` before anything is installed

## 📝 Architecture

- **`check.ts`** (contract path): `applyRunnerEvidence` already computes `ruleFacts` and each link's `execution`. It gains `notCovered` (rules with `linked && executed === "unknown"`). Reasons come per active link: `no-report-for-family` when the link's family is not in `evidence.families` (whatever its execution), `unmatchable` when it is `unmatchable` and its family is in scope. `CheckResult` gains `notCovered?` and `executionRequired?`. `ok` additionally requires `!(requireExecution && notCovered.length)`. The option arrives in `runnerReports` next to `provenance`. No new matching logic and no new file read.
- **`index.ts`**: parse `--require-execution` (boolean, requires `--report`), `--help`, and in `printExecutionSummary` the not-covered lines plus the `Execution:` line. The problem count in `printCheck` includes not-covered rules when required.
- **`action.yml` / `action/run.mjs`** (contract paths): input, env, validation, CLI argument, `invalidReport` check on `executionRequired`, summary section.
- **No change** to `report.ts`, `stamp.ts`, `git.ts`, the manifest format or the registry schema.

```mermaid
flowchart LR
  R[reports + sidecars] --> P{--require-provenance<br/>refused?}
  P -- yes --> E2[exit 2, nothing checked]
  P -- no --> S[static check + execution evidence<br/>existing]
  S --> F[ruleFacts.executed]
  F --> N[notCovered + reasons<br/>new]
  N --> X{--require-execution?<br/>new}
  X -- yes and non-empty --> E1[exit 1]
  X -- no --> E0[exit as today]
```

Takeaway: the new step only reads a fact `check` already computes. Provenance keeps its place before everything else, so the two flags never disagree about what was checked.

## 📝 Edge Cases & Failure Scenarios

- **Both families reported, one shard missing.** The tests of the missing shard are `absent`, so the rule is *not executed* (exit `1` today, with or without the flag), unless another of the rule's tests ran.
- **A rule linked in both families, only one reported, and one of its tests ran.** The rule is executed (`yes`); the flag says nothing. This is a rule-level check (see *What a green result … does not mean*).
- **`--report-root` misconfigured so nothing of a family matches.** A nonempty report that maps nothing is already exit `2`. A report that maps some files leaves the rest `absent` (exit `1`).
- **Two attempts' reports of the same job.** Accepted as today (D35 Q7). The flag neither helps nor hurts; the attempts policy is a later step.
- **Registry invalid.** The registry problems are reported as today; execution is not evaluated, so `notCovered` is empty.
- **Old Action with new input, or new input with an old CLI.** See *GitHub Action*: an old Action ignores the input with a warning; an old CLI rejects the unknown flag (exit `2`, *could not run*).

## 📝 Risks & Impact Review

- **Contracts touched (all additive or opt-in):** a new flag (§4), an exit-`1` condition only under that flag (§2, the opt-in `--report` precedent), `--json` fields (§3, Q6), an Action input (§7). Every existing invocation keeps its exit code and job result, and its human CLI output. `check --report --json` documents gain two additive fields (§3 compatible), and the Action summary gains notes in default mode (summary wording is compatible, §7). Rollback: remove the flag before 0.1. It is opt-in, so removing it breaks only users who adopted it, and they get exit `2` (unknown option), not a silent green.
- **False red for template-heavy repositories (Q5).** Accepted under the recommendation; the reason names the fix. Measuring how often real pilots hit it is part of phase 1's by-hand check.
- **Over-reading a green result.** The flag is rule-level, not job-level. The docs must say what it does not catch (above), and must not call the result complete evidence.
- **Product direction vs rules:** the flag serves D34 (evidence teams) without changing the D29 default. No repository rule is violated by the design. The rule amendments below need approval.

## 📝 Decisions in play

- D35 (report provenance answers): Q3 exit `2` for refusal and Q4 advisory by default are relied on; this spec keeps both and adds a separate opt-in flag. Owner: project owner.
- D34 (evidence teams, planned steps): this spec fills the *Completeness of the report set* item that `docs/status.md` lists under report provenance, in part. The evidence export (step 4) is where job identifiers belong. Owner: project owner.
- D27 (linked vs verified): unchanged. *Executed* stays distinct from *verified*.

## 📝 Rule changes (Ask First; maintainer approval needed in the implementation PRs)

- **INV-08** (statement change): add "…and, with `--require-execution`, no linked rule lacks a linked test that a supplied report shows as executed…" to the exit-`0` condition, and "`--require-execution` without `--report`" to the exit-`2` list. Guarded by new `[INV-08]` tests in `check-reports.test.ts`.
- **INV-10** (statement change): add `require-execution` to the list of inputs passed only through `env:`, and "with `require-execution: true`, a linked rule without execution evidence in the supplied reports (exit 1)" to the job-failure list. Guarded by new `[INV-10]` tests in `action.test.ts`.
- No new rule id is needed. If the maintainer prefers a separate rule, the next unused id at the time of writing is INV-33 (re-check before committing).

## 📝 Non-goals (later steps)

- **A list of required CI jobs** (or an expected report count): "every test job of the run sent its report" stays planned. It needs job identities in reports or manifests.
- **A policy for several attempts of the same job** (`docs/status.md`, still planned).
- **Job or suite-part identifiers in the provenance manifest**, planned with the per-release evidence export (D34 step 4).
- Per-link strictness, and strictness per family.
- Any change to the manifest format, `stamp`, or the default mode.

## 📋 Acceptance scenarios (from the reproduced case)

| # | Given | Command | Expected |
|---|---|---|---|
| A1 | 54 linked rules; supplied reports execute 12; the other 42 are linked only to a family no supplied report covers | `check --report …` | exit `0`; `Executed: 12 of 54 linked rules; 0 not executed; 42 not covered by a report`; human output identical to 0.0.14 |
| A2 | A1 | `check --report … --require-execution` | exit `1`; 42 lines `✖ INV-NN: linked but not covered by a report: no supplied report has … tests: …`; `Execution: required; 42 linked rules not covered by a report` |
| A3 | A1, every report stamped and matching | `… --require-provenance --require-execution --json` | exit `1`; `ok: false`; `executionRequired: true`; `notCovered` has 42 entries with `reasons: ["no-report-for-family"]`; `provenance.required: true` |
| A4 | A1, one report without a sidecar | `… --require-provenance --require-execution` | exit `2`; only the provenance refusal on stderr; nothing on stdout; no coverage judged |
| A5 | every report of the run supplied (54 of 54 executed) | `… --require-provenance --require-execution` | exit `0`; `Execution: required; every linked rule covered by a report` |
| A6 | A1, a developer's local run of one family | `check --report vitest.json` (no flag) | exit `0`, as in 0.0.14 |
| A7 | the missing family's report supplied but empty | `… --require-execution` | warning `report has no entries`; the 42 rules not covered; exit `1` |
| A8 | any | `check --require-execution` (no `--report`) | exit `2`, usage error |
| A9 | Action, `reports` set, `require-execution: "true"`, A1's reports | workflow | job fails; summary lists the 42 rules; `require-execution: "yes"` → exit `2` before install; `"true"` without `reports` → exit `2` |
| A10 | the scratch reproduction above (3 rules, only the vitest report) | `… --require-execution` | exit `1`; `INV-02` and `INV-03` named with `no-report-for-family` |

## 📋 Phasing

- **Phase 0 (docs only, independent, can merge first):** one sentence in `README.md`.
- **Phase 1:** CLI flag `--require-execution`, `--json` fields, docs. A `contract-change` PR.
- **Phase 2:** Action input `require-execution`. A `contract-change` PR. Depends on phase 1 being released in the CLI version that the Action pins.

## 📋 Implementation Plan

### Phase 0: README sentence (docs-only change)

1. In `README.md`, directly below the *Commands* table (under the `check --report results.xml --require-provenance` row, the provenance example), add one sentence: *"A passing provenance check covers only the reports you pass to `check`: a test job whose report is not passed is not noticed."* Root `README.md` only (the package copy is generated); no link needed. If one is added, it must be an absolute `https://github.com/invariantly-dev/invariantly/blob/main/…` URL. Run `pnpm test`. Labels: `documentation`, not `contract-change`. This step stays true before and after phase 1; once phase 1 ships, phase 1 step 5 may append "(use `--require-execution` to fail on linked rules without execution evidence)".

### Phase 1: `check --report --require-execution`

1. **Characterize** (commit alone): in `packages/cli/test/check-reports.test.ts`, add `[INV-08] a partial report set leaves not-covered rules at exit 0, also with --require-provenance`. Fixture: a vitest rule and two pytest rules, only a vitest report (and its sidecar), as in the scratch reproduction. Assert exit `0`, the `Executed:` line and `ruleFacts[].executed`. Green on unchanged code.
2. **Flag parsing:** `--require-execution` in `index.ts` (boolean; exit `2` without `--report`; unknown to other commands), `--help` text. Tests: `[INV-08]` usage errors.
3. **Evidence:** `notCovered` with reasons in `applyRunnerEvidence`; `executionRequired`; `ok` under the flag. Tests: `[INV-08]` for every row of *What `--require-execution` checks*: out-of-scope, mixed absent/out-of-scope, unmatchable only, empty report, ambiguous entry, proposed status, all executed. Also the provenance-refusal-first case (A4), and `--json` additions present with `--report` and absent without (byte-identical legacy document).
4. **Human output:** the not-covered lines, the problem count, the `Execution:` line. Update the step-1 test to the new scenarios (with the flag) and keep its no-flag assertions unchanged.
5. **Docs and contracts:** `docs/commands.md` (*Check execution from runner reports* and a new *Require execution* subsection with what a green result does not mean), `BACKWARD_COMPATIBILITY.md` §2 / §3 / §4, `docs/status.md` (what ships; the job list, attempts policy and job identifiers stay planned), `CHANGELOG.md`, `invariants.yaml` INV-08 statement (approved by the maintainer). Run `pnpm test`, `pnpm run validate`, `pnpm run check`.
6. **By-hand check** on this repository and, with the maintainer, on the pilot that produced the 12/54 case: record the counts (not the repository name) and how many rules hit `unmatchable` (Q5 risk) in `.ai/specs/research/`.

### Phase 2: Action input `require-execution`

1. **Characterize** (commit alone): `[INV-10]` test in `packages/cli/test/action.test.ts` pinning today's job result for a partial report set (exit `0`) and the *not covered* count in the `Executed:` line. Do not pin the rest of the summary, which gains notes in step 3.
2. `action.yml` input and `INV_REQUIRE_EXECUTION` env; `run.mjs` validation, CLI argument, `executionRequired` check in `invalidReport`. Tests: `[INV-10]` for valid, invalid and missing-reports cases and the static `env:`-only audit.
3. Summary: the *Not covered by a report* list (failing or notes), the `Execution:` line. Update the step-1 test.
4. `docs/github-action.md` (input, minimum version, the two-job example with both inputs), `BACKWARD_COMPATIBILITY.md` §7, `invariants.yaml` INV-10 statement (approved by the maintainer). Run the full validation commands.

### Archive

On the phase-2 PR: archive the Delta into `.ai/specs/capabilities/check-runner-report.md` and `.ai/specs/capabilities/github-action-check.md` (the `check-runner-report` part may land with phase 1).

## Resolved assumptions (autonomous defaults)

This spec was written unattended. Each open question above is answered, for now, with its recommendation, and the design reads coherently under those answers. The owner confirmed all six as recommended on 2026-12-15 (D37). None of them changes an existing invocation's result: all are opt-in or additive.

| # | Applied default | Why |
|---|---|---|
| Q1 | `--require-execution` / Action `require-execution` | mirrors `--require-provenance`; names the demand, not one cause; avoids "coverage" |
| Q2 | exit `1` with the result document | a per-rule verdict like *not executed*; keeps the JSON and the Action's per-rule list |
| Q3 | every status counts | the same as the static check and *not executed*; no new meaning for `status` in a gate |
| Q4 | separate Action input, default `"false"`, not implied by `require-provenance` | keeps existing job results (§7); the two inputs catch different mistakes |
| Q5 | unmatchable links in a reported family count, with reason `unmatchable` (in an unreported family the reason is `no-report-for-family`) | otherwise a green result would include rules with no evidence |
| Q6 | `notCovered[]` and `executionRequired` with every `--report` | additive; consumers can show reasons in default mode too |
