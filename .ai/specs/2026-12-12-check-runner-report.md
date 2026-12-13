# `check --report`: read a test-runner report and tell *linked* from *executed*

Extends: .ai/specs/2026-12-12-link-tests-to-rules.md
Extends: .ai/specs/2026-12-06-check-pytest-markers.md
Extends: .ai/specs/2026-12-06-github-action-check.md

Source: issue #79. Design authority: D23, D27, D32, R03, R09 (planned), Q14 (open), A08 in `.ai/specs/product-brief.md`; `BACKWARD_COMPATIBILITY.md` §2–§4 and §7; `AGENTS.md`; the merged code (`check.ts`, `index.ts`, `action/run.mjs`; INV-05 to INV-10). Related: #28 (vitest include/exclude), #29 (planted-violation self-test), #30 (changed marker-test body).

**Status: design only. No source change, no contract path touched by this PR.** The owner answered Q1–Q6 on 2026-12-12, each as recommended, and decided Q13 the same day (*Owner answer* column); phase 1 is unblocked. Q7–Q12 are non-blocking and still open; the design follows their recommendation. The implementation touches contract paths and the `--json` shape, so each implementation PR is a `contract-change` PR that a maintainer approves.

## 📝 Owner answers (2026-12-12) and open questions

The owner answered the blocking questions Q1–Q6 on 2026-12-12, each as recommended, and decided Q13 the same day; the answer is at the start of the second column, and the design below follows it. Q7–Q12 are non-blocking and still open: the design follows the recommendation until the maintainer says otherwise.

