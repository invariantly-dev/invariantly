# Q5 pre-release run of `check --report` (phase 1)

[DATA] 2026-12-12. The pre-release run required by Q5 of `.ai/specs/2026-12-12-check-runner-report.md` (*Pre-release run*). Numbers approved by the owner on 2026-12-12. Numbers only: the measured repository is referred to as "the first pilot repository", and this note carries no repository name, no rule texts, no test names and no file paths from it.

## Purpose
- Target: zero rules wrongly reported as *not executed*.
- Result: **target met**.

## Setup
- CLI built from `main` at `9a10676` (phase 1, PR #122, unreleased).
- The first pilot repository at the merge commit that started uploading test reports from CI.
- Reports taken from that commit's CI run on `main`:
  - pytest unit (JUnit XML)
  - vitest (JSON)
  - pytest integration (JUnit XML)
  - pytest e2e (JUnit XML)
- The run was done by hand, outside CI, on a checkout of the same commit.

## Registry
- 54 rules.
- 309 rule-to-test links (287 pytest, 22 vitest), all by marker.

## Run 1: without `--report`
- Exit 0.
- 54 rules, each with an active test.
- Output unchanged.

## Run 2: with all four reports

| Report | Entries | Matched |
|---|---|---|
| pytest unit | 3,177 | 3,177 |
| vitest | 1,176 | 885 |
| pytest integration | 601 | 601 |
| pytest e2e | 92 | 92 |
| **Total** | **5,046** | **4,755** |

- 0 ambiguous entries.
- Rules: 54 executed, 0 not executed, 0 unknown.
- Links: 309 of 309 with execution `passed`.
- Exit 0.
- One warning: `report-entries-unmatched` (291, vitest).

## Run 3: with the two unit reports only
- Rules: 54 executed, 0 not executed.
- Exit 0.
- Links: 262 `passed`, 47 `absent`.
- All 47 `absent` links are e2e tests, which that run does not execute; each of their rules has another executed test.

## The 291 unmatched vitest entries
- Checked by hand: parameterised (`.each`) tests whose titles are produced at run time.
- None is linked to a rule.
- This is the phase 4 case (Q10).

## Mapping
- The vitest report carried absolute paths of the CI runner, so `--report-root` with the runner's workspace directory was required.
- The pytest reports matched without it.
- Input for phase 3: the Action must pass or derive this root.

## Negative control
- Removed from the unit report the only linked test of one rule.
- Exit 1, with that rule in `notExecuted` (53 executed, 1 not executed).

## Limits
- One repository, one commit, one run.
- All links are marker links; no registry `tests:` links were measured.
- Every test passed, so the `failed`, `skipped` and `error` states were not exercised on real data.
- Phase 2 (deselected tests, Q4) not measured.

## Reading
Zero rules were wrongly reported as *not executed*, and the negative control turned the gate red as expected: the Q5 target for the phase 1 release is met. Phase 2's release needs its own run with the Q4 numbers.
