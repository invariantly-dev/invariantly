# Capability: local-runner

Lets a user run `invariantly analyze --runner local` against an OpenAI-compatible model server on their own machine, with invariantly's own confined read-only tools; this file records the requirements added or changed since directed passes (earlier ones live in .ai/specs/2026-12-15-local-runner.md).

Without `--scope`, the tools and the plan cover the whole work tree. With `--scope <dir>`, the selected directory takes its place: the tools refuse every path outside it, and the plan walks only its files, with paths relative to it. This is enforced, unlike with the installed `claude` CLI. See [directory-scope.md](directory-scope.md). "Scope" in the requirements below means a pass's scope, the set of files of one pass; with `--scope` it always lies inside the selected directory.

## Requirement: Directed passes, opt-in
WHEN `analyze --runner local --passes <n>` is given with `n` from 2 to 12, THEN invariantly derives the plan without a model and runs at most `n` passes one after another, each a new conversation started once, each with its own read budget, turn cap, timeout and at most one D38 correction.

Frozen by: none (new behaviour; guarded by the new `[INV-33]` tests and the golden single-pass test).

### Scenario: Default unchanged
- WHEN neither `--passes` nor `--scope` is given
- THEN requests, notice, progress lines, stdout, `--json` and `promptVersion` are byte for byte those of today

### Scenario: Bad value or wrong runner
- WHEN `--passes` is 1, 13, not an integer, or given without `--runner local`, or on another command
- THEN exit `2`, nothing contacted

### Scenario: Never in parallel, never repeated
- WHEN a run has several passes
- THEN the fake server never sees two requests open at once, each pass's first request is sent once, and no pass's messages are sent again after it ends

Source: .ai/specs/2026-12-16-local-runner-directed-passes.md; .ai/specs/2026-12-17-directory-scope.md

## Requirement: Deterministic plan
### Scenario: Same tree, same plan
- WHEN the plan is made twice for the same tree (with `--scope`, the same selected directory) and `n`, with directory entries returned in different orders
- THEN both plans and their hashes are identical

### Scenario: Disjoint and complete
- WHEN a plan is made
- THEN every regular file walked in the work tree (with `--scope`, in the selected directory) is either in exactly one pass or counted in exactly one skip category

### Scenario: Dot-directories not entered (Q16)
- WHEN the tree has a directory whose name starts with a dot, at the root or nested
- THEN no file under it is in any pass, it is listed once under *directories not entered*, a file whose own name starts with a dot is still planned, and in passes mode the tools refuse a path under it as out of scope

### Scenario: Documentation first
- WHEN the tree has documentation files
- THEN pass 1 holds exactly them; WHEN it has none, THEN no documentation pass exists

### Scenario: Too many files
- WHEN the walk exceeds 20,000 files
- THEN exit `2`, nothing contacted

Source: .ai/specs/2026-12-16-local-runner-directed-passes.md; .ai/specs/2026-12-17-directory-scope.md

## Requirement: Scope enforced by the tools
### Scenario: Read outside the scope
- WHEN the model asks `read_file` for a planned file of another pass, or for a binary or skipped file
- THEN it gets the error result `outside this pass's scope`, the fake file system records no `lstat` and no open of that path, the refused-call count is unchanged and the pass's out-of-scope count rises

### Scenario: Listing and search
- WHEN `list_files` or `search` is called without a path
- THEN only pass files (and directories leading to them) are listed or scanned

Source: .ai/specs/2026-12-16-local-runner-directed-passes.md

## Requirement: Continue after a model-side pass failure
### Scenario: One pass invalid, others fine
- WHEN pass 2 of 3 returns an invalid final answer (after its one correction) and passes 1 and 3 return candidates
- THEN exit `0`, `candidates[]` holds those of passes 1 and 3, and `warnings[]` holds `pass-failed: pass 2 of 3: invalid-output (…)`

### Scenario: Server failure stops
- WHEN the server returns `500` in pass 2
- THEN no further request is sent, exit `2`, stdout empty, and the message names pass 2

### Scenario: All passes fail
- WHEN every pass ends with `invalid-output`, `denied-tool` or `empty`
- THEN exit `1`, stdout empty; WHEN at least one of them ended in `timeout` after a reply, THEN exit `2`

### Scenario: Hung server
- WHEN the server accepts pass 2's first request and never answers
- THEN pass 2 ends with `timeout` before any reply, the run stops with exit `2`, and pass 3 is never started

### Scenario: Context exhausted
- WHEN any pass ends with `context-exhausted`
- THEN the run stops with exit `2`, nothing used

Source: .ai/specs/2026-12-16-local-runner-directed-passes.md

## Requirement: Exact duplicates removed in passes mode
### Scenario: Same statement in two passes
- WHEN passes 1 and 3 each return a candidate whose statements are equal after `normaliseStatement`
- THEN the first is kept, the second is dropped with `statement-repeated`, and a candidate that differs in any other word is kept

Source: .ai/specs/2026-12-16-local-runner-directed-passes.md

## Requirement: `--plan-only`
### Scenario: Plan without a connection
- WHEN `analyze --runner local --passes 4 --plan-only` is run
- THEN the plan is printed to stdout, exit `0`, and no connection is opened (the fake server sees nothing; no socket is created)

### Scenario: With `--json`, or in CI
- WHEN `--json` is added, or `CI` is set
- THEN exit `2`, nothing printed to stdout

Source: .ai/specs/2026-12-16-local-runner-directed-passes.md

## Requirement: Passes in `--json` and `promptVersion`
### Scenario: Passes recorded
- WHEN `--passes` and `--json` are given and the run succeeds
- THEN the document has `passes[]` with one entry per planned pass, and `promptVersion` ends with `+local-pass-v1+<12 hex>+plan-v1+<12 hex>`; with `--scope`, `+scope-v1` stands earlier, right after the task's own version

Source: .ai/specs/2026-12-16-local-runner-directed-passes.md; .ai/specs/2026-12-17-directory-scope.md

## Requirement: At most two agents, one by default, never retried (INV-14)
WHEN the `local` runner runs, THEN it runs one job at a time (with `--passes`, the passes strictly one after another, each a new conversation started at most once), never repeats exploration or a pass, never retries a failed HTTP request, and asks for a job's final answer once more only after a format refusal under INV-32.

Frozen by: the existing `[INV-14]` tests in `packages/cli/test/local-runner.test.ts`, `local-analyze-boundary.test.ts`, `runner.test.ts` and `runner-boundary.test.ts`, run unchanged before the change.

Source: .ai/specs/2026-12-16-local-runner-directed-passes.md

## Requirement: Context window never silently exceeded (INV-32)
WHEN a job runs (with `--passes`, each pass), THEN every limit and check of INV-32 applies to it on its own, including at most one D38 correction per pass. The exits INV-32 names (`2` for an exhausted context, `1` for a cut-off final answer) end the run in single-pass mode. With `--passes`, an exhausted context also ends the run with exit `2` (Q13 (c)), and a cut-off final answer ends only its pass.

Frozen by: the existing `[INV-32]` tests in `packages/cli/test/local-runner.test.ts` and `local-analyze-boundary.test.ts`, run unchanged before the change.

Source: .ai/specs/2026-12-16-local-runner-directed-passes.md
