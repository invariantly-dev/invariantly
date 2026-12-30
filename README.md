<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/invariantly-dev/invariantly/main/docs/assets/invariantly-logo-dark.svg">
    <img src="https://raw.githubusercontent.com/invariantly-dev/invariantly/main/docs/assets/invariantly-logo-light.svg" alt="invariantly" width="360">
  </picture>
</p>

Invariantly links the promises your product must keep (`invariants.yaml`) to the tests that check them, and fails the check when a promise has no active test.

## Commands

The CLI commands below require [Node.js 22+](https://nodejs.org/en/download). Run them in the project root.

| Command | Result |
|---|---|
| `npx @invariantly/cli init` | Creates `invariants.yaml` with proposed rules and test links, in one step. Uses AI. |
| `npx @invariantly/cli check` | Validates the registry, then checks each rule for an active test. |
| `npx @invariantly/cli validate` | Checks the format of `invariants.yaml`. |
| `npx @invariantly/cli check --report results.xml` | Reads the test report to see which tests ran. It does not run tests. |
| `npx @invariantly/cli stamp results.xml` | Records which commit and CI run a test report belongs to, for `check --report`. |
| `npx @invariantly/cli check --report results.xml --require-provenance` | Refuses a test report not stamped for this commit (and, in CI, this run). [Local run vs. CI](https://github.com/invariantly-dev/invariantly/blob/main/docs/commands.md#require-provenance---require-provenance). |
| `npx @invariantly/cli check --report vitest.json --report pytest.xml --require-provenance --require-execution` | Also fails when a linked rule has no test that ran in the supplied reports. |
| `npx @invariantly/cli check --base main` | Shows changes to rules and test links since the branch split from `main`. |
| `npx @invariantly/cli propose` | Saves proposed new rules in a separate draft file. Uses AI. |
| `npx @invariantly/cli link` | Saves suggested tests for rules without an active test in a draft file. Uses AI. |
| `npx @invariantly/cli apply` | Merges a draft you reviewed into `invariants.yaml`. |
| `npx @invariantly/cli analyze` | Shows proposed rules without a file change. Uses AI. |
| `npx @invariantly/cli doctor` | Checks that the Claude CLI starts. |
| `npx @invariantly/cli --help` | Lists all options. See the [command reference](https://github.com/invariantly-dev/invariantly/blob/main/docs/commands.md) for examples. |

A passing provenance check covers only the reports you pass to `check`. To include a test job in that verification, pass its report to `check`. Without `--require-execution`, a linked rule that no supplied report covers is only counted and `check` still passes; with it, `check` fails (CLI since 0.0.15, Action input `require-execution` since 0.0.16). [CLI](https://github.com/invariantly-dev/invariantly/blob/main/docs/commands.md#require-execution---require-execution) · [Action](https://github.com/invariantly-dev/invariantly/blob/main/docs/github-action.md#require-execution). To see whether a test catches a specific rule violation, plant the violation in a separate commit and compare both runs with `probe record`. [What a green check means](https://github.com/invariantly-dev/invariantly/blob/main/docs/green-check.md#would-the-linked-test-catch-a-violation).

Large repository? `--scope packages/a` (since 0.0.19) limits `init`, `propose`, `link`, `analyze` and `apply` to one directory with its own registry ([details](https://github.com/invariantly-dev/invariantly/blob/main/docs/commands.md#work-on-one-directory---scope)).

**Commands that use AI** run the `claude` CLI you installed and signed in to, read-only. They send content of your repository files to the model provider through that CLI, and they need macOS, Linux or WSL. You are responsible for staying within your own agreement with the provider. Experimental, since 0.0.14: `analyze --runner local` connects only to a loopback endpoint you name, such as a model server you run on this machine ([details](https://github.com/invariantly-dev/invariantly/blob/main/docs/agent-runner.md#the-local-runner-experimental)). `check`, `validate` and `apply` use no AI and work on Windows too.

## Example without AI

1. Open an empty folder in your code editor.
2. Save the rule in `invariants.yaml`:

   ```yaml
   version: 0
   rules:
     - id: INV-01
       statement: The discount cannot exceed the item price.
       source: Store policy
       rationale: A larger discount would make the price negative.
       status: approved
       tests:
         - "test_price.py::test_discount_limit"
   ```

3. Save the test in `test_price.py` in the same folder:

   ```python
   def discount(price, amount):
       return min(price, amount)

   def test_discount_limit():
       assert discount(100, 120) == 100
   ```

4. Run `npx @invariantly/cli check` in the terminal from that folder.

**Result:** `✔ invariants.yaml: 1 rule(s), each with an active test (1 test file(s))`. Invariantly found a test for the rule. `check` reads the files to verify the rule-to-test link. Run the tests separately.

[Getting started](https://github.com/invariantly-dev/invariantly/blob/main/docs/getting-started.md) · [Commands](https://github.com/invariantly-dev/invariantly/blob/main/docs/commands.md) · [Rule format](https://github.com/invariantly-dev/invariantly/blob/main/docs/format.md) · [GitHub Actions](https://github.com/invariantly-dev/invariantly/blob/main/docs/github-action.md) · [AI commands](https://github.com/invariantly-dev/invariantly/blob/main/docs/agent-runner.md) · [What a green check means](https://github.com/invariantly-dev/invariantly/blob/main/docs/green-check.md) · [License](https://github.com/invariantly-dev/invariantly/blob/main/LICENSE)
