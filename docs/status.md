# Status and roadmap

## Status

**Early (0.0.x).** The current CLI version is 0.0.24. It stops `check` from reading a helper called inside a test callback written as a `function` with a return type as a nested test (#228). 0.0.23 made `probe record` refuse reports made under another statement of the rule, so after a statement change a probe must be run again before it confirms, and stopped `check` from reading a helper called inside a test's callback as a nested test. 0.0.22 added the GitHub Action's advisory *Probes* line and a walkthrough of the probe loop, and tightened what *confirmed* means: a JUnit `<error>` alone is no detection, the confirmed count is split into assertion compared and failure not compared, and a confirmation is tied to the rule's statement and `expect` it was recorded under, so probe records written by 0.0.21 must be recorded again. Probes (since 0.0.21) have now been used once, by the owner, on one private pilot repository, besides the test fixtures and our own minimal example; they are still not validated with outside users and still advisory. The registry format is version 0 and may change before 1.0. The GitHub Action is on `main` but not in a release tag yet; reference it by commit SHA. Test generation and the local panel are being built.

The idea comes from contracts in [Truss](https://github.com/finiteloop/truss): people read short, precise promises and machines check that the code keeps them. invariantly brings that way of working to existing Python and TypeScript projects, using ordinary tests.

## What invariantly is not

- **Not an end-to-end UI testing tool.** Tools such as e2e or Playwright check what a user can do through the interface. invariantly guards domain and code-level promises; a change to which promises the app makes is reported on the pull request for review (advisory). You can use both.
- **Not a hosted service.** It runs on your machine and in your CI.

## Roadmap

Everything in this list is planned, not shipped.

- Adapters: pytest (with Hypothesis, on your consent) and vitest (with fast-check).
- `generate`: graph, architecture, property and stateful tests, each with a self-test that catches a planted violation.
- Probes: record, per linked test, whether it detected a deliberate, hand-planted violation of its rule, and show in `check` whether that result still applies to the test files as they are now. Recording a probe ([`probe record`](commands.md#record-a-probe-probe-record)) and the advisory states in `check` ([what check shows](commands.md#what-check-shows-probe-states)) ship in 0.0.21; the GitHub Action's advisory *Probes* line ([Probe states](github-action.md#probe-states)) ships in 0.0.22, and the loop is walked through in [Getting started](getting-started.md#would-a-test-catch-a-violation-probes); they have been used once, by the owner, on one private pilot repository, not yet by outside users; still planned: an opt-in flag that fails `check` on them. A probe shows that a test detected one named violation, never that the test is sufficient.
- `serve`: a local panel on `127.0.0.1` to review rules, runs and pull requests.
- Agents run through the coding-agent CLI you already installed and signed in to (for example Claude Code or Codex), through your own API key, or through a local model. invariantly never handles your credentials.
- Repository code runs in a container by default.

### Available since 0.0.13: report provenance

A consistency check that a runner report belongs to the commit and CI run being checked. It catches mistakes (a stale file, a cache, another run's artifact); it does not prove that a report is genuine.

- [`stamp`](commands.md#stamp-a-runner-report-stamp) writes `<report>.provenance.json` next to a report: its bytes, the HEAD commit, the CI run and, since 0.0.20, the directory the tests belong to (the current one, or `--scope <dir>`). Stamping the same report bytes again is refused for another commit, run id, attempt or directory and is idempotent for the same ones; a regenerated report (other bytes) gets a new manifest.
- [`check --report`](commands.md#report-provenance-advisory) compares each report with that manifest. By default a mismatch is only a warning and the report still counts. Since 0.0.20, for a registry below the repository's root, a report of another package's directory is a mismatch too.
- [`check --report … --require-provenance`](commands.md#require-provenance---require-provenance) refuses every report that does not match and exits `2`.
- The GitHub Action's [`require-provenance`](github-action.md#require-report-provenance) input does the same in CI.
- Since 0.0.15, [`check --report … --require-execution`](commands.md#require-execution---require-execution) exits `1` for every linked rule none of whose tests a supplied report shows as executed (no report of its test family was passed, or no entry can be matched to its tests). It is a rule-level check: it does not tell whether every test job sent its report. The GitHub Action's matching input [`require-execution`](github-action.md#require-execution) (default `"false"`, since 0.0.16) passes the flag.

Still planned, not shipped:

- **A policy for several attempts of the same job.** Today a report stamped in an earlier attempt of the same run and commit is accepted, so a report from attempt 1 and one from attempt 2 of the same job both count; the `Provenance:` line says how many matching reports came from an earlier attempt.
- **Completeness of the report set:** a check that every test job of the run sent its report (a list of required jobs, with job identifiers in the manifest), so a missing report cannot go unnoticed even when its rules ran elsewhere. `--require-execution` covers the part of this that the supplied reports can show.

### Planned: release evidence and local models

Also planned, not shipped, for teams that must show evidence for a software release (starting with suppliers of dual-use software), in this order:

1. **A local-model runner:** agent commands run on a model hosted on your own machine or network, so no repository content leaves it. The `claude` runner stays. A local model will be recommended only after it is measured the same way the `claude` runner's proposals were. In progress: the first part, `analyze --runner local` on a loopback endpoint, is available and labelled experimental (since 0.0.14; [details](agent-runner.md#the-local-runner-experimental)); the measurement, the other agent commands and endpoints elsewhere on your network are still planned.
2. **Offline installation**, and a GitHub Action that does not download from npm.
3. **A per-release evidence export:** a traceability file (CSV or JSON, with checksums) of rules, linked tests and runner reports for one release.
4. **Verification:** the step above that runs each linked test against a planted violation.
5. **Reviewer and approver roles**, only after we have talked to someone who actually receives such a report.

invariantly is not validated for this use yet, and does not claim to meet any release-evidence or certification requirement.

## Documentation

- [Getting started](getting-started.md): what invariantly is, how a rule and its test look, and the step-by-step workflow.
- [Commands](commands.md): every command, with exit codes and `--json` output.
- [Registry format](format.md): every field, test markers and registry links.
- [What a green check means](green-check.md)
- [How agent commands run `claude`](agent-runner.md), including what leaves your machine
- [Run it in GitHub Actions](github-action.md)
- [Linking existing tests to your rules with a coding agent](linking-tests-with-an-agent.md)
- [An agent skill for working with invariantly](linking-tests-with-an-agent.md#an-agent-skill-for-working-with-invariantly) (unreleased): `skills/invariantly/SKILL.md`, what `check` means and what a coding agent may do about it
- [Security policy and threat model](../SECURITY.md) · [Backward compatibility](../BACKWARD_COMPATIBILITY.md) · [Changelog](../CHANGELOG.md)

## License and trademarks

[Apache-2.0](../LICENSE). See [TRADEMARKS.md](../TRADEMARKS.md) for how the invariantly name and logo may be used.
