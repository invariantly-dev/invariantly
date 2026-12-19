# Commands

Reference for every `invariantly` command in the current release. Run them with `npx @invariantly/cli <command>`, or as `invariantly <command>` once the package is installed. Requires Node.js 22 or newer. For the registry format see [format.md](format.md); for how the agent commands start your `claude` CLI see [agent-runner.md](agent-runner.md); for the GitHub Action see [github-action.md](github-action.md).

New to invariantly? [getting-started.md](getting-started.md) shows how a rule and its test look and walks through the workflow step by step. What a passing `check` proves and what it does not: [green-check.md](green-check.md). What leaves your machine: [agent-runner.md](agent-runner.md#what-leaves-your-machine). Project status, roadmap and the full documentation list: [status.md](status.md).

- [`validate`](#validate-the-registry-validate)
- [`check`](#check-that-every-rule-has-a-test-check)
- [`check --report`](#check-execution-from-runner-reports-check---report)
- [`check --base`](#report-a-contract-change-check---base)
- [`stamp`](#stamp-a-runner-report-stamp)
- [`probe record`](#record-a-probe-probe-record): record whether each linked test detected a planted violation of its rule (since 0.0.21)
- [`doctor`](#check-that-the-claude-cli-starts-doctor)
- [`analyze`](#preview-the-candidate-rules-an-agent-finds-analyze)
- [`init`](#start-with-no-registry-init)
- [`propose`](#write-a-draft-registry-propose)
- [`link`](#propose-test-links-for-uncovered-rules-link)
- [`apply`](#merge-a-reviewed-draft-into-the-registry-apply)
- [`--scope`](#work-on-one-directory---scope): `analyze`, `init`, `propose`, `link` and `apply` on one directory of a larger repository (since 0.0.19)

## Validate the registry: `validate`

```bash
npx @invariantly/cli validate            # checks ./invariants.yaml
npx @invariantly/cli validate path/to/invariants.yaml --json
```

Exit codes: `0` valid, `1` invalid registry, `2` usage or file error.

**A draft given as the registry.** `validate` and `check` recognise a draft by its text alone (the file name does not matter), and change neither the exit code nor `--json`:

- A link draft from `invariantly link` (a top-level `links` or `no_test_found` key, or the link draft header `# Draft test links written by \`invariantly link\`` as first line) is still invalid (exit `1`, the same problems). After the problems, stderr adds: `This is a link draft from invariantly link, not a registry: restore invariants.yaml (for example from git), then run invariantly apply invariants.links.proposed.yaml.`
- A file whose first line is still the propose draft header (`# Draft registry written by \`invariantly propose\``) is a valid registry. After the result, the human output adds: `This file still starts with the propose draft header: review each rule's status, then delete the header lines.` (on stdout, or on stderr with the problems when `check` fails).
- A registry written by `invariantly init` (its own header) gets neither sentence.

## Check that every rule has a test: `check`

```bash
npx @invariantly/cli check               # validates ./invariants.yaml, then links tests to rules
npx @invariantly/cli check path/to/invariants.yaml --json
npx @invariantly/cli check --base main    # also reports whether this branch changes a promise
```

A test guards a rule when its name, or the name of an enclosing `describe`, carries the rule id in brackets: `it("[INV-02] reports every missing field", …)`. `check` validates the registry first, then scans every `*.test.*` and `*.spec.*` file (`.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.cjs`) under the registry's directory, skipping `node_modules`, `dist`, `build`, `coverage` and dot-directories. It reports, in one run, every rule without an active test (a test that is skipped, todo, has no body or sits in a skipped `describe` does not count) and every marker that names a rule not in the registry.

pytest tests are found too (`test_*.py`, `*_test.py`) and marked with `@pytest.mark.invariant("INV-02")`. `check` reads the markers as text and combines them with vitest markers in one report. See [docs/format.md](format.md#linking-tests-to-rules) for what is supported. To link the tests you already have, see [Linking existing tests to your rules with a coding agent](linking-tests-with-an-agent.md).

Instead of a marker, a rule can name its tests in `invariants.yaml`, in an optional `tests` list of `<file>::<name>` identifiers (`"test/orders.test.ts::orders > never ships unpaid"`, `"tests/test_orders.py::TestShip::test_unpaid"`). `check` counts an active linked test exactly like a marked one, and fails when an entry names no test (`link-not-found`) or several (`link-ambiguous`). A renamed or moved test breaks its link, so `check` fails until the entry is edited. The field is supported since 0.0.7; older versions reject it. See [docs/format.md](format.md#test-identifiers).

`check` only reads files as text: it never runs or imports your tests, writes no file and makes no network or AI call, so it is safe in CI.

A test file the scanner cannot read, such as one with an unterminated string or unbalanced brackets, gives a `lexical-fault` warning and supplies no coverage.

**Rules not approved yet.** When at least one rule is not `approved`, the human output adds one line on stdout after the result: `ℹ 12 of 40 rules are not approved yet (proposed 9, to-confirm 3)`. A rule without `status` counts as `proposed`, the documented default. The line goes away once every rule is `approved`; it never changes the exit code. With `--json` the same count is a `warnings[]` entry with code `rules-not-approved`, the same message and `path` set to the registry file name (no `line`). It is reported only for a valid registry, and it is not printed as a `⚠` warning on stderr.

A passing `check` means every rule has an active marked or linked test, not that the test would catch a violation of the rule. When an `invariants.probes.yaml` exists beside the registry, `check` also shows whether each linked test detected a planted violation of its rule, advisory only (see [What `check` shows: probe states](#what-check-shows-probe-states)).

Exit codes: `0` valid registry and every rule linked, `1` invalid registry, a rule without an active test, an unknown marker or a broken registry link, `2` usage or file error. With `--json`, stdout carries one document: `schemaVersion` (`1`), the `validate` fields (`file`, `ok`, `ruleCount`, `problems`) plus `testFileCount`, `untested[]` (`id`, `path`, `skipped`), `unknownMarkers[]`, `links[]` (`id`, `file`, `line`, `test`, `active`, `via` — `marker` or `registry` —, `ref`), `linkProblems[]` (`code`, `id`, `path`, `test`) and `warnings[]` (`code`, `message`, `path`, `line?`), and, only when `invariants.probes.yaml` exists beside the registry, `probes` ([probe states](#what-check-shows-probe-states)). In `--json` mode warnings go into `warnings[]` and not to stderr. `validate --json` carries `schemaVersion` too.

## Check execution from runner reports: `check --report`

> **Since `@invariantly/cli@0.0.8`.** Earlier versions reject `--report` and `--report-root` as unknown options.

Run your test runner first, then pass the files it produced to `check`.

```bash
pnpm exec vitest run --reporter=json --outputFile=vitest.json
npx @invariantly/cli check --report vitest.json --json

pytest --junitxml=pytest.xml
npx @invariantly/cli check --report pytest.xml
```

Pass only reports produced by the same workflow run on the same commit. Evidence is combined across reports, so a stale report (from an earlier run or another commit) can hide a test that no longer runs; [`stamp`](#stamp-a-runner-report-stamp) the reports in the job that ran the tests and `check --report` warns about a report that belongs to another commit or run (or, for a registry below the repository's root, to another directory), or, with `--require-provenance`, refuses it (see *Report provenance* below). Write reports to a per-run location, for example `$RUNNER_TEMP`, and move them between jobs only as artifacts of the same run. For each family you include, pass every shard's report and every job's report; a family whose reports are all left out is counted as *not covered by a report*, which fails only with [`--require-execution`](#require-execution---require-execution). `--report` is repeatable up to 32 times and accepts Vitest/Jest JSON or JUnit XML by content. Paths are relative to the current directory and the same path spelling is read once. Distinct spellings are read separately because symlinks can make them resolve to different files. Combine the flags with `--json` or `--base`. Report entries are evidence only. The CLI opens just the named report files and never runs a test or fetches a file.

`--report-root <dir>` is repeatable and requires `--report`. Use a runner's absolute prefix (such as `/__w/repo/repo` or `C:\work\repo`) when its absolute paths start somewhere else, or a subdirectory of the registry's directory (such as `backend`) when it emits paths or pytest keys relative to that subdirectory. Roots match paths as strings. Each must be nonempty and contain no `..` segment.

A passing or failing linked test counts as executed. A failing linked test produces a `report-test-failed` warning. When the reports contain both a passed and a failed (or JUnit `<error>`) entry for the same linked test, the pass counts, the link stays `passed`, and a `report-test-conflict` warning (since 0.0.9) names the test and the reports that disagree; the exit code does not change. When the passing and the failing entries come from different reports, the warning reads `linked test passed in pass.xml but failed in fail.xml`. When one report holds both (for example one case of a parameterised test failed and another passed), that report is named once, with how many of its entries failed: `linked test failed in 1 of 2 cases in r.xml` (`runs` instead of `cases` when the entries share one title, the same test run more than once; skipped entries are not counted). Other reports follow after `;`, each named once: `linked test failed in 1 of 2 cases in a.xml; passed in b.xml but failed in c.xml`. The code stays `report-test-conflict` in both cases (owner decision D42). A linked rule fails the check when every active guarding test is matchable and in scope, and none was executed. A matched JavaScript or Python file puts its entire family in scope. Reports of zero entries issue a warning without bringing a family into scope.

The human output ends with a summary line such as `Executed: 40 of 45 linked rules; 3 not executed; 2 not covered by a report (2 reports, 1,204 entries, 1,190 matched)`. When some active links cannot be matched to any report entry (execution `unmatchable`: a non-literal title, an `.each`/`.for` test none of whose entries can be attributed to its title template, or an ambiguous match), a second line (since 0.0.9) gives their number, for example `43 linked tests could not be matched to a report entry`. Such links are neither evidence nor a failure. *Amended 2026-12-13, external review (since 0.0.10):* a literal title no longer always wins over a template. When an `.each`/`.for` template, a test with a non-literal title, or a test in a helper or loop in the same file could also have produced an entry with a literal test's exact title, that entry is ambiguous: it counts for neither test, and a `report-entry-ambiguous` warning names both declarations (`file:line`). To avoid it, give the literal test a title no template in its file can render, or put the two tests in separate `describe` blocks. *Amended 2026-12-13, external review of 0.0.10 (since 0.0.11):* when one file record of a report holds more entries with a literal test's title than the scan has declarations for it, and some of those entries ran while others did not, none of them counts: a test registered outside the file, such as by an imported helper, may share the title, so a skipped test cannot take its twin's pass. The link becomes `unmatchable`, and one `report-entry-ambiguous` warning gives the numbers of entries and declarations. When all such entries ran, the pass still counts. *Amended 2026-12-13, external review of 0.0.11 (since 0.0.12):* the same holds for an `.each`/`.for` template, per exact rendered title within one file record: when the same rendered title was both run and not run, those entries count for nothing and one `report-entry-ambiguous` warning names the template's `file:line`; the template's other rendered titles keep their evidence. When some entries were dropped this way and none of the remaining ones ran, the link is `unmatchable` (exit `0`), not `skipped`. Each `report-entry-ambiguous` warning appears once per report, file, title and reason (compared in full, not by the shortened text shown), with the number of entries when there are several, for example `… :: "refund 1" (2 entries; could be any of test/orders.test.ts:3, test/orders.test.ts:4)`. *Amended 2026-12-16, issue #182 (since 0.0.17):* a test whose title is a whole template literal (``it(`stays within the limit (--context ${size})`, …)``, often in a loop) no longer counts as a test whose title the scan cannot read. Its literal text is kept and each `${…}` substitution may stand for any text, the empty text included; a template literal with an escape (`\n`, `\``, a line continuation) or a carriage return is still read as unknown. Its literal-titled neighbours in the same `describe` block are therefore matched as before, and an entry stays ambiguous only when the template literal can render the literal test's exact title (for example `it("adds 1")` next to ``it(`adds ${n}`)``), so a skipped literal test still never takes a neighbour's pass. The template-literal test itself is still `unmatchable` (its title is not literal). The `report-entries-unmatched` warning gives the count and names the first five unmatched entries (file and title, JSON-quoted; a text longer than 160 characters is shown as its first 120, `…`, and its last 40, so case parameters at the end stay visible, also in `report-entry-ambiguous`), then `and N more`. See [Runner reports](format.md#runner-reports).

- **Exit `0`** means the static check passed and there are no linked rules known to lack execution.
- **Exit `1`** means the static check failed or a linked rule lacks execution, and, with `--require-execution`, that a linked rule has no execution evidence in the supplied reports (see [Require execution](#require-execution---require-execution)).
- **Exit `2`** covers usage or file errors, including `--require-execution` without `--report`, any report that is unreadable, malformed, over 64 MiB, or nonempty with no entry that maps to a scanned test file (except a [report of a planted violation](#a-report-of-a-planted-violation), whose entries are not mapped), and, with `--require-provenance`, any report whose provenance is not `match` (see [Require provenance](#require-provenance---require-provenance)). File errors do not print a JSON document.

`check --json` adds `reports[]` (`path`, `format`, `families`, `entries`, `matched`, `ambiguous`, and, since 0.0.13, `provenance`), `notExecuted[]` (`id`, `path`), `ruleFacts[]` (`id`, `path`, `linked`, `executed`), since 0.0.13 a top-level `provenance`, and, since 0.0.15, `notCovered[]` (`id`, `path`, `reasons`) and `executionRequired`. `executed` is `yes`, `no`, `unknown`, or `null` for an unlinked rule. Active `links[]` entries gain `execution`. Warnings stay in `warnings[]`. See [Runner reports](format.md#runner-reports) for mapping and known limits.

### Report provenance (advisory)

> **Since `@invariantly/cli@0.0.13`.** Without `--require-provenance` it never changes the exit code.

For each report, `check --report` looks for the sidecar that [`stamp`](#stamp-a-runner-report-stamp) writes, `<path>.provenance.json`, next to the path as you gave it (never at a path named inside a report), and compares it with what this `check` run expects:

- **Expected commit:** HEAD of the git repository that contains the registry, read from `.git` without a `git` process, as `check --base` does. Outside a repository, with an unborn HEAD, or in a repository the reader cannot handle (reftable, SHA-256), there is no expected commit.
- **Expected run:** `--run-id <id>` and `--run-attempt <n>` when given (with `provider` `cli`, validated as for [`stamp`](#stamp-a-runner-report-stamp); `--run-attempt` defaults to `1` and needs `--run-id`); otherwise, when `GITHUB_ACTIONS` is `true`, `GITHUB_RUN_ID` and `GITHUB_RUN_ATTEMPT` (default `1`); otherwise none (a local run). These three are the only environment variables `check` reads. When `GITHUB_RUN_ID` is not set or not usable, there is no expected run (with `--require-provenance`, that is refused). On another CI system pass the same `--run-id` to `stamp` and to `check`.
- **Expected directory** (since 0.0.20), only for a registry below the root of its git work tree: the directory that holds the registry, at its real path. A report belongs to it when the sidecar's `directory` is that directory or lies below it, compared by path segments, case-sensitively, after Unicode NFC normalization: for `packages/a/invariants.yaml`, `packages/a` and `packages/a/backend` match; `packages/b`, `packages/ab`, `packages` and `.` do not. **For a registry at the root, the recorded directory is not looked at** and nothing changes.

Each report gets one status:

| `status` | When | What `check` does |
|---|---|---|
| `match` | the sidecar's `report.sha256` and `report.bytes` equal the report as read, its `commit` is HEAD, and, when a run is expected, its `run.id` is that run's and its `run.attempt` is not higher than this run's attempt (a re-run of failed jobs still matches), and, for a registry below the root, its `directory` is the registry's or below it | nothing |
| `mismatch` | any of these differ (`reasons`: `hash`, `commit`, `run`, `attempt`, `directory`), or the sidecar cannot be used (`malformed manifest`: a symbolic link, not a regular file, over 64 KiB, not UTF-8 JSON, a required key missing or of the wrong type, or, for a registry below the root, a `directory` that is not a clean relative path; `unsupported manifest version`) | warning `report-provenance-mismatch`, for example `⚠ reports/A.json: provenance mismatch: commit c175348 ≠ HEAD 9dbfde5; run 101 ≠ 102; its evidence still counts (use --require-provenance to refuse it)` |
| `missing` | no sidecar | nothing per report; the summary line counts it |
| `planted` | since 0.0.21: a usable sidecar with a `probe` key, written by [`stamp --probe`](#stamp-a-runner-report-stamp). Decided first: nothing is compared | the report is not counted as evidence; warning `report-planted` (see [A report of a planted violation](#a-report-of-a-planted-violation)) |
| `unchecked` | a usable sidecar, nothing differs, and either there is no expected commit, or, for a registry below the root, the sidecar records no directory (0.0.13 to 0.0.19; reason `directory-not-recorded`) or the registry's real directory lies outside the work tree | warning `report-provenance-unchecked`, ending, like the mismatch warning, with `(use --require-provenance to refuse it)` |

Without an expected run (a local run), only the hash and the commit are compared. A sidecar that is a symbolic link, a directory or over 64 KiB is not opened at all. Keys a reader does not know are ignored.

In a CI run (an expected commit **and** an expected run), a report whose own start time (the start time `stamp` records) is earlier than the HEAD commit's committer time also gets warning `report-older-than-commit`, with or without a sidecar: in CI the checkout comes before the tests, so such a report was produced from an earlier commit. Locally it is not evaluated, because running the tests and then committing is the normal order. A report produced from another commit **after** HEAD was committed is not caught by this warning; the sidecar's `commit` catches it.

Without `--require-provenance`, every report except a `planted` one still counts as evidence, whatever its status: a mismatch is a warning, and the exit code is the same as without sidecars. The human output adds one line after the *Executed* summary:

- `Provenance: 1 of 2 reports match this commit (9dbfde5) and run (102 attempt 1); 1 mismatch`;
- `Provenance: 2 of 2 reports match this commit (9dbfde5) and run (102 attempt 2); 1 from an earlier attempt` when matching reports were stamped in an earlier attempt of the expected run (a re-run of one job). Their status stays `match`, there is no warning, and the exit code does not change; `--json` already carries each manifest's attempt in `reports[].provenance.run.attempt`;
- `Provenance: 1 of 1 reports match this commit (9dbfde5); run not compared` without an expected run (no `GITHUB_ACTIONS`, no `--run-id`) when at least one report has a usable manifest: only the commit and the hash were compared;
- `Provenance: 1 of 1 reports match this commit (9dbfde5), directory (packages/a) and run (102 attempt 1)` for a registry below the root;
- `Provenance: not checked for 2 reports (no manifest; see invariantly stamp)` when no report has a sidecar;
- `Provenance: 1 of 2 reports match this commit (9dbfde5) and run (102 attempt 1); 1 report of a planted violation, not counted` when a report was stamped with `--probe`.

Without an expected run, when the manifests of two or more reports name different run ids, one warning `report-runs-differ` lists the ids with their reports, for example `⚠ reports were stamped in different CI runs: 102 (reports/a.json), 103 (reports/b.xml); the run was not compared (no CI run identity; pass --run-id to compare one); their evidence still counts`. It is advisory in either mode: `--require-provenance` does not refuse for it, because no run was asked for. A manifest without a run (`null`) names no run id and is not counted, nor is a report of a planted violation. With an expected run the run is compared instead and this warning is not given.

With `--json`, only when `--report` is given:

- top-level `provenance`: `{ "required": boolean, "commit": string | null, "run": { "provider", "id", "attempt" } | null }`, the expected identity;
- `reports[].provenance`: `{ "status", "commit", "run", "reasons": [], "startTime", "olderThanCommit" }`, and, for `status` `planted` only (since 0.0.21), `probe`, the probe id the manifest names. `commit` and `run` are copied from a usable sidecar, otherwise `null`. `startTime` is the report's own start time or `null`. `olderThanCommit` is `true` or `false` in a CI run, and `null` when not evaluated (no start time, no expected commit, or no expected run). `status` and `reasons` are open sets: ignore values you do not know;
- since 0.0.20, only for a registry below the root of its work tree: `provenance.directory`, the registry's directory from the work-tree root (`null` when it lies outside the work tree), and `reports[].provenance.directory`, the one the sidecar records (`null` when it records none or an unusable one). For a registry at the root neither key is present.

This is a consistency check against mistakes (a wrong path, a cache, an old artifact, a crashed test step), not a proof of origin: anyone who can write a report can write a matching sidecar. Uncommitted local changes are not seen.

### A report of a planted violation

> **Since 0.0.21** ([.ai/specs/2026-12-18-recorded-violation-probe.md](../.ai/specs/2026-12-18-recorded-violation-probe.md), phase 1a). An older `check` ignores the `probe` key and counts such a report as evidence, with `linked test failed in a report` warnings: both `stamp` and `check` must be 0.0.21 or later.

A *probe* is a deliberate violation of one rule that you apply by hand, run your tests on, and revert. The report of that run is expected to fail, and must never count as evidence that the rule's tests ran on the code you ship. Mark it when you stamp it:

```bash
pnpm exec vitest run --reporter=json --outputFile="$TMP/planted.json"   # with the planted violation; expected to fail
npx @invariantly/cli stamp "$TMP/planted.json" --probe INV-01-no-clamp
```

When such a report is passed to `check --report`, its status is `planted`, decided before anything else: after the revert its commit is no longer HEAD, and its commit, run, directory and hash are not compared.

- **Without `--require-provenance`** it is not counted as evidence. Its entries are dropped before matching, so it never gives exit `2` for entries that map to no scanned test file, a `report-empty` or a `report-runs-differ` warning, and its failing tests give no `linked test failed in a report` warning. A test family covered only by planted reports is *not covered by a report* (with `--require-execution`, exit `1`). One warning names each such report: `⚠ planted.json: report of planted violation INV-01-no-clamp (stamped with --probe); not counted as evidence; its failing tests are expected`. The exit code is that of the same check without the report.
- **With `--require-provenance`** it is refused like any report that is not `match`: exit `2`, `planted.json: planted violation INV-01-no-clamp: a probe report is not evidence for this commit`.
- **A report stamped without `--probe`** behaves exactly as before: a report of a real run whose linked tests fail still gives `linked test failed in a report`.
- **A sidecar that is missing or not a usable manifest** keeps its usual status: nothing marks the report as planted. A `probe` key whose value is not a probe id makes the manifest `malformed manifest` (a `mismatch`).

To record what a planted violation showed for each linked test, use [`probe record`](#record-a-probe-probe-record) (since 0.0.21).

### Require provenance: `--require-provenance`

> **Since `@invariantly/cli@0.0.13`.** Earlier versions reject `--require-provenance`, `--run-id` and `--run-attempt` as unknown options.

```bash
pnpm exec vitest run --reporter=json --outputFile=vitest.json
npx @invariantly/cli stamp vitest.json
npx @invariantly/cli check --report vitest.json --require-provenance
```

With `--require-provenance`, every report whose provenance status is not `match` is refused: `mismatch`, `missing` (no sidecar), `unchecked` (no HEAD commit to compare with) and `planted` (stamped with `--probe`) alike. When any report is refused, `check` exits `2`, prints no `--json` document and nothing on stdout, and names every refused report with its reasons on stderr in one run:

```text
✖ --require-provenance: 1 of 2 reports refused; nothing was checked
reports/A.json: provenance mismatch: commit c175348 ≠ HEAD 9dbfde5; run 101 ≠ 102
```

A report without a sidecar reads `reports/A.json: provenance missing: no manifest at reports/A.json.provenance.json (run invariantly stamp on it in the job that ran the tests)`; one that cannot be checked reads `reports/A.json: provenance not checked: no HEAD commit to compare with (…)`; a report of a planted violation reads `reports/A.json: planted violation INV-01-no-clamp: a probe report is not evidence for this commit`.

Since 0.0.20, for a registry below the repository's root, a report of another directory is refused too. This catches one package's report handed to another package's check, where a test with the same relative path and name would otherwise count:

```text
✖ --require-provenance: 1 of 1 report refused; nothing was checked
b.xml: provenance mismatch: directory packages/b ≠ registry directory packages/a
```

- **Stamp in the package**, or name it: `stamp b.xml --scope packages/b`. A report stamped above the registry, for example at the root after a forgotten `cd`, is refused, and the line says so.
- **One report of a run over several packages** is stamped above each of them, so a package's strict check refuses it. Run the tests per package, or copy the report once per package and stamp each copy with `--scope`.
- **A sidecar written by 0.0.13 to 0.0.19** names no directory and is refused: `provenance not checked: its manifest records no directory, …`. Run the tests again and stamp with 0.0.20 or later. An older `check` ignores the directory and gives the result it always gave, so both `stamp` and `check` must be 0.0.20 or later for this protection.
- **A registry reached through a symbolic link** counts at its real path. One outside the work tree cannot be compared and is refused. So is one in another git work tree nested in this one: name it by its own path.

- **Nothing is dropped.** A refused report is never left out while the others are used: a result computed from the remaining reports would look like a verdict on the code when it is a verdict on the pipeline. The refusal comes before the registry and the tests are checked.
- **A report with zero entries** needs a matching sidecar too.
- **A CI run must be known.** With `GITHUB_ACTIONS=true` and no usable `GITHUB_RUN_ID` or `GITHUB_RUN_ATTEMPT` (and no `--run-id`), the run is refused with exit `2` (`CI run unknown: GITHUB_ACTIONS is true but GITHUB_RUN_ID is not set; pass --run-id`), together with any refused report, instead of comparing only the commit. Without `--require-provenance` such a run compares only the commit, as before.
- **Locally** (no `GITHUB_ACTIONS=true`, no `--run-id`) only the hash and the commit are compared, so the order is: commit, run the tests, `stamp`, `check`. A report produced before the last commit must be produced again (`stamp` refuses it).
- **When nothing is refused**, the run goes on as without the flag: the same exit codes `0` and `1`, the same warnings (a CI report older than HEAD still gets `report-older-than-commit`, which never refuses a report), `--json` `provenance.required` is `true`, and the summary line reads `Provenance: required; 2 of 2 reports match this commit (9dbfde5) and run (102 attempt 1)`.
- **Usage errors (exit `2`):** `--require-provenance`, `--run-id` or `--run-attempt` without `--report`; `--run-attempt` without `--run-id`; a run id that is not 1 to 128 printable ASCII characters without spaces; an attempt that is not a positive whole number. Other commands reject the three flags as unknown options.

Three limits to plan for. Strict mode is a consistency check, not a proof of origin:

- **A report from an earlier attempt of the same run is accepted.** A sidecar from attempt 1 still matches in attempt 2 of the same run and commit, so a report left over from an earlier attempt counts next to a new one. Collect exactly one report per test job, and do not pass two attempts' reports of the same job.
- **Running `stamp` again on the same file does not re-label it, but a changed file gets a new manifest.** For the same report bytes, a second `stamp` is refused (exit `2`) when the commit, run id, run attempt or directory differ from the manifest's, and is written again, with the same identity, when they are equal (see [*No re-labelling*](#stamp-a-runner-report-stamp)). When the file's bytes changed (the report was regenerated), its manifest is replaced and binds the new bytes to the current commit and run, so a stale report rewritten into that path and stamped again matches. Stamp only in the job that produced the report, right after the tests, and write reports to a fresh directory per attempt (for example `$RUNNER_TEMP`), never to a path an earlier attempt or a cache could have filled.
- **Locally, without `--run-id`, strict mode compares the file and the commit only.** There is no run to compare, so any report stamped for HEAD with the same bytes matches, however old the test run.

Strict mode refuses mistakes it can see; it does not make a report genuine. A report and a sidecar written together by someone who means to deceive pass it, as the paragraph above says.

A passing provenance check covers only the reports you pass to `check`: a test job whose report is not passed is not noticed. `--require-execution` (below) fails on the linked rules such a gap leaves without evidence.

### Require execution: `--require-execution`

> **Since 0.0.15.** Earlier versions reject `--require-execution` as an unknown option (exit `2`).

```bash
npx @invariantly/cli check --report vitest.json --report pytest.xml --require-provenance --require-execution
```

Without the flag, a linked rule none of whose tests ran in the supplied reports is counted in the summary as *not covered by a report* and does not change the exit code. With `--require-execution`, every such rule is a problem and `check` exits `1`. A rule is *not covered* when it has at least one active linked test, none of its linked tests passed or failed in a report, and it is not already *not executed*. Each one is named with its reasons:

| Reason | When | What to do |
|---|---|---|
| `no-report-for-family` | an active linked test belongs to a family (`javascript` or `python`) of which no supplied report has a matched entry, including a family whose only report has zero entries (an `.each` or `parametrize` test of such a family gets this reason, not `unmatchable`) | pass that family's reports, every shard and every job |
| `unmatchable` | an active linked test in a reported family that no report entry can be matched to: a non-literal title, an `.each`/`.for` template none of whose entries can be attributed to it, or an ambiguous entry (one that a template, a template literal, a non-literal title or a test in a helper, a loop or an arrow function's expression body in the same file could also have produced; since 0.0.18 an arrow function's body ends where the arrow ends, also at a line break in code without semicolons, not only at `;`, and a function type in a type alias or a variable's annotation (`type H = () => void`, `let cb: () => Promise<void>`) and an arrow's JSX body (`() => <div/>`, in files read as JSX) no longer keep it open; a template literal such as ``it(`… ${x}`)`` makes a neighbour's entry ambiguous only when it can render that exact title, since 0.0.17) | link a test with a literal title that no template or template literal in its file can render, or rename the ambiguous tests |

```text
✖ invariants.yaml: 2 problem(s) (2 test file(s))
✖ INV-02: linked but not covered by a report: no supplied report has python tests: tests/test_price.py::test_discount_limit
✖ INV-03: linked but not covered by a report: no supplied report has python tests: tests/test_price.py::test_total_non_negative
Executed: 1 of 3 linked rules; 0 not executed; 2 not covered by a report (1 reports, 1 entries, 1 matched)
Execution: required; 2 linked rules not covered by a report
Provenance: required; 1 of 1 reports match this commit (a02bac3); run not compared
```

A rule with both reasons gets one line naming both, each with its tests. With the flag and no rule missing, the extra line reads `Execution: required; every linked rule covered by a report`. Every rule counts, whatever its `status`, as in the static check.

- **Order.** Usage and report file errors (exit `2`) come first. With `--require-provenance`, a refused report exits `2` before anything is checked, so coverage is not judged and only the refusal is printed. Then the static check and execution are evaluated as without the flag, and the not-covered rules are added. Exit `1` when any problem exists.
- **`--json`.** Whenever `--report` is given, the document has `notCovered[]` (`id`, `path`, `reasons`, in registry order; `reasons` is an open set: ignore values you do not know) and `executionRequired` (`true` with the flag). With the flag and a non-empty `notCovered`, `ok` is `false`. The tests behind each reason are in `links[]` (`execution`). Without `--report`, neither field is present.
- **Without the flag** the exit code and the human output are those of 0.0.14; the `--json` document gains only the two fields above.
- **Usage error (exit `2`):** `--require-execution` without `--report` (`--require-execution works only with --report`). Other commands reject it as an unknown option.
- **Deliberately partial runs.** A local run of one family's tests leaves the flag off and gets the old result: the not-covered rules are counted, not failed. The flag is meant for the CI job that collects every report of the run.

What a green result under the flag means: every rule has an active linked test, and every linked rule has at least one linked test that a supplied report shows as executed (passed or failed); with `--require-provenance` too, every supplied report is stamped for this commit, and for this run when a run identity is known. It does **not** mean that every test job of the run sent its report: a job whose rules each have another executed test elsewhere can still be missing unnoticed. A list of required jobs is planned. It is not a proof that the reports are genuine, and invariantly does not claim to meet any release-evidence or certification requirement.

## Report a contract change: `check --base`

```bash
npx @invariantly/cli check --base main
```

With `--base <ref>`, `check` also compares the merge base of `<ref>` and `HEAD` with `HEAD` and reports whether the change is a contract change, one reason per finding:

- `contract-path`: a changed file matches a `contract_paths` glob (the human report names the glob);
- `registry`: a rule was added, removed, or had its `statement` or `status` changed, or the `contract_paths` list changed;
- `link-removed`: an entry was removed from a rule's `tests` list (or rewritten, for example after a rename);
- `link-added`: an entry was added to the `tests` list of a rule that exists at both commits, whether written by hand or by `apply`, or rewritten (a rewritten entry gives both `link-removed` and `link-added`); the report names the rule and the test. The links of a rule that is new at `HEAD` are covered by its `registry` reason and are not reported one by one, and reordering a `tests` list gives no reason;
- `marker-removed`: a guarding test was deleted or renamed so it no longer carries the marker;
- `linked-test-removed`: a test named by an unchanged `tests` entry was deleted, renamed or moved, so the link no longer resolves;
- `skip-added`: a guarding test, marked or linked, was newly skipped.

The result is advisory: it never changes the exit code. This is an interim setting while the maintainers pilot the tool: a contract change, for any of the reasons above, is reported but does not stop the check, while a rule without an active test does (exit `1`); whether a contract change should stop the check will be reviewed after the first pilot month. `--base` compares commits only, not uncommitted edits. It reads git objects directly from `.git` without running `git`, so repository git configuration cannot run commands and no object is ever fetched. An unknown ref or a missing merge base (for example in a shallow CI checkout: fetch with `fetch-depth: 0`) exits `2`, as do reftable and SHA-256 repositories, which the reader does not support yet. With `--json` the document gains `contractChange` (`changed`, `reasons[]` of `{ kind, path, ruleId?, test? }`; `test`, the `tests` entry as written at `HEAD`, is present only for `link-added`). `reasons[].kind` and `warnings[].code` are open sets: ignore values you do not know.

## Stamp a runner report: `stamp`

> **Since `@invariantly/cli@0.0.13`.** Earlier versions exit `2` with `Unknown command`.

```bash
invariantly stamp <report>... [--run-id <id>] [--run-attempt <n>] [--scope <dir>] [--probe <id>]
```

Run it in the job that ran the tests, right after them, on the reports that job wrote:

```bash
pnpm exec vitest run --reporter=json --outputFile=vitest.json
npx @invariantly/cli stamp vitest.json
```

`stamp` writes a small manifest, the *sidecar* `<report>.provenance.json`, next to each report: which bytes the report had, which commit it was produced from, in which CI run and for which directory. It is plain code: it starts no process (it reads HEAD from `.git` itself, as `check --base` does), makes no network call, reads no credential and makes no AI call, so it may run in CI (rules INV-28, INV-29). `check --report` compares it with the commit and CI run of the `check` invocation and warns about a report that does not match (see [Report provenance](#report-provenance-advisory)), or, with `--require-provenance`, refuses it (see [Require provenance](#require-provenance---require-provenance)).

- **Reports.** One or more paths, relative to the current directory, at most 32; each path is opened as given (not normalised), and the same path spelling is stamped once. Each is read with the limits of `check --report`: a regular file of at most 64 MiB, UTF-8, Vitest/Jest JSON or JUnit XML recognised by content and parsed in full. A missing, unreadable or malformed report exits `2`.
- **Commit.** HEAD of the git repository that contains the current directory. Outside a repository, with an unborn HEAD, or in a repository the reader cannot handle (reftable, SHA-256), `stamp` exits `2` (`cannot read HEAD: …`).
- **Run.** `--run-id <id>` (1 to 128 printable ASCII characters, no spaces) and `--run-attempt <n>` (a positive whole number, default `1`; only with `--run-id`) give the run, with `provider` `cli`. Without them, when `GITHUB_ACTIONS` is `true`, `GITHUB_RUN_ID` and `GITHUB_RUN_ATTEMPT` (default `1`) give it, with `provider` `github`; `GITHUB_ACTIONS=true` without `GITHUB_RUN_ID` exits `2`. Otherwise `run` is `null`. On another CI system pass its pipeline id, for example `--run-id "$CI_PIPELINE_ID"`. These three are the only environment variables `stamp` reads.
- **Directory** (since 0.0.20). The directory the tests belong to, which `check` compares for a registry below the repository's root: the current directory, or the one `--scope <dir>` names, relative to the current directory or absolute. From the root, `stamp "$RUNNER_TEMP/b.xml" --scope packages/b` records what `cd packages/b` and `stamp "$RUNNER_TEMP/b.xml"` record. The path rules are those of [`--scope`](#work-on-one-directory---scope): it must exist inside the same work tree, and git metadata, a nested repository or a symbolic link on the way exit `2`, as does a current directory that cannot be recorded. Unlike the other commands, `stamp` without `--scope` means the current directory, not the root. `--scope` may be given once and applies to every report named, so several packages need several calls. It is never taken from where the report lies or from what it contains, and it is not [`--report-root`](#check-execution-from-runner-reports-check---report), which says how the runner spelled its paths.
- **Probe** (since 0.0.21). `--probe <id>` marks the reports of a run with a planted violation: the manifest records `"probe": "<id>"`, and `check --report` never counts such a report as evidence (see [A report of a planted violation](#a-report-of-a-planted-violation)). The id is 1 to 64 characters, letters, digits, `.`, `_` and `-`, starting with a letter or a digit; only this syntax is checked, no probe file is opened. `--probe` may be given once and applies to every report named. Without it the manifest is exactly as before.
- **Stale-file guard.** When a report's own start time is earlier than the HEAD commit's committer time, the report cannot have been produced from that commit (in CI the checkout comes first), so `stamp` refuses it: `vitest.json: report started 2026-12-14T09:59:59.999Z before HEAD was committed 2026-12-14T10:00:00.000Z; run the tests again, then stamp`. This catches a report left in place when the test step crashed before writing a new one. Locally it means the order is: commit, run the tests, stamp. A report without a start time is stamped with `startTime: null`.
- **All or nothing.** Every report is read and checked first, and every problem is reported in one run. If any report fails, no sidecar is written for any of them and `stamp` exits `2` (`nothing written: 1 of 2 report(s) could not be stamped`).
- **No re-labelling.** When the sidecar already is a usable version-1 manifest for the same report bytes (its `report.sha256` equals the report's), `stamp` writes it again only if its `commit`, run id, run attempt, directory and probe (none, or the same id) equal what it would write now (stamping twice in one job is harmless; the run's `provider` is not compared). Otherwise it refuses the report: `r.xml: already stamped for commit 9dbfde5, run 101 attempt 1; refusing to re-label it as run 102 attempt 1 (stamp a report once, in the job that produced it; delete r.xml.provenance.json to stamp it again)` (the new commit is named too when it differs, and both directories when they do, and both probes, `planted violation <id>` or `no probe`, when they do; a missing run reads `no CI run`). So the same report bytes cannot be stamped once with and once without a probe, or for two probes. A manifest without a directory (0.0.13 to 0.0.19) may be stamped again at the repository's root only: below it, the report's origin is unknown. Like every other refusal this exits `2` and writes no sidecar for any report. A sidecar for other bytes (the report was regenerated), or one that is not a usable manifest (malformed, another version, over 64 KiB), is replaced. This keeps an artifact downloaded into another job or run from being stamped as that job's own.
- **How it writes.** For each report, one exclusive create of `<report>.provenance.json.tmp` (never following a symbolic link), then, once every temporary file is written, a `rename` over `<report>.provenance.json`. An older sidecar is replaced only as *No re-labelling* above allows: stamping the same bytes again is idempotent for the same commit, run id, attempt, directory and probe and refused for another; a regenerated report (other bytes) gets a new manifest. Stamp only in the job that produced the report and use a fresh directory per attempt (see [Require provenance](#require-provenance---require-provenance)). A sidecar path that is a directory or a symbolic link, or a leftover `<report>.provenance.json.tmp` from a crash, exits `2` before anything is written: remove it. If a write fails, `stamp` deletes its own temporary files and no sidecar changes. If a `rename` fails after an earlier one succeeded, the message names the sidecars already written. Nothing else is written.
- **Output.** One line per sidecar on stdout, `✔ vitest.json.provenance.json: commit 9dbfde5, run 102 attempt 1 (github)` (or `no CI run`), followed by `, directory packages/b` when that is not the root and `, planted violation INV-01-no-clamp` with `--probe`; problems on stderr. Failures print nothing to stdout. No `--json` in this release: `--json` or any other flag, including `--help` and `--version` after `stamp`, exits `2`.
- **Exit codes.** `0` every report stamped; `2` usage error, HEAD unreadable, a `--scope` or current directory that cannot be recorded, a report missing, unreadable, malformed, over 64 MiB or started before HEAD was committed, a sidecar path in the way, a sidecar that already records the same report bytes for another commit, run id, run attempt, directory or probe, a `--probe` id that is not one (or `--probe` given twice), or writing failed.

### The provenance manifest, version 1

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

It is a CLI file, not part of the registry format. Any CI can write it without Node, with the same rules:

| Key | Value |
|---|---|
| `invariantlyProvenance` | `1`, the format version. A reader treats another value as not understood. |
| `commit` | the full 40-character hex id of HEAD. |
| `run` | `null` outside CI, or `{ "provider", "id", "attempt" }`: `provider` is `github` (from `GITHUB_RUN_ID` / `GITHUB_RUN_ATTEMPT`) or `cli` (from `--run-id` / `--run-attempt`); `id` and `attempt` are strings. |
| `directory` | since 0.0.20: the directory the tests belong to, from the work-tree root, with `/` separators and the names as stored on disk; `.` is the root. Never absolute. Readers up to 0.0.19 ignore it. |
| `probe` | since 0.0.21, only with `stamp --probe`: the id of the probe whose planted violation the report ran with (1 to 64 characters, letters, digits, `.`, `_`, `-`, starting with a letter or a digit). Absent for every other report. A reader that knows it treats the report as `planted` and never counts it as evidence; a value that is not such an id makes the manifest malformed. Older readers ignore it. |
| `report.sha256` | the SHA-256 of the report's bytes as read, lower-case hex. |
| `report.bytes` | the report's size in bytes. |
| `report.startTime` | the report's own start time, ISO 8601 in UTC, or `null`: the top-level `startTime` (epoch milliseconds) of a Vitest/Jest JSON report; for JUnit XML the earliest `timestamp` of a `testsuite`, offsets applied. When any suite's `timestamp` has no time zone or cannot be read, `null`; suites without `timestamp` are ignored. |
| `stampedAt` | when `stamp` ran, ISO 8601 in UTC. |
| `tool` | `@invariantly/cli@<version>`. |

Nothing else is recorded: no host name (JUnit writes one; the manifest does not copy it), no user name, no environment dump, no credential. Readers ignore keys they do not know. `stamp` writes the keys in this order, as JSON indented by two spaces, ending with a newline; readers must not depend on that.

**What a sidecar is not.** It is a consistency check against mistakes (a wrong path, a cache, an old artifact, a crashed test step, a report from another commit or run), not a proof of origin. The manifest is not signed: anyone who can write a report can write a matching sidecar, or edit a report's start time and stamp it. Uncommitted local changes are not seen: a report produced from an edited work tree is stamped as HEAD's.

## Record a probe: `probe record`

> **Since 0.0.21.** Earlier versions exit `2` with `Unknown command`. Phase 1 of a larger design ([the spec](../.ai/specs/2026-12-18-recorded-violation-probe.md)): this release records probes, and `check` shows advisory states from them ([below](#what-check-shows-probe-states)). The GitHub Action shows them as one advisory *Probes* line since 0.0.22 ([Probe states](github-action.md#probe-states)); a walkthrough of the loop is in [Getting started](getting-started.md#would-a-test-catch-a-violation-probes).

```bash
invariantly probe record <probe-id> --correct <report>... --violation <report>... [--report-root <dir>]... [file]
```

`check --report` says a rule's linked tests ran. It does not say whether a test would fail if the code violated the rule. A **probe** is one named, deliberate violation of one rule that you plant by hand, run your tests against, and take back. `probe record` reads the stamped reports of the correct run and of the run with the planted violation and records, **per linked test**, whether that test detected it, with a fingerprint of the files the result depends on. A probe shows that a test detected one named violation, never that the test is sufficient: it says nothing about other ways to break the rule.

invariantly applies nothing, reverts nothing and runs nothing. You (or your agent) do the loop; `probe record` only reads and writes one file. Plant the violation only in a separate worktree, so the work tree you commit and merge from never contains it:

```bash
# 0. Before anything is planted, in the main work tree, on the correct commit:
npx @invariantly/cli check --json > "$TMP/before.json"
#    STOP unless probes.tests lists the probe id, its rule and every linked test you expect it to judge.
git status --porcelain
#    STOP unless this prints nothing (no change on disk, none staged).
pnpm exec vitest run --reporter=json --outputFile="$TMP/ok.json"
npx @invariantly/cli stamp "$TMP/ok.json"

# 1. Plant the violation in a separate worktree, never in the main one.
git worktree add --detach "$TMP/probe-INV-01" HEAD
cd "$TMP/probe-INV-01"
#    apply the violation by hand (or: git apply <patch>), then:
git commit -am "probe INV-01-no-clamp (planted, never merged)"
pnpm exec vitest run --reporter=json --outputFile="$TMP/planted.json"   # expected to fail
npx @invariantly/cli stamp "$TMP/planted.json" --probe INV-01-no-clamp
cd -

# 2. Record from the main work tree.
git status --porcelain
#    STOP unless this prints nothing.
npx @invariantly/cli probe record INV-01-no-clamp --correct "$TMP/ok.json" --violation "$TMP/planted.json"
#    STOP on exit 2; read the Record: line.
git worktree remove --force "$TMP/probe-INV-01"
git add invariants.probes.record.json && git commit -m "record probe INV-01-no-clamp"
```

The stop conditions:

1. `check` does not list the probe id, its rule, or the linked tests you expect (a missing or misspelled probe file, a rule id that is not in the registry, a test that is not linked): fix the probe file first. `stamp --probe` checks the syntax of the id only; it opens no probe file.
2. `git status --porcelain` prints anything before planting or before recording: stop. This is the check for the index and for files `probe record` does not compare.
3. `probe record` exits `2`: nothing was written; do what the reason says. For a planted file in the work tree, make it equal to the correct commit by hand, or record from a fresh worktree of the correct commit; the tool does neither.
4. The planted commit is never pushed and never merged. It stays in `.git` by its id (the record names it) until your own `git gc` removes it, which `probe record` does not need afterwards. A pull request that carries only probe material can be guarded by an allowed-paths condition in your own CI (the probe file, the record file, the `patch` files); invariantly ships no such workflow.

A worktree shares `.git` with the main work tree, so `probe record` reads the planted commit from the main one. The old loop in one work tree (plant, commit, `git revert`) still works; `probe record` now refuses when a planted file is visibly left behind in the work tree ([the work tree check](#the-work-tree-check)), but the index is not checked.

### The probe file: `invariants.probes.yaml`

Written by hand and committed, beside the registry it belongs to (`invariants.yaml` → `invariants.probes.yaml` in the same directory; one per registry). Its machine-readable definition is [`schema/invariants-probes.v0.schema.json`](../schema/invariants-probes.v0.schema.json), shipped with the package. It is a CLI file, not part of the registry format.

```yaml
version: 0
probes:
  - id: INV-01-no-clamp
    rule: INV-01
    violation: |
      In src/price.ts, make `discounted` return `price - off` instead of
      `Math.max(0, price - off)`. Nothing else changes.
    revert: Revert the probe commit.
    patch: probes/INV-01-no-clamp.patch        # optional; for git apply / git apply -R, never opened by invariantly
    touches: [src/price.ts]                     # optional; at least one must differ between the two commits
    depends: [test/helpers/assert.ts, vitest.config.ts]   # optional; fingerprinted with every linked test
    expect:                                     # optional; per linked test, text expected in its failure message
      "test/price.test.ts::[INV-01] discount never goes below zero": "expected -4 to be +0"
      "test/cart.test.ts::[INV-01] cart total stays non-negative": "expected 0 to be 1"
```

| Key | Rules |
|---|---|
| `version` | `0`. Another value: the file is not understood, and `probe record` exits `2`. |
| `id` | 1 to 64 characters, letters, digits, `.`, `_` and `-`, starting with a letter or a digit; unique in the file. Never reuse an id for a different violation: remove the probe and take a new id instead (the record keeps the old entries). |
| `rule` | the id of a rule in the registry beside it. |
| `violation`, `revert` | required prose, for a person or an agent. Never interpreted. |
| `patch` | optional path. For you (`git apply`, `git apply -R`); `probe record` never opens it. |
| `touches` | optional, 1 to 32 paths of product files. At least one must differ between the correct and the planted commit, otherwise every test is *inconclusive: violation not applied*. |
| `depends` | optional, 1 to 32 paths fingerprinted together with every linked test of the rule: helpers, fixtures, `conftest.py`, runner configuration, snapshot files. |
| `expect` | optional map from a linked test (the `<file>::<name>` identifier `check` prints) to a text of 1 to 200 characters that must occur in that test's failure message. A key that names no active linked test of the rule exits `2`. |

Paths are relative to the probe file's directory, with `/` separators: no leading `/`, drive letter, backslash, empty or `.` segment. A `..` segment is allowed (a registry in a package may list the repository's `vitest.config.ts` as `../../vitest.config.ts`) as long as the path stays inside the git work tree. Unknown keys, duplicate ids, a rule that is not in the registry and every other problem are reported together, and `probe record` exits `2`.

### What it reads, and the preconditions

`probe record` reads the registry (`[file]`, default `./invariants.yaml`), the probe file and the record file beside it, the test files `check` scans (to find the linked tests of the rule, exactly as `check` links them), the named reports and their sidecars, the files listed in `depends`, and `.git` (through the same reader as `check --base`, no `git` process) for the linked test files, the `depends` files, the paths that differ between the two recorded commits, (since 0.0.23) the registry at each of the two recorded commits, and (unreleased) every file that differs between the two recorded commits, in the work tree and in both commits ([the work tree check](#the-work-tree-check)). It never opens `patch` or a path named inside a report. It starts no process, makes no network or AI call, and reads no environment variable and no credential. It is plain code like `stamp`, so it may run in CI, though the loop is meant to be run by hand.

Each of these exits `2` and writes nothing:

1. **Stamped reports.** Up to 32 reports per side, in the formats `check --report` reads (Vitest/Jest JSON, JUnit XML; `--report-root` as for `check --report`). Every report needs a sidecar from [`stamp`](#stamp-a-runner-report-stamp) whose hash and size match the report, and, for a registry below the repository's root, whose `directory` is the registry's directory or one below it. The commit is taken from the manifest, not compared with HEAD: the planted commit is usually taken back by then.
2. **The two sides.** All `--correct` reports share one commit and name no probe; all `--violation` reports share one commit and were stamped with `--probe <probe-id>`. The two commits differ, and both are in the repository.
3. **The probe.** The probe file exists and is valid, the probe is in it, and its rule has at least one active linked test in the work tree.
4. **The work tree** (unreleased, owner decision D48). Every file that differs between the two commits equals its version in the correct commit in the work tree ([below](#the-work-tree-check)). This is checked after 1 and 2 and before any test is judged.

### The work tree check

After the reports and the two commits are read, and before any test is judged, `probe record` takes every path whose bytes differ between the tree of the correct commit and the tree of the planted commit: added, deleted and modified files, anywhere in the work tree, not only below the registry's directory and not only `touches` (`touches` does not narrow the set; a probe without it is checked the same way). A path that is in the diff only because its mode changed, or a submodule pointer, has equal bytes in both commits and never counts. For each remaining path it compares three versions, each read as a fingerprint reads it (bytes after CRLF → LF, a regular file of at most 64 MiB with no symbolic link in its path, or absent): the correct commit's, the planted commit's and the work tree's.

| The work tree's version is | Result |
|---|---|
| equal to the correct commit's (for a file the planted commit added: absent) | allowed |
| equal to the planted commit's (for a file the planted commit deleted: absent) | *planted violation still in the work tree* |
| equal to neither (a third version) | *cannot confirm* |
| unreadable, in the work tree or in either commit (a symbolic link, not a regular file, larger than 64 MiB, a read error) | *cannot confirm*, with the reason |

Not compared, by path only and never opened for it: the probe file and the record file beside the registry, and every `patch` path the probe file names, for any probe. The registry, the linked test files and the `depends` files are compared like any other file.

If any file is not allowed, `probe record` writes nothing (no temporary file is created, an existing record stays byte for byte), judges no test, names every path in path order on stderr, and exits `2`; stdout stays empty:

```text
✖ planted violation INV-01-no-clamp is still in the work tree:
  src/price.ts: equal to its version in the planted commit ecdfde6
  src/util/round.ts: absent, as the planted commit ecdfde6 left it (it is in the correct commit 82b2eab)
✖ cannot confirm that the work tree no longer holds planted violation INV-01-no-clamp:
  src/cart.ts: equal neither to the correct commit 82b2eab nor to the planted commit ecdfde6
  src/fixtures/big.bin: cannot be read (larger than 64 MiB)
Record: not written; invariants.probes.record.json is unchanged
Planted violation INV-01-no-clamp: no test judged; record again when every listed file equals its version in the correct commit 82b2eab
```

A legitimate edit made after the violation was taken back, before recording, is refused too (a third version): record from a work tree where every listed file equals the correct commit, as the procedure above does.

When the check passes it prints nothing of its own. **What it does not see:** the index (staged changes: a planted version staged with the correct file on disk is written), which commit HEAD is, untracked files the planted commit did not track, and files outside the diff of the two commits; it does not enter submodules. Git filters (`ident`, smudge filters, LFS pointers) can make an unchanged file read as a third version, and on a case-insensitive file system a path renamed only in case may compare either way. The `git status` stop conditions of the procedure cover the index and the rest of the work tree.

It never resets, checks out, stashes, deletes or edits a file of yours, starts no `git` process and reads neither the index nor HEAD.

### Outcomes, per linked test

For each active linked test of the rule in the work tree, in this order:

| Check | Outcome | Written to the record |
|---|---|---|
| (since 0.0.23) the rule's statement in the registry at the correct or the planted commit differs from the statement in the registry now, or the rule is not in the registry there, or that registry does not exist or cannot be read or parsed | *inconclusive*: not judged against the rule's current statement (for every test; the reason names what differed and at which commit) | nothing |
| the test file or a `depends` file cannot be read (a symbolic link, larger than 64 MiB, outside the work tree) | *inconclusive*: a fingerprinted file cannot be read | nothing for this test |
| the test file or a `depends` file differs between the correct commit, the planted commit and the work tree (bytes after CRLF → LF) | *inconclusive*: tests differ between the runs | nothing |
| the test is absent, skipped or not executed in the correct reports, or failed there | *inconclusive*: the correct run was not green for this test | nothing |
| no file but the rule's linked test files and `depends` differs between the two commits, or none of `touches` does | *inconclusive*: violation not applied | nothing |
| the test is absent, skipped or not executed in the violation reports (a build or collection failure) | *inconclusive*: not executed in the violation run | nothing |
| it failed, `expect` is given, and its text does not occur in the failure message | *inconclusive*: failed for another reason | nothing |
| it failed, and `expect` matched | **detected**, `assertion: compared` | an entry |
| it failed with JUnit `<error>` entries only (no `<failure>`), no `expect` (since 0.0.22) | *inconclusive*: it ended with an error, not a failed assertion | nothing |
| it failed, no `expect` | **detected**, `assertion: not compared` | an entry |
| it passed | **not detected** | an entry |

- **Failure message.** The Vitest/Jest JSON `failureMessages` joined by newlines, or the JUnit `<failure>` and `<error>` `message` attribute and text. At most 64 KiB per entry is kept, only while `probe record` runs; it is never printed and never written.
- **Several entries for one test** (a `.each` test, a retry, several reports): one failed entry makes the test failed in that run; in the correct run that means it was not green.
- **Entries `check` cannot attribute with certainty** (an ambiguous entry, a title the scan cannot read, an identifier several tests share) count as not executed: a planted run is never judged on a guess.
- **Without `expect`,** a crash or a timeout in Vitest/Jest JSON cannot be told from a failed assertion, so the test is *detected (failure not compared)*. Add `expect` to tell them apart.
- **A JUnit `<error>` is not a detection** (since 0.0.22). pytest writes `<error>` when a test could not reach its assertion (a fixture that fails on setup, an error in teardown) and `<failure>` when an assertion failed. A linked test whose only non-passing entries in the violation run are `<error>` entries is *inconclusive: it ended with an error, not a failed assertion*, and gets no entry, unless the probe gives `expect` for it: then its message is compared like any failure (*detected, assertion compared* when it contains the text, *failed for another reason* when not). One `<failure>` entry is enough to judge the test as before. In the correct run an `<error>` is still *not green*. 0.0.21 counted an `<error>` as a failure.
- **A run belongs to the statement it ran under** (since 0.0.23, owner decision D46). `probe record` reads the registry (the file named by `[file]`, at the same path) at the correct and at the planted commit, through `.git`, and compares the statement of the probe's rule there with the statement in the registry now, as the parsed YAML value: the value the entry's `criteria.statement` hashes. Re-wrapping or re-quoting the statement without changing its value, and changes to other rules or other keys, are not a difference. When the statement differs at either commit, or the rule is not there, or the registry there does not exist or cannot be read or parsed, every linked test is *inconclusive* with a reason like `not judged against the rule's current statement: at the correct commit 82b2eab the statement of INV-01 in invariants.yaml differs from the one in the registry now; at the planted commit ecdfde6 …; run the probe again on commits that carry the current statement`. Nothing is written and earlier entries are kept, so `check` keeps showing *needs re-confirmation*; the exit code is `2`. There is no flag to override it: after the rule's statement changes, only a new run on commits that carry the current statement confirms again. After a change of `expect` alone, the existing reports may be recorded again. 0.0.22 recorded old reports under the new statement.
- **Not detected** names both possibilities, because they look the same: the test does not detect this violation, or the change did not reach the code it runs. `touches` narrows this down; it cannot close it.

### The record file: `invariants.probes.record.json`

Written by `probe record` and committed, beside the registry. Two-space JSON, entries sorted by `probe`, then `test`, so a pull request diff stays readable.

```json
{
  "invariantlyProbeRecord": 1,
  "entries": [
    {
      "probe": "INV-01-no-clamp",
      "rule": "INV-01",
      "test": "test/price.test.ts::[INV-01] discount never goes below zero",
      "outcome": "detected",
      "assertion": "compared",
      "fingerprint": {
        "test/helpers/assert.ts": "91aa…",
        "test/price.test.ts": "5b0c…"
      },
      "correct": { "commit": "82b2eab…", "reports": ["3f1c…"] },
      "violation": { "commit": "ecdfde6…", "reports": ["a77e…"] },
      "criteria": { "statement": "c0ff…", "expect": "expected -4 to be +0" },
      "previous": { "outcome": "detected", "violationCommit": "1bb6fe7…" },
      "recordedAt": "2026-12-18T10:00:00.000Z",
      "tool": "@invariantly/cli@x.y.z"
    }
  ]
}
```

| Key | Value |
|---|---|
| `invariantlyProbeRecord` | `1`, the format version. Another value: `probe record` exits `2` and leaves the file as it is. |
| `probe`, `rule`, `test` | the probe, its rule, and the linked test's identifier as `check` prints it. One entry per probe and test. |
| `outcome` | `detected` or `not detected`. Inconclusive tests get no entry. |
| `assertion` | for `detected` only: `compared` (its failure message contained the `expect` text) or `not compared`. |
| `fingerprint` | SHA-256 of the test file and of each `depends` file, bytes with CRLF turned into LF, keyed by the path from the registry's directory. A `depends` file that does not exist is `null`, so its later appearance is a change too. |
| `correct`, `violation` | the commit each side's reports were stamped on, and the SHA-256 of each report (from its sidecar). Runs, directories, host data and failure messages are not copied; the reports themselves are not committed. |
| `criteria` | (since 0.0.22) what the run was judged against: `statement`, the SHA-256 of the UTF-8 text of the rule's `statement` as the registry gave it (as YAML parses it), and `expect`, the probe's `expect` text for this test or `null`. Absent in entries written by 0.0.21; `check` then shows *needs re-confirmation*, and the probe must be recorded again with 0.0.22 or later. `touches` and the `violation` text are **not** part of it. |
| `previous` | the outcome and planted commit of the entry this one replaced, or absent. One step of history. |
| `recordedAt`, `tool` | when it was recorded, and `@invariantly/cli@<version>`. |

- **A new run of the same probe** replaces the entries of the tests it judged and keeps every other entry. An inconclusive test keeps its earlier entry, if any. Entries of a test that is no longer linked, or of a probe no longer in the probe file, stay; deleting them is a hand edit.
- **No longer detects.** When a `detected` entry is replaced by `not detected`, the line for that test ends with `no longer detects planted violation <id> (detected it at <commit>)`: a reason to review what changed in the test.
- **What a fingerprint sees.** Any edit of the linked test's file (also of a neighbouring test in the same file), and any edit, creation or deletion of a listed `depends` file. Not seen: line endings only (on purpose), a helper, fixture, setup file or snapshot **not** listed in `depends`, modules the test imports, mocks, generated test data, runner or dependency versions unless their files are listed, flakiness, test order and time. Listing what a test relies on is up to you.
- **The record is a claim.** It is not signed, and anyone who can commit can write one. It states that these report hashes were judged; it is reviewable in the pull request diff. Add `invariants.probes.record.json` to your registry's `contract_paths` so that `check --base` reports every change to it.

### How it writes

Only `invariants.probes.record.json`: one exclusive create of `.invariants.probes.record.json.tmp` beside it (never following a symbolic link), then one `rename` over the record, and only while the record is still the file it read, byte for byte (or still absent). A record that changed while `probe record` ran, a leftover `.invariants.probes.record.json.tmp`, a record that is a symbolic link, malformed or of another version, or a failed write or rename exits `2`; the record stays as it was and the temporary file is removed. Nothing else is written. When every linked test is inconclusive, nothing is written at all.

### Output and exit codes

```text
probe INV-01-no-clamp (planted violation of INV-01), correct 82b2eab, planted ecdfde6:
  detected      test/cart.test.ts::[INV-01] cart total stays non-negative (failure not compared; add expect to tell an assertion from a crash)
  not detected  test/price.test.ts::[INV-01] discount never goes below zero: it passed with the planted violation; either it does not detect this violation, or the change did not reach the code it runs
Record: written; invariants.probes.record.json, 2 entries
Planted violation INV-01-no-clamp: detected by 1 of 2 linked tests of INV-01
```

An inconclusive test reads `inconclusive  <test>: <reason>`, followed by `; its earlier entry is kept` when the record has one. When every linked test passed with the planted violation, the last line is `Planted violation <id>: not detected by any linked test of <rule>`.

(Unreleased) Every run ends with a `Record:` line, apart from the line about what the tests detected:

- `Record: written; <file>, <n> entries`, with `; no entry for 1 inconclusive test (its earlier entry, if any, is kept)` when some test was inconclusive;
- `Record: not written; <file> is unchanged`, or `… does not exist` when there is no record file. It ends every exit `2` from a registry, probe file, record file, report or provenance error onward, on stderr with the reason; a usage error found while reading the command line has no `Record:` line.

The line after it says only what the tests showed, or that none was judged and why: `Planted violation <id>: detected by 1 of 2 linked tests of INV-01; 1 inconclusive`, `Planted violation <id>: no linked test of INV-01 could be judged (2 inconclusive)`, or, after a refusal of the work tree check, `Planted violation <id>: no test judged; …`. It never says whether the record was written. This replaces 0.0.24's `✔ <file>: 2 entries written` and the separate `nothing written` line.

- `0`: an entry was written for every linked test, and each one detected the planted violation.
- `1`: the record was written, and at least one linked test did not detect it or is inconclusive.
- `2`: usage error; the registry, the probe file, the record file or a report missing, unreadable or invalid; a report without a matching sidecar, on the wrong side or of another probe; the two sides on one commit; (unreleased) a refusal of the work tree check; an `expect` key naming no linked test; the rule without an active linked test; or every linked test inconclusive (nothing written, each reason printed). On exit `2` nothing is printed on stdout.

No `--json` in this release.

### What `check` shows: probe states

> **Since 0.0.21.** Advisory only: the states never change the exit code of `check`, in any mode, also with `--require-execution` and `--require-provenance`. Without `invariants.probes.yaml` beside the registry, every output of `check` is byte for byte as before.

Only when `invariants.probes.yaml` exists beside a valid registry, `check` gives, for each probe and each active linked test of its rule, one **state**, from the record file and the files in the work tree:

| State | When |
|---|---|
| **confirmed** | the record has an entry `detected` for this probe and test, every fingerprinted file (the test file and the probe's `depends`) is byte for byte as recorded (CRLF → LF), and its criteria are as recorded: the rule's statement and the probe's `expect` for this test |
| **needs re-confirmation** | the record has an entry, but at least one fingerprinted file differs now: edited, created, deleted, newly listed in or removed from `depends`, or unreadable (a symbolic link, larger than 64 MiB, outside the work tree); or (since 0.0.22) its criteria differ now: the rule's statement changed, or `expect` for this test was added, changed or removed; or the entry has no criteria, because 0.0.21 recorded it |
| **not confirmed** | no entry (`never probed`), or an entry `not detected` whose files and criteria are as recorded (`not detected by probe <id>`) |

After the existing lines and before the contract-change line of `--base`, the human output prints one `⚠` line on stderr per test that needs re-confirmation or was not detected, then one summary line (on stdout, or on stderr when `check` fails, like the `Executed:` line):

```text
⚠ INV-01: test/price.test.ts::[INV-01] discount never goes below zero needs re-confirmation for probe INV-01-no-clamp: test/price.test.ts changed since it detected the planted violation at ecdfde6 (this says nothing about the product code)
⚠ INV-01: test/cart.test.ts::[INV-01] cart total stays non-negative not confirmed for probe INV-01-no-clamp: it did not detect the planted violation at ecdfde6
Probes: 0 of 2 linked tests confirmed by a planted violation (0 assertion compared, 0 failure not compared); 1 needs re-confirmation; 1 not confirmed (1 probe, 1 of 3 rules probed)
```

- *confirmed* and *never probed* are counted, not listed. (Since 0.0.22) the parenthesis after *confirmed* says how strong each confirmation is: *assertion compared* (the failure message contained the probe's `expect`) or *failure not compared* (no `expect`: the test failed, for whatever reason). The two add up to the confirmed count.
- (Since 0.0.22) a changed criterion is named in the same warning as a changed file: `… needs re-confirmation for probe INV-01-no-clamp: the rule's statement changed since it detected the planted violation at ecdfde6 …`, or `… expect for this test changed since …`. An entry recorded by 0.0.21 reads `… its entry was recorded before criteria were kept (the rule's statement and expect); record the probe again …`. Recording the probe again returns the test to *confirmed* when it still detects the planted violation: after a change of `expect`, from the existing reports; (since 0.0.23) after a change of the rule's statement, only from a new run on commits that carry the current statement, because `probe record` refuses reports made under another statement.
- **Not part of the criteria:** `touches`, the `violation` and `revert` text, `patch` and the rule's other fields. Changing them leaves the state as it was, even when the probe now describes another violation; record the probe again after changing what it means.
- A test whose `detected` entry was replaced by `not detected` adds `; no longer detects planted violation <id> (detected it at <commit>)`: a reason to review what changed in the test.
- An entry `not detected` whose files changed reads `… changed since it did not detect the planted violation at <commit> …`.
- A test whose assertion was removed and a safe refactor both read *needs re-confirmation*: statically they look the same, and the message says only what is known, that the file changed. Record the probe again to tell them apart.
- The two warnings have the codes `probe-needs-reconfirmation` and `probe-not-detected`.
- **A probe file that cannot be used** (malformed, another `version`, an unknown key, a rule not in the registry, larger than 64 KiB, not UTF-8, a symbolic link): one warning `probe-file-invalid` naming every problem, and no state.
- **A record file that cannot be used** (malformed, another `invariantlyProbeRecord`, an incomplete entry, larger than 1 MiB, not UTF-8, a symbolic link): one warning `probe-record-invalid`, and every test is *not confirmed: never probed*. No record file at all is no warning: every test is *never probed*.
- Entries of a probe no longer in the probe file, or of a test no longer an active linked test of the probe's rule, are kept in the record and ignored; `--json` counts them as `staleEntries`. A renamed or moved test is a new identifier: *never probed*.
- With an invalid registry, nothing about probes is shown.

With `--json`, only when the probe file exists, the document gains a top-level `probes` object, and the warnings above go into `warnings[]`:

```json
"probes": {
  "file": "invariants.probes.yaml",
  "recordFile": "invariants.probes.record.json",
  "summary": { "confirmed": 0, "needsReconfirmation": 1, "notConfirmed": 1, "rulesProbed": 1, "staleEntries": 0, "confirmedAssertionCompared": 0, "confirmedFailureNotCompared": 0 },
  "tests": [
    { "probe": "INV-01-no-clamp", "rule": "INV-01", "test": "test/cart.test.ts::[INV-01] cart total stays non-negative", "state": "not confirmed", "reason": "not detected by probe INV-01-no-clamp", "changed": [], "criteriaChanged": [], "violationCommit": "ecdfde6…" },
    { "probe": "INV-01-no-clamp", "rule": "INV-01", "test": "test/price.test.ts::[INV-01] discount never goes below zero", "state": "needs re-confirmation", "reason": "changed", "changed": ["test/price.test.ts"], "criteriaChanged": [], "violationCommit": "ecdfde6…" }
  ]
}
```

`state` and `reason` are open sets; ignore values you do not know. Today `reason` is `assertion compared` or `failure not compared` (confirmed), `changed` or `recorded before criteria were kept` (needs re-confirmation), `never probed` or `not detected by probe <id>`, with the *no longer detects* clause when it applies (not confirmed). `changed` lists the fingerprinted files that differ, by path from the registry's directory. (Since 0.0.22) `criteriaChanged` lists what of the criteria differs, `statement` and/or `expect`, in that order (empty for an entry recorded before criteria were kept), and `summary` gains `confirmedAssertionCompared` and `confirmedFailureNotCompared`, which add up to `confirmed`; documents of 0.0.21 lack these three fields. `violationCommit` is the full planted commit of the entry, `null` without one. With a probe file that cannot be used, `tests` is empty and every count is `0`. Nothing else in the document changes.

**What it reads.** The probe file (at most 64 KiB), the record file (at most 1 MiB) and each fingerprinted file (at most 64 MiB), none through a symbolic link, a fingerprinted file only inside the work tree (whose root `check` finds by looking up `.git` with `lstat` only). It never opens `patch`, reads no report for the states (they need no `--report`), writes nothing, starts no process and makes no network call. `check` and `probe record` use the same reader, the same set of linked tests and the same fingerprint.

**What *confirmed* means.** This set of files is byte-identical to the one whose test detected the planted violation, judged against the same statement of the rule and the same `expect`. It says nothing about other ways to break the rule, about a file not listed in `depends`, or about whether the record is genuine. See [What a green check means](green-check.md#would-the-linked-test-catch-a-violation).

## Check that the Claude CLI starts: `doctor`

```bash
npx @invariantly/cli doctor
```

The agent commands (`analyze`, `propose` and `link`) run the `claude` CLI you installed and signed in to yourself. `doctor` tells you up front whether that CLI is there and starts: it looks for an executable `claude` in the absolute entries of your `PATH` (relative entries such as `.` are skipped), runs it once as `claude --version` with no input and a 10-second timeout, and prints the version line and the path it ran:

```text
✔ Claude CLI starts — 2.1.211 (Claude Code) at /usr/local/bin/claude
  sign-in: not checked; invariantly never reads agent credentials
```

`doctor` does not check whether you are signed in, never opens the CLI's configuration or credential files, runs no other `claude` command, adds nothing to its environment or arguments, makes no model call and installs nothing (rule INV-11). If `claude` is missing it points to the install page, <https://code.claude.com/docs/en/setup>. Agent commands do not run in CI: when the `CI` variable is set to anything but empty, `false` or `0`, `doctor` stops before looking for `claude`; in CI, use `invariantly check`. If your CI runner does not set `CI` itself, set `CI=true`. Native Windows is not supported in this release; use macOS, Linux or WSL.

Exit codes: `0` the Claude CLI starts, `2` usage error, `claude` missing or not usable (non-zero exit, timeout, no version line), `CI` set, or native Windows. `doctor` does not use `1` and takes no file and no `--json`.

## Preview the candidate rules an agent finds: `analyze`

> **Since `@invariantly/cli@0.0.5`.** Earlier versions do not have `analyze`.

```bash
invariantly analyze [dir] [--json]
```

`analyze` asks one agent, read-only, which promises the repository already makes, in its docs and in its code, and prints them as candidate rules. It writes nothing: no registry, no draft file, nothing in the repository or anywhere else, and it never opens a path named in the agent's final output (rule INV-17); with `--runner local`, the only files opened at the model's request are opened by the runner's confined read-only tools (rule INV-31). The output is a draft for you to review, not a verified list: the agent can miss rules, and rules it missed must come from you.

- **What it analyses.** The git work tree that contains `[dir]` (default: the current directory), from its root; with [`--scope`](#work-on-one-directory---scope), one directory of it. A directory outside a git repository, a repository the built-in reader cannot read (SHA-256 or reftable), or a repository holding nothing but `.git` exits `2` without starting an agent.
- **What is sent where.** Before the agent starts, `analyze` prints a notice to stderr naming the repository. The agent reads files in it and sends their content to the model provider through your own `claude` CLI; you are responsible for staying within your own agreement with the provider. There is no confirmation prompt.
- **One agent, bounded.** One agent job with all seven lenses of the prompt, never retried, stopped after 15 minutes. Each run is one agent session of your own CLI. It does not run in CI.
- **The prompt is versioned.** The prompt ships in the package (`dist/prompts/candidates-v3.md`). `promptVersion` in the output is `candidates-v3+` followed by the first 12 hex digits of the prompt file's SHA-256, so two outputs with the same `promptVersion` came from the same prompt.
- **Sources are checked, never opened.** Each candidate names the file its promise comes from. A source outside the repository (an absolute path, a drive letter, a path that leaves the root, a backslash or a control character) is dropped with a `source-outside` warning, without any file-system call. A source inside the repository is checked with `lstat` one segment at a time and never opened or followed: a missing one is kept with a `source-missing` warning, one that goes through a symbolic link is kept with a `source-unverified` warning. `evidence` items are shown as text and not checked.
- **Output.** Human output lists each candidate (statement, source, lens, why, evidence) on stdout, with control and bidirectional characters removed and long fields cut to 2 000 characters; warnings go to stderr as `⚠ <warning>`. With `--json`, stdout is one document: `schemaVersion` (`1`), `promptVersion`, `candidates[]` (`statement`, `source`, `sourceKind`, `evidence[]`, `rationale`, `lens`, the agent's strings unchanged) and `warnings[]` (strings that start with a code: `source-outside`, `source-missing`, `source-unverified`; ignore codes you do not know). On any failure stdout is empty, with or without `--json`.

**Experimental: `--runner local`** (since 0.0.14). `invariantly analyze [dir] --runner local --endpoint <url> --model <name> [--timeout <minutes>] [--context <tokens>] [--final-answer <schema|plain>]` runs the same job with invariantly's own read-only tools against an OpenAI-compatible model server you name, on a loopback address only, instead of the `claude` CLI; `INVARIANTLY_LOCAL_API_KEY`, when set, is sent to that server as a bearer key. No model has passed invariantly's measurement yet. Never a fallback to `claude`. Details, limits and what is sent where: [agent-runner.md](agent-runner.md#the-local-runner-experimental). `--endpoint`, `--model`, `--timeout`, `--context` and `--final-answer` without `--runner local` exit `2`.

`--final-answer <schema|plain>` (since 0.0.16, experimental, with `--runner local` only) sets how the final answer is requested. `schema`, the default, asks the server to constrain the answer to the candidate format, as before. `plain` asks without that constraint; try it when a model that reasons before answering returns empty or placeholder candidates in the default mode. The trade-off: the server no longer guarantees the shape of the answer; invariantly still validates it against the same format and refuses anything else (exit `1`). In `plain`, an answer that is, as a whole, one Markdown code fence (```` ```json ```` or ```` ``` ````) is unwrapped; prose around it, two fences or JSON inside prose are refused, never searched or repaired. The model's reasoning shares the reply reserve with the answer, so a long reasoning phase can end in a cut-off answer (exit `1`); a larger `--context` gives a larger reserve. Any other value exits `2`. If the first complete answer fails JSON parsing or schema validation, invariantly asks once more in the same mode if the correction fits. Exploration and the job timeout never restart. In `plain` the notice adds `  Final answer: plain (no server-enforced schema; validated by invariantly)`; `--json` output and `promptVersion` are the same in both modes. Details: [agent-runner.md](agent-runner.md#the-local-runner-experimental). With the local runner, `1` also means 10 refused tool calls, and `2` also an invalid option, an unreachable server, a redirect, a refused key, a server error or an exhausted context window.

`--passes <n>` and `--plan-only` (since 0.0.17, experimental; with `--runner local` only) split the run into at most `n` (2–12) **directed passes**: invariantly derives a plan from the work tree without a model (documentation first, then the source tree by directory; directories whose name starts with a dot are not entered, so in passes mode the tools refuse their files as outside the scope), runs the passes one after another, each a new conversation whose tools see only that pass's files, and merges their candidates in pass order, dropping exact duplicates with a `statement-repeated` warning. A pass that ends with an unusable answer, no candidate, 10 refused tool calls or a timeout after a reply is reported as a `pass-failed` warning and the next pass starts; any other failure (the server, the context, a timeout before any reply) stops the run with exit `2`. **Exit `0` can therefore come with failed passes:** read `warnings[]` and `passes[]`. With no kept candidate the exit is `2` if a pass timed out, else `1`. `--timeout` applies per pass. `--json` adds `passes[]` after `warnings` (`index`, `kind`, `scope`, `files`, `status`, `candidates`, `bytesRead`, `turns`, `outOfScope`, `correction`), and `promptVersion` ends with `+local-pass-v1+<12 hex>+plan-v1+<12 hex>`. `--plan-only` prints the plan to stdout and exits `0` without connecting anywhere; it needs no `--endpoint` or `--model` and refuses `--json`. `--passes` outside `analyze --runner local`, a value outside 2–12, or `--plan-only` without `--passes` exits `2`. Without `--passes`, nothing changes. Details: [agent-runner.md](agent-runner.md#directed-passes---passes-experimental). With the local runner, `1` also means 10 refused tool calls, and `2` also an invalid option, an unreachable server, a redirect, a refused key, a server error or an exhausted context window.

Exit codes (rule INV-18): `0` at least one candidate kept; `1` the agent ran but its output is empty, invalid, used a refused tool, or named only sources outside the repository; `2` usage error (a second directory, `--base`, an unknown flag), `[dir]` missing, not a directory, not in a git work tree or unreadable, nothing to analyse, a broken install (the prompt file is missing), or an environment error from the [runner](agent-runner.md): `CI` set, native Windows, `claude` missing or not usable, not signed in or failing, or the timeout.

## Start with no registry: `init`

> **Since `@invariantly/cli@0.0.12`.** Earlier versions do not have `init`.

```bash
invariantly init [dir]
```

`init` goes from no registry to a checked `invariants.yaml` in one command, on a repository that has none. It asks the `claude` CLI you installed and signed in to, read-only, which promises the repository makes (the analysis of [`propose`](#write-a-draft-registry-propose)), writes those rules to `invariants.yaml`, then asks it which of your existing tests check them (the analysis of [`link`](#propose-test-links-for-uncovered-rules-link)) and adds the tests invariantly verified to the rules' `tests:` lists, through the same merge [`apply`](#merge-a-reviewed-draft-into-the-registry-apply) uses. The repository must be a git work tree; `invariants.yaml` is created at the root of the work tree that contains `[dir]` (default: the current directory), or in the directory [`--scope`](#work-on-one-directory---scope) names. No rule is ever written as `approved` (rules INV-26, INV-27).

**The result is an unreviewed registry.** Every rule is `proposed` (from documentation) or `to-confirm` (inferred from code, and may describe a bug), and every link was found by an agent: invariantly checked that each linked test exists, is unique and is active, not that it fails when the rule is broken. Until you review a rule, `check` counts a linked rule as guarded. Review the file, delete what is wrong, set `status: approved` on the rules you accept, then run `invariantly check`.

- **Only without a registry.** If anything exists at `invariants.yaml` (a file, an empty file, a directory or a symbolic link, never opened or followed), `init` exits `2` before any agent starts: `invariants.yaml already exists: run invariantly propose for new rules, invariantly link for test links, and invariantly apply to merge a reviewed draft.` After `init`, every change goes through drafts and `apply`.
- **Checks before any agent starts.** In this order: `CI` set (exit `2`, nothing is read); the directory and repository, as for `propose`; nothing at `invariants.yaml`, and nothing at the temporary path `.invariants.yaml.init.tmp` (a leftover from an interrupted run: delete it); the root must be writable; `check`'s own read-only scan of your test files; the two prompt files. Native Windows and a `claude` that is missing, not usable or not signed in are refused by the runner when the first agent would start (exit `2`; on Windows use WSL). Each failure exits `2`, and nothing is written.
- **What is sent where.** Before the first agent starts, `init` prints the same notice as `propose` and `link` to stderr, once: the agent reads files in the repository and sends their content to the model provider through your own `claude` CLI; you are responsible for staying within your own agreement with the provider. Then `step 1 of 2: finding promises (up to 15 minutes)` and, later, `step 2 of 2: finding tests for 42 rule(s) (up to 15 minutes)`. Two agent jobs, one after the other, each never retried and stopped after 15 minutes, so up to about 30 minutes in all. It does not run in CI.
- **Step 1, rules.** Prompt `candidates-v3`, the same bytes as `analyze` and `propose` without a registry, then all of `propose`'s filters (sources outside the repository, empty or too-long values, repeated statements), its ordering, comments and value cleaning. Ids start at `INV-01`; if the test scan finds markers (`[INV-NN]`, `@pytest.mark.invariant`) although no registry exists, the first id is one above the highest marked id, so a leftover marker cannot cover a new, unrelated rule (it is reported as naming no rule). No candidate left: exit `1`, nothing written; write a first rule by hand ([format](format.md)).
- **First write.** The rules-only registry is validated in memory, then created with one exclusive create (`O_CREAT | O_EXCL | O_NOFOLLOW`). If something appeared at that path while the agent ran, `init` exits `2` and leaves it alone. From here on a valid registry exists, and every later failure leaves it in place.
- **Step 2, tests.** Prompt `link-v1` byte for byte, plus its `Target rules:` line (every rule without an active test), the same `promptVersion` as `link`. The agent reads the `invariants.yaml` just written. Every proposed link goes through all of `link`'s checks (unknown rule, not a target, not found, a suite, inactive, outside the test set, ambiguous, reason missing or too long, repeated), and the dropped ones are printed as warnings. A path the agent names is only compared, as a string, with identifiers built from the scan; it is never opened.
- **Second write.** The kept links go through `apply`'s merge, which adds each `test` value to its rule's `tests:` list and changes no other value; reasons are printed, not written. The result is validated, written to `.invariants.yaml.init.tmp` with one exclusive create, and, only while `invariants.yaml` is still the file and the bytes `init` wrote, `rename`d over it. A reader or a crash sees either the rules-only file or the linked one. When no link survives, there is no second write.
- **When step 2 fails** (the agent's output is invalid or used a refused tool, a timeout, a CLI error, a merged registry that fails validation, a failed write or rename), `init` keeps the rules-only registry, removes its temporary file and exits `0` with `⚠ link step failed (<reason>): no test is linked` and the next commands: `invariantly link`, then `invariantly apply invariants.links.proposed.yaml`. If `invariants.yaml` changed during step 2 (you edited, replaced or deleted it), `init` does not replace it: `⚠ invariants.yaml changed while init ran: links not written; …`. Ctrl-C during step 1 writes nothing; during step 2 it leaves the rules-only registry. Known limit: an edit saved between the last check and the `rename` is overwritten; the window is two system calls at the end of a run you started.
- **Leftover drafts.** If `invariants.proposed.yaml` or `invariants.links.proposed.yaml` exists, `init` does not read, use or delete it; it warns once per file. `init` creates no draft and changes no other file: no test, no config, no contract path.
- **The file.** It starts with fixed comment lines: written by `invariantly init` with the prompt versions (the rules-only file names only the first and says no test is linked yet); no rule is approved yet; `to-confirm` rules may describe a bug; links were proposed by an agent and checked only for existence and activity.
- **Output.** The written links with their reasons (as `link` prints them), then a summary from `check`'s own in-process static check of the file `init` wrote, so the counts match your next `check`:

  ```text
  ✔ invariants.yaml written: 42 rules (INV-01 to INV-42): 30 proposed, 12 to-confirm, none approved
    Rules with an active test:  31
    Rules without a test (11):  INV-07, INV-12, INV-15, INV-20, INV-22, INV-28, INV-33, INV-36, INV-39, INV-40, INV-41
    Rules still to review:      42 (set status: approved on the rules you accept)
    Every link was found by an agent: keep one only if the test really checks the rule.
    invariantly check exits 1 until every rule has an active test and every marker names a rule:
    link a test with invariantly link and invariantly apply invariants.links.proposed.yaml, or mark one with [INV-NN].
  Next: npx @invariantly/cli check
  ```

  Rules for which no test was found are written anyway, so the first `check` (and the first CI run with the Action) exits `1` and lists them. Warnings go to stderr. No `--json` in this release.

Exit codes (rule INV-27): `0` `invariants.yaml` was written, also with rules without a test and, with a warning, the rules only after a failure in step 2; `1` the first agent ran but its output was empty, invalid or used a refused tool, no candidate was left, or the rules failed validation (nothing written); `2` usage error (a second directory, `--json`, `--base`, an unknown flag), anything at `invariants.yaml` before the run or appearing during step 1, a leftover temporary file, `[dir]` missing, not a directory, not in a git work tree or unreadable, nothing to analyse, the root not writable, the test files unreadable, a prompt file missing, the first write failed, `CI` set, native Windows, `claude` missing, failing or not signed in, or a timeout in step 1 (nothing written). On failure stdout is empty and the reason goes to stderr.

## Write a draft registry: `propose`

> **Since `@invariantly/cli@0.0.5`.** Earlier versions do not have `propose`.

```bash
invariantly propose [dir] [--json]
```

`propose` runs the same one-agent, read-only analysis as `analyze` and writes the candidate rules to a draft registry, `invariants.proposed.yaml`, at the root of the git work tree that contains `[dir]` (default: the current directory), or in the directory [`--scope`](#work-on-one-directory---scope) names. That file is the only one it ever creates; it never changes `invariants.yaml` or any other file (rule INV-19). The draft is a starting point to complete, not a finished registry: the agent misses rules, every rule needs your approval, and `invariantly check` fails until each rule has a test marked with its id.

The workflow:

1. Run `invariantly propose` in your repository.
2. Open `invariants.proposed.yaml`. Add the promises the agent missed, edit or delete the rules you disagree with, and set `status: approved` only for the rules you accept.
3. Run [`invariantly apply`](#merge-a-reviewed-draft-into-the-registry-apply): it adds every rule still in the draft to `invariants.yaml`, or creates `invariants.yaml` from the draft when there is none, then deletes the draft. Before `apply`: with no `invariants.yaml` yet, rename the draft to `invariants.yaml`; with an existing registry, move the approved rules into `invariants.yaml` yourself and delete the draft.
4. Run `invariantly validate`, then add a test marked `[INV-NN]` for each rule until `invariantly check` passes. To link tests you already have, run [`invariantly link`](#propose-test-links-for-uncovered-rules-link) or see [Linking existing tests to your rules with a coding agent](linking-tests-with-an-agent.md).

- **Checks before the agent starts.** In this order: `CI` set (exit `2`, nothing is read); the directory and repository, as for `analyze`; nothing at all may exist at `<root>/invariants.proposed.yaml` (a file, an empty file, a directory or a symbolic link, which is never opened or followed: review it, then move or delete it); the root must be writable; and an existing `invariants.yaml` must be readable and valid (otherwise run `invariantly validate`). Each failure exits `2` before any agent runs.
- **What is sent where.** Before the agent starts, `propose` prints the same notice as `analyze` to stderr: the agent reads files in the repository and sends their content to the model provider through your own `claude` CLI; you are responsible for staying within your own agreement with the provider. One agent job, never retried, stopped after 15 minutes. It does not run in CI.
- **Which prompt.** Without an `invariants.yaml`, `propose` sends exactly `analyze`'s prompt (`dist/prompts/candidates-v3.md`) and reports the same `promptVersion`. **With an existing `invariants.yaml`, the `analyze` preview and the `propose` draft use different prompts:** `propose` adds one fixed paragraph, `dist/prompts/skip-registry-v1.md`, that tells the agent to read `invariants.yaml` and not to propose promises it already states; `analyze` never sends it and never reads the registry. `propose`'s `promptVersion` is then `candidates-v3+<12 hex digits>+skip-registry-v1+<12 hex digits>`. Nobody has measured yet how that paragraph changes what the agent finds; it may also make the agent skip a promise that an existing rule only touches.
- **What is removed before writing.** A source outside the repository, as in `analyze` (`source-outside`); a candidate whose `statement`, `source` or `rationale` is empty once control characters are removed (`value-empty`); a candidate whose `statement`, `source` or `rationale` is longer than 2 000 characters once cleaned (`value-too-long`); and a candidate whose statement is the same as the statement of a rule in `invariants.yaml`, in any status (`statement-covered`), or of an earlier candidate (`statement-repeated`). "The same" compares the statements as they would be written to the draft (below), in one Unicode form, ignoring one trailing period, nothing more: runs of spaces inside a statement count, so `Accept "A  B".` and `Accept "A B".` are different statements, and case counts, so `"ID"` and `"id"` are different too. Reworded copies of existing rules are not removed, so look for them.
- **The draft.** `version: 0` and the new rules only, each with `id`, `statement`, `source`, `rationale` and `status`: `proposed` for a promise the docs state, `to-confirm` for one inferred from code, which may describe a bug. Documented rules come first, then rules inferred from code, each grouped by lens under a comment line. The agent's lens and evidence are kept as YAML comments above each rule. Agent text becomes YAML values through the YAML library, so it cannot add keys or rules. A value keeps the agent's text exactly, except that ANSI escape sequences, control characters and bidirectional controls are removed, each line break or tab becomes one space, and leading and trailing whitespace is trimmed; runs of spaces inside the text are kept (terminal output may still show them as one space). A rule whose source was not found, or not verified because it goes through a symbolic link, has a comment line right above it that says so (`# source not found in the repository`, `# source not verified: symbolic link`), so you see it in the file too. Values are never cut: a candidate with a value over 2 000 characters is removed instead (above). The draft is validated in memory before it is written, including a check that no two of its rules have the same statement, and passes `invariantly validate invariants.proposed.yaml`. It holds no timestamp and no absolute path.
- **The ids are provisional.** They start one above the highest id in `invariants.yaml` (any status), zero-padded to its widest number (`INV-018` gives `INV-019`), or at `INV-01` without a registry. `propose` reads only the current `invariants.yaml`, not its git history, so if the rule with the highest id was deleted, its id can be handed out again ([#61](https://github.com/invariantly-dev/invariantly/issues/61)). Never give a rule an id that a deleted rule had.
- **How the file is written.** Only after the draft passed validation, with one exclusive create (`O_CREAT | O_EXCL | O_NOFOLLOW`): if something appeared at that path while the agent ran, `propose` exits `2` and leaves it alone. If writing fails after the file was created, `propose` deletes the file it created, after checking it is still that file, and exits `2`. A crash or power loss between creating and writing can leave a short file; the next run then refuses with exit `2`, so you see it.
- **Output.** Human output on stdout gives the file path, the id range, the counts per status and lens, what was removed, and the steps above; the rules themselves are in the file (use `analyze` for an on-screen list). Warnings go to stderr as `⚠ <warning>`. With `--json` the file is still written; stdout is one document with the same keys as `analyze --json` (`schemaVersion`, `promptVersion`, `candidates[]`, `warnings[]`), with `candidates[]` in draft order, so candidate *i* is rule *i* in the file, and the agent's strings unchanged; stderr gets the notice and `✔ propose: draft written to <path>`. On any failure stdout is empty and no file is created.

Exit codes (rule INV-20): `0` a draft with at least one rule was written; `1` the agent ran but its output is empty, invalid or used a refused tool, no candidate was left after removing the ones above, or the draft failed validation; `2` usage error (a second directory, `--base`, an unknown flag), `[dir]` missing, not a directory, not in a git work tree or unreadable, nothing to analyse, anything at `invariants.proposed.yaml` before or during the run, the root not writable, `invariants.yaml` unreadable or invalid, a broken install (a prompt file is missing), writing failed, or an environment error from the [runner](agent-runner.md): `CI` set, native Windows, `claude` missing or not usable, not signed in or failing, or the timeout.

## Propose test links for uncovered rules: `link`

> **Since `@invariantly/cli@0.0.7`.** Earlier versions do not have `link`.

```bash
invariantly link [dir] [--json]
```

`link` asks the `claude` CLI you installed and signed in to, read-only, which of your existing tests guard the rules that have no active test yet, and writes the links it proposes, each with a one-sentence reason, to a draft, `invariants.links.proposed.yaml`, at the root of the git work tree that contains `[dir]` (default: the current directory), or in the directory [`--scope`](#work-on-one-directory---scope) names. That file is the only one it ever creates. It never changes `invariants.yaml`, never edits, runs or adds a test, and never opens a path named in the agent's output (rule INV-21). You review the draft, delete the links you reject, and run [`invariantly apply`](#merge-a-reviewed-draft-into-the-registry-apply) to add the rest to each rule's `tests:` list, or copy them yourself (see [docs/format.md](format.md#test-identifiers) for registry links).

**Copying a link.** The draft lists each proposal as `test` plus `reason`. Copy only the value of `test`, as a string, into the rule's `tests:` list; the reason is for your review and does not go into `invariants.yaml`. A draft entry:

```yaml
links:
  - id: INV-02
    tests:
      - test: "test/orders.test.ts::refuses to ship an unpaid order"
        reason: Asserts that ship() throws "unpaid" for an order with paid false.
```

becomes, in `invariants.yaml`:

```yaml
  - id: INV-02
    statement: An order is never shipped before it is paid.
    # source, rationale, status unchanged
    tests:
      - "test/orders.test.ts::refuses to ship an unpaid order"
```

`link` exits `0` also when it has nothing to propose (every rule covered, or no link survived its checks), so run `invariantly check` afterwards to see whether every rule now has an active test.

**A wrong link is worse than no link.** A link makes `invariantly check` count the rule as guarded. invariantly checks that each proposed test exists, is unique and is active; it does not check that the test fails when the rule is broken. Keep a link only if you agree with its reason.

- **Which rules.** Every rule, in any `status`, with no active test linked by a marker or a registry link. A rule whose only registry link is broken counts as uncovered, so `link` proposes a replacement; remove the broken entry yourself. Covered rules are listed as skipped. If every rule is covered, `link` says `nothing to link: every rule already has an active test`, starts no agent, writes no file and exits `0`.
- **Checks before the agent starts.** In this order: `CI` set (exit `2`, nothing is read); the directory and repository, as for `propose`; nothing at all may exist at `<root>/invariants.links.proposed.yaml` (never opened or followed); the root must be writable; `invariants.yaml` must exist and be valid (otherwise run `invariantly propose` or `invariantly validate`). `link` then runs `check`'s own scan of your test files, read-only, before the agent starts. Each failure exits `2` before any agent runs.
- **What is sent where.** Before the agent starts, `link` prints the same notice as `propose` to stderr: the agent reads files in the repository and sends their content to the model provider through your own `claude` CLI; you are responsible for staying within your own agreement with the provider. One agent job, never retried, stopped after 15 minutes. It does not run in CI.
- **Which prompt.** `dist/prompts/link-v1.md`, then one line invariantly writes: `Target rules: INV-03, INV-07, …`. `promptVersion` is `link-v1+` and the first 12 hex digits of the prompt file's SHA-256; the target line is not part of the hash. The prompt asks the agent to link a test only after reading its assertions, to leave a rule out when unsure, and to skip tests that are skipped, todo, expected to fail or deselected by the project's default test configuration. The shipped text was measured in two runs on pytest tests in one repository (see [`.ai/specs/research/2026-12-12-link-measurement.md`](../.ai/specs/research/2026-12-12-link-measurement.md)); the vitest form of an identifier has not been measured with a real agent.
- **What invariantly checks.** Each proposed link is dropped with a warning, `⚠ <code>: link <n>: …; dropped`, at the first check it fails: `link-unknown-rule` (not a rule in `invariants.yaml`), `link-not-target` (the rule already has an active test), `link-not-found` (not a valid test identifier, a `describe` or class instead of a test, or no test `check`'s scan found), `link-inactive` (the test is skipped, todo, expected to fail or deselected by the default test configuration, or its file is outside the test set or has a lexical fault), `link-ambiguous` (several tests share the identifier), `reason-missing` or `reason-too-long` (an empty reason, or one over 300 characters, after removing control characters), and `link-repeated`. A proposal is only compared, as a string, with the identifiers invariantly built from its own scan, so a path the agent names is never opened. A rule whose proposals were all dropped as `link-inactive` ends up under *No test found*; the warnings say why.
- **The draft.** Fixed comment lines, then `links:` (per target rule in registry order: `id`, then `tests:` with `test` and `reason`) and `no_test_found:` (the target rules with no kept link). Each `test` is invariantly's own identifier for the test; each `reason` is the agent's text with control characters removed and line breaks turned into spaces, written as a YAML value, so it cannot add keys or links. The draft is checked in memory before it is written, with one exclusive create (`O_CREAT | O_EXCL | O_NOFOLLOW`), as for `propose`; if writing fails, `link` deletes only the file it created. `validate` and `check` never read the draft.
- **Output.** Human output on stdout lists the kept links per rule with their reasons and ends with `No test found for: INV-07, INV-11` (or `none`); warnings go to stderr. When the agent's output is valid but no link survives, `link` writes no file, exits `0` and still ends with `No test found for: …`. With `--json`, stdout is one document: `schemaVersion` (`1`), `promptVersion` (`null` only when no agent was started), `targets[]`, `links[]` (`id`, `test`, `reason`, as in the draft), `noTestFound[]`, `skipped[]` (`id`, `why: "covered"`) and `warnings[]` (strings that start with a code; ignore codes you do not know). On any failure stdout is empty and no file is created.

Exit codes (rule INV-22): `0` a draft with at least one link was written, the agent's valid output left no link (no file), or no rule needed a link (no agent started); `1` the agent ran but its output was invalid or used a refused tool, or the draft failed its check (no file); `2` usage error (a second directory, `--base`, an unknown flag), `[dir]` missing, not a directory, not in a git work tree or unreadable, nothing to analyse, anything at `invariants.links.proposed.yaml` before or during the run, the root not writable, `invariants.yaml` missing, unreadable or invalid, the test files unreadable, a broken install (the prompt file is missing), writing failed, or an environment error from the [runner](agent-runner.md): `CI` set, native Windows, `claude` missing or not usable, not signed in or failing, or the timeout.

## Merge a reviewed draft into the registry: `apply`

> **Since `@invariantly/cli@0.0.12`.** Earlier versions do not have `apply`.

```bash
invariantly apply [draft]
```

`apply` merges a draft you have reviewed, from [`propose`](#write-a-draft-registry-propose) or [`link`](#propose-test-links-for-uncovered-rules-link), into `invariants.yaml` at the root of the git work tree that contains the current directory, or in the directory [`--scope`](#work-on-one-directory---scope) names. It is plain code: it starts no agent, makes no network call and does not run in CI. It takes **everything still in the draft**: reject a rule or a link by deleting it from the draft before you run `apply`. It writes only after every item passed its checks, and then deletes the draft (rules INV-24, INV-25).

- **Which draft.** With `draft`, that file, relative to the current directory. Without it, `invariants.proposed.yaml` and `invariants.links.proposed.yaml` at the work-tree root: if one exists, `apply` uses it; if both exist, it applies both in one run, the rules first, with one write; if neither exists, it exits `2` (`no draft found: run invariantly propose or invariantly link first`). `invariants.yaml` itself as `draft` exits `2`. Apart from `--scope` it takes no flag: `--json`, `--base`, any other flag or a second argument exits `2`.
- **A draft is recognised by its content, never by its name**, so a renamed draft works and a file of the wrong shape is refused whatever its name. It must be UTF-8 text of at most 4 MiB holding one YAML document. A *rules draft* has the top-level keys `version` and `rules` and must be a valid registry (every problem is reported at once); `contract_paths` in it is refused (`apply adds rules and links only; change contract_paths by hand`). A *links draft* has `links` (a list of `{ id, tests: [ { test, reason } ] }`, `reason` optional) and optionally `no_test_found`, which is ignored. Anything else exits `1`: `<file> is not a draft written by invariantly propose or invariantly link`. The header comment is not required.
- **What it adds.** From a rules draft, every rule with every field as written, appended to the end of `rules` in draft order. Statuses stay as written: `proposed` and `to-confirm` stay, and an `approved` you typed stays too. From a links draft, every `test` value, appended to its rule's `tests:` list (a `tests:` key is added at the end of a rule that has none). The draft's comments and every `reason` stay out of `invariants.yaml`; the reasons are printed. With no `invariants.yaml`, a rules draft creates it (its rules, without the draft's comments); a links draft then exits `2` (`no invariants.yaml: run invariantly init, or apply a rules draft first`).
- **Checks before writing**, on the whole input, every failure reported in one run: `invariants.yaml` is a regular file of UTF-8 text and valid (otherwise exit `2`; run `invariantly validate`); no draft rule's id is already in `invariants.yaml` (`apply` never renumbers); no draft rule's statement equals an existing or earlier one, compared as `propose` compares them (one trailing `.` ignored; case and inner spaces kept); each link names a rule in the registry or in this run's rules draft, resolves to exactly one active test of `check`'s own read-only scan (not found, ambiguous, a suite, skipped or todo, deselected, or outside the test set are refused), is not already in that rule's `tests:`, and is not repeated in the draft. A link to a rule whose `tests:` list (or the rule itself) is a YAML anchor or alias is refused, since appending to it would change another rule too; add such a link by hand. A link to a rule that already has a test is accepted. A path in a draft is only compared, as a string, with identifiers built from the scan; it is never opened. Finally the merged registry must be valid, and every existing rule and `contract_paths` must be unchanged in value. If anything fails, nothing is written, the draft is kept, and `apply` exits `1`:

  ```text
  ✖ invariants.links.proposed.yaml: 2 problem(s), nothing written
    /links/0/tests/1  INV-03  linked test not found: test/a.test.ts::refund > is capped
    /links/1/tests/0  INV-07  already in the rule's tests: test/a.test.ts::orders > ships paid
  Fix or delete these items in the draft, then run apply again.
  ```

- **How it writes.** Through the YAML library's document API, so the registry's comments, key order, quoting, flow lists (`[a, b]`) and rule order are kept, with no line re-wrapped. A UTF-8 BOM is kept; CRLF line endings are kept when every line has them, and mixed line endings become LF with a warning. A few things the library cannot keep (extra spaces before a comment, a multi-line folded `>` value joined onto one line, a blank line moved next to a comment) are normalised, after the check that every value is unchanged, with a warning that names the lines: `⚠ formatting of 2 line(s) changed: 4, 12`. The result goes to `.invariants.yaml.apply.tmp` at the work-tree root with one exclusive create, then is `rename`d over `invariants.yaml`, only if `invariants.yaml` (same file, same bytes) and the draft are still what `apply` read; otherwise it exits `2` (`invariants.yaml changed while apply ran; nothing written`). A leftover `.invariants.yaml.apply.tmp` from a crash makes the next run exit `2`: delete it. If the write or the rename fails (on Windows an editor or a virus scanner holding the file can cause `EPERM` or `EBUSY`), `apply` deletes only its temporary file, `invariants.yaml` and the draft stay as they were, and it exits `2`. Known limit: an edit saved between that last check and the `rename` is overwritten.
- **The draft afterwards.** After the rename succeeded, `apply` deletes the draft (or both drafts), each only if it is still the file and the bytes it read. Drafts are usually untracked, so git cannot bring a deleted draft back: the printed reasons are what is left of the link review. If a draft changed or cannot be deleted, `apply` keeps it, warns, and still exits `0`.
- **Output.** On stdout:

  ```text
  ✔ invariants.yaml: added 2 rules and 1 link
    + INV-24  proposed    An order is never shipped before it is paid.
    + INV-25  to-confirm  The audit log cannot be changed.
    + INV-03  tests: test/orders.test.ts::orders > refuses an unpaid order
              reason: It calls ship() on an unpaid order and expects a throw.
  Deleted invariants.proposed.yaml, invariants.links.proposed.yaml
  Next: npx @invariantly/cli check
  ```

  Statements are cut at 100 characters, reasons are shown in full, both with control characters removed. The first line names only what was added: `added 2 rules`, `added 3 links`, or both. When `apply` creates the registry, the first line reads `✔ invariants.yaml created: added …`. Warnings go to stderr as `⚠ …`. On failure stdout is empty and the reason goes to stderr.
- **Platforms.** Works on native Windows (it needs no `claude`). In CI (`CI` set to anything but empty, `false` or `0`) it exits `2` before reading anything: `apply` exists for a person who has just reviewed a draft, and a committed draft merged by automation would skip that review.

Exit codes (rule INV-25): `0` `invariants.yaml` was written (created or replaced), also when a draft was kept or a formatting warning was printed; `1` the draft is not a recognised draft, or at least one item failed a check (nothing written, the draft kept); `2` usage error, `CI` set, not in a git work tree, no draft found, a draft missing, unreadable, not UTF-8 text or over 4 MiB, a draft that is the registry, `invariants.yaml` unreadable, invalid or not a regular file, a links draft with no registry, the test files unreadable, a leftover temporary file, `invariants.yaml` or the draft changed while `apply` ran, or writing or renaming failed (nothing written).

## Work on one directory: `--scope`

> **Since 0.0.19.**

```bash
invariantly analyze|propose|link|init [dir] --scope <dir>
invariantly apply [draft] --scope <dir>
```

In a large repository, `--scope <dir>` points an agent command, and the `apply` that follows it, at one directory, for example one package. That directory takes the place of the work-tree root: its `invariants.yaml`, drafts, temporary files, tests and sources are used, and nothing above or beside it (rule INV-34). Without `--scope`, or when it names the work-tree root, every command works exactly as described in its own section.

```bash
cd my-repo
npx @invariantly/cli init --scope packages/a                  # creates packages/a/invariants.yaml
npx @invariantly/cli check packages/a/invariants.yaml         # check takes the file, not --scope

npx @invariantly/cli propose --scope packages/a               # later: packages/a/invariants.proposed.yaml
npx @invariantly/cli apply --scope packages/a                 # after you reviewed the draft
```

- **Which directory.** `--scope` is relative to the current directory (or absolute); `[dir]` still only says which repository to use and never changes what `--scope` means. From `packages/a`, `--scope .` selects `packages/a` and `--scope ../b` selects its sibling. It must be an existing, non-empty directory inside that work tree. A path outside it, a file, anything in `.git`, a nested git repository, or a path that goes through a symbolic link inside the work tree exits `2` before an agent starts, and nothing is written. The flag takes one directory and may be given once; `validate`, `check` and `doctor` do not accept it. [`stamp --scope`](#stamp-a-runner-report-stamp) (since 0.0.20) follows the same path rules but only records the directory, and without it records the current directory.
- **What the agent may read.** The `claude` runner starts your CLI in the selected directory, with a fixed extra instruction to read only there (`dist/prompts/scope-v1.md`; `promptVersion` gets `+scope-v1` after the task's own version). **invariantly cannot enforce that:** your CLI may still load instruction files from parent directories or read other files, and send their content to the model provider. A warning says so before every scoped run. If you need isolation, use a separate checkout that holds only that directory. With `analyze --runner local`, invariantly's own tools refuse every path outside the directory, and the plan of `--passes` covers only its files.
- **What the agent does not see.** Promises stated only in a parent README or a shared document are not in scope. Add those rules yourself, or keep them in a registry at the root.
- **Paths.** `source` values, test identifiers and `contract_paths` in `packages/a/invariants.yaml` are relative to `packages/a`.
- **Drafts are bound to their directory.** A draft written with `--scope` carries one extra line, `draftScope: "packages/a"`. Keep it. `apply` merges such a draft only with the same `--scope`; renamed, copied to the root, or offered to another package, it is refused with exit `1`, nothing is written, and the message names the right command. `apply` never copies the line into `invariants.yaml`. It prevents mistakes, not someone who edits the line. Until it is applied, a scoped rules draft is not a registry, so `validate` refuses it; a version of invariantly without `--scope` refuses it too. A draft you wrote by hand needs no such line.
- **`apply --scope`.** Looks for the default drafts, the registry and linked tests only in the selected directory. A `[draft]` you name is relative to the current directory, as always, and must lie inside the selected one; a draft or registry that is a symbolic link is refused.
- **If the directory is replaced during a run** (for example by a branch switch), the command stops with exit `2` and writes and deletes nothing through the new path; `init`, once its first write is done, keeps the rules and warns. A stopped `apply` can leave its `.invariants.yaml.apply.tmp` in the directory that was replaced; it says so, and you delete that file yourself. This guards against accidents, not against a program racing the last system call: use a checkout you trust.

### Several registries in one repository

Keep one registry per package, in directories that do not contain each other, and check each by its file name:

```bash
npx @invariantly/cli check packages/a/invariants.yaml --base main
npx @invariantly/cli check packages/a/invariants.yaml --report reports/a.json --require-execution
npx @invariantly/cli check packages/b/invariants.yaml --base main
```

- **Ids are per registry.** Both packages may have an `INV-01`; each `check` scans only below its own registry.
- **Avoid a registry above another one.** `check` on a parent directory still scans the packages below it, so a marker `[INV-01]` in `packages/a` counts for the parent's own `INV-01`, or is reported there as naming no rule. `--scope` does not change that.
- **Reports.** Run `check --report` once per package, with every shard of that package. Test files in a report must be relative to the package or absolute below it; for a report written elsewhere, name the package there: `--report-root /ci/tree/packages/a`. Paths relative to the repository root (`packages/a/test/x.test.ts`) do not match; configure the test runner to run in the package. A sibling's report with the same relative paths can match by mistake, so pass only the package's own, and let the check see a mistake: [`stamp`](#stamp-a-runner-report-stamp) each report in its package (or with `--scope packages/a`) and check with `--require-provenance`, which refuses a report of another directory (since 0.0.20). Provenance does not catch a registry above another one: `packages/b`'s report also belongs to a registry at the root or in `packages`.
- **CI.** One step of [the GitHub Action](github-action.md#several-packages) per package. There is no combined result.