| # | Question | Owner answer (recommendation, if still open) | Consequence | Why it was the maintainer's call |
|---|---|---|---|---|
| Q1 | **Exit code.** When `--report` is given, does a rule that is linked but **not executed** (within a report's scope, see *Scope*) make `check` exit `1`? | **Answered: yes, exit 1.** Detail (as recommended): **Yes.** INV-08 gains a clause that applies only when at least one `--report` is given. | `--report` turns the static gate into an executed gate in CI. Without the flag nothing changes. Rules outside every report's scope never fail (they are *not covered by a report*). A user who passes only some of a CI's reports (one shard, one of two pytest jobs) can get a false red; *Scope* and the docs say to pass all of them. | `BACKWARD_COMPATIBILITY.md` §2 lists "reusing `1` for a new condition" as breaking. The recommendation reads it as one more case of "check failed", reachable only through a new flag, so no existing invocation changes (the same reading the owner accepted for broken registry links, D32 / link spec Q3). The alternative (warn only) is safe but changes nothing in CI. |
| Q2 | **Names.** Flags and new `--json` fields. | **Answered: accepted as proposed.** Detail (as recommended): Flag `--report <path>`, repeatable, and `--report-root <dir>`, repeatable, for a runner whose paths start elsewhere (see *Mapping*; only valid together with `--report`). `--json` (additive, `schemaVersion` stays `1`, every new field present **only** when `--report` is given): top-level `reports[]`, `notExecuted[]`, `ruleFacts[]`; on `links[]` entries `execution` and `deselected`; new `warnings[].code` values. Exact shapes under *`--json`*. The field name `verified` inside `ruleFacts[]` is reserved for R09 and not emitted. | One flag name to document in `--help`, `docs/commands.md` and §4. Fields absent without `--report` keep today's document byte for byte. | The flag and the JSON fields become §3/§4 surfaces that are hard to rename later. |
| Q3 | **Failed counts as executed?** Does a linked test the report shows as *failed* count as executed? | **Answered: yes, with a warning.** Detail (as recommended): **Yes.** Pass or fail is the test job's business. `check` adds a `report-test-failed` warning so the reader sees it. A JUnit `<error>` (setup or teardown error: the body may not have run) does **not** count as executed. **Known limit:** vitest reports a failing `beforeEach`/`beforeAll` hook as `failed` on the test, and its reports do not say whether the body ran, so such a test counts as executed. That false evidence can only appear in a run whose test job is red. | A red test job and a green `check` can coexist; that is correct, because `check` answers "was the guarding test selected and attempted", not "is the code right". Counting `<error>` as not executed can turn `check` red for a fixture error; that is the conservative reading where the format allows it. | It decides what *executed* promises (D27 vocabulary). The alternative (`failed` = not executed) makes `check` duplicate the test job's verdict. |
| Q4 | **Report evidence can count a statically deselected test** (the pilot case). A linked pytest test that the static scan treats as deselected by the `-m` in `addopts`, but that a report shows as executed: does it count for the rule? | **Answered: yes, selection only.** Detail (as recommended): **Yes, but only for tests made inactive by run selection** (today: pytest `-m` deselection in `addopts`). A test skipped **in its source** (`skip`, `todo`, `xfail`, skipped suite, no body, `.skipIf(true)`) is never upgraded; a report that shows it as run gives a `report-contradicts-source` warning instead. Without a report nothing changes. | The pilot's integration-only rules become covered when the integration job's report is passed. INV-07 and INV-08 gain a clause: with a report, "active" also means "deselected by selection but executed in a report". The narrowing protects against a stale report quietly reviving a test someone skipped on purpose. | It changes what counts as coverage (INV-07, INV-08), the central promise of `check`. The maintainer's starting position was an unrestricted *yes*; the narrowing is this spec's challenge. |
| Q5 | **Measurement before implementation?** D32 gated `link` on a hand measurement. Is one required here? | **Answered: no gate; pre-release run.** Detail (as recommended): **No gate.** `--report` is deterministic parsing, not an agent's judgement, so its accuracy is covered by fixtures. **Before the release of phase 1** (which brings the false-red risk), and again before phase 2's, the maintainer runs the built command on the first pilot repository's real CI reports and records numbers only (see *Pre-release run*). **Phase 1 run 2026-12-12: target met** (zero rules wrongly reported as *not executed*), see `.ai/specs/research/2026-12-12-check-report-prerelease-run.md`. | Implementation can start (Q1–Q6 answered 2026-12-12). Each of those releases needs one recorded run with zero rules wrongly reported as *not executed*. | D32 set the precedent of measuring first. Whether a deterministic feature needs the same is the owner's call. |
| Q6 | **#28.** Does this replace #28 (static reading of vitest `include`/`exclude`)? | **Answered: close #28 when phase 1 ships.** Detail (as recommended): **Yes: close #28 as covered when phase 1 ships.** A vitest config is code; reading it statically handles only literal arrays (INV-05 forbids running it). A report is the ground truth. For local runs, the docs show `vitest run --reporter=json --outputFile=…` followed by `check --report`. Reopen if users ask for the warning without a report. | No second, partial mechanism for the same gap. Locally, without a report, a vitest file outside `include` still counts as coverage (today's documented limit). | #28 is an open proposal with its own owner questions; closing it is a scope decision. |
| Q7 | *Non-blocking.* **Unit of scope.** Per test-file family (Python / JavaScript), or per test file present in a report? | **Per family**, inferred from content (see *Scope*). | A file excluded by vitest `include` is absent from the report, so a per-file scope would call it *not covered by a report* and never catch the #28 case. Cost: every report of a family must be passed (all shards, all pytest jobs). | Changes which mistakes are loud. |
| Q8 | *Non-blocking.* **XML parser.** New runtime dependency, or a small hand-written parser? | **Hand-written**, accepting only the subset JUnit files use (elements, attributes, text, CDATA, comments, processing instructions, the five predefined entities and numeric character references), rejecting any `<!DOCTYPE` with exit `2`. | No new dependency (AGENTS.md: ask first), no entity expansion or external entity attack surface. About 200 lines and their tests. | Adding a runtime dependency needs a maintainer. |
| Q9 | *Non-blocking.* **Upgrades beyond `-m`.** Should a report also count a linked test in a file outside the static test set (outside `testpaths`, under `norecursedirs`), or Python tests whose coverage is withheld because of an unsupported `-m`? | **Not in the first cut.** Only tests the scan found and indexed can be matched. | A CI job that runs `pytest tests/integration` outside `testpaths` gains nothing yet; the link stays `link-outside-test-set`. | Widens what a report can turn green; same direction call as Q4. |
| Q10 | *Non-blocking.* **`.each` / `.for` titles.** vitest reports expanded names (`adds 1`), the scan knows the template (`adds %i`). | **Phase 4**, with a template matcher (see *Mapping*). Until then such a test is `unmatchable`: no evidence either way, never a failure. **Implemented 2026-12-13 (phase 4 PR, unreleased).** | A rule guarded only by `.each` tests is *not covered by a report* until phase 4. | Narrow and reversible. |
| Q11 | *Non-blocking.* **Limits.** | 64 MiB per report file, at most 32 `--report` flags, XML nesting depth 64. Over a limit: exit `2`. | A large monorepo's vitest JSON fits; a runaway file is refused. | Numbers are a guess; easy to raise. |
| Q12 | *Non-blocking.* **Place in the roadmap** (0.1 or Later), next to Q14 (verify step). | **0.1**, after registry links (shipped in 0.0.7). It closes the A08 gap that D23 counts against `check` ("catches promise violations that pass existing CI") without touching R09. | — | Scope sequencing is the owner's. |
| Q13 | **A report that maps nothing.** A report has at least one entry, but no entry maps to a scanned file. Warning with exit `0`, or report error? | **Answered: owner decision 2026-12-12: exit `2`.** The error names the report, its number of entries and a hint to check `--report-root`. A report with **zero** entries stays valid and puts nothing in scope (warning `report-empty`). An *entry* is a vitest JSON `testResults` element or one of its `assertionResults`, or a JUnit `testcase`. A JUnit pytest entry without a `file` attribute maps to a scanned file only through its key matching a scanned test. | A mis-set root (a container path, a Windows path, a runner root below the registry) can no longer switch the gate off silently in CI: with a warning, every rule of that family would be *not covered by a report* and `check` would stay green. A report whose tests all lie outside the scan (another package's report; an integration job whose files are outside `testpaths`, which Q9 leaves out) is also exit `2`: it carries no usable evidence, and the user removes it or fixes the root. | It turns a case the earlier draft treated as data into a failure of the job. |

## 📝 Amendments (2026-12-13, owner-approved)

Approved by the owner on 2026-12-13 for the phase 3 PR. Each change below is also marked *Amended 2026-12-13, owner-approved* where it applies in the text.

- **A1. Conflicting results.** When the reports passed to one `check` run contain both a passed and a failed (or JUnit `<error>`) entry for the same linked test, the link's `execution` stays `passed` (unchanged), and `check` adds a warning with the new code `report-test-conflict` naming the test and the reports that disagree. The exit code is unchanged. `warnings[].code` is an open enum, so this is compatible (`BACKWARD_COMPATIBILITY.md` §3).
- **A2. Unmatchable links are visible.** The human output of `check --report` and the Action summary state the number of active links whose `execution` is `unmatchable`, next to the executed-rules line, for example `43 linked tests could not be matched to a report entry`. No new exit code. On this repository the number is not zero (`.each` tests, until phase 4) and the dogfooding step shows it.
- **A3. Same-run reports.** `docs/github-action.md` and `docs/commands.md` say plainly: pass only reports produced by the same workflow run on the same commit; evidence is combined across reports, so a stale report can hide a test that no longer runs; write reports to a per-run location (for example `$RUNNER_TEMP`) and move them between jobs only as artifacts of the same run. Documentation only.

## 📝 TLDR

A green `invariantly check` today proves a rule has an **active linked test in the source** (D27: *linked*). It cannot see whether the test runner actually collected and ran that test: vitest `include`/`exclude`, runtime skips, `ctx.skip()`, pytest `-m` deselection all break that silently. This spec proposes a future, optional `check --report <path>` (repeatable) that reads a vitest JSON or JUnit XML report produced earlier in CI, matches its entries to linked tests through the existing test identifier `<file>::<name>`, and reports per rule a second fact, *executed*, next to *linked*. With the flag (Q1), a rule linked but not executed fails `check`. Without the flag, `check` behaves exactly as today, byte for byte. invariantly still runs nothing: it only reads the files named on the command line.

## 📝 Problem Statement

- **The static scan guesses what the runner will do.** The scan reads test files as text (INV-05). It models skip markers, `.skipIf(true)` and a subset of pytest configuration, but runtime conditions (`skipIf(cond)`, `runIf(process.env.CI)`, `skipif`), `ctx.skip()`, `pytest.importorskip`, conftest hooks, command-line options and vitest's `include`/`exclude` are invisible to it (`docs/format.md`, *Known limits*). Each turns a covered rule into a promise no test checks, while `check` stays green. That is the false sense of safety A08 names.
- **Evidence, numbers only:**
  - **First pilot repository.** In the D32 link measurement (run 1), 16 of 104 proposed links pointed at tests deselected by the project's pytest `addopts` (`-m "not integration"`-style selection), and 5 of the 6 rules left uncovered had only such tests. The owner reports that CI runs those tests in another job. The static scan cannot know that, so these rules can never count as covered today, although the tests run in CI on every change.
  - **External review finding.** An external review of 0.0.7 on 2026-12-12 found that a vitest `include` that leaves out the linked test's file still gives `check` exit `0`; the test never runs. The maintainer reproduced it on `main` the same day. Issue #28 describes the same gap. Separately, `.ai/specs/research/sources/2026-12-06-private-training-materials-a01.md` records a coverage rule declared in agent instructions while the test configuration excluded several files (a broken path pattern, a missing entry), and recommends checking that marker tests are inside vitest's collected set.
  - **Issue #28** asks for a static reading of vitest's collected set; that reading can only handle literal config arrays.
- **Why a report, not a better scanner:** the runner already knows what it collected, skipped and ran, and writes it to a file in standard formats. Reading that file keeps INV-05 and INV-06 intact (no code run, no network, no AI) and replaces guesses with observations.
- **Evidence limits:** one pilot repository, one external review. Nobody has measured how many rules in real repositories are linked but not executed. The pre-release run (Q5) records that number for the pilot.

## 📝 Proposed Solution

### Input

`invariantly check [file] [--json] [--base <ref>] [--report <path>]…`

- `--report <path>` may be given up to 32 times (Q11). Paths are resolved against the current directory, like `[file]`. No glob is expanded by invariantly. The same path given twice is read once.
- `--report-root <dir>` (repeatable, Q2) declares where the runner's paths start when that is not the registry's directory (see *Mapping*). Given without any `--report`: exit `2`.
- `--report` combines freely with `--json` and `--base`. Reports never affect the contract-change report (INV-09 unchanged).
- **Order of work:** usage errors (exit `2`) → read the registry (missing: `2`) → **read and parse every report** (any report error: `2`, whatever the registry's validity) → validate the registry (invalid: `1`, report facts empty) → scan → match → **a report that has at least one entry but none that maps to a scanned file: `2`** (Q13; evaluated only with a valid registry, because it needs the scan) → result.
- **Without `--report`:** no report code path runs, no new field, warning or line appears, and stdout, stderr and exit code are identical to today's (INV-23, characterization tests in phase 1, step 1).

### Reading a report: untrusted data

A report is data written by the repository's own CI. invariantly treats it as untrusted:

- `stat` the path. Not a regular file (directory, FIFO, device): exit `2`. Larger than 64 MiB: exit `2` without reading. Read at most 64 MiB + 1 byte, so a file growing during the read is refused too.
- Decode as UTF-8 (a leading BOM is skipped). Invalid UTF-8: exit `2`.
- **Format is detected from content, never from the file name** (`.json`, `.xml` mean nothing):
  - first non-whitespace character `{`: parse as JSON (`JSON.parse`). It is a **vitest JSON report** when the top level is an object with a `testResults` array; each element must be an object with a string `name` and an `assertionResults` array whose elements have an `ancestorTitles` string array, a string `title` and a string `status`. Jest's `--json` output has the same shape and is read the same way (family JavaScript). Any other JSON: exit `2` (`unrecognised JSON report: no testResults array`).
  - first non-whitespace character `<`: parse as XML with the hand-written subset parser (Q8). It is a **JUnit report** when the root element is `testsuites` or `testsuite`. Any `<!DOCTYPE`, an undefined entity, unbalanced tags, nesting deeper than 64, or another root element: exit `2`.
  - anything else: exit `2` (`unrecognised report format`).
- A shape error deeper in the file (a `testcase` without `name`, a non-string `status`) is a file error, exit `2`, naming the report and the location (`report.xml: testcase 412: missing name`). A malformed report is never skipped silently.
- **No path named inside a report is ever opened, `stat`'ed or resolved against the file system.** `testResults[].name`, JUnit `file` and `classname` are compared as strings against the paths the scan already found. The registry's directory is turned into an absolute path with `path.resolve` (string operation, no `realpath`), and `--report-root` values are strings, never `stat`'ed.
- **Nothing is executed and nothing is fetched:** no reporter module is loaded, no network call is made (INV-05, INV-06 unchanged; INV-23 new).

### Mapping a report entry to a test identifier

A match needs a scanned test: report evidence attaches only to tests the static scan found and indexed (`TestIndex`, the same index registry links resolve against). Report entries for tests not linked to any rule are counted and otherwise ignored.

**Path normalisation** (applied to every path taken from a report): `\` → `/`; collapse repeated `/`; drop `.` segments and a leading `./`; Unicode NFC; case-sensitive. A path with a `..` segment is not normalised further and maps to nothing.

**Report roots** (where the runner's paths start). By default there are two: the registry's absolute directory, for absolute paths, and the registry's directory itself (empty prefix), for relative paths. `--report-root <dir>` (repeatable, Q2) adds one more each time: an absolute prefix as it appears in the report (`/__w/repo/repo` for a container job, a self-hosted runner's workspace), or a directory relative to the registry's directory where the runner's root is (`backend`, when pytest's rootdir is `backend/` below the registry). The roots apply to every report. **No root is ever guessed**: an earlier draft matched path suffixes against the scanned files, and a review showed that this invents evidence (a report entry from `packages/b/` mapping to a same-named file under the registry in `packages/a/`, or an unscanned `services/b/tests/test_api.py` matching a scanned `services/a/…` key).

**Path mapping** (a report path `P` to a scanned file `rel`, a pure function of strings):

1. Absolute `P`: for each absolute root `A`, if `P` starts with `A/`, the rest is a candidate `rel`. Relative `P`: for each relative root `d` (including the empty one), `d/P` is a candidate `rel`.
2. Keep the candidates that are scanned files of the entry's family. Exactly one: mapped. None: the entry is **unmatched** (counted per report in the `report-entries-unmatched` warning, which names the first five; *Amended 2026-12-13, external review of 0.0.10*). When no entry of a report with at least one entry maps, the report is an error, exit `2` (Q13). Several (two roots both fit): **ambiguous**, the entry is attributed to nothing and a `report-entry-ambiguous` warning names it. Attributing nothing can only lose evidence, never invent it.

**vitest JSON entry** (`testResults[i]`, `assertionResults[j]`): path = `testResults[i].name` mapped as above; identifier = `<rel>::` + `[...ancestorTitles, title].join(" > ")`. This is exactly the registry identifier form (`docs/format.md`, *Test identifiers*). `fullName` (titles joined by a single space) is not used, because it is ambiguous. A `testResults` element with an empty `assertionResults` (the file failed to load or collect) maps its file and contributes no executed test.

**JUnit `testcase`** (`classname`, `name`, optional `file`):

- **JavaScript entry** (vitest's JUnit reporter, and others that write the file path into `classname`): when `file` is present and maps to a scanned JavaScript test file, or `classname` maps as a path to one, the identifier is `<rel>::<name>`; vitest's JUnit reporter writes `name` as the ` > `-joined titles. Reporters that format `name` differently (for example jest-junit's default `{classname} {title}`) do not match and their entries are unmatched; not supported in the first cut.
- **pytest entry** (everything else): pytest writes `classname` and `name` from the node id by a fixed rule (`mangle_test_address`): the node id is split at the first `[`; the part before is split at `::`; in the first part `/` becomes `.` and a trailing `.py` is removed; `classname` = all parts but the last joined by `.`, `name` = last part plus the `[…]` suffix. invariantly computes the **same key from each scanned pytest test's identifier** and compares `(classname, name without its [...] suffix)` with it. It does not try to split a dotted `classname` back into directories and classes, which would be ambiguous.
  - **Example:** scanned `tests/api/test_orders.py::TestShip::test_unpaid` → key `("tests.api.test_orders.TestShip", "test_unpaid")`. The report entry `classname="tests.api.test_orders.TestShip" name="test_unpaid[eur-0]"` matches.
  - **Parametrised tests:** the suffix from the first `[` of `name` is removed before comparing (a pytest function name cannot contain `[`). Each executed case counts as the function; **one executed case is enough**. Cases that are skipped while another runs: the function is executed.
  - **Rootdir below the registry's directory:** the key is computed from `rel` with each relative root removed from its front (with `--report-root backend`, `backend/tests/test_a.py` also gives the key `tests.test_a`; without it, only `backend.tests.test_a`). A report key that matches exactly one scanned test is mapped; one that matches several (`tests/a/b.py::test_x` and `tests/a.py::b::test_x`, both giving `tests.a.b` + `test_x`) is ambiguous (warning, no attribution).
  - **`file` attribute** (present with `junit_family=xunit1`, absent with pytest's default `xunit2`): when present it must map to the same scanned file as the key; otherwise the entry is unmatched.
  - **`junit_prefix`** (pytest option that prefixes `classname`) is not supported; such entries are unmatched, and a report in which no entry maps is a report error, exit `2` (Q13).
- **Status of a `testcase`:** a `<skipped>` child → `skipped` (pytest writes xfail as skipped); a `<failure>` child → `failed`; an `<error>` child → `error` (Q3: not executed); no such child → `passed`.

**vitest JSON status:** `passed` → passed; `failed` → failed; every other value (`skipped`, `pending`, `todo`, `disabled`, and any value invariantly does not know) → not run. Unknown values are not run on purpose: a future status can only cost evidence.

**Tests that cannot be matched (`unmatchable`):** a vitest test whose title or a suite's title is not a string literal (no identifier, `docs/format.md`), and, until phase 4 (Q10), a test created by `.each` / `.for`. Phase 4: the scanner records `each: true`; the template title is turned into an anchored pattern in which each vitest placeholder (`%s %d %i %f %j %o %O %#`, `$name`, `$name.path`) matches one or more characters and `%%` matches `%`; a report entry is attributed to the `.each` test only when it matches exactly one scanned test's pattern in that file and suite chain and no literal title matches it exactly. *As implemented (2026-12-13):* the pattern is matched level by level (a vitest JSON entry gives each level; a JUnit name is split at ` > `); "exactly one" is checked against a generous reading of every other `.each` test, every test whose title is not a whole string literal, every test in a helper, loop or arrow expression (with any outer levels); a file where the runner is used other than as a direct callee (rule A, bound to the names the file imports from the runner, or the fixed global names in globals mode) or reached dynamically (rule B) attributes no template; a file that imports any non-built-in, non-runner module attributes no template with a level whose literal text is only whitespace and punctuation (rule C; owner decisions 2026-12-13, review round 3) (any `%x` or `$…` may be a placeholder, also after `%#`, placeholders may be empty, `%%` may be followed by a case value as vitest 5.1 renders it, an unreadable title matches anything, both after NFC and as written), so a pattern that also fits another scanned test never attributes; a literal test and an `.each` test with the same title stay ambiguous; *Amended 2026-12-13, external review:* the rule that a literal title always wins over a template is replaced: an entry whose title exactly equals a literal test's title is attributed to that test only when no other scanned test in the same file could also have produced it, under the same generous reading (an `.each` / `.for` template in the same suite chain, a test with an unreadable title, a floating test), also in a file blocked by rules A or B; otherwise the entry is ambiguous, supplies no evidence to either test, and gives `report-entry-ambiguous` naming both declarations (`file:line`). Reproduction: `it.skipIf(disabled)("refund 1", …)` next to `it.each([1, 2])("refund %i", …)` made the link to `refund 1` `passed` from the `.each` case's pass; it is now `unmatchable` (rule `unknown`, exit `0`, with the warnings). Users avoid the ambiguity with distinct titles or separate `describe` blocks. A literal title with no fitting competitor is attributed as before; a template to which no entry is attributed stays `unmatchable`, never `absent`; matching uses `startsWith` / one `indexOf` per part / `endsWith` on the literal parts: no backtracking, no regular expression over report text. **Known limit (owner decision 2026-12-13):** a test registered by an imported helper is invisible to the scan, and its report entry can count for a template with literal text that it fits in the same file and suite chain, exactly as it already can for an identical literal title. *Amended 2026-12-13, external review of 0.0.10:* for an identical literal title the limit is narrowed by report evidence, not by more scanner rules. Within one file record (one vitest/jest JSON `testResults` item; one JUnit `<testsuite>`), the entries a literal JavaScript test takes are grouped by their full title chain; when a group holds more entries than the scan has declarations able to produce that title, and mixes executed entries (passed, failed, JUnit `<error>`) with not-run entries (skipped, pending, todo, any other status), the whole group is ambiguous: no evidence to any test, and one `report-entry-ambiguous` warning names the numbers of entries and declarations, the declarations' `file:line`, and that a test registered outside the file may share the title. Reproduction (real vitest 5.1.2): `it.skipIf(disabled)("refund 1", …)` plus `addCase()`, an imported helper registering a passing `it("refund 1", …)`, gave the link `passed` (rule executed, exit `0`, no warning) in JSON and JUnit form; it is now `unmatchable` (rule `unknown`, exit `0`, one `report-entry-ambiguous` warning and the link's `report-test-unmatchable`). A surplus group whose entries all ran keeps its evidence (the scanned test ran or has a twin that ran); a group whose entries all did not run stays skipped; a group no larger than the declarations is unchanged. Verified with vitest 5.1.2: `retry` and `repeats` give one entry per test in both reporters (JUnit lists each failed attempt as another `<failure>` in the same `<testcase>`), and a file run in two `projects` gives two file records with no project name, so none of them forms a group; recorded fixtures in `packages/cli/test/fixtures/reports/vitest/surplus/`. Pytest entries are never grouped (parameter suffixes are legitimate repeats). The helper limit now applies to a literal title only when the hidden test's entry cannot be told apart (both ran, or the scanned test has no entry of its own in that record), and to templates. In the same amendment, `report-entry-ambiguous` is emitted once per report, file and title with the number of entries, and `report-entries-unmatched` names the first five unmatched entries (file and title, JSON-quoted with C1 controls and direction marks escaped, each cut to 160 code points) and `and N more`. *Amended 2026-12-13, external review of 0.0.11:* the template half of the helper limit is narrowed by the same report evidence. Within one file record, the entries attributed to one `.each` / `.for` template are grouped by their exact rendered title chain (the JSON `ancestorTitles` and `title` as written; the JUnit name); the count is not used (`it.each([1, 1])` legitimately repeats a rendered title). A rendered title with both executed and not-run entries is ambiguous: those entries supply no evidence, and one `report-entry-ambiguous` warning says that the same rendered title was both run and not run for the template, gives the template's `file:line`, and says that a test registered outside the file may share the title. Entries with the template's other rendered titles keep their evidence. When some of a template's entries were dropped this way and no remaining entry of it ran (in any report), the link is `unmatchable`, not `skipped` (decision of this amendment: a dropped pass may have been the template's own, so `skipped` with exit `1` would claim more than the report shows). Reproduction (real vitest 5.1.2): `it.skipIf(disabled).each([1, 2])("refund %i", …)` plus `addCase()` registering a passing `it("refund 1", …)`: report `refund 1` skipped, `refund 2` skipped, `refund 1` passed; the link to `refund %i` was `passed` (rule executed, exit `0`, no warning) in JSON and JUnit form and is now `unmatchable` (rule `unknown`, exit `0`, one `report-entry-ambiguous` and the link's `report-test-unmatchable`). Unchanged: `it.each([1, 1])` both passed `passed`, both skipped `skipped`; one case passed and another rendered title skipped `passed`; the control with `it("smoke")` instead of the helper `skipped` (exit `1`). Verified with vitest 5.1.2 (fixtures `each.*` and `each-projects.*` in the same directory): `retry` and `repeats` give one entry per case in both reporters, and a template run in two `projects` gives one file record per project, so none makes a rendered title ambiguous. The remaining limit: when the scanned test produced no entry of its own in that file record (for example it sits in a branch that did not run) and a test registered outside the file reports the same title, the report cannot tell them apart and the link can be `passed`; users put helper-registered tests in their own `describe` block. Also in this amendment: `report-entry-ambiguous` warnings are grouped by the full file, title and reason, never by the cut display text (two titles with a common 160-code-point prefix gave one warning), and a cut text in `report-entry-ambiguous` and `report-entries-unmatched` shows its first 120 code points, `…`, and its last 40, so case parameters stay visible. **Known limit (review round 3):** with vitest globals enabled, a file that imports some runner names can still use another, un-imported runner name as a global value or call it with a title the scan cannot read; the scan treats that name as an ordinary identifier and does not see it. A local that shadows an imported runner name blocks the file (no scope tracking; evidence lost only). A `$0`-style positional placeholder is not in the documented list, so such a template stays `unmatchable`.

### Scope: what a report can speak for

A report speaks only for the tests it could have contained. Scope is **per family** (Q7): *Python* (files the scan reads as pytest) and *JavaScript* (`*.test.*` / `*.spec.*` files).

- A family is **in scope** when at least one entry of at least one report maps to a scanned file of that family (a file, not necessarily a test: a vitest file that failed to load counts). Scope is the union over all reports.
- A report with **zero entries** (an empty run) is valid: it puts nothing in scope and gives a `report-empty` warning.
- A report with **at least one entry, none of which maps** to a scanned file, is a report error, exit `2` (Q13): `report.xml: 1,204 entries, none maps to a scanned test file; check --report-root (the runner's paths may start elsewhere)`. A mis-set root must not switch the gate off silently.
- **Several reports are a union:** an executed entry in any report wins. Pass every shard's report (vitest `--shard`) and every job's report (a unit and an integration pytest job). A missing one makes its tests *absent*, which fails `check` under Q1. The docs and the Action example say so.
- **Consequence:** passing only a pytest JUnit report never touches rules whose linked tests are all vitest tests: they are *not covered by a report*. A vitest file left out by `include` is in the JavaScript family, so it is in scope and *absent*, which is the #28 case.

### The execution state of one linked test

Computed only with `--report`, for each test linked to a rule (by marker or registry link) that the static scan counts as active, or as inactive **only** through run selection (pytest `-m` in `addopts`; Q4):

| `execution` | Meaning | Executed |
|---|---|---|
| `passed` | at least one matching entry passed (when another entry for the same test failed or had a JUnit `<error>`, also a `report-test-conflict` warning; *Amended 2026-12-13, owner-approved*, A1) | yes |
| `failed` | no entry passed, at least one failed (warning `report-test-failed`, Q3) | yes |
| `skipped` | matching entries exist, none passed or failed (skipped, pending, todo, disabled, JUnit `<error>`) | no |
| `absent` | the family is in scope, no entry matches | no |
| `out-of-scope` | no report covers the family | unknown |
| `unmatchable` | the test has no usable identifier (non-literal title; `.each` until phase 4), or every matching entry was ambiguous | unknown |

Tests skipped in their source (`skip`, `todo`, `xfail`, skipped suite, no body, `.skipIf(true)`, `.runIf(false)`) get no `execution` and play no part: they are already not coverage. A report entry showing such a test as passed or failed gives `report-contradicts-source` (most likely a stale report, or a scanner limit), and the test still does not count.

### Per-rule facts

For every rule, with `--report`:

- **linked**: today's result (an active test linked by marker or registry link), **plus** (Q4) a linked test inactive only through run selection whose `execution` is `passed` or `failed`. Without `--report` this is exactly today's result.
- **executed**:
  - `yes`: at least one test counted under *linked* has `execution` `passed` or `failed`;
  - `no`: not `yes`, the rule is linked, and **no counted test is `out-of-scope` or `unmatchable`** (every counted test is `skipped` or `absent`: all available evidence says none ran). This one sentence is the definition used everywhere in this spec, in the Delta and in the proposed rule texts;
  - `unknown`: not `yes`, and at least one counted test is `out-of-scope` or `unmatchable`. Shown as *not covered by a report*: neither executed nor a failure. A rule mixing an `absent` pytest test with an `out-of-scope` vitest test is `unknown`, because the vitest test may have run.
  - A rule that is not linked has no executed fact (it is already `untested`).
- **verified**: **reserved** for R09. Not designed here, not emitted. Q14 (how the registry records linked versus verified, and how verify is named) stays open.

### Exit codes (Q1)

With at least one `--report`: `0` when today's conditions hold **and** no rule has executed `no`; `1` when any of today's conditions fails **or** a rule has executed `no` (`ok` is then `false` in `--json`, and the human summary's problem count includes the not-executed rules, so the count matches the exit code); `2` for usage or file errors, now including any report that is missing, unreadable, too large, of an unrecognised format or malformed, and a report that has at least one entry but none that maps to a scanned file (Q13). Without `--report`: unchanged.

### `--json` (Q2)

`schemaVersion` stays `1`. Every field below is present **only** when `--report` is given; without it the document is byte-identical to today's.

- `reports[]`: one per distinct report path, in command-line order: `{ "path": string as given, "format": "vitest-json" | "junit", "families": ["python" | "javascript"], "entries": number, "matched": number, "ambiguous": number }`. `format` and `families` are open enums.
- `links[]` entries gain `execution` (the table above; open enum) on every link that has one. With `--report`, marker links to tests deselected by the pytest configuration are listed too (today they are omitted), with `active: false`, `deselected: true` and their `execution`. Registry-linked deselected tests already appear with `active: false`; they gain `deselected: true`.
- `notExecuted[]`: `{ "id", "path" }` (path: `/rules/<i>`), the rules with executed `no`, in registry order. This is the failure list, like `untested[]`.
- `ruleFacts[]`: one per rule in registry order: `{ "id", "path", "linked": boolean, "executed": "yes" | "no" | "unknown" | null }` (`null` when not linked). The key `verified` is reserved for R09.
- `ok` is `false` when `notExecuted[]` is non-empty, as for `untested[]`.
- `untested[]` keeps its meaning, with *linked* as defined above: a rule upgraded by Q4 leaves `untested`. `untested[].skipped` is computed exactly as today, with or without `--report`: deselected marker links made visible by `--report` do not add to it.
- `warnings[].code` gains (open enum, compatible): `report-entry-ambiguous`, `report-empty` (a report with zero entries), `report-contradicts-source`, `report-test-failed`, `report-test-unmatchable`, and `report-test-conflict` (A1, *Amended 2026-12-13, owner-approved*: a linked test with both a passed and a failed or `<error>` entry; names the test and the reports on each side). One `report-entries-unmatched` warning per report carries the count of unmatched entries (not one per entry).
- When the registry is invalid: `reports[]` is filled, `notExecuted[]` and `ruleFacts[]` are empty.
- A report that has at least one entry but none that maps to a scanned file is a report error (Q13): exit `2`, and, as for every exit-`2` file error, no result document.

### Human output

- One line per rule with executed `no`: `✖ INV-07: linked but not executed: tests/test_orders.py::TestShip::test_unpaid (absent from reports)`, listing each counted test with its state.
- One warning line per `report-test-failed`: `⚠ INV-03: linked test failed in a report: …`.
- The summary gains: `Executed: 40 of 45 linked rules; 3 not executed; 2 not covered by a report (2 reports, 1,204 entries, 1,190 matched)`.
- *Amended 2026-12-13, owner-approved* (A2): when any active link is `unmatchable`, the next line gives their number: `43 linked tests could not be matched to a report entry`.
- *Amended 2026-12-13, owner-approved* (A1): one warning line per `report-test-conflict`: `⚠ INV-03: linked test passed in a.json but failed in b.xml: …`.

### GitHub Action

- **New optional inputs `reports` and `report-roots`**: newline-separated report paths relative to the workspace, and newline-separated roots; blank lines and surrounding spaces are ignored; no glob expansion. Passed only through `env:` (`INV_REPORTS: ${{ inputs.reports }}`, `INV_REPORT_ROOTS: ${{ inputs.report-roots }}`), never interpolated into a script (INV-10). `run.mjs` adds one `--report <path>` per report line and one `--report-root <dir>` per root line.
- **Job result:** unchanged mapping (exit `1` and `2` fail the job). With reports, a rule linked but not executed fails it (Q1); a missing or malformed report, or a report that has at least one entry but none that maps to a scanned file (Q13), is exit `2`, and the summary's *could not run* section shows the CLI's message with the entry count and the `report-roots` hint.
- **Summary:** a new section *Execution (from N reports)* listing each report (`format`, `entries`, `matched`), the rules linked but not executed with their tests and states, the count of rules not covered by a report, the number of linked tests that could not be matched to a report entry (A2, *Amended 2026-12-13, owner-approved*), and failed or conflicting (A1) linked tests as notes. Without `reports` the summary is unchanged except for one line, `Execution not checked (no reports input).`, so a user who expects the check sees that it did not run.
- **Example in `docs/github-action.md`:** the test job writes reports and uploads them as an artifact; the invariantly job downloads them, or runs in the same job after the tests with `if: ${{ !cancelled() }}` so failing tests do not hide the check. Every shard's and every job's report must be passed. *Amended 2026-12-13, owner-approved* (A3): the docs say to pass only reports produced by the same workflow run on the same commit, that evidence is combined so a stale report can hide a test that no longer runs, and to write reports to a per-run location (for example `$RUNNER_TEMP`) moved between jobs only as artifacts of the same run.

## 📝 Delta

### Capability: check-runner-report

#### ADDED Requirement: Optional runner reports
The system SHALL accept `--report <path>` on `check` (repeatable), read only those files, detect vitest JSON or JUnit XML from the content, and exit `2` for a missing, unreadable, oversized, unrecognised or malformed report, and for a report that has at least one entry but none that maps to a scanned file.

##### Scenario: Malformed report
- WHEN `check --report bad.xml` names a file with a `<!DOCTYPE`
- THEN `check` exits `2`, names the file, and prints no result

##### Scenario: Report maps nothing
- WHEN a vitest JSON report with entries is written in a container (`/__w/repo/repo/…`) and `check --report` is run without `--report-root`
- THEN `check` exits `2`, naming the report, its number of entries and a hint to check `--report-root`

##### Scenario: Empty report
- WHEN a report has zero entries
- THEN it is valid, puts nothing in scope, gives a `report-empty` warning, and does not change the exit code by itself

##### Scenario: Report names a path
- WHEN a report entry names `/etc/passwd` as its file
- THEN no file outside the registry, the scanned tests, the pytest configuration and the named reports is opened, and the entry is unmatched

#### ADDED Requirement: Executed fact per rule
The system SHALL, when given reports, report per rule whether at least one linked test was executed (passed or failed) according to a report whose scope covers the test's family, and SHALL exit `1` for a linked rule with no executed test when none of its counted tests is out of scope or unmatchable.

##### Scenario: vitest include excludes the file
- WHEN a rule's only marked test is in a vitest file the runner did not collect, and a vitest JSON report is given
- THEN the rule is in `notExecuted` and `check` exits `1`

##### Scenario: Only a pytest report
- WHEN a rule is linked only to vitest tests and only a pytest JUnit report is given
- THEN the rule's executed fact is `unknown` and it does not change the exit code

##### Scenario: Deselected test executed elsewhere
- WHEN a rule's only linked test is deselected by the pytest `-m` in `addopts`, and an integration job's JUnit report shows it passed
- THEN the rule is linked and executed, is not in `untested`, and `check` exits `0` if nothing else fails

#### MODIFIED Requirement: Exit codes of `check`
The system SHALL exit `0` only when the registry is valid, every rule has an active linked test, every marker names a rule, every registry link names exactly one test, **and, when reports are given, no linked rule is not executed**; `1` when any fails; `2` for usage or file errors, including report errors.

##### Scenario: No report
- WHEN `check` runs without `--report`
- THEN stdout, stderr and the exit code are identical to the previous release on the same tree

Frozen by: `packages/cli/test/cli.test.ts` (existing `[INV-08]` cases) plus the golden-output characterization tests of phase 1, step 1.

#### MODIFIED Requirement: Coverage of a rule
The system SHALL count a rule as covered when an active test is linked to it, and, when reports are given, also when a linked test inactive only through run selection is executed in a report.

Frozen by: `packages/cli/test/check.test.ts` (existing `[INV-07]` cases).

## 📝 Architecture

```mermaid
flowchart LR
  RF[report files<br/>named by --report] --> RP[report.ts<br/>new: read, detect, parse]
  R[invariants.yaml] --> C[check.ts scan + TestIndex<br/>existing]
  RP --> M[check.ts matching<br/>new: map entries to identifiers]
  C --> M
  M --> F[execution per link,<br/>facts per rule]
  F --> I[index.ts output<br/>existing, + fields]
  I --> A[action/run.mjs<br/>existing, + reports input]
```

Takeaway: the report is a second input to the same index registry links already use. One parser module reads untrusted bytes into plain records; matching is a pure function of those records and the scan.

- **New module `packages/cli/src/report.ts`** (reading, detection, JSON shape checks, XML subset parser, normalised entries). It joins `contract_paths` and the components of INV-05, INV-06 and INV-23. Matching lives next to `TestIndex` in `check.ts`, because it needs the scan's family, deselection and source-skip facts.
- **`check.ts` change:** keep deselected pytest marker links (today dropped before `links[]`) in an internal list so they can be upgraded; emit them only with `--report`. Add to `IndexedTest` the pytest JUnit key and a separate `deselected` flag next to a `sourceActive` flag: today `active` is `t.active && !deselected` (`check.ts`, `indexPytestTests`), so the index cannot tell a source skip from a deselection, and a test that is both `@skip` and deselected must never be upgraded. Add `each` to `FoundTest` in phase 4.
- **Contract paths the implementation touches** (not this PR): `packages/cli/src/check.ts`, the new `packages/cli/src/report.ts`, `invariants.yaml` (rule changes, `contract_paths`), `action.yml`, `action/run.mjs`. Also changed, not contract paths: `packages/cli/src/index.ts` (flag, output, exit), `docs/commands.md`, `docs/format.md` (*Known limits* and a *Runner reports* section), `docs/github-action.md`, `BACKWARD_COMPATIBILITY.md` §2/§3/§4/§7, `README.md` (one line), `.github/workflows/ci.yml` (dogfooding). **Not touched:** `schema/**` and the registry format (a report is a CLI input, not a registry field), `base.ts`, `git.ts`, `validate.ts`, the runner and agent commands.

## 📝 Edge Cases & Failure Scenarios

- **Stale report** (written by an earlier commit): `check` cannot tell. A test renamed since then is `absent` (loud); a test skipped in source since then gives `report-contradicts-source` and no coverage. A test whose body changed is not detected (#30). The docs say to produce the report in the same workflow run (A3, *Amended 2026-12-13, owner-approved*: same run, same commit, per-run location, artifacts of the same run only; a stale report can hide a test that no longer runs, because evidence is combined).
- **Retries:** vitest JSON records the final status; JUnit retry plugins may write several `testcase` elements: any passed one wins. *Amended 2026-12-13, external review of 0.0.10:* vitest 5.1.2 writes one entry per test for `retry` and `repeats` in both reporters; several `testcase` elements from a retry plugin that all ran keep their evidence, and a surplus group mixing run and not-run entries is ambiguous (see *Tests that cannot be matched*).
- **A file that failed to collect** (syntax error, import error): vitest lists it with no assertions, so its tests are `absent`; pytest writes an `<error>` testcase for the module, which matches no test (unmatched), and its tests are `absent`.
- **Duplicate identifiers in the scan** (`link-ambiguous` today): entries matching them are ambiguous and attribute nothing.
- **Windows reports** (`C:\work\repo\test\a.test.ts`): `\` → `/`; mapped only with `--report-root C:/work/repo` (or when it is the registry's directory); without it, no entry maps and `check` exits `2` (Q13).
- **Report written in a container or a symlinked checkout** (`/__w/repo/repo` versus `/home/runner/work/repo/repo`): no default root fits, no entry maps, and `check` exits `2` naming the report, its entry count and the `--report-root` hint (Q13). Loud, never guessed.
- **Registry in a subdirectory of the runner's root** (`packages/a/invariants.yaml`, vitest run from the repository root): entries under `packages/a/` map by the absolute prefix; entries from `packages/b/` are outside the registry's directory and unmatched, as they should be.
- **Monorepo with two vitest projects, one report passed:** the other project's tests are `absent` → false red under Q1. Documented; pass every report.
- **Playwright `*.spec.ts`** in the JavaScript family, linked to a rule, with only a vitest report: `absent`. Pass the Playwright JUnit report too, or link only unit tests.
- **Huge JUnit with 10^6 testcases:** bounded by the 64 MiB limit; parsing is linear.
- **Report path is the registry or a test file:** read as a report and most likely rejected as unrecognised (exit `2`).
- **`--report` with `--base`:** independent; the contract-change report ignores reports.

## 📝 Risks & Impact Review

- **Forged or edited report (trust).** A report is evidence written by the user's CI, not proof. An agent that can commit a fake `report.json` and point CI at it can make *executed* green, just as it could weaken a test body (D27). Mitigations: the docs say to write reports outside the work tree (for example `$RUNNER_TEMP`) in the same run; R09 (verify) remains the answer to weak tests. Detecting a tracked report file would need git reads in plain `check`; not in the first cut.
- **False red from partial reports** (Q1, Q7). The most likely support issue. Mitigations: per-family scope, `unknown` for mixed evidence, the summary listing each report with its matched count, docs.
- **Mapping errors.** A wrong mapping could invent execution. Every ambiguous case attributes nothing; no report root is guessed (`--report-root` is explicit); matching uses identifiers built from the scan, never from a parsed dotted name; one golden fixture per reporter version.
- **Reporter format drift.** vitest or pytest may change their output. Unknown statuses are not run; unknown fields are ignored; shape errors exit `2` loudly rather than guess. Fixtures pin the versions they were generated with.
- **Exit-code reading** (Q1) and **coverage widening** (Q4): the owner accepted both directions on 2026-12-12, reading exit 1 for a not-executed rule as one more case of "check failed" under §2. The exact INV-07/INV-08 texts still need a maintainer's approval in the implementation PRs.
- **Older Action pinned with `reports:`:** GitHub warns about an unexpected input and ignores it, so execution is silently not checked. The new summary line makes the check's presence visible in new versions; `docs/github-action.md` states the minimum version.

## 📝 Decisions in play

- **Relies on:** D27 (linked ≠ verified; this adds *executed* between them without claiming *verified*), R09 and Q14 (verify: reserved field only, Q14 stays open), D23 (the value metric counts violations that pass existing CI: a never-run test is one), A08 (the gap this narrows), R03 and D13 (no AI in CI: unchanged), D32 (test identifier and registry links reused), D29 (solo builders: one flag, no config file).
- **Proposes to supersede:** nothing in the brief. Q6 proposes closing #28 (an issue, not a brief row).

## 📝 Backward compatibility

- **CLI without the flag:** unchanged output, `--json` document and exit codes (INV-23; characterization tests). §3: no field added to a no-report document.
- **New flag:** compatible under §4 (a new flag that leaves existing invocations unchanged). An older CLI given `--report` exits `2` (`Unknown option '--report'`), which is loud.
- **`--json` with `--report`:** additive fields and open-enum values only; `schemaVersion` stays `1`.
- **Exit code `1` for not executed:** reachable only with the new flag (Q1); §2's table gains the condition in the `check` column.
- **Action pinned to an older version:** has no `reports` input; see *Risks*. An Action of this version without `reports` behaves as today apart from the one summary line (summary wording is compatible under §7).
- **Registry format:** unchanged. No schema change, no `version` question.

## 📝 Proposed rules (Ask First; maintainer approval needed in the implementation PR; re-check the next unused id before committing)

- **INV-07, re-worded in phase 1** (exact text proposed): "`invariantly check` reports, in one run, every rule without an active guarding test, linked by a marker or by the rule's `tests` list (a skipped, todo or deselected test does not count), every test marker that names a rule not in the registry, every `tests` entry that names no scanned test or more than one, and, when test-runner reports are given, every linked rule none of whose linked tests a report shows as executed while every one of them lies in a report's scope and can be matched."
- **INV-07, re-worded again in phase 2** (Q4; exact text proposed): the parenthesis becomes "(a skipped, todo or deselected test does not count, except that, when test-runner reports are given, a test deselected only by the test configuration, and not skipped in its source, counts when a report shows it executed)"; the rest of the phase 1 text stays.
- **INV-08, re-worded in phase 1** (exact text proposed): "`invariantly check` exits 0 only when the registry is valid, every rule has an active test linked by a marker or a registry link, every marker names an existing rule, every registry link names exactly one existing test, and, when test-runner reports are given, no linked rule whose linked tests all lie in a report's scope and can be matched lacks a test that a report shows as executed; 1 when any of these fails; 2 for usage or file errors, including a missing, unreadable, oversized, unrecognised or malformed report, and a report with at least one entry none of which maps to a scanned test file."
- **INV-23, new** (exact text proposed): "`invariantly check` reads a test-runner report only when it is named by `--report`, opens no path named inside a report, rejects a report that is larger than 64 MiB, of an unrecognised format, malformed, declares a document type, or has at least one entry none of which maps to a scanned test file, with exit 2, and without `--report` produces the same output and exit code as if report support did not exist (`--help` text excepted)."
- **INV-10, re-worded** (exact text proposed): "The GitHub Action makes no AI call, reads no secret, passes its inputs to the CLI only through `env:`, and fails the job only when `check` fails (invalid registry, a rule without an active test, an unknown marker, a broken registry link, or, with the `reports` input, a linked rule not executed: exit 1) or on a setup or report error (exit 2), never because of a contract change."
- **INV-05 and INV-06:** statements unchanged; `packages/cli/src/report.ts` joins their `components` and `contract_paths`.

## 📝 Non-goals

- Running tests, loading a reporter, or evaluating any test configuration (INV-05).
- Coverage percentages, line or branch coverage, or timing.
- The verify step (R09): proving that a linked test fails on a planted violation (#29). Only the `verified` field name is reserved.
- Generating, editing or skipping tests (N03).
- Formats beyond vitest/jest JSON and JUnit XML in the first cut (TAP, Mocha JSON, Go `test2json`, pytest-json-report).
- Reading reports from a CI provider's API or artifact store (no network, INV-06).
- Changing `check --base` or the registry format.

## 📝 Relation to #28, #29, #30

- **#28:** covered by the per-family scope (Q6, Q7): a vitest file outside `include` is *absent*. Recommendation: close #28 when phase 1 ships.
- **#29:** fills *verified*, the reserved third fact. Independent; `--report` does not plant violations.
- **#30:** a changed test body is still not detected; a report does not help there.

## 📋 Pre-release run (Q5)

Not a gate for implementation. Before the release that ships phase 1, and again before phase 2's (only phase 2's run has the Q4 numbers):

1. In the first pilot repository's CI, take the reports of one green run on `main`: every pytest job's JUnit XML (unit and integration), and the vitest JSON if any.
2. Run the built `check --report …` once without and once with the reports, on the same commit.
3. Record, **numbers only**, in `.ai/specs/research/<date>-check-report-pilot.md` and on the issue: rules; rules linked without reports; rules linked with reports; rules upgraded by Q4; executed `yes` / `no` / `unknown`; report entries, matched, unmatched, ambiguous; wall-clock time. The owner confirms each rule reported executed `no` by looking at the CI logs; **target: zero wrongly reported as not executed.** A wrong one blocks the release until the mapping is fixed.
4. Do the same on this repository's own CI (vitest JSON), which phase 3 makes permanent.

## 📋 Phasing

- **Phase 1, reports and the executed fact** (one `contract-change` PR, `risk-high`): `--report`, `--report-root`, `report.ts` (vitest JSON + JUnit), mapping, scope, execution states, `ruleFacts`/`notExecuted`/`reports`, exit `1` (Q1), docs, INV-07 and INV-08 re-worded (phase 1 texts), INV-23. Closes the #28 case. Works without phases 2–4. Pre-release run before releasing it. If the PR grows too large, it may be split along its two motivations: 1a vitest/jest JSON (the #28 case), 1b JUnit with pytest keys (the pilot's runner); each half ships on its own.
- **Phase 2, report evidence counts a deselected test** (Q4; one `contract-change` PR): keep deselected marker links, `deselected` and `sourceActive` on `IndexedTest`, upgrade, `report-contradicts-source`, INV-07 re-worded again (phase 2 text). Closes the pilot case. Pre-release run, with the Q4 numbers, before releasing it.
- **Phase 3, GitHub Action and dogfooding** (one `contract-change` PR): `reports` input, summary section, INV-10 re-worded, this repository's CI writes a vitest JSON report and passes it.
- **Phase 4, `.each` templates** (Q10; compatible, may be dropped): scanner `each` flag and the template matcher. **Status: implemented 2026-12-13** (one `contract-change` PR, draft, unreleased; no registry rule text changed).

## 📋 Implementation Plan

### Phase 1: reports and the executed fact

1. **Characterize first.** Capture golden stdout, stderr and exit codes of `check` and `check --json` for every existing check fixture (vitest, pytest, registry links, `--base`) and assert them. They must pass unchanged at the end of every phase (`[INV-08]`, `[INV-23]`).
2. **Fixtures from real runners.** Under `packages/cli/test/fixtures/reports/`: a small synthetic project (no pilot content) with vitest and pytest tests covering pass, fail, skip, todo, `skipIf(cond)`, `ctx.skip()`, parametrised cases, a class, a nested class, a deselected integration test, and a file excluded by vitest `include`. Commit the outputs of real runs: `vitest run --reporter=json` and `--reporter=junit` (the repository's pinned vitest 5), `pytest --junitxml` with `junit_family=xunit2` and `xunit1` (pytest version recorded), a sharded vitest pair, and a run from another absolute path. A `GENERATED.md` lists commands and versions. Tests never run pytest.
3. **`report.ts`**: stat, size limit, UTF-8, detection, JSON shape checks, XML subset parser (DOCTYPE, entities, depth), normalised entries. Unit tests per error with exit-`2` messages; a fuzz-style test of truncated and random bytes (no throw other than the typed file error). `[INV-23]` tests: oversized, DOCTYPE, unrecognised, a non-empty report that maps nothing (exit `2`, message names the report, the entry count and `--report-root`), and an empty report (valid, `report-empty`).
4. **Mapping** in `check.ts`: path normalisation, report roots, vitest identifiers, pytest keys with relative roots, ambiguity. Table-driven tests from the fixtures, including the Windows-path and container-path reports (exit `2` without `--report-root`, Q13; mapped with it) and the two false-evidence cases the review found (registry in `packages/a/` with a `packages/b/` entry; an unscanned `services/b` key equal to a scanned `services/a` key): both must attribute nothing.
5. **Scope, execution states, rule facts.** Tests: pytest-only report leaves vitest rules `unknown`; excluded vitest file is `absent`; runtime skip is `skipped`; one executed parameter suffices; failed is executed with a warning; `<error>` is not executed; shards union.
6. **`index.ts`**: flag parsing (`--report` repeatable, max 32; `--report-root` repeatable, only with `--report`), order of work, human lines, summary (problem count includes not-executed rules), `--json` fields and `ok`, exit `1`. `[INV-08]` CLI tests against `dist/`: green with reports, red for not executed, `2` for each report error (including a non-empty report that maps nothing, Q13), `0` unchanged by an empty report, byte-identical without `--report`.
7. **Boundary test** (`[INV-05]`, `[INV-06]`, `[INV-23]`): with the existing fs-trace fixture, a report whose entries name absolute paths outside the tree, `..` paths and the registry itself causes no read beyond the registry, the scanned tests, the pytest configuration and the named reports; no network module is loaded.
8. **Docs and rules:** `docs/commands.md`, `docs/format.md` (*Runner reports*, *Known limits* updated), `BACKWARD_COMPATIBILITY.md` §2–§4, `--help`. `invariants.yaml` (maintainer approves): INV-07 and INV-08 re-worded (phase 1 texts), INV-23 added, `report.ts` in `contract_paths` and INV-05/INV-06 components. Run `pnpm test`, `pnpm run validate`, `pnpm run check`.

### Phase 2: deselected tests

1. Characterization: today's `links[]` omits deselected marker links; pin it for the no-report case.
2. `check.ts`: add `deselected` and `sourceActive` to `IndexedTest`; keep deselected links internally; upgrade with report evidence only when `sourceActive`; `deselected`; `report-contradicts-source` for source-skipped tests shown as run. `[INV-07]` tests: deselected + executed counts; deselected + absent stays untested; `@pytest.mark.skip` + passed in report does not count and warns.
3. `invariants.yaml` (maintainer approves): INV-07 re-worded again (phase 2 text). Docs. Pre-release run (Q5) with the Q4 numbers.

### Phase 3: Action and dogfooding

1. `action.yml` inputs `reports` → `INV_REPORTS` and `report-roots` → `INV_REPORT_ROOTS`; `run.mjs` splits lines and adds `--report` / `--report-root`. `[INV-10]` tests: input only via env, a path with spaces and `$()` passes as data, missing report fails with exit 2, summary section and the `Execution not checked` line.
2. `.github/workflows/ci.yml`: vitest writes JSON to `$RUNNER_TEMP`; `pnpm run check -- --report …` and the Action step pass it. Node 22 and 24 unchanged; no AI.
3. `invariants.yaml` (maintainer approves): INV-10 re-worded. `docs/github-action.md` with the two-job and same-job examples and the minimum version.
4. *Amended 2026-12-13, owner-approved:* A1 (`report-test-conflict` in `check.ts`, tests for both report orders, JSON and JUnit), A2 (unmatchable count in the human output and the Action summary), A3 (same-run wording in `docs/github-action.md` and `docs/commands.md`); `docs/commands.md`, `docs/format.md` and `BACKWARD_COMPATIBILITY.md` list the new warning code.

### Phase 4: `.each` templates

1. Scanner records `each` on `.each` / `.for` tests and suites; characterization tests prove no other scan result changes.
2. Template matcher and attribution rule; tests for `%s`, `%i`, `$name`, `%%`, a template matching two scanned tests (ambiguous), and a literal title winning over a template. *Amended 2026-12-13, external review:* a literal title wins only when no template, unreadable title or floating test in the file can also produce the entry; otherwise the entry is ambiguous (tests in JSON and JUnit form, the review's control, a file blocked by rules A or B, and a template that cannot produce the literal title).
