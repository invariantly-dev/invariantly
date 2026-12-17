# Narrow agent commands to one directory

Extends: .ai/specs/2026-12-11-analyze.md
Extends: .ai/specs/2026-12-11-propose.md
Extends: .ai/specs/2026-12-12-link-tests-to-rules.md
Extends: .ai/specs/2026-12-13-init.md
Extends: .ai/specs/2026-12-15-local-runner.md
Extends: .ai/specs/2026-12-16-local-runner-directed-passes.md

**Status** Design only. Owner answered Q1–Q6 on 2026-12-17 (D41). No implementation.

## 📝 TLDR

Today each command uses [dir] to find a work tree and starts at its root. We propose letting a maintainer spend the same reading budget on one package and check its registry directly, preserving every existing invocation.

## 📝 Open Questions (answered)

1. Q1 How should users select a directory? Original recommendation was work-tree-relative. **Owner chose `--scope <dir>` relative to cwd.** Selecting the root equals omitting the flag.
2. Q2 Which documents may the agent read? Recommend only the selected directory, without parent instructions or README.
3. Q3 What guarantee must the installed runner provide? Original recommendation was enforced confinement for both. **Owner chose best effort for the installed runner and enforcement for local tools.**
4. Q4 How should multiple registries coexist? Recommend package-local files, paths and ids, independent checks for disjoint trees, no automatic exclusion of nested registries.
5. Q5 How should users merge scoped drafts? Recommend manual review and copying in v1, with scoped apply designed separately.
6. Q6 What must the owner demonstrate? Recommend checking containment and usable package evidence against the standalone run, without a fixed count threshold.

The owner accepted Q2 and Q4–Q6 as recommended. No questions remain.

## 📝 Problem Statement

On 0.0.18 a TypeScript monorepo with about 29,000 files, 100 packages and 10,500 test files took under six minutes for root `init`. Its 47 rules and 75 links covered only six packages. One package accounted for 47 links. A standalone copy of a single package yielded 56 rules. This illustrates sampling under a fixed budget. It does not establish a coverage target.


## 📝 Proposed Solution

From the repository root, choose the command appropriate to the package's current state.

```sh
invariantly analyze --scope packages/a
invariantly analyze --scope packages/a --runner local --passes 4 --plan-only
invariantly init --scope packages/a
invariantly check packages/a/invariants.yaml
invariantly propose --scope packages/a
invariantly link --scope packages/a
```

From inside packages/a, use `--scope .`. Omitting the flag still selects the whole tree even from there. A positional `[dir]` locates the repository as before. Reinterpreting it would silently redirect existing writes. A single directory keeps the analysis, registry and test scan on the same base. Like tools that select one project explicitly, this avoids inferring ownership from workspace manifests. The [existing benchmark](research/benchmarks/2026-12-05-comparable-tools.md) gives no evidence that package discovery would improve the trial.

## 📝 Delta

### Capability: directory-scope

#### ADDED Requirement: One explicit analysis directory

All four commands SHALL accept one `--scope <dir>` resolved from invocation cwd, independently of [dir].

##### Scenario: Repository lookup and selection differ
- WHEN invoked from packages/a with `analyze ../b --scope .` and both are in the same work tree
- THEN analyze selects a. Without the flag it selects their work-tree root.

##### Scenario: Invalid selection
- WHEN the selected directory is absent, outside the located tree, unsafe or unreadable
- THEN exit 2 with a diagnostic on stderr and empty stdout before agent startup, connection or write. Never widen the scope.

#### ADDED Requirement: Registry-local output

The writers SHALL target only the selected directory and use paths relative to it.

##### Scenario: An independent package
- WHEN the root has a registry but a has none and scoped init succeeds
- THEN only a gains a registry. Running check on that filename resolves the links without a scope flag.

#### ADDED Requirement: Scoped exploration

The commands SHALL request only selected content, enforce the selection in tools they control and disclose the installed runner's limitation.

##### Scenario: A sibling changes
- WHEN only files outside a change between two identical scoped local plans
- THEN planned paths, skip counts and plan hash stay identical. No connection is made.

