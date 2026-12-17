# Capability: analyze

Lets a solo builder preview, with `invariantly analyze [dir] [--json]`, the candidate rules one read-only agent run finds in their repository, with each source checked without being opened and nothing written.

Without `--scope`, `analyze` works on the whole work tree, whichever directory inside it `[dir]` names; the requirements below describe that default. With `--scope <dir>`, the selected directory takes the place of the work-tree root: read "the root" and "the repository" below as that directory, except where `[dir]` is used to find the repository. See [directory-scope.md](directory-scope.md).

## Requirement: Command surface and usage errors (INV-18)
`invariantly analyze [dir] [--json]` SHALL accept at most one positional (default `.`) and the flag `--json`, and one `--scope <dir>` ([directory-scope.md](directory-scope.md)). Any other positional, `--base`, or an unknown flag SHALL exit `2` with the usage text on stderr and start nothing. `--help` SHALL list `analyze` and its exit codes.

### Scenario: Extra argument
- WHEN `invariantly analyze a b` or `invariantly analyze --base main` runs with a fake `claude` on `PATH`
- THEN the exit is `2`, stderr shows the usage text, and the fake recorded no start

### Scenario: Help
- WHEN `invariantly --help` runs
- THEN the output contains the `analyze` usage line and an `analyze` exit-code line

Source: .ai/specs/2026-12-11-analyze.md; .ai/specs/2026-12-17-directory-scope.md

## Requirement: No agent and no notice in CI (INV-12)
`analyze` SHALL, when `CI` is set to anything but empty, `false` or `0`, print the runner's CI message and exit `2` before it resolves `[dir]`, reads any file or starts any process.

### Scenario: CI=true through the command
- WHEN `CI=true invariantly analyze <repo>` runs under `fs-trace.mjs` with a fake `claude` on `PATH`
- THEN the exit is `2`, stderr contains "not available in CI", stderr does not contain the notice, the fake recorded no start, and the trace holds no `stat`, `access` or `spawn` of the fake and no read inside `<repo>`

Source: .ai/specs/2026-12-11-analyze.md

## Requirement: Repository checks (INV-18)
`analyze` SHALL find the work tree that contains `[dir]` with `openRepo` and, without `--scope`, analyse it from its root; with `--scope`, it SHALL analyse only the selected directory, and `[dir]` still only finds the repository. It SHALL exit `2` without starting an agent when `[dir]` is missing or not a directory, is not inside a git work tree, is in a repository `git.ts` cannot read, when the root holds nothing but `.git`, or when the selected directory is refused or empty.

### Scenario: Not a git repository
- WHEN `[dir]` is a temporary directory with files and no `.git` above it
- THEN the exit is `2`, one stderr line names the directory, and the fake recorded no start

### Scenario: Empty repository
- WHEN `[dir]` is the root of a fresh `git init` with no other entries
- THEN the exit is `2`, stderr says there is nothing to analyse, and the fake recorded no start

### Scenario: Subdirectory
- WHEN `[dir]` is `<repo>/docs` and `--scope` is not given
- THEN the fake's recorded `cwd` is `<repo>`, and the notice names `<repo>`

Source: .ai/specs/2026-12-11-analyze.md; .ai/specs/2026-12-17-directory-scope.md

## Requirement: Notice before the run (INV-15)
Before the agent starts, `analyze` SHALL print the notice from Proposed Solution step 5 to stderr, in human and `--json` mode alike. The notice SHALL name the root, say that file content goes to the model provider through the user's own CLI, and say that the user is responsible for staying within their own agreement with the provider. It SHALL match no pattern of the INV-15 deny-list. With `--scope`, the notice names the selected directory and is followed by the lines of *Scoped exploration* in [directory-scope.md](directory-scope.md).

### Scenario: Notice shown, wording clean
- WHEN `analyze --json` runs with the fake in scenario `ok-sourced`
- THEN stderr contains the notice before any other line, stdout parses as one JSON document, and the INV-15 deny-list scan, extended to the notice and to every `analyze` message, finds nothing

Source: .ai/specs/2026-12-11-analyze.md; .ai/specs/2026-12-17-directory-scope.md

## Requirement: One job, the versioned prompt
`analyze` SHALL call `runAgents` exactly once with one job whose prompt is the bytes of `dist/prompts/candidates-v3.md`, with the default `parallel` and `timeoutMs`. `promptVersion` SHALL be `candidates-v3+` followed by the first 12 hex digits of the SHA-256 of those bytes. With `--scope`, the fixed `scope-v1` instruction follows those bytes and `promptVersion` gets `+scope-v1` after that hash.

### Scenario: One start, prompt on stdin
- WHEN `analyze` runs with the fake in scenario `ok-sourced`
- THEN the fake recorded exactly one `-p` start, its stdin equals the prompt file, and `--json`'s `promptVersion` equals the computed value

### Scenario: Prompt pinned
- WHEN the unit test hashes `packages/cli/prompts/candidates-v3.md`
- THEN the hash equals the pinned value, and the file contains `7. Interface contracts:` and does not contain `purely technical` (D30)

Source: .ai/specs/2026-12-11-analyze.md; .ai/specs/2026-12-17-directory-scope.md

## Requirement: Sources checked, never opened (INV-17)
`analyze` SHALL drop a candidate whose `source` is outside the repository by the lexical rules of step 8, without any file-system call for that path. It SHALL keep a candidate whose inside `source` is missing or goes through a symlink, with a warning. It SHALL never open, read or follow a path named in agent output. If every candidate is dropped, it SHALL exit `1`.

