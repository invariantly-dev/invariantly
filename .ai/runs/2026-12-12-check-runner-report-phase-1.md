# Check runner reports, Phase 1

Source doc: .ai/specs/2026-12-12-check-runner-report.md

## Goal

Let CI pass existing Vitest/Jest JSON and JUnit XML reports to `invariantly check`. A rule with a linked test can then report whether the runner executed any of its guarding tests.

## Scope

Phase 1 covers CLI report inputs, bounded parsing, matching, family scope, per-test and per-rule facts, documentation, and the proposed rule changes. Deselection upgrades, Action inputs and artifacts, and expanded Vitest title matching belong to later phases.

## Implementation plan

1. Pin legacy human and JSON CLI output and exit codes.
2. Generate fixtures with the pinned Vitest and an installed pytest.
3. Parse reports with bounded reads, UTF-8 validation, and JUnit subset validation.
4. Match report entries to the existing scan using paths and pytest keys.
5. Calculate family scope, execution states, and rule facts.
6. Connect report inputs and results to the built CLI.
7. Verify the read-only and no-network boundary.
8. Update the published command reference, compatibility policy, and invariant registry. Archive the Phase 1 capability and validate the full change.

## Risks

Ambiguous and unmapped entries can suppress execution evidence. Mapping must only use scanned paths and identifiers. Keep the report phase off the legacy command path. Keep the PR draft until a maintainer approves the contract changes in a comment. A pilot run against real CI reports is required before release.

## Progress

PR: #122

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles.

### Phase 1: Reports and the executed fact

- [x] 1.1 Characterize legacy check output — 96ca4e3
- [x] 1.2 Generate fixtures from real runners — b3e223a
- [x] 1.3 Parse reports and reject malformed input — cf08715
- [x] 1.4 Match report entries to scanned tests — 6ae3b7a
- [x] 1.5 Calculate scope, execution states, and rule facts — ae37716
- [x] 1.6 Expose report flags and output in the CLI — 65c6257
- [x] 1.7 Verify report input boundaries — 14a7887
- [x] 1.8 Update documentation and rules, archive the capability, and validate — 321537c
