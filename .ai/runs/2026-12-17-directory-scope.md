# Narrow agent commands to one directory

Source doc: .ai/specs/2026-12-17-directory-scope.md

## Goal

Let `analyze`, `propose`, `link`, `init` and `apply` select one directory with `--scope <dir>`, so a maintainer can spend the reading budget on one package and keep its registry there. Every existing invocation stays as it is.

## Scope

A new shared resolver `packages/cli/src/scope.ts`, the fixed `scope-v1` prompt, the `draftScope` binding of scoped drafts and its check in `apply`, the flag in `index.ts`, rules, docs and tests. The local runner's tools, plan and loop are confined through their existing interfaces.

## Non-goals

Package discovery, several scopes in one run, pruning of nested registries, pooled checks, new Action inputs, a change to registry format v0, and changes to `git.ts`, `merge.ts`, `check.ts`, `base.ts`, `report.ts`, `stamp.ts`, `local-http.ts`, the schema or the Action.

## Implementation plan

1. Freeze unscoped behaviour in a golden file recorded on the unchanged build.
2. Add the resolver with unit tests.
3. Scope the four agent commands, the local tools and the plan. Bind generated drafts.
4. Scope `apply` and refuse drafts generated for another directory.
5. Wire the flag and help, then test the built CLI end to end.
6. Update rules, contract paths and docs.
7. Run the full validation and review.

## Risks

- All changes touch contract paths. A maintainer must approve them in the PR.
- The installed CLI cannot be confined. The notice and docs say so.
- A maintainer must still do phase 3 of the spec (owner acceptance on a real monorepo) before the merge. Phase 3 is not part of this run. The Delta archive (spec step 7) follows that acceptance.

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles.

### Phase 1: Characterize and resolve

- [ ] 1.1 Freeze unscoped behaviour
- [ ] 1.2 Shared scope resolver with unit tests

### Phase 2: Integrate and verify

- [ ] 2.1 Scope the agent commands and bind generated drafts
- [ ] 2.2 Scope apply and refuse drafts for another directory
- [ ] 2.3 Wire the flag and help, with end-to-end tests
- [ ] 2.4 Update rules, contract paths and docs
- [ ] 2.5 Full validation
