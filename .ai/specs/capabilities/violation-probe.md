# Capability: violation-probe

Records, per linked test, whether it detected one named, hand-planted violation of its rule, and shows, advisory only, whether that result still applies to the test files as they are now. invariantly never applies, takes back or runs anything: the person (or their agent) plants the violation, runs the tests and stamps the reports (`stamp --probe`, in [check-runner-report.md](check-runner-report.md)). A probe shows detection of one named violation, never that a test is sufficient.

Reference: [`docs/commands.md`](../../../docs/commands.md#record-a-probe-probe-record) (*Record a probe*, *What `check` shows: probe states*); the loop by hand: [`docs/getting-started.md`](../../../docs/getting-started.md#would-a-test-catch-a-violation-probes); the Action: [`docs/github-action.md`](../../../docs/github-action.md#probe-states).

## Requirement: Recording a probe (INV-37, INV-38)
The system SHALL, for `invariantly probe record <id> --correct … --violation …`, judge each active linked test of the probe's rule from the two sets of stamped reports, write an entry `detected` or `not detected` with the fingerprint of the test file and the probe's `depends` files and the criteria of the run (owner decision D45: the SHA-256 of the rule's statement and the `expect` text for that test, or `null`), write nothing for an inconclusive test (also a test that ended with JUnit `<error>` entries only and has no `expect`), write no file but `invariants.probes.record.json` through `.invariants.probes.record.json.tmp` and `rename`, and start no process, open no network connection and make no AI call.

### Scenario: Both layers detect
- WHEN case 1 and case 2 reports are recorded for probe `INV-01-no-clamp`
- THEN two `detected` entries are written and the exit is `0`

### Scenario: One layer stops detecting
- WHEN case 3 and case 4 reports are recorded
- THEN `test/price.test.ts` gets `not detected`, `test/cart.test.ts` gets `detected`, and the exit is `1`

### Scenario: Not detected at rule level
- WHEN case 5′ (correct code with case 5's tests) and case 5 are recorded
- THEN both entries are `not detected`, the summary says *not detected by any linked test*, and the exit is `1`
- (Corrected in the phase-1b implementation PR: with case 1 as the correct run, both test files differ between the runs, so each test is *inconclusive: tests differ between the runs*, nothing is written and the exit is `2`.)

### Scenario: Violation not applied
- WHEN the two commits differ only in the linked tests, or `touches` names `src/price.ts` and it did not change
- THEN nothing is written and the exit is `2` with *violation not applied*

### Scenario: Wrong failure
- WHEN case 10 is recorded and `expect` names `expected -4 to be +0`
- THEN that test is *inconclusive: failed for another reason* and keeps its earlier entry

### Scenario: Build failure
- WHEN case 9's report is the violation report
- THEN every test is *inconclusive: not executed* and nothing is written (exit `2`)

### Scenario: Setup error is not a detection (D45)
- WHEN a pytest JUnit violation report gives the linked test only an `<error>` (setup failed) and the probe has no `expect` for it
- THEN that test is *inconclusive: it ended with an error, not a failed assertion* and no entry is written for it
- AND with an `expect` the error message contains, it is *detected*, `assertion: compared`; with one it does not contain, *failed for another reason*

### Scenario: Criteria recorded (D45)
- WHEN an entry is written
- THEN it carries `criteria` with the SHA-256 of the rule's statement and the `expect` text for that test, or `null`

### Scenario: Unstamped or unmarked report
- WHEN a violation report has no sidecar, or its manifest has no `probe`, or a correct report has one
- THEN exit `2`, nothing written

Frozen by: `packages/cli/test/probe-record.test.ts`, `packages/cli/test/probe.test.ts`, `packages/cli/test/probe-golden.test.ts`, `packages/cli/test/action-probe-replay.test.ts` (cases 1 to 12 replayed), `packages/cli/test/probe-criteria.test.ts` (D45)

Source: .ai/specs/2026-12-18-recorded-violation-probe.md (phase 1b; Amendment D45, phase 1d)

## Requirement: Probe states in check (INV-39, INV-23)
The system SHALL, when `invariants.probes.yaml` exists beside the registry, show for each probe and active linked test of its rule one of *confirmed*, *needs re-confirmation*, *not confirmed*, from the record file, the bytes of the fingerprinted files in the work tree, the rule's statement in the registry and the probe's `expect` text (D45: an entry whose criteria differ now, or that has none, needs re-confirmation), SHALL NOT change any exit code for it, and SHALL produce the output of 0.0.20 byte for byte when the probe file does not exist and no named report's manifest carries `probe`.

### Scenario: Confirmation kept
- WHEN both tests were recorded `detected` and nothing changed
- THEN `Probes: 2 of 2 linked tests confirmed …` and no probe warning

### Scenario: Test edited (cases 3 and 6)
- WHEN `test/price.test.ts` is edited after its `detected` entry, its assertion removed or safely refactored
- THEN its state is *needs re-confirmation*, the warning names the file and says it says nothing about the product code, and the exit code is unchanged

### Scenario: Listed helper edited (case 12)
- WHEN `test/helpers/assert.ts` is listed in `depends` and edited
- THEN the state is *needs re-confirmation* naming the helper

### Scenario: Criteria changed (D45)
- WHEN a test was recorded `detected`, and then `expect` for it is added, changed or removed, or the rule's statement changes under the same id
- THEN its state is *needs re-confirmation*, the warning names the rule's statement or expect, `criteriaChanged` lists it, the exit code is unchanged, and recording the probe again makes it *confirmed*

### Scenario: Not part of the criteria (D45)
- WHEN only the probe's `touches` or `violation` text changes
- THEN the state stays as it was

### Scenario: Recorded before criteria were kept (D45)
- WHEN the record was written by 0.0.21 (an entry without `criteria`)
- THEN it is read without error and the state is *needs re-confirmation* with reason `recorded before criteria were kept`

### Scenario: How strong the evidence is (D45)
- WHEN confirmed tests include some recorded with `assertion: compared` and some with `not compared`
- THEN the *Probes* line says `(<n> assertion compared, <m> failure not compared)` after the confirmed count, and `probes.summary` has `confirmedAssertionCompared` and `confirmedFailureNotCompared`

### Scenario: No probe file
- WHEN `invariants.probes.yaml` does not exist and no report given to `--report` was stamped with `--probe`
- THEN stdout, stderr, `--json` and the exit code equal 0.0.20's

### Scenario: The GitHub Action's summary (phase 2)
- WHEN the `check --json` document the Action renders has a `probes` object
- THEN the job summary and the log gain one *Probes* line (the CLI's line without the number of probes), before the contract-change line; the probe warnings are listed with the other warnings; the two confirmed counts from `probes.summary` are shown when present, and a document of 0.0.21 without them renders the line without them, with the same result (D45); unknown `state` and `reason` values render without error, at most five unknown state names listed, then `and N more`; a malformed `probes` object is one line; the job result is the CLI's exit code in every case; without `probes` the summary and the log are byte-identical to those before the line existed

Frozen by: `packages/cli/test/probe-states.test.ts`, `packages/cli/test/probe-states-golden.test.ts`, `packages/cli/test/action-probes.test.ts`, `packages/cli/test/action-probes-golden.test.ts`, `packages/cli/test/action-probe-replay.test.ts`, `packages/cli/test/probe-criteria.test.ts` (D45)

Source: .ai/specs/2026-12-18-recorded-violation-probe.md (phase 1c; the Action: phase 2; Amendment D45, phase 1d)

Released: recording and the states in `check` in 0.0.21; the Action's *Probes* line (phase 2, PR #219) and D45 (phase 1d, PR #220) in 0.0.22. Probe records written by 0.0.21 read as *needs re-confirmation* and must be recorded again with 0.0.22 or later; the Action shows the *Probes* line only when its CLI is 0.0.21 or later, and the two confirmed counts only with 0.0.22 or later. D46 (`probe record` refuses reports made under another statement of the rule; PR #222, tests in PR #223) in 0.0.23; it changes no state `check` shows.

Use: probes have now been used once, by the owner, on one private pilot repository (step 14 of the spec, 2026-12-18, CLI 0.0.23; `.ai/specs/research/2026-12-18-probe-pilot-walkthrough.md`). They are still not validated with outside users and still advisory.

## Vocabulary
The words of the spec's *Vocabulary* table are the only ones used for a probe run, an edited test and a later probe run, in the CLI, the docs and the Action; tests pin them (`NEVER` in `packages/cli/test/probe-fixture.ts`).

Known limits: a violation in code the test never reaches looks like a test that misses it (`touches` narrows it); dependencies not listed in `depends` keep a stale *confirmed*; `touches` and the `violation` text are not part of a confirmation's criteria, so editing them keeps *confirmed* (D45); a CLI of 0.0.21 ignores criteria; one probe is one violation; the record is not signed; no gate yet (a later spec).
