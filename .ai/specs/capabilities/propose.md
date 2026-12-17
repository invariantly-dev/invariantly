# Capability: propose

Lets a solo builder turn one read-only agent run over their repository, with `invariantly propose [dir] [--json]`, into a draft registry, `invariants.proposed.yaml`, to complete and approve, without the tool ever changing `invariants.yaml` or any other file.

Without `--scope`, `propose` works on the whole work tree that contains `[dir]`, and `<root>` below is its root. With `--scope <dir>`, the selected directory takes the place of `<root>`, for the analysis, the registry it reads and the draft it writes, and `[dir]` still only finds the repository. See [directory-scope.md](directory-scope.md).

## Requirement: Command surface and usage errors (INV-20)
`invariantly propose [dir] [--json]` SHALL accept at most one positional (default `.`) and the flag `--json`, and one `--scope <dir>` ([directory-scope.md](directory-scope.md)). Any other positional, `--base`, or an unknown flag SHALL exit `2` with the usage text on stderr, start nothing and create nothing. `--help` SHALL list `propose` and its exit codes.

### Scenario: Extra argument
- WHEN `invariantly propose a b` or `invariantly propose --base main` runs with a fake `claude` on `PATH`
- THEN the exit is `2`, stderr shows the usage text, the fake recorded no start, and no `invariants.proposed.yaml` exists

### Scenario: Help
- WHEN `invariantly --help` runs
- THEN the output contains the `propose` usage line and a `propose` exit-code line

Source: .ai/specs/2026-12-11-propose.md; .ai/specs/2026-12-17-directory-scope.md

## Requirement: No agent, no notice and no file in CI (INV-12)
`propose` SHALL, when `CI` is set to anything but empty, `false` or `0`, print the runner's CI message and exit `2` before it resolves `[dir]`, reads or stats any file or starts any process.

### Scenario: CI=true through the command
- WHEN `CI=true invariantly propose <repo>` runs under `fs-trace.mjs` with a fake `claude` on `PATH`
- THEN the exit is `2`, stderr contains "not available in CI" and not the notice, the fake recorded no start, and the trace holds no entry inside `<repo>` and no `spawn`

Source: .ai/specs/2026-12-11-propose.md

## Requirement: Checks before the agent, in order (INV-20)
`propose` SHALL run the checks of Proposed Solution steps 2–7 in that order. It SHALL exit `2` without starting an agent when `[dir]` is missing or not a directory, is not in a git work tree `git.ts` can read, or the root holds only `.git`. It SHALL also exit `2` without starting an agent when **anything** exists at `<root>/invariants.proposed.yaml`, when the root is not writable, when `invariants.yaml` exists but cannot be read or is invalid, or when a prompt file is missing. With `--scope`, the selected directory is resolved after the work tree is found and before the checks of the draft and the registry; a refused or empty directory, or a registry in it that is a symbolic link, SHALL also exit `2` without starting an agent.

### Scenario: Draft already exists (#70 AC3)
- WHEN `<root>/invariants.proposed.yaml` is, in turn, a regular file with known bytes, an empty file, a directory, a symlink to a file outside the repository, and a dangling symlink
- THEN each run exits `2`, stderr names the path, the fake recorded no start, the entry's bytes, type and link target are unchanged, the symlink's target file is unchanged and was never opened (trace), and the trace has no `open` of the path

### Scenario: Invalid registry
- WHEN `invariants.yaml` has two rules with the same id
- THEN the exit is `2`, stderr points to `invariantly validate`, the fake recorded no start, and no draft exists

### Scenario: Order of checks
- WHEN the directory is not a repository **and** a draft-named file exists in it, or the draft exists **and** `invariants.yaml` is invalid
- THEN the message is the one of the earlier check (not a repository; draft exists)

Source: .ai/specs/2026-12-11-propose.md; .ai/specs/2026-12-17-directory-scope.md

## Requirement: Prompt and promptVersion
`propose` SHALL call `runAgents` exactly once with one job. With no `invariants.yaml`, the prompt SHALL be the bytes of `candidates-v3.md` and `promptVersion` SHALL equal `analyze`'s. With a valid `invariants.yaml`, the prompt SHALL be the bytes of `candidates-v3.md`, `"\n"` and `skip-registry-v1.md`, and `promptVersion` SHALL be `candidates-v3+<12 hex>+skip-registry-v1+<12 hex>`. With `--scope`, the fixed `scope-v1` instruction follows either prompt and `promptVersion` ends with `+scope-v1`.

