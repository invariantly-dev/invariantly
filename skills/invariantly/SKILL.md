---
name: invariantly
description: Load this skill when you change code, tests or invariants.yaml in a repository that has an invariants.yaml, or when you must read or act on the output of `invariantly check`.
---

# Working with invariantly

This repository keeps a registry of promises in `invariants.yaml` and checks them with the `invariantly` CLI (`npx @invariantly/cli <command>` when it is not installed). This skill tells you what its output means, what you may do about it, and what only the owner of the repository may decide.

## Three words

A **rule** is one entry in `invariants.yaml`: an `id` such as `INV-02`, a `statement` (the promise), a `source`, a `rationale` and a `status` (`proposed`, `to-confirm` or `approved`). A **link** ties a test to a rule: `[INV-02]` in a JS/TS test title or an enclosing `describe` title, `@pytest.mark.invariant("INV-02")` on a pytest test, or an entry in the rule's `tests` list. A **report** is the file your test runner writes (Vitest/Jest JSON or JUnit XML) that `check --report` reads to see which linked tests ran. `check` reads files as text: it never runs your tests. Field by field: [the registry format](https://github.com/invariantly-dev/invariantly/blob/main/docs/format.md); every command, exit code and `--json` field: [the command reference](https://github.com/invariantly-dev/invariantly/blob/main/docs/commands.md).

## Hard rules

