# Status and roadmap

## Status

**Early (0.0.x).** The current CLI version is 0.0.12. The registry format is version 0 and may change before 1.0. The GitHub Action is on `main` but not in a release tag yet; reference it by commit SHA. Test generation and the local panel are being built.

The idea comes from contracts in [Truss](https://github.com/finiteloop/truss): people read short, precise promises and machines check that the code keeps them. invariantly brings that way of working to existing Python and TypeScript projects, using ordinary tests.

## What invariantly is not

- **Not an end-to-end UI testing tool.** Tools such as e2e or Playwright check what a user can do through the interface. invariantly guards domain and code-level promises; a change to which promises the app makes is reported on the pull request for review (advisory). You can use both.
- **Not a hosted service.** It runs on your machine and in your CI.

## Roadmap

Everything in this list is planned, not shipped.

- Adapters: pytest (with Hypothesis, on your consent) and vitest (with fast-check).
- `generate`: graph, architecture, property and stateful tests, each with a self-test that catches a planted violation.
- Verification: run each linked test against a planted violation, so a rule counts as verified only when its test fails, not just linked.
- `serve`: a local panel on `127.0.0.1` to review rules, runs and pull requests.
- Agents run through the coding-agent CLI you already installed and signed in to (for example Claude Code or Codex), through your own API key, or through a local model. invariantly never handles your credentials.
- Repository code runs in a container by default.

### Planned: release evidence and local models

Also planned, not shipped, for teams that must show evidence for a software release (starting with suppliers of dual-use software), in this order:

1. **Report provenance for `check --report`:** an option to require that every runner report belongs to the commit and CI run being checked, so a report from an earlier run cannot confirm that a test ran.
2. **A local-model runner:** agent commands run on a model hosted on your own machine or network, so no repository content leaves it. The `claude` runner stays. A local model will be recommended only after it is measured the same way the `claude` runner's proposals were.
3. **Offline installation**, and a GitHub Action that does not download from npm.
4. **A per-release evidence export:** a traceability file (CSV or JSON, with checksums) of rules, linked tests and runner reports for one release.
5. **Verification:** the step above that runs each linked test against a planted violation.
6. **Reviewer and approver roles**, only after we have talked to someone who actually receives such a report.

invariantly is not validated for this use yet, and does not claim to meet any release-evidence or certification requirement.

## Documentation

- [Getting started](getting-started.md): what invariantly is, how a rule and its test look, and the step-by-step workflow.
- [Commands](commands.md): every command, with exit codes and `--json` output.
- [Registry format](format.md): every field, test markers and registry links.
- [What a green check means](green-check.md)
- [How agent commands run `claude`](agent-runner.md), including what leaves your machine
- [Run it in GitHub Actions](github-action.md)
- [Linking existing tests to your rules with a coding agent](linking-tests-with-an-agent.md)
- [Security policy and threat model](../SECURITY.md) · [Backward compatibility](../BACKWARD_COMPATIBILITY.md) · [Changelog](../CHANGELOG.md)

## License and trademarks

[Apache-2.0](../LICENSE). See [TRADEMARKS.md](../TRADEMARKS.md) for how the invariantly name and logo may be used.