### Scenario: Same analysis as analyze without a registry (#68 AC2)
- WHEN `analyze --json` and `propose --json` run on two identical repositories without `invariants.yaml`, with the same fake scenario
- THEN the fake recorded the same arguments for both, each recorded stdin equals the committed bytes of `packages/cli/prompts/candidates-v3.md` (read by the test, not through `loadPrompt`), and both `promptVersion` values are equal

### Scenario: Addendum with a registry (#70 AC5)
- WHEN `propose` runs on a repository with a valid `invariants.yaml`
- THEN the recorded stdin equals v3 + `"\n"` + the addendum file, and `promptVersion` carries both hashes

### Scenario: Addendum pinned
- WHEN the unit test hashes `packages/cli/prompts/skip-registry-v1.md`
- THEN the hash equals the pinned value

Source: .ai/specs/2026-12-11-propose.md; .ai/specs/2026-12-17-directory-scope.md

## Requirement: Covered and repeated statements removed by invariantly (#70 AC5)
`propose` SHALL drop every candidate whose normalised statement (Q2) equals that of a rule in `invariants.yaml` (any status) or of an earlier candidate, with a `statement-covered` or `statement-repeated` warning, whatever the agent was told. Two statements that differ only in runs of spaces inside the text SHALL NOT count as the same (#104). No draft id SHALL equal an id in `invariants.yaml`.

### Scenario: Covered statements ignored
- WHEN the fake returns a candidate whose statement is an existing `approved` rule's statement with leading and trailing spaces and without its trailing period, one equal to a `to-confirm` rule's statement, the same new statement twice, and two new statements
- THEN the draft holds exactly the two new statements and the first copy of the repeated one, `warnings[]` holds two `statement-covered` entries naming the existing ids and one `statement-repeated` entry, and no draft id is in the registry

##### Scenario: Inner spacing is kept (#104)
- WHEN two candidates' statements are `Accept "A  B".` (two spaces) and `Accept "A B".`
- THEN neither is dropped, the draft holds both, and each statement reads back from the draft exactly as cleaned (two spaces and one space)

##### Scenario: Case is kept (#98)
- WHEN two candidates' statements are `The JSON field "ID" is required.` and `The JSON field "id" is required.`, or a candidate's statement differs from a registry rule's only in case
- THEN neither is dropped as `statement-repeated` or `statement-covered`

Source: .ai/specs/2026-12-11-propose.md

## Requirement: Ids (#70 AC4)
`propose` SHALL number draft rules from one more than the highest numeric id in `invariants.yaml` (any status), zero-padded to the widest existing digit run (at least 2), consecutively in draft order. With no registry it SHALL start at `INV-01`.

### Scenario: Id table (unit)
- WHEN the registry ids are none; `INV-01`…`INV-18`; `INV-001`, `INV-018`; `INV-99`; `INV-01`, `INV-100`; `INV-05` only, with status `to-confirm`
- THEN the first draft ids are `INV-01`, `INV-19`, `INV-019`, `INV-100`, `INV-101`, `INV-06`

Source: .ai/specs/2026-12-11-propose.md

## Requirement: A valid, ordered, serialised draft
The draft SHALL be a format-v0 registry built only through the `yaml` `Document` API, with the shape, order and comments of *The draft file*. Every comment line SHALL be a single line. Values SHALL be the agent's text with only ANSI sequences, control characters, bidirectional controls and U+2028, U+2029 and U+FEFF removed, each line break and tab turned into one space, and leading and trailing whitespace trimmed; runs of spaces inside a value SHALL be kept (#104). A rule kept with a `source-missing` or `source-unverified` warning SHALL have a comment line above it that names the warning. A draft written without `--scope` SHALL pass `validate` with exit `0`. A draft written with `--scope` is the same checked registry plus one top-level key, `draftScope`, which binds it to its directory: `validate` refuses it until `invariantly apply --scope <dir>` has merged it. No candidate that passed the filters SHALL be missing from it.

### Scenario: Order and statuses
- WHEN the fake returns code-only and documented candidates across lenses `7`, `1`, `3`, `" 2 "` and `"x"`, interleaved
- THEN the draft lists all documented rules (status `proposed`) before all code-only rules (status `to-confirm`). Within each group the lens order is `1`, `2`, `3`, `7`, then `x`, with the agent's order kept within a lens. Ids rise in file order, and the count of rules equals the count of kept candidates.

### Scenario: Hostile strings stay data
- WHEN a candidate's statement contains `"`, `: `, `#`, a leading `- `, `\n- id: INV-99`, ` - id: INV-98`, `\x1b[2J` and `‮`, and an evidence item contains `\n` followed by `version: 1`
- THEN the draft parses to exactly the built object (one rule per kept candidate, `version: 0`, and the parsed `id` fields are exactly the assigned ids, with no `INV-98` or `INV-99` among them; the text may still appear inside a statement), every comment line starts with `#` after indentation, and `invariantly validate invariants.proposed.yaml` exits `0`

### Scenario: The in-memory check detects a bad draft (unit)
- WHEN the step-11 checker is called directly on hand-corrupted pairs: a `text` whose parse differs from `data` (an extra rule), a `text` with a duplicate id, a rule with an empty `statement`, an id already in the registry, and two rules with the same normalised statement (#98)
- THEN it rejects each one and names the problem

### Scenario: Validation failure writes nothing (unit)
- WHEN the in-memory check fails (through the `checkDraft` seam, wired to the real checker in production)
- THEN the exit is `1`, stdout is empty, stderr says nothing was written, and the `open` seam was never called

### Scenario: Empty after cleaning
- WHEN one candidate's statement is only `\x1b[2J\u0007` and another candidate is normal
- THEN the first is dropped with a `value-empty` warning, the draft holds the second, and the exit is `0`

##### Scenario: Too long after cleaning (#98)
- WHEN a candidate's `statement`, `source` or `rationale` is longer than 2 000 characters after the Q6 value cleaning, including two statements that differ only after character 2 000
- THEN each such candidate is dropped with `value-too-long: candidate <n>: <field> is longer than 2000 characters; dropped` before the statement filter, it is counted in the human "removed before writing" line, a value of exactly 2 000 characters is kept whole, and no value in the draft is cut

Source: .ai/specs/2026-12-11-propose.md; .ai/specs/2026-12-17-directory-scope.md

## Requirement: Writes only the draft, exclusively and completely (INV-19)
The `invariantly propose` process SHALL create no file other than `<root>/invariants.proposed.yaml`, SHALL create it with `O_CREAT | O_EXCL | O_NOFOLLOW` only after step 11 passed, and SHALL change no other file, `invariants.yaml` and every contract path included. When writing fails after creation, it SHALL delete only the file it created (same device and inode as its own handle) and exit `2`; it SHALL delete nothing else. It SHALL never open, read or follow a path named in the agent's output.

### Scenario: Repository untouched except the draft
- WHEN `propose` runs under `fs-trace.mjs` (extended to record `open` flags) against a temporary repository with `invariants.yaml`, a contract path, a committed file and an untracked file, with the fake in scenario `ok-propose`
- THEN a content hash of every file under the repository, `.git` included, taken before equals one taken after for every path except the new draft. `invariants.yaml` is byte-identical. `git status --porcelain` shows the earlier untracked file and `?? invariants.proposed.yaml` only. The trace has exactly one `open` with a write flag (the draft path, with `O_EXCL`), it comes after the fake's `spawn`, and there is no other write, rename, unlink, mkdir or copy entry.

### Scenario: Every failure leaves no file
- WHEN the fake runs scenarios `garbage`, `ok-empty`, `denied`, `crash` and `ok` (all sources outside)
- THEN no draft exists, the repository hashes are unchanged, and the trace has no write-class entry

### Scenario: A draft appears during the run (order matters)
- WHEN the fake (configured with a `waitForFile` gate) has recorded its start, the test then creates `invariants.proposed.yaml` with known bytes and releases the gate
- THEN the exit is `2`, stderr says the draft appeared while the agent ran, the test's bytes are unchanged, and stdout is empty

### Scenario: Write fails after creation (unit)
- WHEN the injected file handle's `write` rejects with `ENOSPC`
- THEN `unlink` is called once, on the draft path, only after `lstat`'s device and inode matched the handle's `fstat`, and the exit is `2` with empty stdout

### Scenario: The trace catches a forbidden write (negative control)
- WHEN a control harness under the same preload also appends to `invariants.yaml`
- THEN the same assertion fails on it

Source: .ai/specs/2026-12-11-propose.md

## Requirement: Output and exit codes (INV-20)
With `--json`, stdout SHALL be exactly the E03 report of the drafted candidates in draft order and nothing else, and the file SHALL still be written. On any failure, stdout SHALL be empty and no draft SHALL exist that this run created. Human output SHALL follow *Human output*: no percentage, and every agent string passed through `printable()`.

### Scenario: JSON shape and pairing
- WHEN `propose --json` succeeds
- THEN `Object.keys` of the document equal `schemaVersion, promptVersion, candidates, warnings`, `candidates[i].statement` passed through the value cleaning of Q6 equals rule *i*'s statement in the draft, and the draft exists

### Scenario: Draft guidance (#70 AC6)
- WHEN `propose` succeeds in human mode
- THEN stdout says it is a draft to complete, tells the owner to add missing rules and to approve each rule, says no rule is linked to a test and that `invariantly check` fails until marked tests exist, and contains no `%`

### Scenario: Exit codes
- WHEN the outcomes of the exit-code table below are produced, each with the fake or a unit seam
- THEN each exit code matches the table and stdout is empty on every non-zero exit

Exit codes of `propose` (all from the existing 0/1/2 table):

| Outcome | Exit | File |
|---|---|---|
| draft with at least one rule written | `0` | created |
| runner `invalid-output`, `empty` or `denied-tool` | `1` | none |
| every candidate dropped (outside sources, empty after cleaning, statements already in `invariants.yaml`, repeated) | `1` | none |
| the built draft fails the in-memory check (step 11) | `1` | none |
| usage error; `[dir]` missing, not a directory, not in a readable git work tree; nothing to analyse | `2` | none |
| anything exists at `invariants.proposed.yaml` (file, directory, symlink, …) before the run | `2` | untouched |
| a draft appeared during the run (`EEXIST` at write) | `2` | the other one, untouched |
| root not writable; write, `fsync` or `close` failed (own file removed) | `2` | none |
| `invariants.yaml` unreadable or invalid; prompt file missing (broken install) | `2` | none |
| runner `ci`, `unsupported-platform`, `missing`, `unusable`, `not-signed-in`, `agent-error`, `timeout`, `bad-options` | `2` | none |

Source: .ai/specs/2026-12-11-propose.md

## Requirement: Notice and wording (INV-15)
Before the agent starts, `propose` SHALL print the notice of step 8 to stderr in both modes. The notice, every `propose` message and the draft header SHALL match no INV-15 deny-list pattern.

### Scenario: Notice first, wording clean
- WHEN `propose --json` runs with scenario `ok-propose`
- THEN the notice comes before any other stderr line, and the deny-list scan, extended to `propose`'s `MESSAGES`, the notice and the draft header, finds nothing

Source: .ai/specs/2026-12-11-propose.md

## Requirement: The draft is ignored by validate and check unless named
`invariantly validate` and `invariantly check` without a file argument SHALL read only `invariants.yaml`. `check` SHALL never treat `invariants.proposed.yaml` as a registry or as a test file. `validate invariants.proposed.yaml` SHALL validate the draft (a draft written with `--scope` fails on its `draftScope` key; see *A valid, ordered, serialised draft*).

### Scenario: Draft beside a registry
- WHEN a repository holds a valid `invariants.yaml` whose rules all have marked tests, and an `invariants.proposed.yaml` with rules `INV-90`, `INV-91` whose statements and comments contain `[INV-99]`
- THEN `check` and `check --json` exit `0` with `ruleCount` equal to the registry's and no unknown marker, `validate` reports the registry's rule count, and `validate invariants.proposed.yaml` exits `0` with 2 rules

### Scenario: Draft rules do not count as registry rules
- WHEN the same repository also gets a test file `a.test.ts` with a test named `[INV-90] …`
- THEN `check` exits `1` and reports `[INV-90]` as a marker naming no rule in the registry, which shows that the draft's `INV-90` was not read as a registry rule

This is a pin of today's behaviour, not a new guard: `index.ts` defaults `file` to `invariants.yaml` for both commands. `check.ts` scans only `*.test.*`/`*.spec.*` (`TEST_FILE`) and pytest's Python files, and reads only the registry it is given. So no behaviour changes; the test pins it.

Source: .ai/specs/2026-12-11-propose.md; .ai/specs/2026-12-17-directory-scope.md

## Requirement: Lazy loading (INV-06)
`validate` and `check` SHALL never resolve `propose.js`, `analyze.js`, `runner.js` or `node:child_process`. `index.ts` SHALL import `./propose.js` exactly once, inside the `propose` branch.

### Scenario: Static and runtime import checks
- WHEN the existing `[INV-06]` tests run
- THEN `./propose.js` is allowed only with the same exactly-once, inside-its-branch assertion as `./doctor.js` and `./analyze.js`, and the import trace of `check`/`validate` holds no `dist/propose.js`

Frozen by: the existing `[INV-06]` tests in `packages/cli/test/check.test.ts`. They are extended, never weakened; the reviewer checks this.

Source: .ai/specs/2026-12-11-propose.md
