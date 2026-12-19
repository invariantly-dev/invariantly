# Getting started

**Your app makes promises. invariantly keeps them.**

invariantly turns the promises an application makes ("an order is never shipped before it is paid", "a refund never exceeds what was paid", "the audit log cannot be changed") into a registry of rules, `invariants.yaml`, and ties each rule to the tests that check it. It is for people who write code with AI coding agents: the agents may change *how* the app keeps its promises, and a change to *which* promises it makes is reported on the pull request for a human to review. It works with vitest and pytest tests in existing TypeScript and Python projects.

For every command see [commands.md](commands.md); for the shortest example see the [README](../README.md#example-without-ai).

## How it looks

A rule in `invariants.yaml`:

```yaml
version: 0
rules:
  - id: INV-02
    statement: An order is never shipped before it is paid.
    source: ADR-007, "no shipping on credit"
    rationale: Someone adds a shortcut transition and goods leave the warehouse unpaid.
    status: approved
    tests:
      - "test/orders.test.ts::refuses to ship an unpaid order"
```

The rule names the test that guards it. `invariantly link` proposes these entries for you and you approve them, so you do not edit your tests. The test in `test/orders.test.ts` stays as it is (here with a small local `ship`, so the file runs on its own with vitest):

```ts
import { it, expect } from "vitest";

function ship(order: { id: number; paid: boolean }) {
  if (!order.paid) throw new Error("unpaid");
  return { ...order, shipped: true };
}

it("refuses to ship an unpaid order", () => {
  expect(() => ship({ id: 1, paid: false })).toThrow("unpaid");
});
```

A pytest test is named the same way, for example `tests/test_orders.py::test_unpaid_order`.

Alternatively a test can carry the rule id itself, `[INV-02]` in a vitest title or `@pytest.mark.invariant("INV-02")` in pytest; both ways can be mixed.

`invariantly check` with the link in place, then after the test is renamed so the link no longer resolves:

```text
$ npx @invariantly/cli check
✔ invariants.yaml: 1 rule(s), each with an active test (1 test file(s))

$ npx @invariantly/cli check
✖ invariants.yaml: 2 problem(s) (1 test file(s))
  INV-02  no active test
  INV-02  linked test not found: test/orders.test.ts::refuses to ship an unpaid order  [/rules/0/tests/0]
```

The first exits `0`, the second `1` (`link-not-found`), so CI fails until the rule points to a real, active test again.

## Try a broken link without AI

No agent needed; requires Node.js 22 or newer. In an empty directory, save the rule above as `invariants.yaml` and the test as `test/orders.test.ts`, then:

1. `npx @invariantly/cli validate` passes.
2. `npx @invariantly/cli check` passes.
3. Rename the test, for example to `"refuses to ship unpaid orders"`, and run `check` again: it fails with `linked test not found`, as above.
4. Fix the entry in `tests:` to the new name; `check` passes again.

## Step by step, with review between the steps

`npx @invariantly/cli init` does steps 1 and 3 in one command on a repository with no `invariants.yaml` ([reference](commands.md#start-with-no-registry-init)). The steps below do the same with a review after each draft. Steps 1 and 3 use the `claude` CLI you installed and signed in to yourself; `npx @invariantly/cli doctor` tells you whether it starts.

1. **Draft rules.** `npx @invariantly/cli propose` asks one agent, read-only, which promises your repository already makes and writes them to a draft, `invariants.proposed.yaml`. The agent misses rules; the draft is a starting point. [Reference](commands.md#write-a-draft-registry-propose)
2. **Review and approve by hand.** Edit the draft, add what the agent missed, set `status: approved` on the rules you accept, then run `npx @invariantly/cli apply` to merge it into `invariants.yaml` (or rename it to `invariants.yaml`, or move the approved rules into your existing one by hand), then run `npx @invariantly/cli validate`. [Registry format](format.md) · [`apply`](commands.md#merge-a-reviewed-draft-into-the-registry-apply)
3. **Link tests.** `npx @invariantly/cli link` proposes links from your existing tests to rules without one, in a draft, `invariants.links.proposed.yaml`, that lists each proposal as `test` plus `reason`. Review it, then run `npx @invariantly/cli apply` to add the links, or copy only the value of `test`, as a string, into the rule's `tests:` list by hand; the reason is for your review. `link` exits `0` also when it has nothing to propose, so run `check` afterwards. Or add `[INV-NN]` markers to tests yourself. [Reference](commands.md#propose-test-links-for-uncovered-rules-link) · [Markers with a coding agent](linking-tests-with-an-agent.md)
4. **Check.** `npx @invariantly/cli check` fails while any rule has no active test; `check --base main` also reports whether a branch changes a promise. [Reference](commands.md#check-that-every-rule-has-a-test-check)
5. **Check pull requests.** Add `uses: invariantly-dev/invariantly@<full commit SHA>` after `actions/checkout` (with `fetch-depth: 0`) in a `pull_request` workflow. The job fails on an invalid registry, a rule without an active test, an unknown marker or a broken registry link. A contract change appears in the job summary as advisory and does not fail the job; who must approve a merge is decided by your repository settings. [Reference](github-action.md)

What the result means and what it does not prove: [green-check.md](green-check.md). What leaves your machine: [agent-runner.md](agent-runner.md#what-leaves-your-machine). Project status and roadmap: [status.md](status.md).

## Would a test catch a violation? Probes

(since 0.0.21, advisory) A green `check` says each rule has an active test, and with `--report` that the test ran. It does not say that the test would fail if the code broke the rule, and it prints the same line before and after an edit that removed the assertion that mattered. A **probe** adds that one piece of evidence, by hand: you plant one named violation of a rule, run your tests, take it back, and `invariantly probe record` writes down, per linked test, whether it detected the planted violation. `check` then shows whether that result still applies to the test files as they are now. invariantly applies nothing, takes nothing back and runs no test; you or your agent do the loop below. The full reference is [Record a probe](commands.md#record-a-probe-probe-record) and [What `check` shows](commands.md#what-check-shows-probe-states).

### A minimal example

One rule, a price function, and two linked tests in two layers:

```yaml
# invariants.yaml
version: 0
rules:
  - id: INV-01
    statement: A discount never makes a price negative.
    source: Example
    rationale: Customers would be paid to buy.
    status: approved
```

```ts
// src/price.ts
export const discounted = (price: number, off: number): number => Math.max(0, price - off);

// src/cart.ts
import { discounted } from "./price";
export const total = (prices: number[], off: number): number =>
  prices.reduce((sum, price) => sum + discounted(price, off), 0);
```

```ts
// test/price.test.ts
import { expect, it } from "vitest";
import { discounted } from "../src/price";

it("[INV-01] discount never goes below zero", () => {
  expect(discounted(10, 3)).toBe(7);
  expect(discounted(1, 5)).toBe(0);
});

// test/cart.test.ts
import { expect, it } from "vitest";
import { total } from "../src/cart";

it("[INV-01] cart total stays non-negative", () => {
  expect(total([1, 3], 2)).toBe(1);
});
```

### 1. Describe the probe

Write `invariants.probes.yaml` beside `invariants.yaml` and commit it. It says, for a person or an agent, how to plant the violation and how to take it back; invariantly never interprets that text.

```yaml
version: 0
probes:
  - id: INV-01-no-clamp
    rule: INV-01
    violation: |
      In src/price.ts, make `discounted` return `price - off` instead of
      `Math.max(0, price - off)`. Nothing else changes.
    revert: Revert the probe commit.
    touches: [src/price.ts]
```

From now on `check` shows one state per probe and linked test. Before the first run, both tests are *not confirmed* (never probed):

```text
$ npx @invariantly/cli check
✔ invariants.yaml: 1 rule(s), each with an active test (2 test file(s))
Probes: 0 of 2 linked tests confirmed by a planted violation (0 assertion compared, 0 failure not compared); 0 need re-confirmation; 2 not confirmed (1 probe, 1 of 1 rules probed)
```

Optional keys: `depends` lists files the tests rely on (a helper, a fixture, the runner configuration), so that an edit there is seen too; `expect` gives, per linked test, a text its failure message must contain, so that a crash is not taken for a failed assertion. (The parenthesis after *confirmed* in the *Probes* line, since 0.0.22, counts the confirmations with the assertion compared and with the failure not compared, so you can see how many rest on an `expect`.) See [the probe file](commands.md#the-probe-file-invariantsprobesyaml).

### 2. Run the loop

Plant the violation only in a separate worktree. The work tree you commit and merge from never contains it; the planted commit is never pushed and never merged.

```bash
# 0. Before anything is planted, in the main work tree, on the correct commit:
npx @invariantly/cli check --json > "$TMP/before.json"
#    STOP unless probes.tests lists the probe id, its rule and every linked test you expect it to judge.
git status --porcelain
#    STOP unless this prints nothing (no change on disk, none staged).
npx vitest run --reporter=json --outputFile="$TMP/ok.json"
npx @invariantly/cli stamp "$TMP/ok.json"

# 1. Plant the violation in a separate worktree, never in the main one.
git worktree add --detach "$TMP/probe-INV-01" HEAD
cd "$TMP/probe-INV-01"
#    apply the violation by hand (or: git apply <patch>), then:
git commit -am "probe INV-01-no-clamp (planted, never merged)"
npx vitest run --reporter=json --outputFile="$TMP/planted.json"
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

Stop when:

1. `check` does not list the probe id, its rule, or the linked tests you expect (a missing or misspelled probe file, a rule id that is not in the registry, a test that is not linked): fix the probe file first. `stamp --probe` checks only the syntax of the id, not that the probe exists.
2. `git status --porcelain` prints anything before planting or before recording. This is the check for the index and for files `probe record` does not compare.
3. `probe record` exits `2`: nothing was written; do what the reason says. For a planted file in the work tree, make it equal to the correct commit by hand, or record from a fresh worktree of the correct commit; the tool does neither.
4. Never push or merge the planted commit. It stays in `.git` by its id (the record names it) until your own `git gc` removes it; `probe record` does not need it afterwards.

A worktree shares `.git` with the main work tree, so `probe record` reads the planted commit from the main one. The old loop in a single work tree (plant, commit, `git revert`) still works; `probe record` (unreleased) refuses when a planted file is visibly left behind in the work tree, but it does not check the index.

Keep the reports outside the repository (`$TMP` here): they are not committed, only their hashes go into the record. `probe record` prints one line per linked test, then a `Record:` line that says whether the record file was written, and a last line that says what the tests detected. It exits `0` when every linked test detected the planted violation:

```text
probe INV-01-no-clamp (planted violation of INV-01), correct 5aff454, planted 93c2593:
  detected      test/cart.test.ts::[INV-01] cart total stays non-negative (failure not compared; add expect to tell an assertion from a crash)
  detected      test/price.test.ts::[INV-01] discount never goes below zero (failure not compared; add expect to tell an assertion from a crash)
Record: written; invariants.probes.record.json, 2 entries
Planted violation INV-01-no-clamp: detected by 2 of 2 linked tests of INV-01
```

**Before it judges any test**, `probe record` compares the work tree with both commits, for every file whose bytes differ between the correct and the planted commit (not only `touches`). A file must equal its version in the correct commit. If one equals its version in the planted commit (for a file the planted commit deleted: if it is absent), equals neither version, or cannot be read, nothing is written, no test is judged, and it exits `2`, naming each file:

```text
✖ planted violation INV-01-no-clamp is still in the work tree:
  src/price.ts: equal to its version in the planted commit 93c2593
Record: not written; invariants.probes.record.json does not exist
Planted violation INV-01-no-clamp: no test judged; record again when every listed file equals its version in the correct commit 5aff454
```

The probe file, the record file and every `patch` the probe file names are not compared (and not opened for it). When the comparison passes, it prints nothing of its own: it does **not** see the index (staged changes), which commit HEAD is, untracked files the planted commit did not track, or files outside the diff of the two commits. Git filters (`ident`, smudge filters, LFS) can make an unchanged file look like a third version, and on a case-insensitive file system a rename only in case may compare either way. That is why the procedure keeps its `git status` stop conditions.

A test can also be *inconclusive* (the test files differ between the two runs, the correct run was not green for it, the violation was not applied, it was not executed in the violation run, it failed for another reason than `expect` names, or, since 0.0.22, it ended with a JUnit `<error>` only, such as a pytest fixture failing on setup, and the probe has no `expect` for it). An inconclusive test gets no entry; fix what the reason names and run the loop again.

### 3. Read the states in `check`

```text
$ npx @invariantly/cli check
✔ invariants.yaml: 1 rule(s), each with an active test (2 test file(s))
Probes: 2 of 2 linked tests confirmed by a planted violation (0 assertion compared, 2 failure not compared); 0 need re-confirmation; 0 not confirmed (1 probe, 1 of 1 rules probed)
```

Now someone edits `test/price.test.ts` and deletes the line `expect(discounted(1, 5)).toBe(0);`. Every test still passes, and `check` still exits `0`, but the state changes:

```text
$ npx @invariantly/cli check
✔ invariants.yaml: 1 rule(s), each with an active test (2 test file(s))
⚠ INV-01: test/price.test.ts::[INV-01] discount never goes below zero needs re-confirmation for probe INV-01-no-clamp: test/price.test.ts changed since it detected the planted violation at 93c2593 (this says nothing about the product code)
Probes: 1 of 2 linked tests confirmed by a planted violation (0 assertion compared, 1 failure not compared); 1 needs re-confirmation; 0 not confirmed (1 probe, 1 of 1 rules probed)
```

**On *needs re-confirmation*:** a file the result depends on changed. A test whose assertion was removed and a safe refactor of the same test read exactly the same here: `check` only knows that the file changed. Look at the change, then run the loop again on the current commit. Here the unit test passes with the planted violation, so `probe record` exits `1`:

```text
  not detected  test/price.test.ts::[INV-01] discount never goes below zero: it passed with the planted violation; either it does not detect this violation, or the change did not reach the code it runs; no longer detects planted violation INV-01-no-clamp (detected it at 93c2593)
```

and `check` shows:

```text
⚠ INV-01: test/price.test.ts::[INV-01] discount never goes below zero not confirmed for probe INV-01-no-clamp: it did not detect the planted violation at be94f65; no longer detects planted violation INV-01-no-clamp (detected it at 93c2593)
Probes: 1 of 2 linked tests confirmed by a planted violation (0 assertion compared, 1 failure not compared); 0 need re-confirmation; 1 not confirmed (1 probe, 1 of 1 rules probed)
```

Had the edit been a safe refactor, the same run would have given *detected*, and the state would be *confirmed* again.

(Since 0.0.22) a confirmation also belongs to what it was judged against: the rule's statement and the probe's `expect` for that test. Reword the rule's statement, or add, change or remove an `expect`, and the test *needs re-confirmation* with the cause named, for example `… the rule's statement changed since it detected the planted violation at 93c2593 …`. After a change of `expect`, record the probe again with your existing reports. (Since 0.0.23) after a change of the rule's statement, run the loop again: `probe record` reads the registry at both stamped commits and refuses reports made under another statement (every linked test *inconclusive: not judged against the rule's current statement*, nothing written, exit `2`), so the old reports cannot confirm the new statement. Re-wrapping or re-quoting the statement without changing its value does not count as a change. A record written by 0.0.21 has no criteria, so each of its entries reads *needs re-confirmation* (`its entry was recorded before criteria were kept`) until you record the probe again. Editing `touches` or the `violation` text does **not** change the state: record the probe again yourself when you change what it describes.

**On *not confirmed*:** either the probe was never run for this test (`never probed`: run the loop), or the test passed with the planted violation. Then there are two possibilities, and they look the same: the test does not detect this violation, or the change did not reach the code the test runs. Check first that the violation was planted where the test reaches it (`touches` narrows this down, it cannot rule it out). If it was, restore or add the assertion the test needs, commit, and run the loop again. *No longer detects planted violation* means an earlier run of the same probe was detected by this test: review what changed in the test since that commit.

### What *confirmed* does not mean

*Confirmed* means: this linked test failed with this one planted violation, its file and the files the probe lists in `depends` are byte for byte the files it had then (line endings aside), and the rule's statement and the probe's `expect` for it are the ones it was judged against. It does **not** mean that the test is sufficient or that the rule is protected: it says nothing about any other way to break the rule. It does not mean that the code is correct now, that nothing the test relies on changed outside the listed files, that the test failed on the right assertion (unless the probe gives `expect`), or that the record is genuine: the record is not signed, and anyone who can commit can write one, so review changes to it like code. The states are advisory: they never change the exit code of `check` or the result of the GitHub Action, which shows them as one *Probes* line in its job summary ([how](github-action.md#probe-states)). More in [What a green check means](green-check.md#would-the-linked-test-catch-a-violation).
