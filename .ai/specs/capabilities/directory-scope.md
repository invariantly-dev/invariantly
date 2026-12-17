# Capability: directory-scope

Lets a maintainer point `invariantly analyze`, `propose`, `link`, `init` and `apply` at one directory of a larger repository with `--scope <dir>`, so that one package gets its own registry, drafts, tests and reading budget, while every run without the flag still works on the whole work tree.

How each command behaves without the flag, and everything `--scope` does not change:

- `analyze`: [analyze.md](analyze.md)
- `propose`: [propose.md](propose.md)
- the `local` runner and its passes: [local-runner.md](local-runner.md)
- `init`: [*`invariantly init`*](../2026-12-13-init.md#-invariantly-init) in its dated spec
- `apply`: [*`invariantly apply` (PR 1)*](../2026-12-13-init.md#-invariantly-apply-pr-1) in the same spec
- `link`: [*`invariantly link [dir] [--json]`*](../2026-12-12-link-tests-to-rules.md#invariantly-link-dir---json) and its Delta, [*Capability: link*](../2026-12-12-link-tests-to-rules.md#capability-link), in its dated spec

## Requirement: One explicit analysis directory (INV-34)
`analyze`, `propose`, `link`, `init` and `apply` SHALL accept one `--scope <dir>` resolved from the invocation's current directory, independently of `[dir]`. Without the flag, or when it names the work-tree root, each command SHALL behave exactly as if the flag did not exist.

### Scenario: Repository lookup and selection differ
- WHEN invoked from `packages/a` with `analyze ../b --scope .` and both are in the same work tree
- THEN `analyze` selects `packages/a`. Without the flag it selects their work-tree root.

### Scenario: Invalid selection
- WHEN the selected directory is absent, outside the located tree, unsafe or unreadable
- THEN the exit is `2` with a diagnostic on stderr and empty stdout, before agent startup, connection or write. The scope is never widened.

Source: .ai/specs/2026-12-17-directory-scope.md

## Requirement: Registry-local output (INV-19, INV-21, INV-24, INV-26)
The commands that write SHALL target only the selected directory and use paths relative to it.

### Scenario: An independent package
- WHEN the root has a registry but `packages/a` has none and scoped `init` succeeds
- THEN only `packages/a` gains a registry. Running `check` on that filename resolves the links without a scope flag.

Source: .ai/specs/2026-12-17-directory-scope.md

## Requirement: Scoped exploration (INV-31, INV-33, INV-34)
The commands SHALL request only selected content, enforce the selection in the tools they control, and disclose the installed runner's limitation.

### Scenario: A sibling changes
- WHEN only files outside `packages/a` change between two identical scoped local plans
- THEN planned paths, skip counts and plan hash stay identical. No connection is made.

### Scenario: Installed runner disclosure
- WHEN a strict subdirectory is selected for an installed agent job
- THEN a warning before launch says that outside content may still be read and sent. Each job uses the versioned `scope-v1` instruction, which is identified wherever prompt versions are reported.

### Scenario: Linked registry
- WHEN a scoped `propose` or `link` finds a registry that is a symbolic link to a sibling's
- THEN the exit is `2`, without reading its contents or starting a runner.

Source: .ai/specs/2026-12-17-directory-scope.md

## Requirement: Apply reviewed drafts to the selected registry (INV-24, INV-25)
`apply` SHALL resolve the same scope as the agent commands and validate every input against that directory before committing one registry update. Scoped notices, draft headers and recovery hints SHALL recommend `invariantly apply --scope <dir>` after review.

### Scenario: Both default drafts
- WHEN `packages/a` has reviewed rules and links drafts and the links reference a new rule and an active test in `packages/a`
- THEN scoped `apply` merges rules first and links second into `packages/a/invariants.yaml` in one write. The root and sibling registries remain byte-identical.

### Scenario: Wrong registry
- WHEN a draft generated for `packages/a` is named in unscoped `apply`, copied into the root defaults or offered to `packages/b` with the same rule ids
- THEN the exit is `1` for the mismatched draft content, the message identifies the required scope, and all drafts and registries are untouched. An explicitly out-of-scope path fails earlier with exit `2`.

### Scenario: Failed preflight or merge
- WHEN the selected temporary path exists or a named draft escapes the selection
- THEN the exit is `2` before writing. If a link instead matches only a sibling test, the exit is `1` and neither draft is committed.

Frozen by: the existing unscoped tests in `packages/cli/test/{analyze,init,propose,link,apply,local-single-pass-golden,local-passes}.test.ts`, and `unscoped-golden.test.ts`, recorded on the build before the change.

Source: .ai/specs/2026-12-17-directory-scope.md
