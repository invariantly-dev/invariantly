# invariantly — Agent Guidelines

Use this repository to build `@invariantly/cli`, the tool that validates an `invariants.yaml` registry of promises and gates changes to them. Start at the Task Router; treat every rule in `invariants.yaml` as a promise this repository keeps about itself.

## Task Router

| When the task involves… | Read first | Key rules |
|---|---|---|
| change validation behavior, error messages, duplicate-id or required-field checks | `packages/cli/src/validate.ts` | contract path; keep INV-01, INV-02, INV-03 green; never write to disk |
| change how `check` finds tests, reads markers or reports | `packages/cli/src/check.ts` | contract path; keep INV-05..INV-08, INV-35 and INV-36 green; read-only, never run scanned code, no network |
| propose scanner work (a fix, heuristic, parser or AST dependency for how `check` reads JavaScript/TypeScript tests) | D47 in `.ai/specs/product-brief.md` (*Decisions*) | read D47 before proposing; the current scanner is frozen except for false evidence, lost correct links, significant regressions, pilot blockers and security; no new heuristic that interprets language semantics; a significant parser extension and any new parser go to the owner first |
| change `doctor` or how the agent CLI is found or started | `packages/cli/src/doctor.ts` | contract path; keep INV-11 green; `stat`/`access` lookup only, run only `claude --version`, never read agent credentials, never run in CI |
| change `apply` or how drafts are merged into `invariants.yaml` | `packages/cli/src/apply.ts`, `packages/cli/src/merge.ts` | contract paths; keep INV-24, INV-25 green; no agent, no network, never in CI; write only through the temporary file and `rename` (or one exclusive create); `merge.ts` stays pure and is shared with `init` |
| change `init` or how it creates `invariants.yaml` | `packages/cli/src/init.ts` | contract path; keep INV-26, INV-27 green (and INV-11, INV-12, INV-15); only where no registry exists; never write a rule as `approved`; links only through `merge.ts`; first write one exclusive create, second write only through `.invariants.yaml.init.tmp` and `rename`; reuse `link-v1` byte for byte; never in CI |
| change `stamp` or the provenance manifest format | `packages/cli/src/stamp.ts`, `packages/cli/src/report.ts`, `docs/commands.md` (*Stamp a runner report*) | `stamp.ts` and `report.ts` are contract paths; keep INV-28, INV-29, INV-35, INV-36 green; `--probe` checks the id syntax only and opens no probe file; a registry at the work-tree root stays byte for byte (`report-directory-golden.test.ts`); writes only `<report>.provenance.json` through `<report>.provenance.json.tmp` and `rename`, all or nothing; HEAD only through `git.ts`, no process, no network, no credential, no AI; reads only `GITHUB_ACTIONS`, `GITHUB_RUN_ID`, `GITHUB_RUN_ATTEMPT`; may run in CI; never call provenance verified, attested or tamper-proof |
| change `probe record`, the probe file or the record file | `packages/cli/src/probe.ts`, `packages/cli/src/probe-read.ts`, `schema/invariants-probes.v0.schema.json`, `.ai/specs/2026-12-18-recorded-violation-probe.md`, `docs/commands.md` (*Record a probe*) | contract paths; keep INV-37, INV-38 green (and INV-36); writes only `invariants.probes.record.json` through `.invariants.probes.record.json.tmp` and `rename`, only while the record is unchanged since read; an inconclusive test gets no entry; never applies, reverts or runs anything, never opens `patch` or a path named in a report; `.git` only through `git.ts`, no process, no network, no environment variable, no credential, no AI; the reader, the linked tests and the fingerprint stay in the read-only `probe-read.ts`, shared with `check`; use only the spec's *Vocabulary* (a test pins it); the probe file schema is not the registry format |
| change the probe states `check` shows (`probeStates`, the `Probes:` line, `--json` `probes`) | `packages/cli/src/check.ts`, `packages/cli/src/probe-read.ts`, `.ai/specs/2026-12-18-recorded-violation-probe.md` (*What `check` shows*), `docs/commands.md` (*What `check` shows: probe states*) | contract paths; keep INV-39 and INV-23 green (and INV-05, INV-06, INV-08); advisory only, never changes `ok` or an exit code; without `invariants.probes.yaml` every output byte for byte (`probe-states-golden.test.ts`); reads only the probe file, the record file and the fingerprinted files within their limits, never through a symbolic link or outside the work tree, never `patch`, no report; `probe-read.ts` imports no write API; use only the spec's *Vocabulary* |
| add a CLI command or flag, change exit codes or `--json` output | `packages/cli/src/index.ts` | exit codes 0/1/2 are a contract (INV-04); ask first |
| change `--scope` (directory selection, the `scope-v1` prompt, the `draftScope` binding) | `packages/cli/src/scope.ts`, `.ai/specs/2026-12-17-directory-scope.md` | contract path; keep INV-34 green (and INV-19, INV-21, INV-24 to INV-27, INV-31, INV-33); without the flag, or for the work-tree root, everything stays byte for byte (the golden test); resolve from the current directory, never from `[dir]`; never follow a symbolic link; never say the installed CLI is confined; `draftScope` is compared, never opened, and never reaches a registry |
| change the `local` runner (`--runner local`), its network code, its tools or its directed passes (`--passes`, `--plan-only`) | `packages/cli/src/local-runner.ts`, `packages/cli/src/local-http.ts`, `packages/cli/src/local-tools.ts`, `packages/cli/src/local-plan.ts`, `.ai/specs/2026-12-15-local-runner.md`, `.ai/specs/2026-12-16-local-runner-directed-passes.md` | contract paths; keep INV-30, INV-31, INV-32, INV-33 green (and INV-11 to INV-16, INV-18); the plan is made without a model, a connection or a write, and `--plan-only` connects nowhere; passes run one after another, never repeated; without `--passes` everything stays byte for byte (the golden test);  all network code stays in `local-http.ts`, loopback only, no redirect, no proxy, no lookup, no HTTP retries, never repeat exploration, one final correction only under INV-32, never a fallback to `claude`; reads only `CI` and `INVARIANTLY_LOCAL_API_KEY`, the key goes only to the endpoint and never into output; tools read-only and confined to the work tree; tests use the fake server only, never a real model |
| change the registry format, add or rename a field | `schema/invariants.v0.schema.json`, `docs/format.md` | contract path; a breaking change needs a new `version`, a compatible change within v0 needs a maintainer's explicit approval recorded in `docs/format.md` (`BACKWARD_COMPATIBILITY.md` §1); update both files together |
| add, edit or retire a rule of this repo | `invariants.yaml` | contract path; never reuse an id; link a `[INV-NN]` test |
| add or fix a test | `packages/cli/test/` | name guarding tests `[INV-NN] …`; CLI tests run the built `dist/` |
| change the build, packaging or published files | `packages/cli/package.json`, `packages/cli/scripts/copy-assets.mjs` | root files are the source; package copies are generated |
| change the GitHub Action | `action.yml`, `action/run.mjs` | contract path; keep INV-10 green (and INV-39 for the *Probes* line); no AI call, no secret, inputs only via `env:`; the *Probes* line is advisory, and without `probes` the summary and log stay byte for byte (`action-probes-golden.test.ts`) |
| change CI | `.github/workflows/ci.yml` | keep Node 22 and 24; no AI calls in CI |
| change user-facing docs or the threat model | `README.md`, `docs/commands.md`, `docs/format.md`, `docs/agent-runner.md`, `docs/github-action.md`, `SECURITY.md` | describe what ships today; roadmap items stay labelled as planned; README is a short landing page whose docs links are absolute `https://github.com/invariantly-dev/invariantly/blob/main/…` URLs (npm ships only README.md); command reference lives in `docs/commands.md` |
| <!-- discovery:routing-start --> product discovery, the product brief, or the backlog | `.ai/specs/product-brief.md`, `.ai/specs/research/`, `.ai/specs/backlog.md`, *Definition of Ready* and *Product decisions as a protected contract* in `SDLC.md` | the brief's non-goals, business rules and decisions are a protected contract; synthetic personas are hypotheses, not evidence <!-- discovery:routing-end --> |

