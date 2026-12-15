# Capability: github-action-check

Lets maintainers run `invariantly check` on every pull request in GitHub Actions, without AI or credentials, and fail the job on coverage problems.

## Requirement: Coverage gate on pull requests
The system SHALL, when its GitHub Action runs on a pull request, run `invariantly check` against the PR's base, and fail the job when `check` exits non-zero or the Action encounters a setup or reporting error.

### Scenario: Rule without an active test
- WHEN a PR leaves INV-03 with no active test and the workflow runs the Action
- THEN the job fails and the job summary names INV-03

### Scenario: Full coverage and no contract change
- WHEN every rule has an active test and the PR touches no contract path, registry rule or guarding test
- THEN the job passes and the summary says every rule has an active test and there is no contract change

Source: .ai/specs/2026-12-06-github-action-check.md

## Requirement: Advisory contract-change summary
The system SHALL show a contract change found by `check --base` in the job summary, with each reason, marked as advisory, and SHALL NOT fail the job or apply a label because of it.

### Scenario: Contract path touched
- WHEN a PR changes a file matching a `contract_paths` glob and coverage is complete
- THEN the job passes and the summary shows a `contract-change` section with a `contract-path` reason for that file, marked advisory

### Scenario: Unknown reason kind
- WHEN a CLI reports a reason kind the renderer does not know
- THEN the job summary lists the kind as-is and the Action keeps the CLI exit code

### Scenario: Unknown warning code
- WHEN the CLI reports a structurally valid warning with an unfamiliar string code
- THEN the job summary lists the code as-is and the Action keeps the CLI exit code

Source: .ai/specs/2026-12-06-github-action-check.md

## Requirement: Missing base history
The system SHALL exit `2` when the base ref cannot be resolved or has no merge base, and SHALL suggest `fetch-depth: 0` on `actions/checkout`.

### Scenario: Shallow checkout
- WHEN the workflow uses the default shallow `actions/checkout` (`fetch-depth: 1`) and the PR base SHA or merge base is missing from the checkout
- THEN the Action exits `2`, failing the job, and the log and job summary show the CLI's message and tell the maintainer to set `fetch-depth: 0` on `actions/checkout`.

Source: .ai/specs/2026-12-06-github-action-check.md

## Requirement: No AI and no credentials
The system SHALL need only `contents: read`, read no secret or token, install no agent CLI, and make no AI call.

### Scenario: Static audit of the definition
- WHEN `action.yml` and `action/run.mjs` are inspected
- THEN they reference no `secrets.*`, `github.token` or `GITHUB_TOKEN`, install no agent CLI, and the script imports only `node:fs`, `node:path`, `node:process`, `node:os` and `node:child_process` (no network or AI module)

Source: .ai/specs/2026-12-06-github-action-check.md

## Requirement: Pinned CLI version
The system SHALL run the exact `@invariantly/cli` version declared in the package manifest shipped with the Action.

### Scenario: Version pinned by the Action release
- WHEN the workflow uses Action tag `v0.0.3`
- THEN the job runs `@invariantly/cli@0.0.3`, and the summary footer names that version

Source: .ai/specs/2026-12-06-github-action-check.md

## Requirement: Required execution input
The system SHALL accept the input `require-execution` (`"true"`, `"false"` or empty), pass it to the CLI only through `env:` as `--require-execution`, refuse any other value and `"true"` without `reports` with exit `2`, and fail the job when the CLI reports a not-covered rule (exit `1`).

### Scenario: Missing pytest report in CI
- WHEN `reports` names only the vitest reports of a run whose rules are partly linked to pytest tests, and `require-execution: "true"`
- THEN the job fails and the summary lists each not-covered rule with reason and tests

### Scenario: Input off
- WHEN the same workflow runs with `require-execution` unset
- THEN the job result is the same as today and the not-covered rules appear as notes

### Scenario: Invalid value
- WHEN `require-execution: "yes"`
- THEN the job fails with exit `2` before anything is installed

Source: .ai/specs/2026-12-15-check-report-require-execution.md
