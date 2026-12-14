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
