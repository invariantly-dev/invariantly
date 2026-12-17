# Backward compatibility

Treat the surfaces below as contracts that users, their CI and their tests depend on. Before changing one, check this file; review skills block a change that breaks a surface without following its required path, and implementation skills warn when a change does not comply.

## Versioning: semver

`@invariantly/cli` follows [Semantic Versioning](https://semver.org/).

- **0.0.x (today)** — early release. Any breaking change to a surface below still needs the path in this file, a `contract-change` PR and a note in the release notes; it bumps at least the patch number and should bump the minor once the package reaches 0.1.
- **0.y.z, y ≥ 1** — a breaking change bumps `y`; a compatible addition bumps `z`.
- **≥ 1.0.0** — breaking → major; compatible addition → minor; fix → patch.
- The package version lives in `packages/cli/package.json` and is bumped only with a maintainer's approval.

The **registry format version** (the `version` field) is versioned separately from the package: a CLI release may support several format versions, and a format change never hides inside a patch release.

## Protected surfaces

### 1. Registry format and its `version` field

Files: `schema/invariants.v0.schema.json`, `docs/format.md`, `invariants.yaml`.

- `version` names the format. Today only `0` is valid (`"const": 0`).
- **Breaking:** removing or renaming a field, making an optional field required, narrowing an allowed value (the `id` pattern `^INV-[0-9]{2,}$`, the `status` or `check` enums), changing the meaning of a field, or changing the `status` default (`proposed`).
- **Compatible:** adding an optional field, adding a new enum value, relaxing a constraint, clarifying docs without changing meaning.
- **Required path for a breaking change:**
  1. Introduce a new format version (`version: 1`) with its own schema file (`schema/invariants.v1.schema.json`); keep the v0 schema file unchanged and published.
  2. Keep validating `version: 0` registries for at least one minor release, reporting a deprecation note, not a failure.
  3. Document the migration (old → new field by field) in `docs/format.md`.
  4. Ship it as a `contract-change` PR with a package version bump per semver.
- Version 0 is documented as a draft. While the package is 0.0.x, a maintainer may approve a v0 change in place instead of a new version; the PR must say so explicitly, and `docs/format.md` must record it (under *Changes within version 0*).
- In-place v0 changes so far: the optional rule field `tests` (registry links, `<file>::<name>` test identifiers), compatible; CLIs 0.0.6 and earlier reject a registry that uses it.
- Rule ids are stable references: an id is never reused or renumbered.

### 2. CLI exit codes

File: `packages/cli/src/index.ts`. Guarded by INV-04 (`validate`), INV-08 (`check`), INV-18 (`analyze`, with `packages/cli/src/analyze.ts`) and INV-20 (`propose`, with `packages/cli/src/propose.ts`; since 0.0.5) and INV-22 (`link`, with `packages/cli/src/link.ts`; since 0.0.7); `doctor`'s codes are covered by its CLI tests.

| Code | `validate` | `check` | `doctor` | `analyze` | `propose` | `link` |
|---|---|---|---|---|---|---|
| `0` | the registry is valid (also `--version`, `--help`) | the registry is valid, every rule has an active test (linked by a marker or a registry link), every marker names a rule and every registry link names exactly one test | the Claude CLI starts (`claude --version` exits `0` with a version line within 10 s) | at least one candidate rule kept | a draft with at least one rule written to `invariants.proposed.yaml` | a draft with at least one verified link written to `invariants.links.proposed.yaml`; or the agent's valid output left no verified link (no file); or no rule was a target (no agent started) |
| `1` | the registry is invalid | the registry is invalid, a rule has no active test, a marker names an unknown rule, or a registry link names no test or several (`linkProblems`; a condition only a registry using `tests` can meet) | not used (kept free for a later sign-in check) | the agent ran but its output is empty, invalid, used a refused tool, or named only sources outside the repository | the agent ran but its output is empty, invalid or used a refused tool; no candidate was left after filtering; or the draft failed validation (no file) | the agent ran but its output is invalid or used a refused tool, or the draft failed its in-memory check (no file); an empty valid output is not a failure |
| `2` | usage error or file error (missing file, unknown command, bad flag, no command) | the same | usage error (a file, `--json` or `--base`), or an environment error: `claude` missing or not usable, `CI` set, native Windows | usage error (a second directory, `--base`, a bad flag); `[dir]` missing, not a directory, not in a git work tree or unreadable; nothing to analyse; prompt file missing; or a runner environment error: `CI` set, native Windows, `claude` missing, not usable, not signed in or failing, timeout | as for `analyze`, plus: anything at `invariants.proposed.yaml` before or during the run (left untouched); the root not writable; `invariants.yaml` unreadable or invalid; writing failed (its own file removed) | as for `propose`, with `invariants.links.proposed.yaml`, plus: `invariants.yaml` missing; the test files unreadable |

- **Breaking:** changing any of these meanings, returning `0` for an invalid registry, or reusing `1`/`2` for a new condition.
- **Compatible:** a new exit code for a genuinely new condition introduced by a new command, documented in `docs/commands.md` and `--help`.
- **Required path:** a major (≥ 1.0) or minor (0.y) bump, a `contract-change` PR, `docs/commands.md` and `--help` updated in the same PR, INV-04 and its tests updated with a maintainer's approval.

For the opt-in `check --report` invocation (since 0.0.8), exit `1` also includes a linked rule whose matchable active tests all lie in scope and none ran. Exit `2` includes missing, unreadable, oversized, unrecognised, malformed and nonempty wholly unmapped reports. Exit `0` still requires the static check to pass. INV-08 and INV-23 cover these conditions. With the opt-in `--require-execution` (since 0.0.15), exit `1` also includes a linked rule none of whose linked tests a supplied report shows as executed (`notCovered[]`), and `--require-execution` without `--report` exits `2`; without the flag no exit code changes (INV-08).

With the opt-in `--require-provenance` (since 0.0.13), exit `2` also covers a report whose provenance is not `match`. **Changed in 0.0.20** (owner decision D43, INV-35), for a registry below the root of its git work tree only: a report whose manifest records another directory than the registry's or one below it, or none (stamped by 0.0.13 to 0.0.19), or a registry whose real directory lies outside the work tree, is refused too; such setups exited `0` or `1` before. For a registry at the root, and for every registry without the flag, no exit code changes.

### 3. `--json` output

File: `packages/cli/src/index.ts`, shape defined by `Result` and `Problem` in `packages/cli/src/validate.ts`.

```json
{ "file": "invariants.yaml", "ok": false, "ruleCount": 2,
  "problems": [ { "path": "/rules/1/id", "message": "…" } ] }
```

- stdout carries exactly one JSON document in `--json` mode; exit codes are unchanged by `--json`.
- **Breaking:** removing or renaming `file`, `ok`, `ruleCount`, `problems`, `path` or `message`; changing their types; changing `path` from a JSON-pointer-like location (empty string for the whole file); adding non-JSON text to stdout.
- **Compatible:** adding a new optional field to the top level or to a problem.
- Every `validate --json` and `check --json` document carries `"schemaVersion": 1`. A breaking change to the JSON shape bumps it.
- `check --json` always carries `warnings[]` (`code`, `message`, `path`, `line?`): diagnostics that never change `ok` or the exit code. In `--json` mode they are not written to stderr. With `--base`, `check --json` also carries `contractChange` (`changed`, `reasons[]` of `{ kind, path, ruleId?, test? }`; `test` is present only for `link-added`); `changed` is `true` exactly when `reasons` is non-empty.
- **Open enums:** `contractChange.reasons[].kind` (today `contract-path`, `registry`, `link-removed`, `link-added`, `marker-removed`, `linked-test-removed`, `skip-added`), `warnings[].code` (today `skipif-runtime-condition`, `lexical-fault`, `pytest-config-invalid`, `pytest-option-ignored`, `link-outside-test-set`, and with `--report` `report-empty`, `report-entries-unmatched`, `report-entry-ambiguous`, `report-test-unmatchable`, `report-contradicts-source`, `report-test-failed` and, since 0.0.9, `report-test-conflict`; `file-unreadable` is reserved) and `linkProblems[].code` (today `link-not-found`, `link-ambiguous`) are open. Consumers must ignore unknown values. Adding a value is compatible within `schemaVersion` 1; removing or renaming one needs a `schemaVersion` bump.
- `check --json` prints the same four fields, computed exactly as `validate` computes them, plus `testFileCount` (number), `untested[]` (`id`, `path` — a JSON-pointer-like location such as `/rules/3` — and `skipped`), `unknownMarkers[]`, `links[]` (`id`, `file` relative to the registry's directory with `/` separators, `line`, `test`, `active`, and since registry links `via` — `marker` or `registry` — and `ref`, the test identifier `<file>::<name>`, absent for a vitest test whose title is not a string literal) and `linkProblems[]` (`code`, `id`, `path` — the JSON-pointer-like location of the entry, such as `/rules/2/tests/0` —, `test`, the identifier as written). Marker links keep their order and come first; registry links follow in registry order. When the registry is invalid, `untested`, `unknownMarkers`, `links` and `linkProblems` are empty and `testFileCount` is `0`.
- With `--report` (since 0.0.8), `check --json` adds `reports[]` (`path`, `format`, `families`, `entries`, `matched`, `ambiguous`), `notExecuted[]` (`id`, `path`), and `ruleFacts[]` (`id`, `path`, `linked`, `executed`). Active links gain `execution`. Report formats, families, execution states and warning codes are open enums. `schemaVersion` stays `1`. Without reports, the legacy document and output stay byte-identical. Since 0.0.15, with `--report`, `check --json` also adds `notCovered[]` (`id`, `path`, `reasons`; `reasons` is an open enum, today `no-report-for-family`, `unmatchable`) and `executionRequired` (boolean), with or without `--require-execution`; additive, `schemaVersion` stays `1`. Since 0.0.20, with `--report` and a registry below the root of its git work tree, `provenance` and each `reports[].provenance` gain `directory` (string or `null`), and their `reasons` can hold `directory` and `directory-not-recorded` (an open enum); for a registry at the root the document stays byte-identical.
- `analyze --json` (since 0.0.5) prints exactly `schemaVersion` (`1`), `promptVersion` (`candidates-v3+<12 hex digits>`), `candidates[]` (`statement`, `source`, `sourceKind` — `documented` or `code-only` —, `evidence[]`, `rationale`, `lens`) and `warnings[]` (strings, each starting with a code: today `source-outside`, `source-missing`, `source-unverified`; an open set, consumers must ignore unknown codes). On any failure stdout is empty and the exit code says why; there is no error document. The shape is built by `toJsonReport` in `packages/cli/src/candidates.ts` and guarded by INV-18. The prompt text and `promptVersion`'s value are not a contract; a new prompt gives a new `promptVersion`. With `analyze --runner local --passes <n>` (since 0.0.17, experimental; approved by the owner in D39) the document adds one top-level field after `warnings`, `passes[]` (`index`, `kind` — `documentation` or `source`, an open set —, `scope`, at most 5 displayed prefixes, `files`, `status` — `ok` or a failure kind, an open set —, `candidates`, `bytesRead`, `turns`, `outOfScope`, `correction`), and `warnings[]` may carry `pass-failed` and `statement-repeated`; without `--passes` the field is absent and the document is unchanged byte for byte. `candidates[]` keeps its shape and `schemaVersion` stays `1`.
- `propose --json` (since 0.0.5) prints exactly the same document as `analyze --json`, built by the same `toJsonReport`, with `candidates[]` in draft order: candidate *i* is the *i*-th rule in `invariants.proposed.yaml`. Its `warnings[]` codes are today `source-outside`, `source-missing`, `source-unverified`, `value-empty`, `value-too-long`, `statement-covered` and `statement-repeated`, an open set; consumers must ignore unknown codes. Its `promptVersion` is `candidates-v3+<12 hex digits>` without an `invariants.yaml` and `candidates-v3+<12 hex digits>+skip-registry-v1+<12 hex digits>` with one. On any failure stdout is empty and no draft is created. Guarded by INV-20. Changing the order or adding an id field is breaking.
- `link --json` (since 0.0.7) prints exactly `schemaVersion` (`1`), `promptVersion` (`link-v1+<12 hex digits>`, or `null` when no rule was a target and no agent was started), `targets[]` (rule ids, registry order), `links[]` (`id`, `test`, `reason`: the values written to the draft, in draft order), `noTestFound[]` (rule ids), `skipped[]` (`id`, `why`; `why` is today only `covered`, an open enum) and `warnings[]` (strings that start with a code: today `link-unknown-rule`, `link-not-target`, `link-not-found`, `link-inactive`, `link-ambiguous`, `reason-missing`, `reason-too-long`, `link-repeated`; an open set). On any failure stdout is empty and no draft is created. Guarded by INV-22.
- **Not a contract:** the wording of `message` and of human (non-JSON) output. Tools should key on `path` and exit codes, not message text.
- **Required path:** a new field name instead of changing an old one; removals follow semver with a deprecation note in one release first.

### 4. CLI commands and flags

`invariantly validate [file] [--json]`, `invariantly check [file] [--json] [--base <ref>]`, `invariantly doctor` (no file, no `--json`, no `--base`), `invariantly analyze [dir] [--json]` (since 0.0.5; at most one directory, default `.`, no `--base`), `invariantly propose [dir] [--json]` (since 0.0.5; the same arguments as `analyze`), `invariantly link [dir] [--json]` (since 0.0.7; the same arguments as `analyze`), `--version` / `-v`, `--help` / `-h`; the default file is `invariants.yaml`; the bin name is `invariantly`. `check` scans `*.test.*` / `*.spec.*` files and Python test files (`test_*.py`, `*_test.py`, plus any `python_files` configured for pytest) under the registry's directory; Python files under a `venv` or `site-packages` path segment are excluded, and that exclusion applies to Python files only; narrowing that set (fewer extensions, more skipped directories) is breaking, widening it is compatible. `--base <ref>` is accepted only by `check`; a contract change it reports never changes the exit code, and an unknown ref, a missing merge base or an unsupported repository exits `2`. `doctor` runs only `claude --version` from an absolute `PATH` entry and never runs when `CI` is set to anything but empty, `false` or `0` (INV-11 guards its credential boundary).

- **Breaking:** removing or renaming a command, flag or short alias; changing the default file; changing the bin name.
- **Compatible:** new commands or flags that leave existing invocations unchanged.

`check` also accepts (since 0.0.8) repeatable `--report <path>` (up to 32) and repeatable `--report-root <dir>` when reports are supplied. They combine with `--json` and `--base`. See [the command reference](docs/commands.md#check-execution-from-runner-reports-check---report). `check --report` also accepts `--require-provenance`, `--run-id <id>` and `--run-attempt <n>` (since 0.0.13) and `--require-execution` (since 0.0.15); each requires `--report`, and other commands reject them as unknown options. See [Require execution](docs/commands.md#require-execution---require-execution).

`invariantly stamp <report>...` (since 0.0.13) takes `--run-id <id>`, `--run-attempt <n>` and, since 0.0.20, `--scope <dir>`, at most once; without `--scope` it records the current directory, not the work-tree root. It writes [the provenance manifest, version 1](docs/commands.md#the-provenance-manifest-version-1), which gains the key `directory`; readers ignore keys they do not know, so `invariantlyProvenance` stays `1` and a `check` of 0.0.13 to 0.0.19 gives the result it always gave. Breaking: renaming the key, changing its base or separators, or recording another directory by default.

`analyze` also accepts (since 0.0.14, experimental) `--runner <claude|local>`, and with `--runner local` `--endpoint <url>`, `--model <name>`, `--timeout <minutes>` and `--context <tokens>`; and (since 0.0.16, experimental) `--final-answer <schema|plain>`, with `--runner local` only, default `schema`. Each local-runner flag without `--runner local` exits `2`, and other commands reject them as unknown options; existing invocations are unchanged, so these additions are compatible. `--final-answer schema` and leaving the flag out send the same requests and print the same output as before the flag existed; `plain` changes only the final request (no `response_format`), one notice line on stderr and the parsing step described in [agent-runner.md](docs/agent-runner.md#the-local-runner-experimental); the exit codes and the `--json` document are those of `analyze`. (since 0.0.17, experimental) `--passes <n>` (2–12) and `--plan-only` (needs `--passes`), with `--runner local` on `analyze` only: elsewhere, or with a bad value, they exit `2`; leaving `--passes` out sends the same requests and prints the same output as before the flag existed (pinned by a golden test).

`analyze`, `propose`, `link`, `init` and `apply` also accept `--scope <dir>` (since 0.0.19; owner decision D41), at most once; other commands reject it as an unknown option. Leaving it out, or naming the work-tree root, gives the same prompts, files, output and exit codes as before the flag existed (INV-34), so the addition is compatible. With a directory below the root, that directory takes the root's place for every file name and path this section describes, `promptVersion` gets `+scope-v1` after the task's own version, and the drafts of `propose` and `link` gain the top-level key `draftScope` (a string, the directory relative to the work-tree root with `/` separators), which `apply` requires to match `--scope` (exit `1` otherwise) and never writes to a registry. Earlier versions refuse such a draft as an unknown key. Breaking: resolving `--scope` against anything but the current directory, accepting a `draftScope` draft for another target, or renaming the key. The text of the scope prompt and of the messages is not a contract.

`propose`'s draft (since 0.0.5): the file name `invariants.proposed.yaml` at the work-tree root, created only when nothing exists at that path and never overwritten; a format-v0 registry holding only the new rules, with the keys `id`, `statement`, `source`, `rationale` and `status` (`proposed` or `to-confirm`). `validate` and `check` never read it unless it is named. Renaming the file, writing it elsewhere or overwriting an existing one is breaking (INV-19). The comment lines (including the `# source not …` line above a rule kept with a source warning) and the order of rules are for people and are not a contract. The values keep the agent's text except for the cleaning [docs/commands.md → *Write a draft registry: `propose`*](docs/commands.md#write-a-draft-registry-propose) describes; which candidates count as the same statement (`statement-covered`, `statement-repeated`) may become stricter, so that fewer candidates are dropped, in any release (since 0.0.6, runs of spaces inside a statement count). `--json` is not affected: it always carries the agent's strings unchanged.

`link`'s draft (since 0.0.7): the file name `invariants.links.proposed.yaml` at the work-tree root, created only when nothing exists at that path and never overwritten; top-level keys `links` (per target rule: `id`, then `tests[]` with `test` and `reason`) and `no_test_found` (rule ids). Every `test` is an identifier invariantly built from its own `check` scan for one existing, active test; it is the form a rule's `tests` list accepts. `validate` and `check` never read the draft. Renaming the file, writing it elsewhere, overwriting an existing one, or writing a link invariantly did not verify is breaking (INV-21). The comment lines, the order within a rule and the wording of warnings are for people and are not a contract. Which rules are targets (every rule, in any `status`, with no active marker or registry link) and the drop checks may become stricter, so that fewer links are proposed, in any release; looser is breaking.

### 5. Package exports

`packages/cli/package.json` → `exports`:

- `.` → `dist/validate.js`: `validateText(text, schema, file?)`, `validateFile(file, schema)`, types `Result`, `Problem`.
- `./schema/v0` → `schema/invariants.v0.schema.json`.

- **Breaking:** removing an export path, removing or renaming a function or type, changing a parameter order or a return shape, making `validateText` touch the file system, making `validateFile` write.
- **Compatible:** new optional parameters at the end, new exports, new optional fields on `Result`/`Problem`.

### 6. Runtime requirements

- Node.js ≥ 22 (`engines`), ESM only (`"type": "module"`).
- **Breaking:** raising the minimum Node version or dropping ESM entry points — requires a major/minor bump per semver and a README update.

### 7. GitHub Action

File: `action.yml` at the repository root (with `action/run.mjs`), referenced as `invariantly-dev/invariantly@<commit SHA>` (recommended) or `@vX.Y.Z`. Guarded by INV-10.

- **Inputs:** `file` (default `invariants.yaml`), the registry path relative to the workspace; `reports` and `report-roots` (optional, since 0.0.9), newline-separated report paths and report roots passed to `check` as `--report` and `--report-root`, without glob expansion; `require-provenance` (optional, default `"false"`, since 0.0.13) passed as `--require-provenance`; `require-execution` (optional, default `"false"`, since 0.0.16) passed as `--require-execution`. Each `require-*` input accepts only `"true"`, `"false"` or empty, and `"true"` requires `reports`; anything else is exit `2` before installing. Inputs reach the CLI only through `env:`. There are no outputs.
- **Job result:** CLI exit `0` passes the job; exit `1` and exit `2` fail it. With `reports`, a linked rule not executed is exit `1`; a missing, malformed or unmapped report is exit `2`. With `require-provenance: "true"`, a refused report is exit `2` and wins over every other result. With `require-execution: "true"` (opt-in, so no existing workflow's job result changes), a linked rule without execution evidence in the supplied reports is exit `1`; without it such rules are only notes in the summary. A setup or reporting error (failed install, missing PR base commit, `pull_request_target`, "unexpected CLI output") is exit `2`.
- **Advisory rule:** a contract change never changes the job result and never applies a label.
- **Permissions:** `contents: read` only; no token and no secret.
- **Renderer:** reads `check --json` with `schemaVersion` `1` and ignores unknown fields, unknown `contractChange.reasons[].kind` values and unknown `warnings[].code` values (§3).
- **Version:** Action tag `vX.Y.Z` runs `@invariantly/cli@X.Y.Z`, the exact version in its own `packages/cli/package.json`; the Action reference (tag or SHA) is the only public version selector. `cli-vX.Y.Z` tags mark npm publishes only. No moving major tag (such as `v0`) before 1.0.
- **Breaking:** renaming or removing `file`, changing the job-result mapping, letting a contract change fail the job, or requiring more permissions.
- **Compatible:** changing the default of `file`, adding optional inputs or outputs, changing the summary wording.
- **Required path:** a major (≥ 1.0) or minor (0.y) bump, a `contract-change` PR, `docs/github-action.md` updated in the same PR.

## Process for any change here

1. Label the PR `contract-change`; it needs a human maintainer's approval and is never merged by automation.
2. State in the PR body which surface changes, whether it is breaking, and the version bump it needs.
3. Update the docs that describe the surface (`README.md`, `docs/commands.md`, `docs/format.md`, `docs/agent-runner.md`, `docs/github-action.md`, `--help`) in the same PR.
4. Keep the guarding `[INV-NN]` tests green, or change them only together with the rule, with a maintainer's approval.
