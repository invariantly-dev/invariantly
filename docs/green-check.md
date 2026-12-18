# What a green check means

A passing `check` means every rule has an active test linked by a marker or by its `tests` list. The scan is static: it reads test files as text and does not know every test-runner setting (for example a vitest `include` that excludes a file), so run your test suite too. It also does not prove that the test would catch a violation of the rule; for that, see *Would the linked test catch a violation?* below. **A wrong link is worse than no link**: it makes a rule look guarded when it is not, so keep a link only if you agree that the test checks the promise.

## Did the linked test actually run?

(since 0.0.8) In a project with Vitest installed, write a fresh report and pass it to `check`:

```bash
npx vitest run --reporter=json --outputFile=vitest.json
npx @invariantly/cli check --report vitest.json
```

By default the GitHub Action checks links statically. Set its `reports` input to verify execution ([how](github-action.md#check-that-linked-tests-ran)). A rule fails the execution check when all its active linked tests are known to be absent or skipped. When execution cannot be determined (an unmatched or ambiguous test, a rule outside the report's scope, an empty report), `check` can still exit `0`, so read the warnings and the "could not be matched" line. A failing test still counts as executed, so keep the test runner and invariantly as two separate required checks. Pass only reports from the same commit and workflow run: evidence from several reports is combined, and an old report can hide a test that no longer runs. (since 0.0.13) [`stamp`](commands.md#stamp-a-runner-report-stamp) each report in the job that ran the tests; `check --report` then compares it with the commit and run and, for a registry below the repository's root, the directory (since 0.0.20). By default a provenance mismatch is only a warning and the report still counts; [strict mode](commands.md#require-provenance---require-provenance) (`--require-provenance`, or the Action's `require-provenance: true`) refuses it. This is a consistency check against mistakes, not a proof that a report is genuine. A linked rule that no supplied report covers is only counted unless you add [`--require-execution`](commands.md#require-execution---require-execution) (or the Action's `require-execution: true`), which makes `check` fail on it. pytest works through JUnit XML ([reference](commands.md#check-execution-from-runner-reports-check---report)).

## Would the linked test catch a violation?

(since 0.0.21) A green check, even with `--report`, `--require-execution` and `--require-provenance`, says a linked test ran; it prints the same line before and after an edit that removed the assertion that mattered. A **probe** adds one piece of evidence: you plant one named violation of a rule by hand, run your tests, take it back, and [`probe record`](commands.md#record-a-probe-probe-record) writes, per linked test, whether it detected the planted violation. When `invariants.probes.yaml` exists beside the registry, `check` then shows a [state per probe and linked test](commands.md#what-check-shows-probe-states).

What **confirmed** means: this linked test failed with that planted violation, its file and the files the probe lists in `depends` are byte for byte the files it had then (line endings aside), and (since the next release) the rule's statement and the probe's `expect` for this test are the ones it was judged against. A JUnit `<error>` alone, such as a fixture that fails on setup so the test body never ran, is not a detection unless the probe's `expect` names its message. What it does **not** mean:

- that the test is sufficient, or that the rule is protected: it says nothing about any other way to break the rule;
- that the code is correct now: the probe ran on its own commits, and `check` reads no report for the states;
- that nothing the test relies on changed: a helper, fixture, setup file, snapshot or runner configuration not listed in `depends`, the modules the test imports, mocks, dependency versions, flakiness and test order are not seen;
- that the test failed on the right assertion, unless the probe gives `expect` for it (*confirmed (failure not compared)* otherwise). The *Probes* line counts both kinds apart: `(<n> assertion compared, <m> failure not compared)`;
- that the probe still means what it meant: `touches` and the `violation` text are not kept with a confirmation, so editing them leaves it *confirmed*; record the probe again after changing them;
- that the record is genuine: it is not signed, and anyone who can commit can write one.

**needs re-confirmation** means a fingerprinted file changed since the probe was recorded, or (since the next release) what the test was judged against changed: the rule's statement, or `expect` for this test, or the entry was recorded by 0.0.21, before these criteria were kept. A test whose assertion was removed and a safe refactor look the same here: the message says only that the file changed, and that this says nothing about the product code. Run the probe again to tell them apart. **not confirmed** means the probe was never run for this test, or the test did not detect the planted violation. The states are advisory: they never change the exit code of `check`.
