# Bind a runner report to the directory it was produced for (phase 1, CLI)

Source doc: .ai/specs/2026-12-17-report-directory-binding.md

## Goal

`stamp` records the directory a report's tests belong to, and `check` on a registry below the work-tree root accepts a report only from that registry's directory or one below it. A registry at the root stays byte for byte as it is.

## Scope

Steps 1 to 5 of the spec's Implementation Plan: `stamp.ts`, `report.ts`, `check.ts`, `index.ts`, `invariants.yaml`, the command docs and the tests.

## Non-goals

- Phase 2 of the spec (steps 6 to 8): `action/run.mjs`, `docs/github-action.md` and the Delta archive into `.ai/specs/capabilities/`. They ship in a separate PR.
- Job identity, attempts and required jobs (Q8, Q9).
- A version bump, the schema, `scope.ts`, `git.ts` and `action.yml`.

## Implementation plan

1. Golden tests of a root registry on unchanged code, in their own commit, and the false green of case 1 pinned as it is today.
2. `stamp` writes the directory, takes `--scope` and refuses to re-label a report for another directory.
3. `check` reads and compares the directory, and the case 1 test flips to exit `2`.
4. The acceptance probe through the built CLI.
5. Rules and docs, then the full validation.

## Risks

- Contract paths change. The PR stays a draft until the maintainer posts a "Maintainer decision (contract change, Ask First)" comment. No autofix skill runs on it.
- Strict users with a package registry who stamp at the root, or with an older CLI, get exit `2`. The spec accepts this (Q3, Q5), and the release note must say so.

## Progress

PR: #209

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles.

### Phase 1: CLI

- [x] 1.1 Characterize a root registry on unchanged code — 0bbee2d
- [x] 1.2 Stamp the directory — e50ef0c
- [x] 1.3 Compare the directory in check — fbc2bfe
- [x] 1.4 Acceptance probe as automated tests — fbc2bfe
- [x] 1.5 Rules and docs — 4c32fbb
