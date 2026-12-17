# Bind a runner report to the directory it was produced for

Extends: .ai/specs/2026-12-14-report-provenance.md
Extends: .ai/specs/2026-12-17-directory-scope.md

Step of the definition of success (D42): **-5**, "the result belongs to the right commit, package, job and attempt". This spec covers *package*. *Job* and *attempt* are recorded as a future option (Q8, Q9) and not designed here.

**Status: implemented 2026-12-17** (phase 1, CLI: PR #209; phase 2, Action: PR #PHASE2; not released yet: the first release with both is meant to be 0.0.20, and until the version bump the Action runs CLI 0.0.19, whose documents carry no directory). The Delta is archived in [capabilities/check-runner-report.md](capabilities/check-runner-report.md), and the *Stamp* item of [the `--scope` spec](2026-12-17-directory-scope.md) is annotated. *Status at design time:* design only; the owner answered Q1 to Q9 on 2026-12-17 (D43). The manifest format, `stamp.ts`, `report.ts`, `check.ts` and `action/run.mjs` are contract paths, so each implementation PR is a `contract-change` PR that the owner approves by hand. This file stays as the decision record.

## 📝 TLDR

A maintainer with one registry per package can today pass package B's test report to the check of package A and get a green result, even with `--require-provenance`, because the manifest written by `stamp` names a commit and a run but no directory. We propose that `stamp` also records the directory the tests belong to (the current directory, or `--scope <dir>`), and that `check` accepts a report only from the registry's own directory or one below it. Strict mode refuses any other report; without the flag it is a warning. For a registry at the work-tree root, `check` stays byte for byte as it is.

## 📝 Open Questions (answered 2026-12-17)

The owner accepted the recommendation for Q1 to Q7, which shape this design. For Q8 and Q9 the owner kept the recommended direction as a future option and starts no follow-up spec now. No question remains open.

| # | Question | Options | Recommendation and consequence | Owner answer |
|---|---|---|---|---|
| Q1 | What is the `stamp` option that names the directory called? | (a) `--scope <dir>`; (b) a new name such as `--dir <dir>` | **(a).** Same word, same path rules and same resolver as the other commands. One difference to accept: left out, `stamp` uses the current directory, while the agent commands use the work-tree root. (b) avoids that difference and adds a second word for the same thing. | 2026-12-17: **(a)**, as recommended. |
| Q2 | Which report directories may serve a registry? | (a) the registry's directory or any directory below it; (b) exactly the registry's directory; (c) exactly it, or below it when a relative `--report-root` names that directory | **(a).** A common layout, one root registry with tests run and stamped in `backend/`, is green on 0.0.19 (measured, case 8). (b) turns it red, and so does (c) when the report has absolute paths and needs no `--report-root`. Cost of (a): with a registry at the root *and* one in `b/`, B's report can still satisfy a rule of the root registry (case 7). | 2026-12-17: **(a)**, as recommended. |
| Q3 | What happens to one report from a run at the root that covers several packages, checked against one package's registry? | (a) refused in strict mode, like any other directory; (b) accepted when its entries name files by absolute path | **(a).** It is green on 0.0.19 (case 9), so strict users of that layout must change their workflow: run per package, or copy the report and stamp each copy with `--scope`. (b) spares them, but makes the verdict depend on the report's content and needs the mapping before the refusal. | 2026-12-17: **(a)**, as recommended. |
| Q4 | Without `--require-provenance`, does a report from another directory still count? | (a) yes, with a warning; (b) no: warning, and its entries are dropped | **(a).** Follows D35 (Q5): advisory mode never changes evidence or exit code. Cost: the default can still be a false green, now with a warning. (b) removes the false evidence, but makes one mismatch reason behave unlike the others. It is also no reliable gate: when no other report of that test family is supplied, the rule becomes *not covered* and the exit stays `0` without `--require-execution`. (b) needs a decision that amends D35. | 2026-12-17: **(a)**, as recommended. |
| Q5 | In strict mode, a manifest without a directory (0.0.13 to 0.0.19) and a registry below the root? | (a) refused; (b) accepted with a warning | **(a).** An unknown directory is not a match. It affects only strict users with a package registry who stamp with an older CLI than they check with. (b) keeps them green and leaves the hole open for exactly the users it concerns. | 2026-12-17: **(a)**, as recommended. |
| Q6 | Does the manifest version change? | (a) stays `1`, one added key; (b) `2` | **(a).** 0.0.13 to 0.0.19 ignore the key and behave as today (case 10): no new failure, but also no protection until the checking CLI is upgraded. With (b) an older strict `check` refuses every new manifest, including those of root-registry users. | 2026-12-17: **(a)**, as recommended. |
| Q7 | May `check --json` gain `directory` fields? (Ask First) | (a) yes, only when the registry is below the root; (b) no, reasons only | **(a).** `provenance.directory` and `reports[].provenance.directory`. Conditional, so a root registry's document stays byte-identical. | 2026-12-17: **(a)**, as recommended. |
| Q8 | Attempts: an older success can satisfy a rule whose test did not run in the newer attempt. What next? | see *Neighbouring gap: attempts* | Job identity in the manifest; the newest attempt of each job counts. | 2026-12-17: **recorded as a future option**; no follow-up spec now. |
| Q9 | Missing job: a rule with several linked tests passes when one of them ran. What next? | see *Neighbouring gap: a missing job* | The same job identity, plus a list of required jobs. | 2026-12-17: **recorded as a future option**; no follow-up spec now. |

## 📝 Problem Statement

**Who:** a maintainer of a repository with several packages, each with its own `invariants.yaml`. `--scope` (0.0.19) recommends that layout.

**What goes wrong:** a copied CI step, a wrong matrix variable or a collected artifact directory hands one package's report to another package's check. When both packages have a test with the same relative path and name, the check says the rule's test ran. It did not.

**Why nothing catches it.** Report entries are matched by path relative to the registry. `assessProvenance` (`packages/cli/src/check.ts`) compares hash, commit, run and attempt. Both packages share the commit and the run. `docs/commands.md` says in one sentence that a sibling's report "can match by mistake".

### Measured on 0.0.19

Scratch repository outside this one: `a/` and `b/` each with `test_price.py` (`test_price`) and a registry whose only rule lists `test_price.py::test_price`; `va/` and `vb/` the same with `price.test.ts` and `price.test.ts::price`. Each report was produced in one package and stamped with `--run-id 123`. Every check used `--require-provenance --require-execution` unless noted.

| # | Check | Result on 0.0.19 |
|---|---|---|
| 1 | `a/` with B's pytest JUnit report | exit `0`, `Executed: 1 of 1`, `1 of 1 reports match` (**false**) |
| 2 | `va/` with VB's Vitest **JUnit** report | exit `0`, the same (**false**) |
| 3 | `va/` with VB's Vitest **JSON** report, absolute paths of the same checkout | exit `2`: no entry maps to a scanned test file |
| 4 | `va/` with a Vitest **JSON** report of VB's test run from a package-independent directory (as when a container mounts each package at one path), plus `--report-root <that directory>` | exit `0`, the same as 1 (**false**) |
| 5 | `a/` with B's report, `stamp --run-id 123-b`, `check --run-id 123-a` | exit `2`, run mismatch |
| 6 | stamping again with 0.0.19 after the key `directory` was added by hand | exit `0`; the key is gone |
| 7 | registry at the root with its own `test_price.py`, given B's report | exit `0` (**false**) |
| 8 | registry at the root, rule on `backend/test/price.test.ts`, Vitest JSON run and stamped in `backend/` | exit `0` (correct); `--require-execution` not given |
| 9 | `va/` with one Vitest JSON report of the whole repository, run and stamped at the root | exit `0` (correct), unmatched entries listed |
| 10 | case 1 with `"directory": "b"` added to the manifest by hand | exit `0`: the key is ignored |

Cases 3 and 4 matter for the acceptance probe. Vitest JSON names files by absolute path, so in one checkout it is already refused as unmapped. The false match needs a shared absolute prefix.

Case 5 is a workaround available today for CLI users: a run id that contains the package name. The Action has no run-id input, so it cannot use it.

**Evidence limits:** our own minimal examples. No user has reported this mistake.

## 📝 Proposed Solution

### `stamp` records a directory

```bash
cd packages/b && pytest --junitxml="$RUNNER_TEMP/b.xml"
npx @invariantly/cli stamp "$RUNNER_TEMP/b.xml"                      # records packages/b
npx @invariantly/cli stamp "$RUNNER_TEMP/b.xml" --scope packages/b   # the same, run from the root
```

- **Default:** the current directory. Tests normally run there, and `stamp` already takes the commit from there.
- **`--scope <dir>`:** resolved by `resolveScope` in `scope.ts`, unchanged. It is relative to the current directory or absolute, and must exist inside the same work tree. Git metadata, nested work trees and symbolic links inside the tree are refused. May be given once, and applies to every report of the invocation, so several packages need several invocations.
- **Not derived from the report's location:** reports usually live outside the work tree (`$RUNNER_TEMP`).
- **Not derived from the report's content:** a pytest report does not name its directory, and the absolute paths in Vitest JSON may be a container's.
- **`--report-root` stays separate.** It says how the runner spelled its paths; `--scope` says which directory the tests belong to. Neither implies the other.

The manifest gains one key after `run`:

```json
{
  "invariantlyProvenance": 1,
  "commit": "9dbfde515a2aac7d847e3f5c2dc79f6ecd992976",
  "run": { "provider": "github", "id": "102", "attempt": "1" },
  "directory": "packages/b",
  "report": { "sha256": "145f1083…", "bytes": 422838, "startTime": "2026-12-14T14:11:09.614Z" },
  "stampedAt": "2026-12-14T14:12:01.000Z",
  "tool": "@invariantly/cli@x.y.z"
}
```

`directory` is the path from the work-tree root with `/` separators and the names as stored on disk. The root is `"."`. It is never absolute, so it reveals no machine path.

**Output.** At the root, the success line is today's. Elsewhere it says what was recorded, because the default is implicit: `✔ b.xml.provenance.json: commit 9dbfde5, run 102 attempt 1 (github), directory packages/b`.

**No re-labelling.** The directory joins commit, run id and attempt. Stamping the same report bytes for another directory is refused with exit `2`. An existing manifest without a directory may be stamped again at the root; for any other directory it is refused, because its origin is unknown.

### `check` compares it

The expected directory is the one that contains the registry file, resolved to its real path relative to the real work-tree root. A report **belongs** when its directory is that directory or lies below it, compared by path segments after Unicode NFC normalization and case-sensitively. `packages/ab` is not below `packages/a`.

| Registry | Manifest's `directory` | Status | Advisory mode | `--require-provenance` |
|---|---|---|---|---|
| at the root | anything, also absent or unusable: **the key is not looked at** | as today | as today | as today |
| `packages/a` | `packages/a` or below it | `match`, if the rest matches | counts | accepted |
| `packages/a` | `packages/b`, `packages` or `.` | `mismatch`, reason `directory` | warning, still counts (Q4) | exit `2` |
| `packages/a` | absent (0.0.13 to 0.0.19) | `unchecked`, reason `directory-not-recorded` | warning, still counts | exit `2` (Q5) |
| `packages/a` | not a clean relative path (absolute, `..`, control characters, not a string) | `mismatch`, reason `malformed manifest` | warning, still counts | exit `2` |

Every directory of a work tree is at or below its root, so for a root registry the comparison could never fail. Not looking at the key there makes the compatibility promise true by construction instead of by careful wording.

Other mismatch reasons are still collected and named together. When one exists, the status is `mismatch` even if the directory is not recorded. If no HEAD commit can be read, today's `unchecked` text wins.

```text
✖ --require-provenance: 1 of 1 report refused; nothing was checked
b.xml: provenance mismatch: directory packages/b ≠ registry directory packages/a
```

- **Report stamped above the registry:** the line ends with `(stamp in the directory the tests belong to, or with --scope)`, since a forgotten `cd` is the likely cause.
- **Directory not recorded:** `b.xml: provenance not checked: its manifest records no directory, and the registry is in packages/a (run the tests again and stamp with @invariantly/cli x.y.z or later)`.
- **Advisory mode:** the existing warning codes `report-provenance-mismatch` and `report-provenance-unchecked`, with their existing ending.
- **Summary line for a registry below the root:** `Provenance: required; 1 of 1 reports match this commit (9dbfde5), directory (packages/a) and run (102 attempt 1)`.
- **`--json` for a registry below the root (Q7):** `provenance.directory` is the expected directory; `reports[].provenance.directory` is the recorded one or `null`. `schemaVersion` stays `1`.

### Alternatives that lost

- **Put the package into the run id** (case 5). Works today, but depends on every user inventing it and is not available in the Action.
- **Bind the report to the registry file.** One package can have reports from several subdirectories, and the test job need not know the registry.
- **Use the recorded directory to map the report's relative paths.** It would also close case 7, but it changes which tests an entry matches, also for root registries, and a runner's path base is not always its current directory. Possible later.
- **Document the risk better.** The sentence exists, and the mistake is silent.

No market comparison was made: web search was not available to this session.

## 📝 Compatibility

**A registry at the root, stamping at the root:** stdout, stderr and exit codes of `stamp` and `check` are identical to 0.0.19, with old and new manifests, in text and `--json`. `--help` gains the option. The sidecar file itself gains the line `"directory": "."`.

For a root registry, `check` is unchanged wherever the report was stamped. `stamp` changes in four cases outside the promise above, the last three of which exit `2` without any flag:

1. Run in a subdirectory, its success line names the directory.
2. Stamping the same bytes twice from two directories is refused (idempotent on 0.0.19).
3. In a subdirectory, stamping again the same bytes that 0.0.13 to 0.0.19 stamped is refused, because the old manifest names no directory.
4. A current directory that cannot be recorded (inside `.git`, or a control character in its name) is refused.

| Written by | Read by | Result |
|---|---|---|
| 0.0.13 to 0.0.19 | new `check`, root registry | as today |
| 0.0.13 to 0.0.19 | new `check`, registry below the root | warning; strict refuses (Q5) |
| new `stamp` | `check` 0.0.13 to 0.0.19 | **ignores the key**; the same result as today, so the wrong package is still accepted (case 10) |
| new `stamp`, then old `stamp` on the same bytes | new `check`, registry below the root | the old CLI drops the key (case 6): not recorded, so strict refuses |
| any CI by hand, without the key | new `check` | as a manifest of 0.0.13 to 0.0.19 |

**What breaks, on purpose:** with `--require-provenance` and a registry below the root, four setups that pass on 0.0.19 exit `2`: a report stamped in a sibling; one stamped above the registry (also when correct, case 9; also when only the `stamp` step ran at the root); one without a recorded directory; and a registry reached through a symbolic link to a place outside the work tree. The release note must say so and show the fix: stamp in the package or with `--scope`. Under `BACKWARD_COMPATIBILITY.md` §2 this is a `contract-change` with at least a patch bump while the package is 0.0.x. Without the flag, no exit code of `check` changes; those of `stamp` change only as listed above.

## 📝 GitHub Action

**No input changes.** `file` already names the registry, and with it the expected directory. One Action step per package stays the pattern. What changes is the workflow's stamp step:

```yaml
      - run: npx --yes @invariantly/cli@<version> stamp "$RUNNER_TEMP/report.xml"
        if: ${{ !cancelled() }}
        working-directory: ${{ matrix.package }}
```

The Action runs its own pinned CLI. Its version and the version in the stamp step must both be at least the release that ships this. A newer Action with an older `stamp` is refused in strict mode, which is visible. An older Action with a newer `stamp` is silent. The Action's *Provenance* line therefore names the directory when `--json` has it, which is a small change in `action/run.mjs`; without it a user cannot see whether the directory was compared. The renderer validates both new fields as a string or `null` when present, as it does the other provenance fields. Refusals and reasons already render, since statuses and reasons are open sets.

## 📝 Delta

### Capability: check-runner-report

#### ADDED Requirement: A report belongs to a directory
The system SHALL, for a registry below the work-tree root, treat a stamped report as matching only when the directory recorded in its manifest is the registry's directory or lies below it, and SHALL NOT look at the recorded directory for a registry at the root.

##### Scenario: The package's own report
- WHEN `check a/invariants.yaml --require-provenance --require-execution` is given the report run and stamped in `a`
- THEN it exits `0` with `Executed: 1 of 1 linked rules`

##### Scenario: A sibling's report with identical test ids
- WHEN the same check is given the report run and stamped in `b`, as pytest JUnit, or as Vitest JSON with a shared `--report-root`
- THEN it exits `2`, names the report and both directories, and prints nothing on stdout

##### Scenario: Tests run below the registry
- WHEN the registry is in `a` and the report was stamped in `a/backend`
- THEN the directory matches

##### Scenario: A report of the whole repository
- WHEN the registry is in `a` and the report was stamped at the root
- THEN strict mode exits `2` and the message names `--scope`

##### Scenario: Registry at the root
- WHEN the registry is at the root and the manifest names any directory, or none
- THEN stdout, stderr and the exit code of `check` are those of 0.0.19

##### Scenario: Manifest of an older version
- WHEN the registry is in `a` and its own report has a manifest without a directory
- THEN strict mode exits `2`; without the flag there is one warning and the exit code is as on 0.0.19

#### MODIFIED Requirement: Report provenance (advisory)
The system SHALL, with `--report`, read for each report the sidecar `<path>.provenance.json` when it exists, compare it with the HEAD commit, the expected run and, for a registry below the work-tree root, the registry's directory, and report the result per report; without `--require-provenance` the result never changes the exit code. The existing scenarios stay.

##### Scenario: A sibling's report without the flag
- WHEN the registry is in `a`, the report was stamped in `b`, and `--require-provenance` is not given
- THEN it counts, gets `report-provenance-mismatch` with reason `directory`, and the exit code is as on 0.0.19

Frozen by: `packages/cli/test/check-provenance.test.ts`

#### MODIFIED Requirement: Stamping a report
The system SHALL, for `invariantly stamp <report>…`, write one sidecar per report, binding its SHA-256 to HEAD, the run and one directory of the work tree (the current directory, or the one `--scope` names), refuse a report whose own start time is earlier than the HEAD commit time, refuse to re-label the same report bytes for another commit, run, attempt or directory, or for a directory below the root when the existing manifest records none, and write nothing else. The existing scenario stays.

##### Scenario: Named directory
- WHEN `stamp b.xml --scope packages/b` runs at the root
- THEN the manifest has `"directory": "packages/b"`

##### Scenario: Unusable directory
- WHEN `--scope` is empty, repeated, missing on disk, outside the work tree, or behind a symbolic link inside it
- THEN exit `2`, and no sidecar is written for any report

Frozen by: `packages/cli/test/stamp.test.ts`

*Required provenance* keeps its wording: it refuses every status that is not `match`.

## 📝 Architecture

| File | Change |
|---|---|
| `packages/cli/src/stamp.ts` (contract path) | resolve the directory before any report is read; write the key; extend `relabelling` |
| `packages/cli/src/report.ts` (contract path) | `Manifest.directory`; `parseManifest` keeps absent, unusable and usable apart; `expectedIdentity` returns the registry's directory |
| `packages/cli/src/check.ts` (contract path) | compare in `assessProvenance`, the one place both modes use; warnings, refusals, `--json` fields |
| `packages/cli/src/index.ts` | parse `stamp --scope`; help; summary line |
| `action/run.mjs` (contract path) | the directory in the *Provenance* line |
| `packages/cli/src/scope.ts`, `git.ts`, `action.yml`, `schema/**` | none |

`parseManifest` must not reject the whole manifest for an unusable `directory`: readers promise to ignore keys they do not know, and a root registry must not notice. The value is compared as text and never opened. It is cleaned before it is printed. `check` gains `realpath` calls on the registry's directory and the work-tree root. It opens no further file (INV-23) and writes nothing (INV-05).

**Rules to propose in the implementation PR** (the owner approves the final text; take the next unused id then):

- **New, today INV-35:** "With `--require-provenance`, `invariantly check` on a registry below the work-tree root refuses with exit 2 every report whose manifest does not record the registry's directory or a directory below it; for a registry at the root the recorded directory changes nothing."
- **INV-28:** the list of what the manifest records gains the directory relative to the work-tree root.
- **INV-29:** exit `2` also for an unusable `--scope` or current directory, and for re-labelling to another directory, or to one below the root when the existing manifest records none.
- **INV-08, INV-10:** "commit and run" becomes "commit, run and, for a registry below the work-tree root, directory".

INV-34 stays as it is. It lists five commands, and its "without it … as if the flag did not exist" does not fit `stamp`, where leaving the flag out and naming the root are different things.

## 📝 Edge Cases & Failure Scenarios

- **The registry's directory is reached through a symbolic link:** its real path counts. If that lies outside the work tree, the directory cannot be established: status `unchecked` (`provenance not checked: the registry's directory is outside the work tree`), `provenance.directory` is `null`, refused in strict mode.
- **Separate checkouts, containers, Windows and Linux in one run:** the path is relative to the work-tree root with `/`, so they agree. A container that mounts only the package has no `.git`, and `stamp` already exits `2` there; stamp outside it with `--scope`.
- **Wrong directory named:** a report of B stamped with `--scope packages/a` matches A. Like the rest of provenance, this catches mistakes and proves nothing about origin.
- **`stamp` run at the root for a package's tests:** recorded as `.`, so the package's strict check refuses it and names the fix. The wrong default fails loudly.

## 📝 Risks & Impact Review

- **Remaining false match:** a registry above another one (case 7, Q2). `docs/commands.md` already advises against nested registries; it must say that provenance does not catch this.
- **Evidence is still per report, not per test.** The directory says where the tests belong, not that the named test is the right one.
- **Reversal:** removing the comparison later is compatible, since readers ignore the key. Dropping the key would make strict package checks refuse new reports.

## 📝 Neighbouring gaps (future option, not designed)

**Owner's answer, 2026-12-17.** The recorded direction for both gaps is option (d): a job identity in the manifest, the newest attempt of each job, and a list of required jobs. No follow-up spec starts now. Under D42 the next work after this fix is the manual experiment for steps -4 and -3. The owner will ask for the job-identity spec when a real user case needs it. Until then the behaviour below stays.

### Neighbouring gap: attempts

**Today.** A report of an earlier attempt of the same run and commit matches (D35, Q7), and any executed entry wins. Measured on 0.0.19: `test_price` passed in attempt 1 (`att1.xml`) and was skipped by an environment condition in attempt 2 (`att2.xml`).

| `check a/invariants.yaml … --require-provenance --require-execution --run-id 123 --run-attempt 2` | Result |
|---|---|
| `--report att2.xml` | exit `1`, `INV-01: linked but not executed` |
| `--report att1.xml --report att2.xml` | exit `0`, `Executed: 1 of 1`; the summary adds `1 from an earlier attempt` |

**Options.**

- (a) Keep it and rely on the documented advice to pass one report per job.
- (b) Accept only the current attempt. Simple, but *Re-run failed jobs* then refuses the jobs that were not run again, which D35 (Q7) decided against.
- (c) When one test appears in reports of several attempts, only the newest counts. No job identity needed. Wrong for a matrix, where attempt 2 of one job would cancel attempt 1 of another, and blind to a test that is absent from the newer report.
- (d) **Recorded direction.** Record a job identity in the manifest and let only the newest attempt of each job count. Handles all of these, and needs a manifest key and a naming rule for matrix jobs.

### Neighbouring gap: a missing job

**Today.** `--require-execution` asks for one executed test per rule. Measured on 0.0.19: a rule links `test_price.py::test_price` (pytest job) and `price.test.ts::price` (Vitest job). With only the Vitest report, `check --require-execution --require-provenance` exits `0` with `Executed: 1 of 1 linked rules` and `Execution: required; every linked rule covered by a report`. Nothing in the text output says that the pytest report is missing.

**Options.**

- (a) Keep it. `docs/commands.md` states the limit.
- (b) Keep the exit code and name the linked tests without evidence in a note.
- (c) An opt-in stricter mode: every active linked test of a rule must have run. No job identity needed. Turns a deliberate skip on one platform red.
- (d) **Recorded direction.** A list of required jobs, compared with a job identity in the manifests. Finds the missing job itself, also when none of its tests is linked.

Options (d) of both gaps need the same new key, so one spec should cover both when it is asked for. `docs/status.md` already lists both as planned.

## 📝 Decisions in play

Relies on D42 (step -5), D41 (one registry per package; `--scope` words and rules), D35 (Q3 exit `2`, Q5 advisory evidence counts, Q7 attempts), D37 (rule-level execution), D13 and R03 (no AI in CI). It supersedes none of them. The owner's answers are D43 in the product brief.

The `--scope` spec says under *Several registries and CI* that `stamp` takes "no registry argument or package binding". That is correct for 0.0.19 and stops being current when this ships; annotate it then, not now.

## 📋 Phasing

Two `contract-change` PRs, both merged before the version bump, so that the first release that compares directories also shows it in the Action.

1. **CLI:** `stamp`, `check`, rules, command docs.
2. **Action:** the *Provenance* line and the several-packages example. Tested with documents from the built CLI. Until the version bump, the Action runs the older published CLI, whose documents have no directory, and its summary stays as it is.

## 📋 Implementation Plan

### Phase 1: CLI

1. **Characterize.** On unchanged code, add golden tests of stdout, stderr and exit codes for a root registry: `stamp`, then `check` in advisory and strict mode, text and `--json`. For a report stamped in `backend/`, pin only `check`, since `stamp`'s success line changes there. Pin case 1 as today's false green.
2. **Stamp.** Add the key, the default, `--scope`, the output and the re-label rule. Test under `[INV-28]` and `[INV-29]`: root, subdirectory, named sibling, every refusal with no sidecar left, re-stamping over an old manifest. The goldens of step 1 stay green.
3. **Compare.** Read the key, compare, warn, refuse, extend `--json` and the summary. Flip the case 1 test to exit `2`.
4. **Acceptance probe as automated tests** through the built CLI, named with the new rule's id, each also without `--require-provenance`:

   | Probe | pytest JUnit | Vitest JSON |
   |---|---|---|
   | A with A's report | exit `0`, 1 of 1 | exit `0`, 1 of 1 |
   | A with B's report, identical relative ids | exit `2`, reason `directory` | exit `2`, reason `directory`, with the shared `--report-root` of case 4 |
   | root registry, stamped at the root or in `backend/` | golden of step 1 | golden of step 1 |
   | manifest without the key | root: golden; `a`: exit `2`, not recorded | the same |

   The Vitest row must fail on 0.0.19 code, so that it does not pass only because the paths are unmapped (case 3). Add prefix lookalikes (`a`, `ab`), a directory above the registry, and an unusable value with a root and a package registry.
5. **Rules and docs.** `invariants.yaml`; `docs/commands.md` (manifest table, `stamp`, provenance, *Several registries*); `docs/status.md`; `SECURITY.md`; `BACKWARD_COMPATIBILITY.md`; `--help`. Run the full validation commands and `pnpm run check`.

### Phase 2: Action

6. Characterize the *Provenance* line in `action.test.ts`, then add the directory when the document has it. Test documents with the field, without it, with `null`, and with a malformed value.
7. Update `docs/github-action.md`: the several-packages example with a stamp step, and the minimum version of both CLIs.
8. **Archive the Delta** into `.ai/specs/capabilities/check-runner-report.md` and annotate the Stamp item of the `--scope` spec.