##### Scenario: Installed runner disclosure
- WHEN a strict subdirectory is selected for an installed agent job
- THEN warn before launch that outside content may still be read and sent. Use the versioned scope-v1 instruction for each job and identify it wherever prompt versions are reported.

##### Scenario: Reviewed package draft
- WHEN a scoped draft is written or a scoped job prints recovery advice
- THEN direct users to merge manually into the package registry and warn against root-targeting apply.

##### Scenario: Linked registry
- WHEN a scoped propose or link finds a registry symlink to a sibling
- THEN exit 2 without reading its contents or starting a runner.

Frozen by: existing unscoped tests in `packages/cli/test/{analyze,init,propose,link,local-single-pass-golden,local-passes}.test.ts` plus the characterization cases in phase 1.

## 📝 Architecture and failure paths

**Resolve once.** Keep CLI parsing in index.ts and the CI refusal before filesystem work. Retain each command's existing option combinations. Reject missing, empty, repeated or control-bearing scope values and the flag on other commands. Use openRepo on [dir] or cwd first. Resolve an absolute scope directly or a relative one from the original cwd. Compare path components against the canonical work-tree root, allowing ordinary navigation such as ../b inside it. Reject prefix lookalikes, other volumes, Git metadata (any case), nested work trees and symbolic links or junctions along the selected path. Reject ambiguous traversal across a link before collapsing parent segments. Walk components with lstat, check canonical containment and directory identity, and use the existing empty-directory and writability checks at the selected directory. An explicit work-tree root follows the old path exactly.

For strict subdirectories, propose and link must reject a symbolic link or non-regular registry before reading it. Open without following links and compare the opened identity to the checked entry before reading. Fail closed if unsafe. Verify the same property for init rereads. A scope whose containing repository differs from the located one is invalid. A nested checkout below an already selected directory follows ordinary descendant discovery rules, with no new pruning at a repository or registry boundary. Existing Git metadata exclusions remain. Choose disjoint scopes if nested source must be excluded.

Keep repository identity separate from the selected absolute directory. Pass only the latter as the working directory, scan base, source-check base, plan root and output parent. Never change process cwd. Recheck the directory chain and identity before writes and replacement. Abort on substitution, never clean up through a replaced path. Preserve the existing post-create warning if init has already committed its first write. These checks do not protect against a hostile concurrent filesystem racing the final system call. Use a trusted checkout.

**What leaves the machine.** No parent README, instructions, sibling registry, root test inventory or Git metadata is supplied as context. Repository discovery by the CLI remains necessary. The trade-off is missing shared promises. For a strict subdirectory, display the selected path safely on stderr before any run, alongside the existing disclosure. Keep existing CI prohibitions, job counts, schemas, read-only tools, tool refusal handling, deadlines, credential rules and data budgets. No automatic context upload, copied checkout, extra process or fallback.

- **Installed runner** for all four commands. Set cwd to the selection and explicitly instruct it to read only below cwd, without following links out or loading parent instructions. Keep existing tool allowlist and permission settings. Warn before launch that the installed CLI may load ancestor instructions or access other files and send content to its provider. This is best effort. Users who require isolation must use a separate isolated checkout or avoid this runner. Output validation cannot undo disclosure.
- **Local runner** for analyze only. Keep the existing endpoint and model options for live runs, loopback policy and key handling. Confine read_file, search and list_files to the selected root, including recursive results, with the same no-link, regular-file, metadata, size and skip checks. Refuse escapes before opening anything. No network changes. A valid selected directory starts the walk. Existing descendant exclusions still apply, including dot-directories in passes mode. An explicit selection must never bypass a forbidden Git metadata segment.
- **Directed passes** keep 2–12, documentation first, deterministic packing, plan-v1 hash over the same format with package-relative names, skipped-directory reporting, sequential fresh conversations, correction limits, deduplication and failure semantics. Tools see the intersection of selection and pass. Check merged candidate sources against the selected directory. Tool access remains narrower within each pass. Equal package trees may share a hash. The hash identifies a plan, not a package. `--plan-only` still requires local passes, excludes JSON, needs no endpoint or model and performs no agent call, connection or write.

