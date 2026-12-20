# Linking existing tests to your rules with a coding agent

You have an approved `invariants.yaml`. `invariantly check` still fails, because no test is linked to a rule yet. This page gives you a prompt that asks your own coding agent to add the links to tests you already have.

> **A read-only alternative:** `invariantly link` (since 0.0.7) asks your `claude` CLI to propose registry links (entries of a rule's `tests` list) for the rules that have no active test, checks each one against its own test scan, and writes them only to a draft, `invariants.links.proposed.yaml`, for you to review. It never edits a test file. See [Commands → `link`](commands.md#propose-test-links-for-uncovered-rules-link). The prompt below instead lets your agent add markers to your test files.

## What a link is

A link is a marker on a test that names the rule the test proves. `check` reads two forms, as text, without running your tests:

- **vitest:** the rule id in brackets in the test name, by convention at the start, or in the name of an enclosing `describe`: `it("[INV-02] reports every missing field", …)`.
- **pytest:** the decorator `@pytest.mark.invariant("INV-02")` on a test function or a `Test*` class. Only this literal spelling is read; an alias such as `from pytest import mark` is ignored. One marker may list several ids: `@pytest.mark.invariant("INV-01", "INV-02")`.

A skipped test does not count, and neither does a test that the project's pytest configuration deselects by default, for example with `addopts = "-m 'not integration'"` (see [format.md → pytest → Configuration](format.md#pytest)). See [format.md → Linking tests to rules](format.md#linking-tests-to-rules) for everything `check` reads.

## The prompt

Copy it into your coding agent, in the root of your repository.

```text
Link the rules in invariants.yaml to the existing tests that prove them.

1. Read invariants.yaml. For each rule, read its statement, source and
   rationale, then search the test suite for tests that would fail if that
   promise were broken.

2. Link a rule to a test only with one of these two marker forms:
   - vitest: put the rule id in brackets at the start of the test name,
     for example it("[INV-02] reports every missing field", ...). You may
     put it in the name of an enclosing describe instead when every test
     in that describe proves the rule.
   - pytest: add the decorator @pytest.mark.invariant("INV-02") to the test
     function, or to a Test* class when every test in it proves the rule.
     Use exactly this spelling, with `import pytest`; no alias. Several ids
     go in one marker: @pytest.mark.invariant("INV-01", "INV-02").

3. Change nothing else. Do not change any assertion, test logic, fixture,
   setup, skip or application code. Do not change invariants.yaml: no rule
   text, id, status or field. The only edits allowed are the marker added
   to a test name or the decorator line (and `import pytest` if missing).

4. Link a test only if it actually proves the rule: it must fail when the
   promise is broken. A test that only touches the same module, function
   or feature without checking the promise is not a link. When you are
   unsure, leave the rule unlinked. A missing link is better than a wrong
   one.

5. A test that the project's pytest configuration deselects by default
   (for example addopts with -m "not integration") does not count for
   check. Prefer a test that runs in the default selection. If only a
   deselected test proves the rule, leave the rule unlinked and report it
   as still unlinked, saying why.

6. If the project uses pytest, register the marker in its existing pytest
   configuration (pytest.ini, pyproject.toml, tox.ini or setup.cfg), for
   example in pyproject.toml:
       [tool.pytest.ini_options]
       markers = ["invariant(*ids): links a test to rules in invariants.yaml"]
   Do not create a new configuration file if one already exists. If there
   is none, do not create one; say so in your report.

7. Finish by running:
       invariantly validate
       invariantly check
   (or npx @invariantly/cli validate / check if invariantly is not
   installed). Report:
   - each rule you linked, with the test(s) and one sentence on why the
     test proves it;
   - each rule that still has no test, and what kind of test would prove it.
   Do not write new tests, and do not write weak tests to make check pass.
   A failing check with an honest list of unlinked rules is the expected
   result.
```

## An agent skill for working with invariantly

The prompt above is a one-off task. For everyday work, this repository has an agent skill at [`skills/invariantly/SKILL.md`](../skills/invariantly/SKILL.md): one Markdown file that tells a coding agent what the lines of `check` mean, which of them change the exit code, what it may do about a rule without a test, a removed or skipped linked test, a report that does not match the commit, a probe that needs re-confirmation, or a change to what a rule promises, and what only you, the owner, may decide. It also states what the agent must never do on its own, such as changing a rule's statement or running a command that sends repository content to a model.

To use it, copy the folder into the folder your coding agent reads skills from in your repository, keeping the folder name, for example:

```bash
SKILLS_DIR=path/to/your/agent/skills
mkdir -p "$SKILLS_DIR"
cp -r skills/invariantly "$SKILLS_DIR/invariantly"
```

The skill is plain text and is not part of the npm package; take it from this repository at the version you use. Its links point to the documentation on `main`.

## Review before you merge

A wrong link is worse than a missing one. A missing link makes `check` fail and tells you a rule has no test; a wrong link makes `check` pass and reports coverage that does not exist. Read the diff: for each marker, open the test and ask whether it would fail if the rule were broken. Confirm that the diff adds only markers, the pytest marker registration and `import pytest` lines, and nothing else.

A built-in command for this step is planned.