## Always

1. **MUST treat `invariants.yaml`, `schema/**`, `packages/cli/src/validate.ts`, `packages/cli/src/check.ts`, `packages/cli/src/git.ts`, `packages/cli/src/base.ts`, `packages/cli/src/doctor.ts`, `packages/cli/src/apply.ts`, `packages/cli/src/merge.ts`, `packages/cli/src/init.ts`, `packages/cli/src/stamp.ts`, `packages/cli/src/probe.ts`, `packages/cli/src/probe-read.ts`, `packages/cli/src/local-runner.ts`, `packages/cli/src/local-http.ts`, `packages/cli/src/local-tools.ts`, `packages/cli/src/local-plan.ts`, `packages/cli/src/scope.ts`, `action.yml` and `action/**` as contract paths** — they are listed under `contract_paths`; a change to any of them is a `contract-change` and needs a human review.
2. **MUST name every test that guards a rule with its id in brackets**, e.g. `it("[INV-02] reports every missing required field", …)` — the planned `invariantly check` links tests to rules by this marker.
3. **MUST keep `validateText` free of file-system access and `validateFile` read-only** — INV-03 promises that validation never writes, moves or deletes a file.
4. **MUST return exit code `0` only for a valid registry, `1` for an invalid one, `2` for usage or file errors** — CI depends on it (INV-04); `check` also returns `1` for a rule without an active test or an unknown marker (INV-08).
5. **MUST report every problem in one run** — keep Ajv's `allErrors: true` and the duplicate-id pass, so INV-01 and INV-02 hold.
6. **MUST change `schema/invariants.v0.schema.json` and `docs/format.md` together** — the schema is the machine definition, the doc explains it; they must not disagree.
7. **MUST edit the root `README.md`, `LICENSE`, `NOTICE` and `schema/`** — `copy-assets.mjs` copies them into `packages/cli/` at build time.
8. **MUST use pnpm (`packageManager: pnpm@10.28.0`) and keep `pnpm-lock.yaml` in sync** — CI installs with `--frozen-lockfile`.
9. **MUST keep the code ESM, strict TypeScript, Node ≥ 22** — `"type": "module"`, `NodeNext` resolution, `.js` suffixes on relative imports.

