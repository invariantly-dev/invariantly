<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/invariantly-dev/invariantly/main/docs/assets/invariantly-logo-dark.svg">
    <img src="https://raw.githubusercontent.com/invariantly-dev/invariantly/main/docs/assets/invariantly-logo-light.svg" alt="invariantly" width="360">
  </picture>
</p>

<p align="center">
  <strong>Your app makes promises. invariantly keeps them.</strong>
</p>

invariantly turns the promises an application makes ("an order is never shipped before it is paid", "a refund never exceeds what was paid", "the audit log cannot be changed") into a registry of rules, `invariants.yaml`, and ties each rule to the tests that check it. It is for people who write code with AI coding agents: the agents may change *how* the app keeps its promises, and a change to *which* promises it makes is reported on the pull request for a human to review. It works with vitest and pytest tests in existing TypeScript and Python projects.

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

## Try it without AI

No agent needed; requires Node.js 22 or newer. In an empty directory, save the rule above as `invariants.yaml` and the test as `test/orders.test.ts`, then:

1. `npx @invariantly/cli validate` passes.
2. `npx @invariantly/cli check` passes.
3. Rename the test, for example to `"refuses to ship unpaid orders"`, and run `check` again: it fails with `linked test not found`, as above.
4. Fix the entry in `tests:` to the new name; `check` passes again.

## Get started

Steps 1 and 3 use the `claude` CLI you installed and signed in to yourself; `npx @invariantly/cli doctor` tells you whether it starts.

