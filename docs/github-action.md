# Run it in GitHub Actions

> **Not in a release tag yet.** No `vX.Y.Z` tag of this repository contains `action.yml` yet; until the first one, reference the Action by a commit SHA on `main`. The Action runs the CLI version in its own `packages/cli/package.json` (today `@invariantly/cli@0.0.23`, which has `--base`).

This repository ships a composite GitHub Action at its root. One step after `actions/checkout` runs `invariantly check --base <the PR's base commit>` with a pinned `@invariantly/cli`:

```yaml
on: pull_request
permissions:
  contents: read
jobs:
  invariants:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: invariantly-dev/invariantly@<full commit SHA>   # vX.Y.Z — recommended: pin the SHA of a release tag
        # with:
        #   file: invariants.yaml
```

- **`fetch-depth: 0` is required.** `--base` needs the PR's base commit and the merge base in the checkout. The default shallow checkout lacks them, and the job then fails with exit `2` and a hint to set `fetch-depth: 0` on `actions/checkout`.
- **Coverage gates the job.** The job fails when `check` exits `1` (invalid registry, a rule without an active test, an unknown marker, a broken registry link; with `reports`, a linked rule not executed; with `require-execution: "true"`, a linked rule without execution evidence in the supplied reports) or `2` (usage or file error, missing history, install failure, unexpected CLI output). The job summary lists the untested rules, unknown markers, broken registry links (`link-not-found`, `link-ambiguous`) and warnings. Warnings are collapsed, except `rules-not-approved`: that count is shown as one visible line under the heading (`ℹ 12 of 40 rules are not approved yet (proposed 9, to-confirm 3)`) and in the job log. With `invariants.probes.yaml` beside the registry, one advisory *Probes* line follows ([Probe states](#probe-states)).
- **A contract change is advisory.** If the PR changes a promise, the summary shows a "Contract change (advisory — does not fail this job)" section with one line per reason. It never fails the job and the Action applies no label.
- **Versions and pinning.** Action releases are tagged `vX.Y.Z`, and tag `vX.Y.Z` runs `@invariantly/cli@X.Y.Z` (the version in that tag's `packages/cli/package.json`). The `cli-vX.Y.Z` tags mark npm publishes of the CLI and are not Action references. There is no moving major tag (such as `v0`) before 1.0. **Recommended:** pin the full commit SHA of a `vX.Y.Z` tag, with the tag in a comment, since tags can move and the job downloads `@invariantly/cli` from npm at run time (install scripts disabled).
- **Minimal trust.** The Action needs only `contents: read`. It reads no token and no secret, drops credential-looking variables (`*TOKEN*`, `*SECRET*`, `*_AUTH*`, …) from the environment it gives npm and the CLI, and makes no AI call. Because credential-like variables are removed before npm runs, authenticated or private npm mirrors are not supported. It pins `@invariantly/cli` exactly; the CLI's own dependencies resolve within their semver ranges at run time.
- **Events.** Use `pull_request`. `pull_request_target` is unsupported and exits `2`: its default checkout is the base branch, so it would check the wrong code. On `push` and `workflow_dispatch` the Action runs coverage only, and the summary says the contract change was not evaluated.
- **Inputs.** `file` (default `invariants.yaml`) is the registry path relative to the workspace. `reports` and `report-roots` (both default empty) check execution; see [Check that linked tests ran](#check-that-linked-tests-ran). `require-provenance` (default `"false"`) refuses reports that do not belong to this commit and run; see [Require report provenance](#require-report-provenance). `require-execution` (default `"false"`) fails the job for linked rules that no supplied report shows as executed; see [Require execution](#require-execution). There are no outputs.
- **Runners.** The Action is tested on ubuntu-latest only.

## Several packages

With one registry per package, run the Action once per registry, for example with a matrix. `file` is relative to the workspace:

```yaml
jobs:
  invariants:
    runs-on: ubuntu-latest
    strategy:
      fail-fast: false
      matrix:
        package: [packages/a, packages/b]
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: invariantly-dev/invariantly@<full commit SHA>
        with:
          file: ${{ matrix.package }}/invariants.yaml
```

Each run checks only the tests below its registry, so both packages may use the same ids. With `reports`, pass each package only its own reports, and set `report-roots` to the package's directory as the reports name it (for example `/__w/repo/repo/packages/a`). Keep registries in directories that do not contain each other; see [Several registries in one repository](commands.md#several-registries-in-one-repository). The Action has no `--scope` input and never runs an agent command.

### Several packages, with provenance

A test with the same relative path and name in two packages lets one package's report count for the other's check. To have the check catch that, run and stamp each package's tests in the package, so the manifest records its directory, and require provenance:

```yaml
jobs:
  invariants:
    runs-on: ubuntu-latest
    strategy:
      fail-fast: false
      matrix:
        package: [packages/a, packages/b]
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      # … set up the runtime and install dependencies …
      - run: npx vitest run --reporter=default --reporter=json --outputFile.json="$RUNNER_TEMP/report.json"
        working-directory: ${{ matrix.package }}
      - run: npx --yes @invariantly/cli@<version> stamp "$RUNNER_TEMP/report.json"   # 0.0.20 or later
        if: ${{ !cancelled() }}
        working-directory: ${{ matrix.package }}
      - uses: invariantly-dev/invariantly@<full commit SHA>   # pin a commit that runs CLI 0.0.20 or later
        if: ${{ !cancelled() }}
        with:
          file: ${{ matrix.package }}/invariants.yaml
          reports: ${{ runner.temp }}/report.json
          require-provenance: "true"
```

- **Where `stamp` runs.** Without `--scope`, `stamp` records the current directory, so `working-directory` on the stamp step names the package. From the workspace root, name the package instead, for example `stamp "$RUNNER_TEMP/report.json" --scope packages/a`. A report stamped at the root is refused by a package's strict check; the reason says to stamp in the directory the tests belong to, or with `--scope`.
- **Minimum version: both CLIs.** The CLI in the stamp step must be 0.0.20 or later, because older versions record no directory, and a package's strict check refuses such a manifest. The Action must run CLI 0.0.20 or later too (its `packages/cli/package.json`, see *Versions and pinning*): an older one ignores the recorded directory and accepts another package's report without a word. Use the same version in both places.
- **Summary.** For a registry below the repository's root, the *Provenance* line names the directory that was compared, for example `Provenance: required; 1 of 1 report matches commit 9dbfde5, directory packages/a and run 102 attempt 1.` A report of another directory shows `provenance: mismatch (directory)`; with `require-provenance: "true"` the job fails with exit `2`, and the summary lists the report with both directories (`directory packages/b ≠ registry directory packages/a`). The directory is shown without control, bidirectional and line-separator characters, as the CLI shows it. For a registry at the root, the line does not name a directory and reads as before. If the line of a package's check names no directory, the Action's CLI did not compare it.
- **What stays open.** The directory is compared only for a registry below the repository's root, and a report belongs to a registry when it was stamped in the registry's directory or below it. So a package's report still satisfies a rule of a registry at the root (or in any directory above the package) when that registry links a test with the same relative path and name: provenance does not catch a registry above another one. Keep registries in directories that do not contain each other.

## Check that linked tests ran

> **Minimum version.** The `reports` and `report-roots` inputs exist only in Action references from `0.0.9` on (the `0.0.9` release, or a later commit SHA on `main`). An older reference warns about an unexpected input and ignores it, so execution is silently not checked, and its summary has no Execution section and no `Execution not checked` line. If you pass `reports` and the summary shows neither, the pinned Action is too old.

Without reports, `check` knows that a rule has a linked test, not that the test ran. Give the Action the test runner's reports and it also checks that every linked rule has a test the reports show as executed (`check --report`, see [commands](commands.md)).

- **`reports`**: test-runner reports (Vitest/Jest JSON or JUnit XML), one path per line, relative to the workspace or absolute. Blank lines and surrounding spaces are ignored; there is no glob expansion, so list every file.
- **`report-roots`**: one directory per line, the path prefix the reports were written under when it is not the registry's directory (for example `/__w/repo/repo` for tests run in a container), or a project root relative to the workspace. Requires `reports`.

Each line becomes one `--report=<path>` or `--report-root=<dir>` argument; the inputs reach the script only through `env:` and no shell sees them.

- **Job result.** A linked rule whose tests the reports show as absent or skipped fails the job (exit `1`). A missing, unreadable or malformed report, or a report with entries none of which maps to a scanned test file, fails it with exit `2`, and the summary shows the CLI's message under *could not run*; for the last case check `report-roots`.
- **Summary.** An *Execution (from N reports)* section lists each report with its format, entries and matched entries (and, with a CLI that compares provenance, its provenance status), then `Executed: X of Y linked rules; Z not executed; W not covered by a report.` and one `Provenance:` line (see [Require report provenance](#require-report-provenance)). A rule is *not covered* when none of its tests lies in a report's scope (for example a pytest-only rule with only a Vitest report) or none can be matched. `U linked tests could not be matched to a report entry.` follows when some cannot: a non-literal title, an ambiguous match, or, with CLI 0.0.8, any parameterised `.each`/`.for` test (CLI 0.0.9 and later match them by their title template). Rules linked but not executed are listed with their tests (*absent from reports* or *skipped in reports*), and linked tests that failed are listed as notes; failing tests are the test job's business, so they do not fail this job.
- **Pass every report.** Evidence is combined across reports, and a test in a report's scope that appears in none of them counts as not executed. Pass every shard's and every job's report, or the job fails for tests that ran elsewhere.
- **Same run, same commit.** Pass only reports produced by the same workflow run on the same commit. Because evidence is combined across reports, a stale report can hide a test that no longer runs. Write reports to a per-run location (for example `$RUNNER_TEMP`, outside the work tree) and move them between jobs only as artifacts of the same run. To have the job check this instead of trusting it, stamp each report and set `require-provenance: true` (see [Require report provenance](#require-report-provenance)).

### Two jobs

The test job writes a Vitest JSON report and uploads it; the check job downloads it and passes it:

```yaml
on: pull_request
permissions:
  contents: read
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      # … set up Node and install dependencies …
      - run: npx vitest run --reporter=default --reporter=json --outputFile.json="$RUNNER_TEMP/vitest.json"
      - uses: actions/upload-artifact@v4
        if: ${{ !cancelled() }}
        with:
          name: test-reports
          path: ${{ runner.temp }}/vitest.json
  invariants:
    needs: test
    if: ${{ !cancelled() }}
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: actions/download-artifact@v4
        with:
          name: test-reports
          path: ${{ runner.temp }}/reports
      - uses: invariantly-dev/invariantly@<full commit SHA>   # pin 0.0.9 or later
        with:
          reports: |
            ${{ runner.temp }}/reports/vitest.json
```

Both jobs check out to the same path on `ubuntu-latest`, so the report's absolute paths map without `report-roots`. With sharded tests, upload each shard's report (for example under its own artifact name) and list every file under `reports:`.

### One job

Run the Action after the tests. `if: ${{ !cancelled() }}` makes it run when tests fail, so a failing test does not hide the check:

```yaml
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      # … set up Node and install dependencies …
      - run: npx vitest run --reporter=default --reporter=json --outputFile.json="$RUNNER_TEMP/vitest.json"
      - uses: invariantly-dev/invariantly@<full commit SHA>   # pin 0.0.9 or later
        if: ${{ !cancelled() }}
        with:
          reports: ${{ runner.temp }}/vitest.json
```

## Require report provenance

> **Minimum version.** The `require-provenance` input exists only in Action references whose `packages/cli/package.json` names `0.0.13` or later (CLI `0.0.13` is the first with `invariantly stamp` and `check --require-provenance`). An older reference warns about an unexpected input and ignores it, so provenance is silently not required; its summary then has no `Provenance: required` line. If you set `require-provenance: true` and the summary does not say `required`, the pinned Action is too old. A commit on `main` that has the input but still runs CLI `0.0.12` fails with exit `2` under *could not run* (the CLI rejects `--require-provenance` as an unknown option); its summary reads `Provenance: not reported by this CLI version.` when the input is off.

A report says which tests ran, not which commit or workflow run produced it. [`invariantly stamp`](commands.md#stamp-a-runner-report-stamp) writes a small manifest next to each report, `<report>.provenance.json`, binding the report's bytes to the HEAD commit and the run (`GITHUB_RUN_ID`, `GITHUB_RUN_ATTEMPT`). The Action compares it with the commit it checks out and the run it is in.

- **`require-provenance`**: `"true"` or `"false"` (default `"false"`). With `"true"`, every report whose manifest is missing, belongs to another commit or run (or, for a registry below the repository's root, another directory; see [Several packages, with provenance](#several-packages-with-provenance)), or does not match the report's bytes is refused and the job fails with exit `2`. `"false"` or empty only reports provenance; any other value (`yes`, `True`, ` true`) fails the job with exit `2` before anything is installed. `"true"` requires `reports`; without it the job fails with exit `2`. The input reaches the script only through `env:`.
- **The run.** The Action passes `GITHUB_ACTIONS`, `GITHUB_RUN_ID` and `GITHUB_RUN_ATTEMPT` to the CLI unchanged (they are not credential-like, so they are not dropped), and the CLI reads HEAD from the checkout's `.git`. The CLI accepts a report stamped in attempt 1 in a later attempt of the same run and commit (manifest attempt ≤ current attempt), so a test job that passed in attempt 1 can feed a checking job re-run in attempt 2. This was confirmed on real GitHub Actions re-runs.
- **A report from an earlier attempt of the same run is accepted.** Because of the rule above, a report left over from attempt 1 still counts next to attempt 2's. Collect exactly one report per test job: give each job's artifact its own name and pass each job's report once.
- **Running `stamp` again on the same file does not re-label it**: for the same report bytes it is refused (exit `2`) in another commit, run or attempt, and written again, with the same identity, for the same ones. A file whose bytes changed (a regenerated report) gets a new manifest, binding its current bytes to the current commit and run, so a stale report rewritten into that path and stamped again matches. Stamp only in the job that produced the report, right after its tests, and write reports to a fresh directory per attempt, such as `$RUNNER_TEMP`; never to a cached path or one restored from an earlier attempt.
- **Locally**, without `--run-id`, strict mode compares the file and the commit only; the run is compared only in CI. See [Require provenance](commands.md#require-provenance---require-provenance).
- **Stamp in the job that ran the tests**, right after them, with `if: ${{ !cancelled() }}` so a failing test still gets a stamped report, and before the report is uploaded: the manifest must travel with the report, next to it, under the same name plus `.provenance.json`. The Action itself never stamps.
- **Summary.** The *Execution* section gains one line, for example `Provenance: required; 2 of 2 reports match commit 9dbfde5 and run 102 attempt 1.`, or `Provenance: not required; 1 of 2 reports match …; 1 mismatch.` For a registry below the repository's root it also names the directory it compared (CLI 0.0.20 or later; see [Several packages, with provenance](#several-packages-with-provenance)). When matching reports were stamped in an earlier attempt of the same run (a re-run of one job), the line says so, for example `Provenance: required; 1 of 1 report matches commit 9dbfde5 and run 102 attempt 2; 1 from an earlier attempt.`; they still match and the job result does not change. Each report shows `provenance: match`, `mismatch (commit, run)`, `no manifest` or `not checked`. Without `require-provenance`, a mismatch is a note (ending `(set require-provenance: true to refuse it)`) and does not change the job result. When strict mode refuses, the summary is headed *provenance refused*, repeats the line (`Provenance: required; 1 of 2 reports refused; nothing was checked.`) and lists every refused report with its reason.
- **What it is not.** Provenance is a consistency check that catches mistakes: a stale file, a cache, another run's artifact. It does not prove that a report is genuine: whoever can write a report in your CI can also write a matching manifest. See [Report provenance](commands.md#report-provenance-advisory).

### Two jobs, with provenance

```yaml
on: pull_request
permissions:
  contents: read
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      # … set up Node and install dependencies …
      - run: npx vitest run --reporter=default --reporter=json --outputFile.json="$RUNNER_TEMP/vitest.json"
      - name: Stamp the report (provenance manifest)
        if: ${{ !cancelled() }}
        run: npx --yes @invariantly/cli@<version> stamp "$RUNNER_TEMP/vitest.json"   # the version the pinned Action runs
      - uses: actions/upload-artifact@v4
        if: ${{ !cancelled() }}
        with:
          name: test-reports
          path: |
            ${{ runner.temp }}/vitest.json
            ${{ runner.temp }}/vitest.json.provenance.json
  invariants:
    needs: test
    if: ${{ !cancelled() }}
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: actions/download-artifact@v4
        with:
          name: test-reports
          path: ${{ runner.temp }}/reports
      - uses: invariantly-dev/invariantly@<full commit SHA>   # pin a commit that runs CLI 0.0.13 or later
        with:
          reports: |
            ${{ runner.temp }}/reports/vitest.json
          require-provenance: "true"
          require-execution: "true"   # needs a reference that runs CLI 0.0.16 or later; see Require execution
```

Both jobs check out the same commit of the same run (on `pull_request`, GitHub's merge commit), so the manifest's commit and run match. `actions/download-artifact` puts both files in the same directory, so the manifest stays next to its report. In one job, add the same `stamp` step between the tests and the Action. The two inputs catch different mistakes: `require-provenance` a report from the wrong commit or run, `require-execution` a linked rule for which no supplied report shows a run test, for example because a test job's report was not passed.

## Require execution

> **Since 0.0.16.** The `require-execution` input exists only in Action references whose `packages/cli/package.json` names `0.0.16` or later (or a commit on `main` after #159, which runs CLI `0.0.15`, the first with `check --require-execution`). An older reference warns about an unexpected input and ignores it, so execution is silently not required; its summary then has no `Execution: required` line. If you set `require-execution: true` and the summary does not show that line, the pinned Action is too old.

A passing provenance check covers only the reports the Action is given: a test job whose report is not passed is not noticed. When no supplied report covers a test family, the rules guarded only by that family's tests are merely counted as *not covered by a report*. `require-execution` turns them into failures ([`check --require-execution`](commands.md#require-execution---require-execution)).

- **`require-execution`**: `"true"` or `"false"` (default `"false"`). With `"true"`, every linked rule none of whose linked tests a supplied report shows as executed (passed or failed) fails the job with exit `1`. Every rule counts, whatever its `status`. `"false"` or empty leaves it off; any other value (`yes`, `True`, ` true`) fails the job with exit `2` before anything is installed. `"true"` requires `reports`; without it the job fails with exit `2` (`require-execution requires reports`). The input reaches the script only through `env:`.
- **With `require-provenance`.** The two are independent; set both in the job that collects every report of the run. A refused report still wins: the job fails with exit `2` and nothing is checked, so no rule is judged.
- **Summary.** After the *Rules linked but not executed* list, the *Execution* section lists *Rules not covered by a report*, each with its reason and tests, for example ``- `INV-02` no supplied report has python tests: `tests/test_price.py::test_discount_limit` ``. The reasons are `no supplied report has <family> tests` (pass that family's reports, every shard and every job) and `no report entry can be matched to its tests` (link a test with a literal title). With the input the list counts as problems and the line `Execution: required; 2 linked rules not covered by a report.` follows the `Executed:` line. Without it the list is headed as notes, ending `(set require-execution: true to fail on them)`, and the job result does not change.
- **What it does not tell.** It is a rule-level check: it does not tell whether every test job of the run sent its report. A job whose rules each have another executed test elsewhere can still be missing unnoticed; a list of required jobs is planned. It is not a proof that the reports are genuine, and invariantly does not claim to meet any release-evidence or certification requirement.

```yaml
      - uses: invariantly-dev/invariantly@<full commit SHA>   # pin a commit that runs CLI 0.0.16 or later
        with:
          reports: |
            ${{ runner.temp }}/reports/vitest.json
            ${{ runner.temp }}/reports/pytest.xml
          require-execution: "true"
```

## Probe states

> **Since 0.0.22.** The *Probes* line exists in Action references at or after the 0.0.22 release commit (no release tag yet, see the note at the top), which run `@invariantly/cli@0.0.22`. The Action shows the line only when its CLI is 0.0.21 or later (an older CLI gives no probe states), and the two confirmed counts only when its CLI is 0.0.22 or later. An older Action reference ignores the states, apart from listing the probe warnings with the other warnings.

When `invariants.probes.yaml` exists beside the registry, `check` gives one advisory state per probe and linked test ([what `check` shows](commands.md#what-check-shows-probe-states); [the loop by hand](getting-started.md#would-a-test-catch-a-violation-probes)). The Action has no input for it: it renders the `probes` object of `check --json`.

- **One line.** The job summary and the log gain one line, after the *Execution* section (with `reports`) and before the contract-change line, for example `Probes: 1 of 2 linked tests confirmed by a planted violation (1 assertion compared, 0 failure not compared); 1 needs re-confirmation; 0 not confirmed (1 of 3 rules probed).` It is the CLI's own `Probes:` line without the number of probes, which `check --json` does not carry. The parenthesis after *confirmed* comes from `probes.summary` (`confirmedAssertionCompared`, `confirmedFailureNotCompared`, CLI 0.0.22 or later): confirmations whose failure message contained the probe's `expect`, and confirmations without one. A document of CLI 0.0.21 lacks these fields and gets the line without the parenthesis, with the same job result. A state the Action does not know (`state` is an open set) is counted as-is, for example `; 1 <state>`, before the parenthesis; at most five such state names are listed, then `; and <N> more` for the further names.
- **Warnings.** Each test that needs re-confirmation (`probe-needs-reconfirmation`) or did not detect the planted violation (`probe-not-detected`) is listed in the collapsed *Warnings* block and in the log, like every other warning, with the CLI's message. A probe file the CLI does not understand gives its `probe-file-invalid` warning there and no *Probes* line, as in the CLI; an unusable record file gives `probe-record-invalid`.
- **Advisory.** The states never change the job's result, in any combination of inputs: the exit code is the CLI's, and `check` never changes it for a probe state. A `probes` object the Action cannot read is shown as `Probes: not shown; the probes object in the CLI output is malformed.` and does not fail the job either.
- **Without a probe file** the CLI writes no `probes` object, and the summary and the log are byte for byte what they were before the *Probes* line existed.
- **What *confirmed* means.** The linked test detected one named, hand-planted violation, its file and the probe's `depends` files are byte for byte the files it had then, and (CLI 0.0.22 or later) the rule's statement and the probe's `expect` for it are the ones it was judged against; a JUnit `<error>` alone is no detection without a matching `expect`. A changed statement or `expect`, or a record written by 0.0.21, reads *needs re-confirmation*. `touches` and the `violation` text are not compared. It says nothing about other ways to break the rule, about files not listed in `depends`, or about whether the record is genuine. See [What a green check means](green-check.md#would-the-linked-test-catch-a-violation).