1. **Never change a rule's `statement`, `status` or `id`, never add a rule as `approved`, never delete a rule.** You may write a proposal (in your report, or as a new rule with `status: proposed`), then stop and hand it to the owner.
2. **Never remove, skip or loosen a linked test to make `check` pass.** That includes deleting the test, adding `.skip`/`.todo`/`skipIf`, removing the marker, renaming it out of a `tests` entry, and deleting or relaxing an assertion. If a linked test must change, say so in your report and name the rule.
3. **Never plant a violation, run a probe loop or write `invariants.probes.record.json` unless the owner asked for it in this task.** When asked, follow the separate work tree procedure in [Record a probe](https://github.com/invariantly-dev/invariantly/blob/main/docs/commands.md#record-a-probe-probe-record) (from the [probe spec](https://github.com/invariantly-dev/invariantly/blob/main/.ai/specs/2026-12-18-recorded-violation-probe.md)), and never push a commit that contains a planted violation.
4. **Never run `invariantly init`, `invariantly propose`, `invariantly analyze` or `invariantly link` on your own.** They send repository content to a model through the owner's own agent CLI and account. That is the owner's decision, each time.
5. **Report results as they are.** Quote the summary lines of `check` exactly. A red result is not "mostly passing", and an advisory warning is not "fine". If you did not run `check`, say so.

Commands you may run without asking: `invariantly validate`, `invariantly check` (with any of its flags), the project's own test runner, and `invariantly stamp` on a report you just produced (never on a report from a probe unless rule 3 applies).

## Reading `check`

```bash
npx @invariantly/cli check                      # declared links only
npx @invariantly/cli check --base main          # plus: does this change touch a promise?
npx @invariantly/cli check --report vitest.json --report pytest.xml   # plus: did the linked tests run?
```

The output is a set of separate lines. Read each one on its own:

| Line | What it says | Changes the exit code? |
|---|---|---|
| `✔ invariants.yaml: …` or `✖ invariants.yaml: N problem(s)` and the lines under it | **Declared links**: every rule has an active linked test, every marker names a rule, every `tests` entry names exactly one test | **Yes**: any problem is exit `1` |
| `ℹ 1 of 3 rules are not approved yet …` | rules still `proposed` or `to-confirm` | No |
| `Executed: …` (only with `--report`) | **Execution**: how many linked rules have a linked test that a report shows as run | **Yes** for *not executed* (exit `1`); *not covered by a report* only with `--require-execution` |
| `Execution: required; …` | `--require-execution` is on | **Yes**: a rule not covered is exit `1` |
| `Provenance: …` and `⚠ … provenance mismatch …` | **Provenance**: whether each report's sidecar from `invariantly stamp` matches this commit (and CI run) | No, unless `--require-provenance`: then any report that does not match is exit `2` and nothing else is checked |
| `Probes: …` and `⚠ … needs re-confirmation …` / `⚠ … not confirmed …` | **Probes** (only when `invariants.probes.yaml` exists): whether each linked test detected a planted violation, and whether that still applies | **Never**. Advisory |
| `⚑ contract-change since main: …` or `✔ no contract change since main` (only with `--base`) | the change touches a contract path, a rule, or removes or skips a guarding test | **Never**. Advisory, for the reviewer |

Exit codes: `0` passed, `1` a problem in the registry, the links or the required execution, `2` a usage or file error (including a refused report under `--require-provenance`). When `check` fails, its summary lines go to stderr with the problems; read both streams.

Use `--json` when you need to act on the result rather than read it: which rules are untested (`untested[]`), which links exist and where (`links[]`), why a change is a contract change (`contractChange.reasons[]`), which rules lack execution (`notExecuted[]`, `notCovered[]`), and the probe states (`probes.tests[]`). Treat `reason` kinds, warning codes and states you do not know as open sets: report them, do not guess. Quote the human lines in your report, not the JSON.

## Five situations

### a) A rule has no active test

**What you see** (exit `1`):

```text
✖ invariants.yaml: 1 problem(s) (2 test file(s))
  INV-03  no active test
```

Variants: `no active test (1 skipped or todo)`, `linked test not found: <file>::<name>`, `marker [INV-09] names no rule in the registry`.

**What it means:** no test that runs by default carries this rule's id, or a `tests` entry or a marker points at nothing.

**What the agent may do:** find an existing test that would fail if the promise did not hold and add the link (see *Adding a link* below); or write a new test for the rule and link it; or fix a typo in a marker you introduced. If no honest test exists, leave the rule unlinked and say so: a missing link is better than a wrong one, because a wrong link makes `check` pass for coverage that does not exist.

**What only the owner may do:** decide that the rule is wrong, change its `statement` or `status`, or retire it.

### b) A linked test was removed, skipped or renamed in this change

**What you see** with `check --base main` (exit `1` when a rule is left without an active test or a `tests` entry names no test, `0` otherwise):

```text
✖ invariants.yaml: 2 problem(s) (2 test file(s))
  INV-01  no active test (1 skipped or todo)
  INV-02  no active test
⚑ contract-change since main: 2 reason(s)
  marker-removed  tests/test_total.py  INV-02
  skip-added      test/price.test.ts  INV-01
```

Other reasons: `linked-test-removed` (a test named in a `tests` entry was renamed, moved or deleted), `link-removed`, `link-added`, `registry`, `contract-path`. The `⚑` block is advisory even when the first line is `✔`.

**What it means:** your change took a guard away from a promise, or changed the list of guards. `--base` compares commits only: commit first, or it does not see your edits.

**What the agent may do:** if this was not intended, undo it: restore the test, the marker or the `tests` entry. If you renamed a registry-linked test on purpose, update its `tests` entry to the new `<file>::<name>` and say so in the report. If you replaced a test, link the replacement and name both.

**What only the owner may do:** accept that a rule loses a guard, or approve the replacement. Every `⚑` reason goes to a human reviewer; list them in your report as printed.

### c) A report is missing, stale or does not match the commit

**What you see:**

```text
Provenance: not checked for 1 reports (no manifest; see invariantly stamp)
⚠ vitest.json: provenance mismatch: commit d7d3abd ≠ HEAD 2a81dfd; its evidence still counts (use --require-provenance to refuse it)
✖ --require-provenance: 1 of 1 report refused; nothing was checked
✖ INV-01: linked but not executed: test/price.test.ts::[INV-01] discount never goes below 0 (absent from reports)
✖ INV-03: linked but not covered by a report: no supplied report has python tests: tests/test_total.py::test_empty_cart_totals_zero
```

**What it means:** the report does not belong to this commit (you committed after the tests ran, or it is an old file), it was never stamped, a linked test is absent from the report (renamed or not run), or no report of that test family (`javascript`, `python`) was passed. With `--require-provenance` a report that does not match is refused with exit `2` and nothing else is checked; with `--require-execution` a linked rule none of whose tests ran in the reports is exit `1`.

**What the agent may do:** run the tests again on the current commit, in this order locally: commit, run the tests, `invariantly stamp <report>`, `invariantly check --report <report>`. Pass every family's report (and every shard). Write reports to a fresh path; `stamp` refuses to re-label a report already stamped for another commit, so produce a new one rather than deleting the sidecar. Never edit a report or a sidecar by hand.

**What only the owner may do:** decide which CI jobs must send reports, turn `--require-provenance` or `--require-execution` on or off, or accept a run without them. Provenance is a consistency check against mistakes, not a proof of origin: anyone who can write a report can write a matching sidecar. Say that, never more.

### d) A probe needs re-confirmation or is not confirmed

**What you see** (exit code unchanged):

```text
⚠ INV-01: test/price.test.ts::[INV-01] discount never goes below zero needs re-confirmation for probe INV-01-no-clamp: test/price.test.ts changed since it detected the planted violation at 884c670 (this says nothing about the product code)
⚠ INV-01: test/round.test.ts::[INV-01] a small discount keeps the price positive not confirmed for probe INV-01-no-clamp: it did not detect the planted violation at 884c670
Probes: 0 of 2 linked tests confirmed by a planted violation (0 assertion compared, 0 failure not compared); 1 needs re-confirmation; 1 not confirmed (1 probe, 1 of 2 rules probed)
```

**What it means:** a *probe* is one named violation of one rule that the owner planted by hand; `probe record` wrote down, per linked test, whether it was *detected*. *Needs re-confirmation*: a fingerprinted file (the test file or a `depends` file) or the rule's statement or `expect` changed since then. A safe refactor and an edit that removed the assertion that mattered read the same; the tool cannot tell them apart without a new run. *Not confirmed*: never probed, or the test passed with the planted violation (*not detected*). A line ending in *no longer detects planted violation …* is a reason to review what changed in that test.

**What the agent may do:** if your change edited a linked test, say in your report which test, which rule, and that its probe now needs re-confirmation. If you touched its assertions, explain why the test still checks the promise. Do not edit the record file, the probe file, or a fingerprint to bring back *confirmed*.

**What only the owner may do:** run the probe loop again and record it (or ask you to, in this task, under hard rule 3), add or change a probe, and decide what a *not detected* test means for the rule.

Probes are advisory and young: they have been used once, by the owner, on one private pilot repository. *Confirmed* means one named planted violation was detected by byte-identical test files; it says nothing about other ways to break the rule.

On `main`, not yet in the released 0.0.24 (unreleased): `probe record` refuses while a file of the planted commit is still in the work tree, and every run ends with a `Record:` line, for example `Record: written; invariants.probes.record.json, 2 entries` or `Record: not written; invariants.probes.record.json is unchanged`. With 0.0.24 the success line reads `✔ invariants.probes.record.json: 2 entries written` instead.

### e) The change intentionally alters what a rule promises

**What you see** with `check --base main`: `registry       invariants.yaml  INV-01` (and `contract-path` when `invariants.yaml` is a contract path); with probes, `needs re-confirmation … the rule's statement changed since it detected the planted violation …`. The first line may still be `✔`.

**What it means:** the task asks for behaviour the registry says the code must not have, or a rule's wording no longer fits. This is a decision about the product, not about the code.

**What the agent may do:** stop before changing the rule. Write a proposal in your report: the rule id, its current `statement`, the new wording you suggest, why, and which linked tests would have to change and how. You may prepare code and test changes on a branch only if the owner asked for them, and must name every linked test they touch.

**What only the owner may do:** change the `statement`, `status` or `id`, approve a new rule, retire a rule, and merge a contract change.

## Adding a link to an existing test

Link a test only if it would fail when the promise does not hold. Touching the same module is not enough. Change nothing but the marker.

JS/TS (Vitest, Jest; files named `*.test.*` or `*.spec.*`): put the id in brackets in the title, by convention at the start, or in the title of an enclosing `describe` when every test in it proves the rule.

```ts
// before: it("rejects an empty name", …)
it("[INV-04] rejects an empty name", () => {
  expect(() => createUser({ name: "" })).toThrow("name is required");
});
```

pytest (files named `test_*.py` or `*_test.py`): add the decorator with exactly this spelling (`import pytest`, no alias); several ids go in one marker. Register the marker in the project's existing pytest configuration if it is not there yet.

```python
import pytest


@pytest.mark.invariant("INV-04")
def test_rejects_an_empty_name():
    with pytest.raises(ValueError, match="name is required"):
        create_user(name="")
```

```toml
# pyproject.toml, only if the project already configures pytest here
[tool.pytest.ini_options]
markers = ["invariant(*ids): links a test to rules in invariants.yaml"]
```

A rule can instead list a test in its `tests` field as `<file>::<name>`; that is an edit to `invariants.yaml`, a contract file, so prefer a marker unless the owner asked for registry links.

## Adding a new test for a rule

Write the smallest test that fails when the statement does not hold: its assertion compares the exact value or error the statement rules out, not just that the code runs. Do not break the product code to watch the test fail unless the owner asked for that in this task (hard rule 3); say in your report that the new test has not been probed.

```ts
// test/order.test.ts
import { expect, it } from "vitest";
import { ship } from "../src/order";

it("[INV-05] an unpaid order is never shipped", () => {
  expect(() => ship({ id: 1, paid: false })).toThrow("unpaid");
});
```

```python
# tests/test_order.py
import pytest

from shop.order import ship


@pytest.mark.invariant("INV-05")
def test_unpaid_order_is_never_shipped():
    with pytest.raises(ValueError, match="unpaid"):
        ship({"id": 1, "paid": False})
```

Then run the project's tests and `invariantly check`, and quote the result.

## Limits

- **Without a report**, `check` says only that each rule has an active linked test in the source. It does not say the test ran, passed, or would fail if the promise did not hold.
- **With a report but without a probe**, it says the linked tests ran. It still does not say they would catch a violation. A test whose assertion was deleted, with its title and marker kept, passes `check` and `check --base` without a word. Do not rely on the tool to notice a test that checks less than before; say it yourself.
- **With a probe**, it says one named planted violation was detected by test files byte-identical to now. Nothing about other violations, files not listed in `depends`, or whether the record is genuine.
- **The scanner reads source as text** and has known limits: runtime skips, conditions it cannot evaluate, helpers that register tests, deselection in pytest configuration. Read *Known limits* under [vitest](https://github.com/invariantly-dev/invariantly/blob/main/docs/format.md#vitest) and [pytest](https://github.com/invariantly-dev/invariantly/blob/main/docs/format.md#pytest), and [Runner reports](https://github.com/invariantly-dev/invariantly/blob/main/docs/format.md#runner-reports), before you explain a surprising result.
- **The tool is early (0.0.x).** It does not claim to meet any release-evidence requirement and is not validated for teams. See [What a green check means](https://github.com/invariantly-dev/invariantly/blob/main/docs/green-check.md).

## Your report

End every task in such a repository with:

1. the exact summary lines of the last `check` you ran (with the flags you used), and its exit code;
2. every rule you linked, with the test and one sentence on why it would fail if the promise did not hold;
3. every linked test you changed, with its rule, and every `⚑` reason and probe warning your change caused;
4. every proposal for the owner (rule wording, status, a guard to drop), each marked as waiting for the owner.