## Ask First

- Ask before changing any contract path, adding a rule to `invariants.yaml`, or changing a rule's `statement`, `status` or `id`.
- Ask before changing exit codes, the `--json` output shape (`file`, `ok`, `ruleCount`, `problems[].path`, `problems[].message`), or the package `exports`.
- Ask before changing the registry format or its `version` field.
- Ask before adding a runtime dependency to `packages/cli/package.json`.
- Ask before bumping the package version or changing `files`, `bin` or `publishConfig`.

## Never

- Never reuse or renumber a rule id; retire a rule instead of recycling its id.
- Never make validation write, move or delete files.
- Never ask for, read, store or forward credentials for AI services, in code or in CI. The one exception (owner decision D36) is `INVARIANTLY_LOCAL_API_KEY`, the key of the user's own model server: read only by the `local` runner, sent only as `Authorization: Bearer` to the configured loopback endpoint, never printed, logged, written or put in any output, and never accepted on the command line or in a URL. Read no other credential variable.
- Never add AI or agent calls to CI; CI checks run without AI.
- Never edit the generated copies `packages/cli/schema/`, `packages/cli/README.md`, `packages/cli/LICENSE`, `packages/cli/NOTICE` or `packages/cli/dist/`.
- Never publish to npm, push to `main`, or merge a pull request yourself.
- Never weaken or delete an `[INV-NN]` test to make a change pass.

## Validation Commands

```bash
pnpm install --frozen-lockfile
pnpm test                                   # builds packages/cli, then runs vitest
pnpm run validate                           # validates this repo's own invariants.yaml
pnpm run check                              # every rule here has an active [INV-NN] test
pnpm --filter @invariantly/cli test -t INV-04   # only the tests guarding one rule
```

## Adding a Rule to invariants.yaml

1. Ask a maintainer first (contract path).
2. Take the next unused id (`INV-` plus at least two digits); never reuse a retired one.
3. Fill `statement`, `source` and `rationale`; set `status`, `check` and `components` when known.
4. Add a test named `[INV-NN] …` in `packages/cli/test/` that fails when the promise breaks.
5. Run `pnpm test` and `pnpm run validate`.

## Changing the Registry Format

1. Ask a maintainer first (contract path, format version).
2. Edit `schema/invariants.v0.schema.json` and `docs/format.md` in the same change. A breaking change introduces a new `version` with its own schema file; a compatible change (such as a new optional field) may stay within v0 while the package is 0.0.x only with a maintainer's explicit approval, stated in the PR and recorded under *Changes within version 0* in `docs/format.md` (`BACKWARD_COMPATIBILITY.md` §1).
3. Update the error messages in `describe()` in `packages/cli/src/validate.ts` when a new keyword needs a readable message.
4. Add or adjust tests in `packages/cli/test/validate.test.ts`.
5. Run the full Validation Commands.

## Structure

```
.github/workflows/ci.yml     CI: install, test, validate (Node 22, 24)
docs/commands.md             reference for every command: behaviour, exit codes, --json
docs/agent-runner.md         how agent commands start the claude CLI
docs/github-action.md        the GitHub Action
docs/format.md               human description of format v0
schema/                      JSON Schema, source of truth for the format
invariants.yaml              this repo's own rules (dogfooding)
packages/cli/
  src/index.ts               CLI: argument parsing, output, exit codes
  src/validate.ts            validation library (package export)
  src/check.ts               test-to-rule linking for `check` (not exported)
  src/doctor.ts              Claude CLI lookup and `--version` probe for `doctor` (not exported)
  src/init.ts                `init`: creates invariants.yaml where none exists (not exported)
  src/apply.ts               `apply`: merges a reviewed draft into invariants.yaml (not exported)
  src/merge.ts               the pure merge `apply` and `init` use (not exported)
  src/stamp.ts               `stamp`: writes <report>.provenance.json sidecars (not exported)
  src/probe.ts               `probe record`: outcomes and the writer of the record file (not exported)
  src/probe-read.ts          read-only: probe and record file reader, fingerprints, linked tests; shared with `check` (not exported)
  src/report.ts              reads runner reports for `check --report` and `stamp` (not exported)
  src/local-runner.ts        the experimental `local` runner: loop, limits, messages (not exported)
  src/local-http.ts          the only network code: endpoint policy, one dedicated agent (not exported)
  src/local-tools.ts         the local runner's three confined read-only tools (not exported)
  src/local-plan.ts          `plan-v1` for `analyze --passes`: walk, skip list, packing, hash (not exported)
  src/scope.ts               `--scope`: resolves and guards the selected directory, binds drafts (not exported)
  scripts/copy-assets.mjs    copies root files into the package at build
  test/                      vitest; cli.test.ts runs dist/index.js
  dist/, schema/ …           generated, gitignored
```

## Cross-Reference

- **Registry format**: `docs/format.md`
- **Threat model and credential rules**: `SECURITY.md` → Threat model
