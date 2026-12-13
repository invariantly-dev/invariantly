# Registry format, version 0

The registry is a YAML file, `invariants.yaml`, at the root of the repository. It is the source of truth for the promises the application makes. The machine-readable definition is [`schema/invariants.v0.schema.json`](../schema/invariants.v0.schema.json); this page explains it.

Version 0 is a draft and may change before 1.0. A breaking change (removing or renaming a field, making a field required, narrowing an allowed value, changing a field's meaning) introduces a new `version` with its own schema file. While the package is 0.0.x, a maintainer may approve a compatible change, such as a new optional field, within version 0 instead; the pull request says so explicitly and this page records it under [Changes within version 0](#changes-within-version-0). See `BACKWARD_COMPATIBILITY.md` §1.

## Example

```yaml
version: 0
rules:
  - id: INV-02
    statement: Every path through the order lifecycle to shipped passes through payment captured.
    source: ADR-007, "no shipping on credit"
    rationale: Someone adds a shortcut transition and goods leave the warehouse unpaid.
    status: approved          # approved | proposed | to-confirm
    check: graph              # example | integration | architecture | graph | property | stateful
    components: [orders/lifecycle.ts]
    tests:                    # optional, since 0.0.7: tests that guard the rule, without a marker
      - "test/orders.test.ts::orders > never ships unpaid"

contract_paths:               # a change here needs a human (label: contract-change)
  - orders/lifecycle.ts
  - invariants.yaml
```

Required for every rule: `id` (`INV-` plus at least two digits, unique), `statement`, `source`, `rationale`. The other fields are optional; see below.

## Top level

| Field | Required | Meaning |
|---|---|---|
| `version` | yes | Format version. Must be `0`. |
| `rules` | yes | At least one rule. |
| `contract_paths` | no | Files and globs whose changes change the promises, relative to the registry's directory with `/` separators (`*` and `?` match within one path segment, `**` matches any number of segments; a path without a glob character matches exactly). `invariantly check --base <ref>` reports a `contract-path` reason for every changed file that matches; a pull request that touches them is meant to be labelled `contract-change` and to need a human. |

## Rule

| Field | Required | Meaning |
|---|---|---|
| `id` | yes | `INV-` followed by at least two digits, unique in the file. Tests refer to rules by id, so ids are never reused. |
| `statement` | yes | The promise, in one sentence a person can check. Describe the promise, not the current shape of the code. |
| `source` | yes | Where the promise comes from: a decision, a spec, a README section, or code. |
| `rationale` | yes | What goes wrong if the promise is broken. |
| `status` | no | `approved` (a person accepted it), `proposed` (not reviewed yet, the default), `to-confirm` (inferred from code; may describe a bug). `status` is information for people and does not change the result of `check`. |
| `check` | no | `example`, `integration`, `architecture`, `graph`, `property` or `stateful`. |
| `components` | no | Paths or component names the rule watches. |
| `tests` | no | Tests that guard the rule, as a list of unique [test identifiers](#test-identifiers) (`<file>::<name>`). `invariantly check` counts an active linked test exactly like a marker. Supported since 0.0.7 (see [Changes within version 0](#changes-within-version-0)). |

## Changes within version 0

| Change | Approved in place | Registries before the change | Older CLIs |
|---|---|---|---|
| New optional rule field `tests` (registry links, see [Test identifiers](#test-identifiers)) | yes, by a maintainer, in [#110](https://github.com/invariantly-dev/invariantly/pull/110) (2026-12) | stay valid and mean the same | `@invariantly/cli` 0.0.6 and earlier, and a GitHub Action pinned to them, report a registry that uses `tests` as invalid (`unknown field "tests"`, exit `1`). Registry links are supported since 0.0.7. |

## Linking tests to rules

A test that guards a rule carries its id: `[INV-02]` in the test name (or an enclosing `describe` name) in vitest, `@pytest.mark.invariant("INV-02")` in pytest. A rule can also name its tests in the registry, in its `tests` list (see [Test identifiers](#test-identifiers)). `invariantly check` links tests to rules and fails when a rule has no active test, a marker names a rule that does not exist, or a `tests` entry names no test or several. It reads files as text and never runs Python or pytest.

Usage: `invariantly check [file] [--json] [--base <ref>]`. With `--base`, `check` also reports, without changing the exit code, every changed contract path, every rule added, removed or re-worded (`statement` or `status`), every registry link removed from a rule (`link-removed`), and every guarding test removed (`marker-removed`, or `linked-test-removed` for a registry link that no longer resolves) or newly skipped (`skip-added`) since the merge base of `<ref>` and `HEAD`. A marked test moved from one file to another keeps its coverage and is not reported; a registry-linked test that moves breaks its link (see below).

### Test identifiers

A rule can also list its tests in the registry, in the optional `tests` field, instead of (or as well as) a marker in the test file. Each entry is one **test identifier**, `<file>::<name>`:

```yaml
rules:
  - id: INV-03
    statement: Validation only reads the registry; it never writes, moves or deletes any file.
    source: README
    rationale: A checker that rewrites the file it checks could quietly change the promises it guards.
    tests:
      - "packages/cli/test/validate.test.ts::validateFile > never writes to disk"
      - "tests/test_registry.py::TestValidate::test_read_only"
```

- `<file>` is the path relative to the registry's directory, with `/` separators: the same form as `links[].file` in `check --json`. It has no leading `/`, no empty, `.` or `..` segment, no backslash and no drive letter (`C:`); `validate` rejects such an entry. The identifier is split at its first `::`.
- **vitest:** `<name>` is the titles of the enclosing `describe` calls and of the test, outermost first, joined by ` > ` (space, `>`, space), exactly as written in the source: `orders > refunds > never exceeds the payment`. A title that contains ` > ` is allowed. An `it.each` / `describe.each` test is linked by its title as written (`adds %i`), not by the expanded names (with `check --report`, report entries carrying the expanded names are matched back to the template; see [Runner reports](#runner-reports)). A test whose title, or an enclosing suite's title, is not a plain `'…'` or `"…"` string literal (a template literal, a variable), or contains an escape other than `\\`, `\'` and `\"` (such as `\n` or `\u00e9`), cannot be linked.
- **pytest:** `<name>` is the node path that `check --json` reports in `links[].test` (`Class::Nested::test_name`, or `test_name`), so the whole identifier is pytest's node id: `pytest "<identifier>"` runs that test when pytest's rootdir is the registry's directory. A parametrised test is linked by its function (`test_x`, not `test_x[1]`).
- Only tests are linkable: an identifier that names a `describe` or a pytest class is reported as not found.
- Matching is exact string equality after Unicode NFC on both sides: no case folding, no whitespace collapsing, no prefix match.
- The identifier changes when the file is moved or renamed or a title changes. That is intended: the link must then be edited, and `check` fails until it is (see below). Markers keep their coverage when a test moves; registry links do not.
- `validate` checks only the shape (a non-empty string with a path, `::` and a name; no repeats). Whether the test exists is `check`'s job.

**How `check` resolves a registry link.** `check` builds the identifier of every test it scans, active or not, and looks each `tests` entry up among them. It opens no file for a link beyond the scan it already does. A rule is covered when at least one active test is linked to it by a marker or by a registry link; the activity rules are the same for both (below).

| Situation | Result | Coverage |
|---|---|---|
| exactly one scanned test has the identifier, and it is active | linked (`links[]`, `via: "registry"`) | yes |
| exactly one scanned test has it, but it is skipped, todo, `xfail`, in a skipped suite or deselected by `-m` | linked, `active: false` | no; the rule is untested and the test counts in `skipped` |
| the file is not in the scanned set (not a test file, under `node_modules`, `venv`, a dot-directory, outside `testpaths`, not matched by `python_files`, under `norecursedirs`), or Python coverage is withheld (unsupported `-m`) | `link-outside-test-set` warning | no |
| the file is scanned but has a lexical fault | the existing `lexical-fault` warning | no |
| no scanned test has the identifier and the file is not excluded (absent, renamed, or present without such a test; or the identifier names a suite) | **`link-not-found`** in `linkProblems[]`, exit `1` | no |
| more than one scanned test has it | **`link-ambiguous`** in `linkProblems[]`, exit `1` | no |

A test linked by a marker and by the registry counts once; both links are listed in `links[]`, each with its own `via`. A rule whose only link is broken is reported both as untested and in `linkProblems[]`. With `--base`, `link-removed` is reported for a `tests` entry of a rule at the merge base that is missing from that rule at `HEAD` (including an entry rewritten after a rename; the new entry is not reported on its own), `linked-test-removed` for an unchanged entry whose test file changed and whose test resolved at the merge base but is not found at `HEAD`, and `skip-added` for an unchanged entry whose test became inactive. A changed body of a linked test is not reported.

Use markers where test files may be edited, so a reader of the test sees that it guards a rule; use registry links where test files should not change. A registry link is not visible in the test file, so someone may weaken a linked test without knowing it guards a rule; deletion, renaming and skipping are still caught.

### vitest

**Test and suite calls.** A call on `it`, `test`, `fit`, `describe`, `suite`, `fdescribe`, `xit`, `xtest` or `xdescribe` is a test or suite when every member of its chain is a known runner modifier (`skip`, `only`, `todo`, `each`, `for`, `concurrent`, `sequential`, `fails`, `failing`, `skipIf`, `runIf`, `extend`, `scoped`, `shuffle`, `override`), or, for any other member (a runner extension such as `it.effect(…)` or `it.prop(…)`), when it looks like a test declaration: its first argument is a whole string literal followed by a comma, and its argument list contains a function (`=>` or `function`). So `test.slice(0, test.indexOf("::"))` on a variable named `test` is not a test (since 0.0.10; 0.0.9 read it as one), while `it.effect("[INV-01] a", () => {})` is. A member call on such a variable with a string first argument and a function (`test.on("x", () => {})`) is read as a test by design.

Skipped and todo tests do not count as active tests. A test or suite is skipped when it is `xit`, `xtest` or `xdescribe`, has a `.skip` or `.todo` modifier, has no function body, sits inside a skipped suite, or has a `.skipIf(true)` or `.runIf(false)` modifier anywhere in its chain (`it.skipIf(true).each([…])(…)`, `describe.concurrent.skipIf(true)(…)`, `it.runIf(false).concurrent(…)`). Only the bare literals `true` and `false` count; whitespace and comments around them are ignored (`skipIf( true )`, `skipIf(/* c */ true)`).

**Lexical faults.** `check` reports `file:line:column` of the first lexical fault in a vitest/jest test file as a `lexical-fault` warning, and the file supplies no coverage, as for pytest below. Unknown ids in markers before the fault are still reported. A lexical fault is:

- an unterminated string or template literal, a closing bracket that matches no opener, or a bracket still open at the end of the file;
- outside JSX text (in code, including `{…}` expressions inside JSX), a `'` or `"` directly after a letter, digit, `_` or `$`, as in `don't` or `it"s`, unless the word before it is a keyword a string may follow with no space (`return'x'`, `case"a":`, `typeof'x'`, also `in`, `of`, `instanceof`, `new`, `delete`, `void`, `throw`, `yield`, `await`, `else`, `do`, `default`, `export`, `import`, `from`, `as`). A backtick after a word is a tagged template, not a fault;
- in files read as JSX (`.tsx`, `.jsx`, `.js`, `.mjs`, `.cjs`), a JSX element that is malformed or never closed, a closing tag that does not match its opening tag, or a `}` or `>` in JSX text.

In `.tsx`, `.jsx`, `.js`, `.mjs` and `.cjs` files the scanner reads JSX elements as JSX (not in `.ts`, `.mts` and `.cts`, where `<T>x` is a type assertion): text between tags is text, so quotes that pair up (`<p>say "hi"</p>`), brackets (`<p>:)</p>`), backticks and `//` (`<a>https://example.com</a>`) in it are not read as code. Attribute strings (`<Foo bar="it's" />`) and `{…}` expressions are read as such. A `<` starts an element only where an expression can start (after `(`, `,`, `=`, `=>`, `?`, `:`, `return` and similar), so comparisons (`a < b`) and generic calls (`f<T>(x)`) are not elements; `<T,>`, `<T extends U>` and `<const T>` are type parameters of an arrow function. Quotes in JSX text are plain text, so `<p>Don't stop</p>` and `<p>it's "done"</p>` read without a fault in these files. In `.ts`, `.mts` and `.cts` files JSX is read as code, so the same text gives a `lexical-fault` warning there (such JSX is not valid TypeScript anyway); write it as an expression (`<p>{"don't panic"}</p>`) or move the test to a `.tsx` file.

**Known limits.**

- **Runtime conditions are not evaluated.** `.skipIf(…)` and `.runIf(…)` with any argument other than the bare literal (`skipIf(cond)`, `runIf(process.env.CI)`, `skipIf(!true)`, `skipIf(1)`, `skipIf(false)`, `runIf(true)`) count as active, as `skipif` does for pytest below, so a test that vitest skips at runtime can still count as coverage. Unlike pytest's `skipif`, vitest's runtime conditions give no warning. Runtime skips inside a test body (`ctx.skip()`) and tests that never assert are not seen either.
- **Still read without a fault.** An element that starts right after `)`, `]`, `}` or a name, where the scanner does not expect an element (for example, a JSX expression statement right after a block), is read as code. Two quotes in its text on one line, the first after a space or punctuation (`<p>rock 'n roll</p>); … <p>'cause</p>`), or two backticks in its text on any lines, are read as one string with the code between them. When the brackets between them balance, a suite's marker can attach to a later test without a warning. An apostrophe in such text (`don't`) gives a `lexical-fault` instead. Write such an element where an expression starts (`render(<p>…</p>)`), or write its text as an expression (`<p>{"don't"}</p>`). JSX in a `.ts`, `.mts` or `.cts` file is not valid TypeScript and is read as code.
- **Valid code that faults.** A generic function type written `<T>(x: T) => T` in a type position of a `.tsx` file (`type F = <T>(x: T) => T`) is read as a JSX element and gives a lexical fault; write `<T,>(x: T) => T`. A `}` or `>` in JSX text faults as well (TypeScript rejects both in `.tsx` too), and so does an element with type arguments (`<Foo<string> />`), which TypeScript accepts. A Flow-style generic arrow function in a `.js`, `.mjs` or `.cjs` file (`const id = <T>(x: T): T => x`) is read as a JSX element and faults; Flow function declarations and annotations (`function id<T>(x: T): T`, `const m: Map<K, V>`) do not. A string directly after a word not listed above, as in minified code (`get"x"(){}`), is a fault. A regular expression that starts a statement right after `)` or `}` (`if (ok) /'/.test(s)`, `for (…) /re/.test(x)`) is read as a division and can fault.

### pytest

**Marker.** Only the literal spelling `@pytest.mark.invariant("INV-02")` is read. Aliases (`from pytest import mark`, `inv = pytest.mark.invariant`) are ignored, so a test marked through an alias shows up as untested. One marker may list several ids (`invariant("INV-01", "INV-02")`) and a test may carry several markers; each id links. Only positional string literals count as ids; a variable, f-string or keyword is ignored.

**Scopes.** A marker applies to a test function, or to every test in a `Test*` class (nested classes included) when it decorates the class. Classes with a base whose name ends in `TestCase` (`TestCase`, `unittest.TestCase`) are also collected. Base classes defined earlier in the same file are followed, so their marks, `pytestmark`, `__test__` and `__init__` apply to subclasses as they do at runtime; imports are not resolved. A later `def` or `class` with the same name replaces an earlier one. `pytestmark = pytest.mark.invariant(…)` at module or class level (alone, in a list or tuple, or added with `+=`, `.append` or `+`) applies to every collected test in that scope. A marker on a non-test function (a fixture, a helper) links nothing, but its ids are still checked against the registry.

**Skips.** A test, its class or its module is inactive when a decorator or `pytestmark` entry has a last dotted name of `skip`, `xfail`, `skipIf`, `skipUnless` or `expectedFailure`, with any prefix (`pytest.mark.skip`, `mark.skip`, `unittest.skip`, a bare `@skip`) and any arguments. A rule guarded only by inactive tests is reported untested. `skipif` counts as active but `check` warns on stderr that coverage depends on a runtime condition; the condition is not evaluated. A module is inactive when it calls `pytest.skip(…, allow_module_level=True)` or raises `SkipTest` at module level. A module or class with `__test__ = False`, and a `Test*` class that defines `__init__`, are not collected by pytest and link nothing.

**Discovery.** `check` scans `test_*.py` and `*_test.py` under the registry's directory, or the files matched by the supported configuration below. `conftest.py` is never a test file. Python files under a `venv` or `site-packages` path segment are excluded, and the existing skips (dot-directories, `node_modules`, `dist`, `build`, `coverage`) apply.

**Configuration.** `check` reads the first of `pytest.toml` and `.pytest.toml` (`[pytest]`), `pytest.ini` and `.pytest.ini` (`[pytest]`; these four apply even when empty), `pyproject.toml` (`[tool.pytest]`, then `[tool.pytest.ini_options]`), `tox.ini` (`[pytest]`) and `setup.cfg` (`[tool:pytest]`) in the registry's directory; files are not merged. It applies `testpaths` (globs allowed; when none of them exists, the registry's directory is used, as pytest does), `python_files` (basename globs), `norecursedirs` (directory basename globs below each testpath; pytest's defaults such as `*.egg` and `venv` apply when it is unset) and an `-m` in `addopts` (the last `-m` wins) whose expression is made only of `not NAME` terms joined by `and`, with optional parentheses around any group of terms and any whitespace, such as `-m "not slow"` or `-m "not integration and (not e2e)"`; a test that carries any of the named marks, on itself, its class or its module (`pytestmark`), is deselected and gives no coverage. `python_functions`, `python_classes`, and `-k`, `--ignore`, `--ignore-glob` or `--deselect` in `addopts` are not evaluated; `check` warns on stderr when they are set. Any other `-m` expression (a positive `NAME`, `or`, `not (…)`, a mark with arguments such as `not slow(phase=1)`, a name that is not a plain Python identifier) is unsupported: `check` does not guess what pytest would select. An unsupported `-m` expression or malformed configuration prints a diagnostic on stderr and withholds all Python coverage; vitest files are still scanned.

**Lexical faults.** If a Python file has an unterminated string or unbalanced brackets, `check` reports `file:line:column` of the first fault as a `lexical-fault` warning and the file supplies no coverage. Unknown ids in complete markers before the fault are still reported.

**Report.** In `check --json`, `links[].test` is the pytest node path (`Class::Nested::test_name`, or `test_name`), so you can run `pytest file::name`; `links[].ref` is the full identifier (`file::name`); `line` is the `def` or `class` line, not the decorator. The file counts toward `testFileCount`.

**Known limits.** `check` does not see runtime skips inside a test body, `pytest.importorskip`, marks added by `conftest.py` hooks, command-line or environment options, or aliased markers. A marked test that pytest skips or deselects at runtime for those reasons counts as active. `check` understands an `-m` expression only when it is a conjunction of `not NAME` terms; any other `-m` in `addopts` withholds all Python coverage (see *Configuration*).

```bash
npx @invariantly/cli check [file] [--json]
```

## Runner reports

With `check --report` (since 0.0.8), the static scan determines which tests are linked to each rule. The reports supply a separate execution fact. The CLI compares report entries with the paths and identifiers already discovered by the scan. Comparison uses forward slashes, collapses repeated slashes, removes dot segments, and normalizes Unicode to NFC. Matching is case-sensitive and paths containing a parent segment are rejected. The registry directory and any explicit `--report-root` values define where paths can start.

- **Vitest/Jest JSON.** The reporter's array of ancestor titles and its test title form the same ` > `-separated title used in test identifiers. A file record can establish scope even when it contains no assertions.
- **JUnit XML.** Vitest-style `file` or `classname` paths and joined titles identify JavaScript tests. Pytest cases use a key built from the scanned file path, classes and function name. For xunit1 reports, the `file` attribute must independently identify the key's file. Either xunit family accepts parameter suffixes. One executed parameter is enough for the linked function.
- **Scope.** Any entry that maps to a scanned file brings its JavaScript or Python family into scope. Evidence is combined across reports. Entries with ambiguous paths or identifiers supply no execution evidence. A failed report entry counts as executed and issues a `report-test-failed` warning when no pass exists for the test. When one report shows a linked test passed and another (or the same one, after a retry) shows it failed or with a JUnit `<error>`, the pass counts and a `report-test-conflict` warning names the test and the reports on each side. A JUnit setup or teardown error counts as skipped.
- **Parameterised tests** (since 0.0.9). A test created by `.each` or `.for`, or inside a suite created by them, is matched through its title template. Each vitest placeholder (`%s`, `%d`, `%i`, `%f`, `%j`, `%o`, `%O`, `%#`, `$name`, `$name.path`) matches one or more characters, `%%` matches a literal `%`, and every other character matches itself, level by level along the suite chain (a JSON report gives each level separately; a JUnit name is split at ` > `). An entry is attributed to the template only when no literal title in that file matches it exactly (a literal test and an `.each` test with the same title stay ambiguous), and no other test in the file could have produced it, read generously (any `%x` or `$…` may be a placeholder, a placeholder may be empty): not a second template; not a test whose title is not a whole string literal (`it("adds " + n)`, a variable); not a test in a shared helper, a loop or an arrow expression, which may run under suites the scan does not see. Otherwise the entry supplies no evidence. *Amended 2026-12-13, external review (since 0.0.10):* a literal title no longer always wins over a template. An entry whose title exactly equals a literal test's title is attributed to that test only when no other test in the same file could also have produced it, read just as generously: an `.each` / `.for` template in the same suite chain, a test whose title is not a whole string literal, a test in a helper, loop or arrow expression. This holds in a file blocked by rule A or B too. Otherwise the entry is ambiguous: it supplies no evidence to either test, and a `report-entry-ambiguous` warning names both declarations (`file:line`). For example, with `it.skipIf(disabled)("refund 1", …)` next to `it.each([1, 2])("refund %i", …)`, a link to `refund 1` is `unmatchable`, not `passed`, because the skipped literal test and the first `.each` case report the same title. To avoid the ambiguity, give the literal test a title no template in its file can render, or put the two tests in separate `describe` blocks. A literal title with no such competitor is attributed as before. Three rules make sure every test the file registers is one the scan reads:
  - **A. The runner is only called directly.** The file's runner bindings are the local names it imports from `vitest` or `@jest/globals` (`import { it, test as t }` gives `it` and `t`); a file with no such import (globals mode) uses `it`, `test`, `describe`, `suite` and their aliases (`fit`, `fdescribe`, `xit`, `xtest`, `xdescribe`). A runner binding may appear only as the callee of a direct call or of a modifier chain call with plain argument lists (`it(…)`, `it.skip(…)`, `it.each(…)(…)`, `describe.for(…)(…)`). Any other occurrence blocks every template in the file: a value in an object or array, an argument, an assignment, a return value, `typeof`, an element access, a spread, an optional call, a parenthesised or comma callee, `.call` / `.apply` / `.bind`, `test.extend`, a property outside the test API, a tagged-template `.each` table. So do an alias of a test or suite function (`test as check`) and a namespace or default import of the runner.
  - **B. No dynamic access to the runner.** A dynamic import or a CommonJS require whose argument is not a string literal naming another module, `import.meta.vitest`, and `globalThis` / `global` / `window` access to a runner name (or the global object as a value) block every template in the file.
  - **C. Templates without literal text and imports.** In a file that imports any module other than the runner and Node's built-ins (a side-effect import too), a template that has a level with no literal text besides whitespace and punctuation (`%s`, `$name`, `[%i]`, also as a `describe.each` level) is never attributed: it fits nearly every title another module could register. One executed case is enough for the linked test, and a passed and a failed case of the same test give `passed` with a `report-test-conflict` warning, as for any test. A template to which no entry is attributed stays `unmatchable`, never `absent`.
- **More entries than declarations.** *Amended 2026-12-13, external review of 0.0.10 (since 0.0.11):* within one file record (one Vitest/Jest JSON `testResults` item, one JUnit `<testsuite>`), the entries a literal JavaScript test takes are grouped by their full title chain. When a group holds more entries than the scan has declarations able to produce that title, and mixes executed entries (passed, failed, or a JUnit `<error>`) with entries that did not run (skipped, pending, todo), the whole group is ambiguous: it supplies no evidence, and one `report-entry-ambiguous` warning gives the number of entries and declarations, the declarations' `file:line`, and says that a test registered outside the file may share the title. For example, with `it.skipIf(disabled)("refund 1", …)` next to `addCase()`, an imported helper that registers a passing `it("refund 1", …)`, the report holds `refund 1` skipped and `refund 1` passed for that file, and a link to `refund 1` is `unmatchable` (rule `unknown`), not `passed`. A group whose entries all ran keeps its evidence (the test ran, or a twin of it did), a group whose entries all did not run stays skipped, and a group no larger than the declarations is matched as before. Vitest 5.1.2 gives one entry per test for `retry` and `repeats`, and one file record per project when a file runs in several `projects`, so none of them forms such a group. Pytest entries are never grouped: parameter suffixes are legitimate repeats. *Amended 2026-12-13, external review of 0.0.11 (with `--report` only):* the entries attributed to one `.each` / `.for` template are grouped too, within one file record, by their exact rendered title chain. Cases may legitimately repeat a rendered title (`it.each([1, 1])`), so the number of entries does not matter; a rendered title that has both executed and not-run entries is ambiguous: those entries supply no evidence, and one `report-entry-ambiguous` warning says that the same rendered title was both run and not run for the template (with its `file:line`) and that a test registered outside the file may share the title. Entries with the template's other rendered titles keep their evidence. When some of a template's entries were dropped this way and none of its remaining entries ran, the link is `unmatchable`, not `skipped`, because a dropped pass may have been the template's own. For example, with `it.skipIf(disabled).each([1, 2])("refund %i", …)` next to `addCase()`, which registers a passing `it("refund 1", …)`, the report holds `refund 1` skipped, `refund 2` skipped and `refund 1` passed; the two `refund 1` entries are dropped, and a link to `refund %i` is `unmatchable` (rule `unknown`, exit `0`), not `passed`. Unchanged: `it.each([1, 1])` with both cases passed is `passed`, with both skipped `skipped`; a template with one case passed and another case (a different rendered title) skipped is `passed`. Vitest 5.1.2 gives one entry per case for `retry` and `repeats`, and one file record per project, so none of them makes a rendered title ambiguous. A template whose case calls `skip()` at run time while another case renders the same title and runs is ambiguous too: the report cannot tell it from a hidden twin.
- **Same run only.** Pass only reports produced by the same workflow run on the same commit. Because evidence is combined, a stale report can hide a test that no longer runs.

Active links can be `passed`, `failed`, `skipped`, `absent`, `out-of-scope`, or `unmatchable`. The human output and the GitHub Action's summary state how many active links are `unmatchable`. A linked rule is `yes` if any active link passed or failed, `no` if all active links are skipped or absent, and `unknown` otherwise. A rule with no active link remains untested.

**Known limits.** Non-literal JavaScript titles, custom JUnit title formats, and pytest `junit_prefix` cannot be matched. An `.each` / `.for` case whose placeholder expands to an empty string (`%s` with `""`), or whose title uses `%%` (vitest 5.1 renders it as `%` followed by a case value), or a placeholder outside the list above (`%c`, `%$`), does not match its template, so it supplies no evidence; so does a positional `$0`-style placeholder, which is not in the documented list (a template such as `adds %i ($0)` stays `unmatchable`). Rule A tracks no scope: a local variable that shadows an imported runner name still blocks the file (evidence lost, never invented); and with vitest's globals enabled, a file that imports some runner names can still use another, un-imported runner name as a global value or call it with a title the scan cannot read; the scan treats that name as an ordinary identifier and does not see it. A test registered by an imported helper or fixture is invisible to the scan. *Amended 2026-12-13, external review of 0.0.11:* when the scanned test (a literal test, or an `.each` / `.for` template with literal text that the title fits in the same file and suite chain) produced no report entry of its own in that file record, for example because it sits in a branch that did not run, and a test registered outside the file reports the same title, the report cannot tell them apart and the link can be `passed`. When both ran, the pass counts even if the scanned test failed (a `report-test-conflict` warning then shows the disagreement). A hidden test that ran next to a scanned test that did not run makes the title ambiguous (see *More entries than declarations*). Put helper-registered tests in their own `describe` block so their titles cannot match a scanned test. Pytest deselection and source skips remain inactive. A Vitest hook failure is reported as a failing attempt because the reporter cannot distinguish it from a failure in the test body. Use the runner's exit code to enforce test success. Check scans source even when a test runner's `include` or `exclude` omits it. With reports, an omitted linked test can be reported as absent.

## Validating

```bash
npx @invariantly/cli validate [file] [--json]
```

Exit codes: `0` valid, `1` invalid registry, `2` usage or file error. Validation only reads the file.