**Prompts.** Append a fixed versioned `scope-v1` instruction to the task text for strict subdirectories only, before any existing target-id suffix. Treat cwd as the project root, inspect only its descendants, ignore outside references and return slash-separated paths relative to cwd. Never interpolate a path, file content or registry prose into that instruction. Keep the existing schema-checked target ids as the only dynamic link suffix. Reuse identical scoped candidate and link text in init and the corresponding standalone jobs. Keep measured base templates, link-v1, local system and pass messages unchanged. Append `+scope-v1` to the task version before existing local system, pass and hash suffixes, including in headers and existing JSON version fields. Account for the instruction in token checks. No schema, JSON shape, exit category or default prompt changes.

## 📝 Files and review

| Command | Behaviour in packages/a |
|---|---|
| analyze | No writes. Check candidate source against a with the existing lexical rejection and segment-wise lstat rules. Drop escapes. Preserve missing and unverified warnings. Evidence stays text. |
| propose | Read only a's optional registry for existing ids and duplicates. Exclusively create a/invariants.proposed.yaml if candidates survive. |
| link | Require a's valid registry. Scan only a, offer uncovered ids and accept only exact active tests from that scan. Exclusively create a/invariants.links.proposed.yaml only for surviving links. Keep no-work success. |
| init | Reserve ids from a's markers. Require no entry at a/invariants.yaml or a/.invariants.yaml.init.tmp. Exclusively create validated rules, never approved. Use the same scan and pure merge for links, then the existing temporary file and rename with unchanged-file checks. No draft. A failed second stage leaves the rules and warns with exit 0. |

Here a/ abbreviates packages/a/. A source is `src/parser.ts`, and the file part of a test identifier is e.g. `test/parser.test.ts`, without a packages/a prefix. Keep current test names and separators. Do not follow agent-supplied paths to verify links. Keep existing collisions, no-overwrite guards and exits, including exit 1 for unusable first answers and 2 for preflight errors.

**Manual merge only.** Scoped notices, draft comments, errors and recovery hints must never recommend apply. Even `apply packages/a/invariants.links.proposed.yaml` targets the root registry and may delete the draft on success. Review the draft, copy accepted rule entries or test identifiers into the corresponding package rules, validate and check the package file, then remove the reviewed draft by hand. If no registry exists, review the complete proposed registry before saving it under the package registry name. No change to apply or its automatic search.

## 📝 Several registries and CI

Use independent, disjoint directories. Ids are unique within each registry. Both a and b may have INV-01 and tests marked [INV-01]. Each check scans below its registry and cannot see a sibling’s markers. A parent check still scans children. A child's marker can falsely cover a parent's same id or fail as unknown. Avoid overlapping scan trees. No pruning, global id allocation, cross-package links, recursive discovery, aggregate result or automatic CI matrix in v1.

```sh
invariantly check packages/a/invariants.yaml --base main
invariantly stamp reports/a.json
invariantly check packages/a/invariants.yaml --report reports/a.json --require-execution
```

- **Base.** Compare the same repository-relative registry path at the merge base and HEAD. Test discovery and contract globs use the registry directory. A missing base registry gives a registry-level contract change. Contract findings remain advisory. Ordinary coverage failures still exit 1 and unavailable history exits 2. Repeat for b.
- **Reports.** Report filenames resolve from caller cwd. Entries should use package-relative paths or absolute paths under the registry directory. For an absolute producer path /ci/tree/packages/a/test/x.ts use `--report-root /ci/tree/packages/a`. A relative root such as backend adds that prefix to relative entries. It cannot strip packages/a from repository-relative entries. Configure the producer accordingly. Supply all relevant shards from the same commit and run separately per package. A sibling report with identical relative names can falsely match. Require execution when missing evidence must fail. At most 32 report arguments per check, 33 exits 2. Separate checks do not pool evidence. No new aggregation or higher limit.
- **Stamp.** In the producing job stamp up to 32 reports per invocation, relative to cwd, before moving them with their adjacent .provenance.json sidecars. Keep the existing temporary write and rename, HEAD and run identity. No registry argument or package binding. Provenance cannot distinguish siblings from the same run. Keep existing warnings and opt-in strict policy.
- **GitHub Action.** One step or matrix entry per package with workspace-relative `file: packages/a/invariants.yaml`, package-specific newline-separated reports and report-roots, and existing require-provenance and require-execution inputs as needed. Fetch full history for PR base checks. Push and manual runs retain coverage-only contract handling. No agent commands in CI and no new Action input.

