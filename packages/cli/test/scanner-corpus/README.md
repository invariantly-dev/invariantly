# Scanner comparison set (D47, point 3)

Small cases that measure how a scanner links tests to rules, compared with what a runner collects from the same
code. Owner decision D47 (`.ai/specs/product-brief.md`, *Decisions*) requires this set before any experiment with
another scanner. Tests and data only: nothing here changes `packages/cli/src`.

Run it: `pnpm --filter @invariantly/cli exec vitest run test/scanner-corpus.test.ts` (also part of `pnpm test`).
The summary it prints is kept in `.ai/specs/research/2026-12-19-scanner-comparison-set.md`, and the test fails when
the two differ.

## Layout

```
<case-id>/
  case.yaml            what the runner collects (expected), uncertain links, known deviations
  files/<path>.txt     the case's sources, at <path> in the case's work tree
  runner-vitest.json   vitest's own list of tests, for cases with `runner: vitest`
harness.ts             loads cases, classifies a scanner's links, compares deviations; knows no scanner
collect-vitest.mjs     regenerates runner-vitest.json (by hand, not in CI)
```

## Why the sources end in `.txt`

The sources carry rule markers (`[INV-01]`, `@pytest.mark.invariant("INV-01")`). Stored under their own names they
would be read as real tests in two places:

- **This repository's `check`** scans every `*.test.ts`, `*.spec.ts` (and the other JavaScript test suffixes) and
  every `.py` file outside `node_modules`, `dist`, `build`, `coverage` and dot-directories. It would link the corpus
  markers to this repository's own rules, INV-01 to INV-11.
- **vitest** would collect `*.test.ts` and run the corpus as part of `pnpm test`.

A stored file ends in `.txt` (`files/test/a.test.ts.txt`, `files/tests/test_orders.py.txt`), which neither the scan
nor vitest picks up. The harness removes the suffix and hands each file to the scanner under its case path. The
first test in `scanner-corpus.test.ts` checks every file here against the scan's own discovery predicates
(`isJsTestPath`, `isPythonTestCandidate`) and vitest's default pattern. The test names in that file carry no marker.

## case.yaml

- `summary`, `issues`: what the case shows and the issues it reproduces.
- `runner`: `vitest` when `runner-vitest.json` holds vitest's list, or `not collected` with `runnerNote` saying why.
- `expected`: every test the runner collects, with its full name as the runner reports it, the rules its markers
  carry and whether it runs (`runs: false` for skipped, todo and deselected tests). Written from what the code does
  when the runner collects it, never from what a scanner prints. vitest names are the suite titles and the test
  title joined by ` > `. pytest names are the node id after `<file>::` (`TestRefunds::test_full`,
  `test_amounts[1]`). A file the runner cannot load holds no test.
- `uncertain`: a (file, rule) whose right answer is genuinely open, with the names a scanner might give it and a
  one-sentence reason.
- `deviations`: the results of the current scanner that are not `correct`, each with its issue number (`false`,
  `lost`) or an issue number or a note (`ambiguous`). Quote the class: in YAML a bare `false` is a boolean.

For a `runner: vitest` case the test checks that `expected` and `uncertain` together hold exactly vitest's list,
with the same run state.

## Classes

The unit is one (test file, test name, rule) triple. A scanner link is `{ file, name, rule, runs }`; `name` is
`null` when the scanner links a rule without naming the test.

- **correct**: the scanner links the rule to a test that carries it, and agrees with the runner on whether it runs.
  A family name (`doubles %i`, a pytest `test_amounts` for `test_amounts[1]`) counts for each test it matches. A test
  that does not run and has no link also counts as correct: neither claims protection.
- **false**: a link to a test the runner does not collect, to a test without that rule, or a link read as running
  to a test that does not run. False evidence that a rule is protected.
- **lost**: a running test carrying the rule with no link, or with a link read as not running.
- **ambiguous**: the scanner links the rule in that file without naming the test.
- **uncertain**: an `uncertain` entry; scanner links matching it are absorbed into it.

## Runner data

`collect-vitest.mjs` copies a case's files into a scratch directory, links this package's own `node_modules`
(vitest 5.1.2, the runner this repository already uses; no runner is added) and runs `vitest run --reporter=json`
with `CI` unset. `vitest list` is not used: in vitest 5 it parses statically by default, which is not what the
runner collects. Re-run it after adding or changing a vitest case and review the diff:

```bash
node packages/cli/test/scanner-corpus/collect-vitest.mjs [case-id …]
```

Playwright and pytest are not dependencies of this repository, so their cases say `runner: not collected`.

## A second scanner

`harness.ts` takes the scanner as a parameter: `Scanner = (files: CaseFile[]) => Promise<ScannedLink[]>`.
`scanner-corpus.test.ts` defines `currentScanner` (plain `check` in a throwaway work tree). Another implementation
can be run over the same cases with `classify(case, await scanner(case.files))` and compared through `summarize`.

## Adding a case

1. Write the minimal code under `<case-id>/files/<path>.txt`. Use your own code only, never code from another repository.
2. Write `case.yaml` from what the runner does. For vitest, run `collect-vitest.mjs <case-id>` and check the list.
3. Run the test. Every new false, lost or ambiguous result is reported as a new deviation. Under D47 it becomes an
   issue, not a patch: file it, then record it with its number. A recorded deviation that stops occurring fails the
   test as well; remove its entry.
4. Update the research note with the printed summary.