### Scenario: Outside, missing, symlink
- WHEN the fake returns candidates with sources `README.md`, `docs/gone.md`, `../outside.md`, `/etc/passwd`, `C:/x`, `link/file.md` (with `link` a symlink to a directory outside the repository) and `README.md:12`
- THEN `README.md`, `README.md:12`, `docs/gone.md` and `link/file.md` are kept, the other three are dropped, `warnings[]` holds one `source-outside` entry for each dropped source, one `source-missing` entry and one `source-unverified` entry, the exit is `0`, and the trace holds no `open`, `stat` or `lstat` of `/etc/passwd`, `../outside.md` or the symlink's target

### Scenario: All outside
- WHEN every candidate's source is `../../../../etc/passwd` (the fake's `ok` scenario)
- THEN the exit is `1`, stdout is empty, and stderr holds the warnings and the "none was used" line

Source: .ai/specs/2026-12-11-analyze.md

## Requirement: Output (INV-18)
With `--json`, stdout SHALL be exactly `toJsonReport({ promptVersion, candidates, warnings })` and nothing else. On any failure stdout SHALL be empty. Human output SHALL pass every agent string through `printable()` (step 9) and SHALL never print the agent's stderr, its `result` text or any unvalidated output.

### Scenario: JSON shape
- WHEN `analyze --json` succeeds
- THEN `Object.keys` of the document equal `schemaVersion, promptVersion, candidates, warnings`, each candidate's keys equal the E03 list, and `schemaVersion` is `1`

### Scenario: Hostile text stripped
- WHEN a candidate's statement contains `\x1b[2J`, `\x1b]0;title\x07`, `\r`, `\u202e` and a 5 000-character tail
- THEN human stdout contains none of those control or bidirectional characters, and the statement is cut to 2 000 characters ending in `…`

### Scenario: Failure keeps stdout empty (command level)
- WHEN the fake runs scenario `garbage`, `ok-empty`, `denied` or `crash`
- THEN stdout is empty with and without `--json`, and the exits are `1`, `1`, `1` and `2`

### Scenario: Timeout (unit level)
- WHEN `analyze()` runs with the in-memory spawner hanging and a 500 ms `timeoutMs` passed through the unit seam (the command has no timeout flag)
- THEN stdout is empty, the exit is `2`, and the message names the effective timeout

Source: .ai/specs/2026-12-11-analyze.md

## Requirement: Writes nothing (INV-17)
The `invariantly analyze` process SHALL create, change or delete no file, in the analysed repository or anywhere else, on success and on every failure path, and the analysed repository SHALL be unchanged after every run. No `invariants.proposed.yaml` or other draft file SHALL exist after any run. The user's `claude` CLI is a separate process; what it keeps under the user's home directory is its own behaviour (runner spec, edge cases), and the agent itself has only read-only tools (INV-13).

### Scenario: Repository untouched
- WHEN `analyze` runs under `fs-trace.mjs` against a temporary git repository with a committed file and an untracked file, the fake in scenarios `ok-sourced`, `ok` and `denied`
- THEN a content hash of every file under the repository, `.git` included, taken before the run equals one taken after it (before any `git` command runs), `git status --porcelain` shows only the untracked file it showed before, no `invariants.proposed.yaml` exists, and the trace has no write, rename, unlink, mkdir or copy entry

### Scenario: The trace catches a write (negative control)
- WHEN a control harness under the same preload writes one file in the repository
- THEN the same assertion fails on it, which proves the test can see the break

Source: .ai/specs/2026-12-11-analyze.md

## Requirement: Lazy loading (INV-06)
`validate` and `check` SHALL never resolve `analyze.js`, `runner.js` or `node:child_process`. `index.ts` SHALL import `./analyze.js` exactly once, inside the `analyze` branch.

### Scenario: Static import check
- WHEN the existing `[INV-06]` static test reads `index.ts`
- THEN every dynamic import is an allowed module, `./doctor.js` or `./analyze.js`; each of the last two is imported exactly once, inside its own command branch (`doctor`, `analyze`)

### Scenario: Import trace
- WHEN the existing `[INV-06]` runtime import-trace test runs `check` and `validate`
- THEN neither resolves `dist/analyze.js`, `dist/runner.js` or a forbidden module, and a control run of `analyze` with an empty `PATH` resolves `node:child_process`

Source: .ai/specs/2026-12-11-analyze.md

## Requirement: Exit codes and stdout (INV-16, INV-18)
WHEN `--passes` is given, THEN exit `0` also covers a run in which at least one candidate is kept and other passes ended with a model-side failure, reported in `warnings[]`; a server or environment failure is exit `2`; with no kept candidate the exit is `2` if any pass timed out, else `1`; stdout stays empty on every non-zero exit; `--json` is the E03 report plus `passes[]`.

Frozen by: the existing `[INV-16]` tests in `packages/cli/test/candidates.test.ts`, `local-runner.test.ts`, `local-analyze-boundary.test.ts`, `runner.test.ts` and `runner-boundary.test.ts`, and the `[INV-18]` tests in `analyze.test.ts`, `analyze-boundary.test.ts`, `local-analyze-boundary.test.ts` and `cli.test.ts`, run unchanged before the change.

Source: .ai/specs/2026-12-16-local-runner-directed-passes.md