## 📝 Decisions in play and risks

[D41](product-brief.md) extends D30, D32 and D33. R02, R03, R07 and R10 keep the installed runner, AI-free CI, human approval and initial-create exception. D31 and D36 govern runner boundaries, D38–D40 local correction and planning, D35 and D37 report policy. N01 and N03 remain intact. No product decision is superseded. Scope improves control of attention. It guarantees neither complete coverage nor installed-runner isolation.

Implementation requires maintainer approval for the flag and **contract-change** human review. Change invariants.yaml with INV-19, INV-21 and INV-26 naming the selected output root, clarify INV-31 and INV-33 for selected tools and plans, and add the next unused rule for opt-in selection and compatibility. Review INV-11–18, INV-20, INV-22, INV-24–25, INV-27 and INV-30–32 without weakening them. Contract paths under packages/cli/src are analyze.ts, propose.ts, link.ts and init.ts. Prefer passing the selected root through existing runner.ts, local-runner.ts, local-tools.ts and local-plan.ts interfaces. Any necessary changes there also require contract review. Add the shared resolver to contract_paths. Leave git.ts, merge.ts, apply.ts, check.ts, base.ts, report.ts, stamp.ts, local-http.ts, schema and Action unchanged. No migration. Omit the option to return to whole-tree runs. Existing package files remain in place.

## 📋 Phasing

One implementation PR after design approval. Keep the public flag unavailable until all paths are ready.

### Phase 1 — Characterize and resolve
1. Freeze unscoped nested [dir] behaviour in the four command suites and local golden tests. Assert exact prompts, notices, outputs, paths, plan hashes and failures.
2. Unit-test the shared resolver on cwd versus [dir], root, sibling navigation, missing/file/empty/unreadable targets, prefix collisions, symlinks, metadata, nested repositories and replacement. Assert zero agent starts, requests and writes on rejection.

### Phase 2 — Integrate and verify
3. Use fake installed executables and the local fake server only. Capture cwd, warnings, prompt bytes and versions. Exercise all three local tools, sibling sentinels, pass boundaries, skipped paths, hash stability, plan-only offline and CI refusal. Test token limits and unchanged credential redaction.
4. Exercise both drafts and init with a root registry and two packages sharing ids. Test collisions, stale temporary files, partial success, unsafe source rejection, sibling link refusal, a linked registry containing sentinel ids, traversal of a nested checkout and manual hints. Run built CLI checks for sibling isolation, parent marker collision, committed base changes, report mapping, 32/33 boundaries, stamp and Action inputs.
5. Wire the flag, update help and command, runner, security and Action examples. Preserve unscoped execution byte for byte, apart from additive flag discovery in help. Name guarding tests with [INV-NN]. Run pnpm test, pnpm run validate and pnpm run check.

### Phase 3 — Owner acceptance before merging implementation

On a disposable clean checkout of the trial revision, record the root and sibling state. Pick the package previously tried standalone. Preview its local plan, inspect paths and skips, then run scoped init with the same settings as the comparison. Inspect notices, sources and every link, compare meaningful promises and omissions with the standalone result, and record counts and elapsed time. Check the package by filename from the root. Resolve genuine uncovered rules manually and repeat until green. Exercise propose and link on a controlled uncovered rule, review and copy accepted changes manually. Confirm no unexpected writes, parent context in supplied prompts or out-of-package links. Repeat a check on a sibling with a reused id. Record only anonymized counts, discrepancies and the owner's usefulness verdict. Block acceptance on boundary failures, unusable evidence or unexplained regressions. Neither 56 rules nor any percentage is a gate. This exercise cannot prove what the installed CLI read.

### Archive

6. **Archive** after acceptance. Apply the Delta to capabilities/directory-scope.md, cross-reference it from analyze, propose and local-runner capabilities and reconcile their unscoped defaults. Link the init and link sections of their dated specs from the capability. Preserve this dated decision record.