1. **Draft rules.** `npx @invariantly/cli propose` asks one agent, read-only, which promises your repository already makes and writes them to a draft, `invariants.proposed.yaml`. The agent misses rules; the draft is a starting point. [Reference](https://github.com/invariantly-dev/invariantly/blob/main/docs/commands.md#write-a-draft-registry-propose)
2. **Review and approve by hand.** Edit the draft, add what the agent missed, set `status: approved` on the rules you accept, rename it to `invariants.yaml` (or move the approved rules into your existing one), then run `npx @invariantly/cli validate`. [Registry format](https://github.com/invariantly-dev/invariantly/blob/main/docs/format.md)
3. **Link tests.** `npx @invariantly/cli link` proposes links from your existing tests to rules without one, in a draft, `invariants.links.proposed.yaml`, that lists each proposal as `test` plus `reason`. Copy only the value of `test`, as a string, into the rule's `tests:` list; the reason is for your review. `link` exits `0` also when it has nothing to propose, so run `check` afterwards. Or add `[INV-NN]` markers to tests yourself. [Reference](https://github.com/invariantly-dev/invariantly/blob/main/docs/commands.md#propose-test-links-for-uncovered-rules-link) · [Markers with a coding agent](https://github.com/invariantly-dev/invariantly/blob/main/docs/linking-tests-with-an-agent.md)
4. **Check.** `npx @invariantly/cli check` fails while any rule has no active test; `check --base main` also reports whether a branch changes a promise. [Reference](https://github.com/invariantly-dev/invariantly/blob/main/docs/commands.md#check-that-every-rule-has-a-test-check)
5. **Check pull requests.** Add `uses: invariantly-dev/invariantly@<full commit SHA>` after `actions/checkout` (with `fetch-depth: 0`) in a `pull_request` workflow. The job fails on an invalid registry, a rule without an active test, an unknown marker or a broken registry link. A contract change appears in the job summary as advisory and does not fail the job; who must approve a merge is decided by your repository settings. [Reference](https://github.com/invariantly-dev/invariantly/blob/main/docs/github-action.md)

## What leaves your machine

`validate` and `check` only read files as text: they never run your tests and make no network or AI call. The GitHub Action makes no AI call and reads no secret, but it downloads the pinned `@invariantly/cli` from npm at run time (and Node, if the runner has none), so it needs access to the npm registry. `doctor` starts only `claude --version`.

The agent commands `analyze`, `propose` and `link` run the `claude` CLI you installed and signed in to yourself, with read-only tools, and never in CI. invariantly does not sign it in and never reads its credentials. Before the agent starts, each command prints a notice: the agent reads files in your repository and sends their content to the model provider through your own CLI. You are responsible for staying within your own agreement with the provider. `propose` and `link` each write one draft file and nothing else. Details: [agent runner](https://github.com/invariantly-dev/invariantly/blob/main/docs/agent-runner.md), [threat model](https://github.com/invariantly-dev/invariantly/blob/main/SECURITY.md).

## What a green check means

A passing `check` means every rule has an active test linked by a marker or by its `tests` list. The scan is static: it reads test files as text and does not know every test-runner setting (for example a vitest `include` that excludes a file), so run your test suite too. It also does not prove that the test would catch a violation of the rule; running each linked test against a planted violation is on the roadmap. **A wrong link is worse than no link**: it makes a rule look guarded when it is not, so keep a link only if you agree that the test checks the promise.

**Did the linked test actually run?** (since 0.0.8) In a project with Vitest installed, write a fresh report and pass it to `check`:

```bash
npx vitest run --reporter=json --outputFile=vitest.json
npx @invariantly/cli check --report vitest.json
```

By default the GitHub Action checks links statically. Set its `reports` input to verify execution ([how](https://github.com/invariantly-dev/invariantly/blob/main/docs/github-action.md#check-that-linked-tests-ran)). A rule fails the execution check when all its active linked tests are known to be absent or skipped. When execution cannot be determined (an unmatched or ambiguous test, a rule outside the report's scope, an empty report), `check` can still exit `0`, so read the warnings and the "could not be matched" line. A failing test still counts as executed, so keep the test runner and invariantly as two separate required checks. Pass only reports from the same commit and workflow run: evidence from several reports is combined, and an old report can hide a test that no longer runs. pytest works through JUnit XML ([reference](https://github.com/invariantly-dev/invariantly/blob/main/docs/commands.md#check-execution-from-runner-reports-check---report)).

## Status

**Early (0.0.x).** The current CLI version is 0.0.10. The registry format is version 0 and may change before 1.0. The GitHub Action is on `main` but not in a release tag yet; reference it by commit SHA. Test generation and the local panel are being built.

The idea comes from contracts in [Truss](https://github.com/finiteloop/truss): people read short, precise promises and machines check that the code keeps them. invariantly brings that way of working to existing Python and TypeScript projects, using ordinary tests.

## What invariantly is not

- **Not an end-to-end UI testing tool.** Tools such as e2e or Playwright check what a user can do through the interface. invariantly guards domain and code-level promises; a change to which promises the app makes is reported on the pull request for review (advisory). You can use both.
- **Not a hosted service.** It runs on your machine and in your CI.

## Roadmap

- Adapters: pytest (with Hypothesis, on your consent) and vitest (with fast-check).
- `generate`: graph, architecture, property and stateful tests, each with a self-test that catches a planted violation.
- Verification: run each linked test against a planted violation, so a rule counts as verified only when its test fails, not just linked.
- `serve`: a local panel on `127.0.0.1` to review rules, runs and pull requests.
- Agents run through the coding-agent CLI you already installed and signed in to (for example Claude Code or Codex), through your own API key, or through a local model. invariantly never handles your credentials.
- Repository code runs in a container by default.

## Documentation

- [Commands](https://github.com/invariantly-dev/invariantly/blob/main/docs/commands.md): `validate`, `check`, `check --base`, `doctor`, `analyze`, `propose`, `link`, with exit codes and `--json` output.
- [Registry format](https://github.com/invariantly-dev/invariantly/blob/main/docs/format.md): every field, test markers and registry links.
- [How agent commands run `claude`](https://github.com/invariantly-dev/invariantly/blob/main/docs/agent-runner.md)
- [Run it in GitHub Actions](https://github.com/invariantly-dev/invariantly/blob/main/docs/github-action.md)
- [Linking existing tests to your rules with a coding agent](https://github.com/invariantly-dev/invariantly/blob/main/docs/linking-tests-with-an-agent.md)
- [Security policy and threat model](https://github.com/invariantly-dev/invariantly/blob/main/SECURITY.md) · [Backward compatibility](https://github.com/invariantly-dev/invariantly/blob/main/BACKWARD_COMPATIBILITY.md) · [Changelog](https://github.com/invariantly-dev/invariantly/blob/main/CHANGELOG.md)

## License

[Apache-2.0](https://github.com/invariantly-dev/invariantly/blob/main/LICENSE)

Trademarks: see [TRADEMARKS.md](https://github.com/invariantly-dev/invariantly/blob/main/TRADEMARKS.md) for how the invariantly name and logo may be used.
