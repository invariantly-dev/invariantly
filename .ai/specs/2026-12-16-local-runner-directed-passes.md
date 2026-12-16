# Directed passes for `analyze --runner local`: several scoped conversations in one run

Extends: .ai/specs/2026-12-15-local-runner.md

**Status: design final. Q1–Q15 answered by the owner on 2026-12-16, all as recommended (D39); Q13–Q15 were raised by a fresh-context review after the first answers. Q16 (D40, amending D39's Q2) was decided by the owner on 2026-12-16 on the implementation PR, after a first `--plan-only` on a pilot repository.** No code changes with this spec.

**Contract change when implemented.** The implementation changes `packages/cli/src/local-runner.ts` and `packages/cli/src/local-tools.ts` (contract paths) and `invariants.yaml`'s INV-14, INV-16, INV-18 and INV-32, and adds one rule (`invariants.yaml` is a contract path). It also adds a flag to `analyze` and optional fields to `analyze --json` (`BACKWARD_COMPATIBILITY.md` §3 and §4). Every implementation PR is labelled `contract-change` and needs a human review (AGENTS.md, *Always* 1 and *Ask First*). This spec PR changes only this file and the D39 row of `.ai/specs/product-brief.md`.

## 📝 TLDR

Today `analyze --runner local` explores the repository in **one conversation** with one read budget derived from `--context` (about 50 KiB at 32768, about 110 KiB at 65536). On one measured setup the model then reads little, and it picks what to read by itself. Coverage was 5.9% when the budget was used up on two source files (#171). It was 11.8% at a larger context, where the model stopped by itself after about 30 KiB (#173).

Proposed (future behaviour, opt-in, experimental): `analyze --runner local --passes <n>` runs **up to `n` passes one after another, never in parallel**. Each pass is a fresh conversation with its own read budget. Each covers a **scope that invariantly derives from the work tree without a model**: first the documentation, then disjoint parts of the source tree. The tools refuse paths outside the pass's scope. The candidates of all passes are merged in pass order and exact duplicates are removed. Without `--passes`, nothing changes, byte for byte.

## 📝 Open Questions (answered 2026-12-16; the design below applies the answers)

| # | Question | Options | Recommendation | Why | Owner answer |
|---|---|---|---|---|---|
| Q1 | **Who chooses the scopes?** | (a) invariantly derives them from the work tree, without a model, deterministically; (b) the user names them (`--scope <path>`, repeatable); (c) both: derived by default, user scopes replace them when given. | **(a)** in the first version; (c) later only if a measurement shows the derived plan is the limit. | A derived plan is reproducible (same tree, same flags → same plan) and is what a pre-registered measurement needs. User scopes add a flag, path validation of user input against the tree and a second way to get different results from the same repository. | 2026-12-16: **(a)**, as recommended. |
| Q2 | **How is the plan derived, and what is skipped?** | (a) pass 1 = documentation files; then the rest of the tree grouped by directory in byte order of the path, a directory larger than a pass's target split into its children (recursively), neighbours packed into one pass, every planned file in exactly one pass; a fixed skip list; (b) as (a) without splitting or packing (one pass per top-level directory); (c) no directory structure: sorted file list cut into equal-size buckets. | **(a)**. | (b) gives one huge pass for `src/` and many tiny ones; (c) cuts across modules, so a pass sees half a feature. (a) follows the tree, bounds every pass and covers every planned file once. Skipped files are counted per category in the notice, never named. | 2026-12-16: **(a)**, as recommended. |
| Q3 | **How is a scope given to the model and enforced?** | (a) only a hint: an extra user message names the scope, tools still read the whole tree; (b) the hint, and the tools refuse paths outside the pass's scope; (c) as (b), and `list_files` / `search` without a path work on the scope, not the root. | **(c)**. An out-of-scope read gets an error result, reads nothing, and is **not** counted towards the 10 refused calls. | A hint alone lets the model spend the pass's budget where an earlier pass already read, which is the failure measured in #171. The hint is a new, versioned text (`local-pass-v1`), sent as a second user message, so `candidates-v3` stays byte for byte. INV-31 is unchanged: the scope narrows the tree, it never widens it. | 2026-12-16: **(c)**, as recommended. |
| Q4 | **Flag surface and default.** | (a) opt-in `--passes <n>` (2–12), with `--runner local` only, on `analyze` only; (b) `--passes` on `analyze`, `propose`, `link` and `init` at once; (c) passes on by default for `--runner local`. | **(a)**. `propose` follows in a later PR after a measurement. | `analyze` writes nothing (INV-17), so the new code is measured before any command writes from it. A default would change every existing local run. `n` is the **most passes**, not a pass size: the whole planned tree is packed into at most `n` passes. | 2026-12-16: **(a)**, as recommended. |
| Q5 | **Time bound.** | (a) `--timeout` keeps its meaning, **per pass**; the notice states the worst case `n × --timeout`; (b) `--timeout` for the whole run, split evenly; (c) a second flag `--total-timeout`. | **(a)**. | The local-runner spec defines the timeout per job, and a pass is a job; (b) changes an existing flag's meaning between modes; (c) is one more flag. | 2026-12-16: **(a)**, as recommended. |
| Q6 | **Merging and duplicates.** | (a) candidates concatenated in pass order; an exact duplicate (same statement after `propose`'s `normaliseStatement`) dropped with a `statement-repeated` warning; near-duplicates kept and visible; (b) no duplicate removal in `analyze`; (c) a final model pass that merges similar candidates. | **(a)**, in passes mode only. | Reuses the one "same statement" rule the project has (`propose.ts`). A near-duplicate is never dropped silently and never by a model. | 2026-12-16: **(a)**, as recommended. |
| Q7 | **A pass fails or returns nothing.** | (a) continue on a model-side pass outcome, report it; stop on a server or environment failure (exit `2`, nothing used); at the end exit `0` with at least one kept candidate, else `1`; (b) first failure stops the run; (c) as (a), but exit `1` whenever any pass failed, with candidates printed. | **(a)**. No pass is ever repeated. | (b) throws away good passes for one bad one; (c) prints a result with a failure exit, which INV-18 forbids. | 2026-12-16: **(a)**, as recommended. |
| Q8 | **INV-14 and INV-32: re-word or add a rule?** | (a) re-word INV-14 and INV-32 minimally and add one new rule for the plan and scope; (b) everything into INV-14 and INV-32; (c) only a new rule. | **(a)**. | Each existing rule must still read true for a run that holds several jobs; the new behaviour gets its own testable promise. | 2026-12-16: **(a)**, as recommended. |
| Q9 | **`promptVersion` and `--json`.** | (a) no new JSON field: `promptVersion` only; (b) as (a), plus an optional top-level `passes[]`, present only with `--passes`; (c) as (b), plus a `pass` field on each candidate. | **(b)**. | (a) loses per-pass facts; (c) changes `candidates[]`, which `propose --json` shares (INV-20). (b) is additive at the top level, but `analyze --json` is documented as printing *exactly* its keys (§3, INV-18), so the owner's approval is recorded (D39). | 2026-12-16: **(b)**, as recommended; the additive field is approved for §3. |
| Q10 | **How is A02 run for this mode?** | (a) a new, separately pre-registered measurement per `n`, same blind copy, scoring and pass bar, never pooled with single-pass results, with the pre-checks listed under *Measurement*; (b) as (a) and a sweep over several `n` from the start. | **(a)**; a sweep only after a first result. | One change per measurement keeps results readable. | 2026-12-16: **(a)**, as recommended. |
| Q11 | **Seeing the plan without sending anything.** | (a) no new flag: notice plus a closed loopback port; (b) `--plan-only` prints the plan and exits `0`, never connecting. | **(b)**. | Small, testable, never connects; lets a user see what would be sent before a long run. | 2026-12-16: **(b)**, as recommended. |
| Q12 | **The `claude` runner.** | (a) out of scope: *Later*, its own spec and measurement; (b) in this spec. | **(a)**. | Independently deployable; the `claude` runner reads with its own tools, so scope enforcement would need other means, and its measured path would change. | 2026-12-16: **(a)**, as recommended. |

### Raised by the review after the first answers (answered 2026-12-16)

| # | Question | Options | Recommendation | Why | Owner answer |
|---|---|---|---|---|---|
| Q13 | **Which pass outcomes stop the run?** Q7 (a) listed `timeout` and `context-exhausted` as model-side (continue). But a hung server shows up as `timeout`, not `unreachable`. A `context-exhausted` from the estimate, or from the server's refusal or report, depends on `--context` and the server, so it would repeat in every pass. | (a) as answered: both continue; (b) both stop the run (exit `2`); continue only on `invalid-output`, `denied-tool` and a pass with no candidate; (c) `context-exhausted` stops the run; a `timeout` continues only when that pass had received at least one reply, and stops the run when no reply came. | **(c)**. | With (a) a hung server costs `n × --timeout`, up to 12 h. With (b) one slow final answer ends a run whose other passes would have worked. With (c) a hung server costs at most two timeouts: the pass in which it hung, and the next pass's first request. A model that is merely slow in one pass costs only that pass. | 2026-12-16: **(c)**, as recommended. |
| Q14 | **Exit code when no candidate is kept** and passes ended in different ways. | (a) always `1`; (b) `2` when any pass ended in a kind that is `2` in single-pass mode (in practice `timeout` after a reply, given Q13 (c)), else `1`; (c) the last pass's own code. | **(b)**. | INV-16 maps a timeout to `2` (usage or environment), and a script should not read a run that only timed out as "the model's output was bad". (a) changes that meaning; (c) depends on pass order. | 2026-12-16: **(b)**, as recommended. |
| Q15 | **A large documentation pass.** Q2 put all documentation into pass 1, but the packing bound `T` covers only source files, so in a repository that is mostly documentation, pass 1 is most of the tree. | (a) as answered: one documentation pass, whatever its size; (b) documentation is packed the same way, into as many passes as its share of the total bytes gives (at least 1, counted towards `n`), and always before the source passes. | **(b)**. | It keeps the intent of Q2 (documentation first, never mixed with code) and the bound on every pass. In a typical repository, (b) and (a) give the same plan. | 2026-12-16: **(b)**, as recommended. |

### Raised by the first plan on a pilot repository (decided 2026-12-16, on the implementation PR #177)

| # | Question | Finding | Owner decision |
|---|---|---|---|
| Q16 | **Does the plan's walk enter directories whose name starts with a dot?** The design entered them, as the tools do (only `.git` and the fixed list were left out). | `--plan-only --passes 12` on a private pilot repository put 8 of 12 passes on documentation that was almost entirely agent tooling under dot-directories at the root (about 60% of all planned bytes), left the product's own documentation at the end of the eighth pass, and put the whole API source into one pass. The walk also entered a virtual-environment directory. | 2026-12-16 (D40, amends D39): **in passes mode, the walk enters no directory whose name starts with a dot, at any depth.** Such directories are reported like the skipped directories (*directories not entered*: names, deduplicated, in byte order, cleaned for printing); `.git` stays unlisted. Files whose own name starts with a dot are not affected. Because a pass's scope is its planned files, the tools refuse paths under those directories in passes mode as out of scope. Single-pass mode is unchanged byte for byte: there the tools still enter dot-directories. The name `plan-v1` is kept: it was neither released nor measured. |

No other split: plan derivation, scoped passes and merging do not work without each other. `--plan-only` and duplicate removal could each ship later on their own. They are bundled by the owner's choice (Q6, Q11), because the measurement's pre-checks and scoring rely on both.

## 📝 Problem Statement

These are the recorded measurements of `analyze --runner local --final-answer plain` with `local-system-v3`. They come from one setup: a 24 GB Apple Silicon machine, one local OpenAI-compatible server, and one reasoning model of about 20B parameters. The input was the blind copy of Pilot A (1,468 files, about 11.6 MB).

| Measurement | `--context` | Read budget | Read | Proposals | Coverage | Noise | Notes |
|---|---|---|---|---|---|---|---|
| 4 ([note](research/2026-12-16-local-runner-a02-measurement-4.md), #171) | 32768 | ≈ 50 KiB | 50 KiB (used up) | 7, all `code-only` | 5.9% | 42.9% | all from two source files; nothing from documentation |
| 5 ([note](research/2026-12-16-local-runner-a02-measurement-5.md), #173) | 65536 | ≈ 110 KiB | ≈ 30 KiB (model stopped by itself) | 11 | 11.8% | 45.5% | the model ended exploration with budget left |

What these show, on this one setup only:

- The technical path now works: exploration, final request, validation and output end with a valid answer (measurement 4: exit `0`, no warnings).
- **Coverage is limited by what the model reads in one conversation, and by how much.** At 32768 it spent the whole budget on two source files. At 65536 it had about twice the budget and used less than a third of it. A larger context alone did not make it read more, or more widely.
- The limit is not the answer format, which was valid both times. It is not only the context size either. The local-runner spec already lists "splitting the work by directory into several jobs" under *Later*, "only with its own A02 measurement". This spec is that follow-up.

Nothing here says whether a local model can pass; no model has passed yet. The `claude` runner reached 56% and 79% on the same copy, in one conversation each, with an earlier prompt version; those numbers are for reference, not like-for-like.

## 📝 Research

- **Map-reduce over a repository** is the common pattern for long-input summarisation with small windows: split the input deterministically, run the same instruction per chunk, merge. Tools that let a model choose its own reading (agentic exploration) cover more in large windows and less in small ones; that is what measurements 4 and 5 show. This spec keeps the agentic exploration *inside* each chunk and makes only the chunking deterministic.
- **What it skips that others carry:** no embedding index, no ranking of files by relevance, no model-written plan, and no model-based merge or summary step. Each of those would add a request or a model judgement that is not in the measured prompts. Each would also make a run harder to reproduce.
- **What others get right that is kept:** tree-ordered chunks (a chunk sees one module whole where it fits), a fixed skip list for lockfiles and generated files, and an upfront statement of how much will be sent.

## 📝 Proposed Solution

### One run, several passes

1. **Options** (before anything else, as today): `CI` first (INV-12), then the local options, then `--passes` (an integer 2–12; with `--runner local` only; on `analyze` only) and `--plan-only` (needs `--passes`). Any failure: exit `2`, nothing contacted.
2. **Plan** (no model, no connection; see *The plan*): an ordered list of at most `n` passes, each a set of files under the root. A tree with nothing to plan exits `2` (`bad-options`, "nothing to analyse with --passes").
3. **`--plan-only`**: print the plan to stdout (see *The plan, printed*) and exit `0`. No connection is opened and no endpoint is needed. `--endpoint` and `--model` are optional with `--plan-only`, and are validated when given. `--json` is refused with `--plan-only` (exit `2`).
4. **Notice** (stderr, before the first request; see *The notice*).
5. **Passes, strictly one after another, in plan order**, through the existing `runLocalAgents` job loop. Each pass is one job, and each job is a fresh conversation:
   - system message: `local-system-v3`, unchanged;
   - first user message: the command's prompt (`candidates-v3`), byte for byte;
   - second user message: `local-pass-v1`, filled in for this pass (see *The pass message*);
   - its own read budget `B_k`, computed as today with the pass message counted in `F`; its own 24-turn cap, refused-call count, timeout (`--timeout`) and at most one D38 correction;
   - tools confined to the pass's scope (see *Scope enforcement*), in addition to everything INV-31 already promises.
6. **After each pass**: a progress line (see *Progress and failures*). A model-side failure is recorded and the run goes on. A server or environment failure stops the run.
7. **Merge**, after the last pass: the candidates of the successful passes, in pass order, then the order within each pass. They go through the existing `checkSources` (unchanged), then exact-duplicate removal (see *Merging*), then output.
8. **Exit**: `0` when at least one candidate is kept, `1` otherwise, `2` when the run was stopped by a server or environment failure. stdout is empty on every non-zero exit (INV-18).

### The plan (`plan-v1`)

Deterministic: the same tree, the same file contents' sizes and kinds, the same `n` and the same `plan-v1` give the same plan, on any platform the runner supports.

**Walk.** Starting at the root, through the same file-system seam and confinement as the tools (`lstat` from the root down, no symbolic link, no `.git` segment in any letter case, regular files only). The directories the tools already skip (`SKIPPED_DIRS` in `local-tools.ts`: `node_modules`, `dist`, `build`, `coverage`, `venv`, `site-packages`), every `.git`, and **every other directory whose name starts with a dot**, at any depth (such as `.github`, `.venv` or agent tooling; Q16, D40), are not entered. Files whose own name starts with a dot (such as `.env.example`) are walked as any other file. The tools in single-pass mode still enter dot-directories; in passes mode they refuse paths under them, because those files are in no pass's scope. Paths are relative to the root, joined with `/`. They are sorted by their UTF-8 bytes, so the order does not depend on the platform's locale or on its directory order. The walk stops with `bad-options` (exit `2`, "the tree has more than 20,000 files; --passes is not available for it") after 20,000 files.

**Skipped** (in no pass, so unreadable in passes mode). Each category is counted, and no name is printed:

| Category | Rule |
|---|---|
| skipped directories | `.git` (any case), `node_modules`, `dist`, `build`, `coverage`, `venv`, `site-packages` (the existing list), and every directory whose name starts with a dot (Q16); listed by name (deduplicated, byte order, cleaned for printing) as *directories not entered*, except `.git` |
| symbolic links | any, at any depth |
| binary | first 8 KiB contain a NUL byte or are not valid UTF-8 (the tools' rule) |
| lockfiles | base name exactly one of `pnpm-lock.yaml`, `package-lock.json`, `npm-shrinkwrap.json`, `yarn.lock`, `bun.lockb`, `Cargo.lock`, `poetry.lock`, `Pipfile.lock`, `uv.lock`, `Gemfile.lock`, `composer.lock`, `go.sum`, `flake.lock`, `packages.lock.json`, `pubspec.lock`, `mix.lock` |
| generated | base name ends with `.min.js`, `.min.css` or `.map` |
| large | size over 256 KiB (`lstat` size) |
| history | base name starting with `CHANGELOG` or `HISTORY` (any case) |

`.gitignore` is not read, as in the local runner today; this is a documented limit. **Known limit (Q16):** a project that keeps real documentation or source under a dot-directory will not have it planned, so no pass reads it.

**Documentation passes.** A file is documentation when its extension (lower case) is one of `.md`, `.mdx`, `.rst` or `.adoc`, or when its base name, in any case and with or without an extension, starts with `README`, `CONTRIBUTING`, `SECURITY` or `LICENSE`. A plain `.txt` is not documentation by extension (it would pull in `requirements.txt` and test fixtures). With `D` documentation bytes and `S` source bytes, the documentation gets `k_d = max(1, round(n × D ÷ (D + S)))` passes, but never all `n` when source files exist. The source gets `k = n − k_d` (Q15 (b)). Both are packed by the rule below, and the documentation passes come first. When there is no documentation, `k_d = 0` and `k = n`.

**Packing** (the same for documentation and source files: a file list of `S` bytes in total, the sum of `lstat` sizes, goes into at most `k` passes):

1. **Units.** The files are sorted by the UTF-8 bytes of their full relative path. The files under one directory (`dir/` prefix) are then always a contiguous run. A directory whose files in this list total at most `T = ⌈S ÷ k⌉` bytes is one unit. Larger directories are split into their subdirectories and their own files, recursively, starting from the root. A single file is always one unit, and no file is larger than 256 KiB. **Units are ordered by their first file's position in the sorted list**, so the order is defined by full paths alone, never by name comparison of siblings.
2. **Packing.** Units stay in byte order and are cut into at most `k` contiguous groups, minimising the largest group's size. This is the smallest capacity `C ≥` the largest unit for which a greedy left-to-right fill needs at most `k` groups, found by binary search over whole bytes. The greedy fill is monotone in `C`, so the search is exact and deterministic. Each group is one pass.
3. A tree smaller than `k` units gives fewer passes; the notice and the plan say so.

**Why not equal by count or by budget.** A pass's size and its read budget `B` are independent: a pass may hold more than `B`, and then the model still chooses within it. What the plan guarantees is that the passes are disjoint and together cover every planned file. Sizing passes to `B` would make the number of passes depend on `--context`, and so on hardware, rather than on the user's `n`.

**Plan hash.** `plan-v1+<12 hex>` is the first 12 hex digits of SHA-256 over the canonical JSON `{"plan":"plan-v1","n":<n>,"passes":[[<path>,…],…]}`, with paths in pass order and then byte order. Two runs with the same hash planned the same files into the same passes. File contents are not hashed: the plan depends on sizes and kinds only, and the run reads contents later.

### The plan, printed (`--plan-only`, and summarised in the notice)

```text
plan-v1+3f2a9c41b0de: 6 passes for 1,204 files (8.9 MB); --passes 6
  pass 1 (documentation): 41 files, 312 KiB
  pass 2: 213 files, 1.7 MB — src/a/, src/b/
  pass 3: 198 files, 1.7 MB — src/c/
  …
  skipped: 3 lockfiles, 12 generated, 9 large (over 256 KiB), 37 binary, 2 history, 4 symbolic links; directories not entered: .github, .venv, dist, node_modules
  each pass can read 47–49 KiB at --context 32768 (the budget depends on the pass message)
```

The path prefixes shown for a pass are the smallest set of directories (or files) whose planned files are exactly that pass's files. At most 5 are shown, then `and N more`. They are paths of the user's own tree, printed after removing control and bidirectional characters, as other paths are. Skipped files are counted, never named. The format is for people and is not a contract; `--plan-only` prints no `--json`.

### The pass message (`prompts/local-pass-v1.md`)

A fixed text with three placeholders, filled in by invariantly: the pass number, the number of passes, and the scope list (the prefixes above, one per line, at most 2 KiB as sent; a longer list is cut at a whole line and ends with `… and N more`). In substance, it says:

- this conversation is pass `<i>` of `<n>`; other passes cover other parts of the repository, so propose only what this scope shows, and do not propose a rule about files outside it;
- the tools work only on these paths: (the list); a path outside them returns an error and costs a turn;
- for the documentation pass: these are the project's documentation files; promises stated here are `documented`.

The text is versioned like the other prompts, copied into `dist/prompts`, and part of `promptVersion` (`local-pass-v1+<12 hex>` over the file's bytes). Its exact wording is written in the implementation PR, and it is reviewed there with the code. It is never changed after a measurement without a new version.

### Scope enforcement (`local-tools.ts`)

The scope of a pass is its **exact set of files**. The prefixes are only for display. The scope check runs **first**, on the path as parsed from the arguments (`pathSegments`). It is a lookup in the pass's file set, before `walkSegments`, `lstat` or `readText`, so an out-of-scope path is never stat-ed or opened, a binary file included. In-scope paths then go through INV-31's checks unchanged, in the same order as today:

| Tool | In passes mode |
|---|---|
| `read_file` | refused with `outside this pass's scope` unless the path is a file of the pass |
| `search` | without `path`: scans only the pass's files; with `path`: refused unless the path is an ancestor directory of at least one pass file, and then scans only pass files under it |
| `list_files` | without `path`: lists, from the root, only entries that are pass files or directories leading to one; with `path`: the same rule as `search` |

A scope refusal is not a confinement breach: nothing was opened. It is **not** counted towards the 10 refused calls (`denied-tool`), because the turn cap already bounds it. It is counted per pass, and reported in that pass's progress line and in `passes[].outOfScope`. Out of passes mode, the tools are unchanged byte for byte.

### Merging

- Concatenate the candidates of the successful passes in pass order. Within a pass, keep the model's order.
- Run `checkSources` as today (`source-outside`, `source-missing`, `source-unverified`).
- **Exact duplicates.** Compare `normaliseStatement(statement)`. `analyze` imports the existing pure export from `merge.ts`, which is pinned by a test to `propose`'s copy. Neither file changes; `merge.ts` stays pure and still loads no runner (INV-24). Keep the first candidate with each key. Each later one is dropped with `statement-repeated: candidate <m>: same statement as candidate <k>; dropped`. Here `<m>` and `<k>` are 1-based positions in the merged list before duplicates are removed. This is the code `propose` already uses; it is new in `analyze`'s open set of warning codes, and only in passes mode.
- **Near-duplicates are kept.** No similarity measure, no model, nothing else is dropped. A scorer or a later `propose` sees them.
- Without `--passes`, `analyze` removes no duplicates, as today.

### Progress and failures (Q7)

Per pass, invariantly's own words and numbers only. There is never a path, model text or server text in a progress line:

```text
  pass 2 of 6: started (213 files in scope; read budget 49 KiB)
  pass 2 of 6, turn 3: 2 tool calls (1 outside the scope); 12 of 49 KiB read; 4 min 10 s elapsed
  pass 2 of 6: 5 candidates; 49 of 49 KiB read; 6 min 02 s
  pass 3 of 6: invalid-output (not valid JSON); continuing with pass 4
```

The existing per-turn line gains the `pass i of n,` prefix in passes mode only. A pass ends in one of three ways:

| Outcome of a pass | Kinds | Run |
|---|---|---|
| ok | candidates validated (possibly after the D38 correction) | continues |
| **model-side failure** | `invalid-output`, `denied-tool`, `empty` (new per pass: a valid answer with no candidate; today `empty` is raised only once, for the whole run), and `timeout` when the pass had received at least one reply (Q13 (c)) | recorded (progress line, `pass-failed` warning, `passes[].status`), **continues** with the next pass |
| **server or environment failure** | `unreachable`, `redirect`, `refused-auth`, `server-error`, `invalid-response`, `context-exhausted` (any cause), and `timeout` before the pass's first reply (and `ci`, `bad-options`, `unsupported-platform`, which happen before the first pass) | **stops** the run; exit `2`; nothing is used, stdout empty; the message names the pass |

`pass-failed: pass <i> of <n>: <kind> (<detail>)` is one string in `warnings[]` (an open set), with the same wording as the failure's own message detail. It holds no model or server text. A pass is **never repeated**, whatever its outcome; the next pass is a different scope, not a retry. At the end, exit `0` needs at least one kept candidate, after `checkSources` and duplicate removal. Otherwise the run fails, with the warnings printed first and then one message of its own: `✖ analyze: no pass produced a usable candidate (<m> of <n> passes failed); nothing was used`. Its exit is `2` when any pass ended in `timeout`, and `1` otherwise (Q14 (b)). Single-pass mode keeps every exit as today.

### The notice (passes mode only; the single-pass notice is unchanged byte for byte)

```text
ℹ analyze: sending content of <root> to the model server you named: http://127.0.0.1:8080/v1, model <name>
  invariantly's own read-only tools read files in this repository; what they read goes to that server and nowhere else.
  API key: none (INVARIANTLY_LOCAL_API_KEY not set)
  Context: 32768 tokens (--context); about 49 KiB of the repository can be read in each pass.
  Passes: 6, one after another (plan-v1+3f2a9c41b0de); at most 294 KiB of repository text in this run.
  Skipped: 3 lockfiles, 12 generated, 9 large, 37 binary, 2 history, 4 symbolic links (see --plan-only).
  Experimental: no model has passed invariantly's measurement yet (see docs/agent-runner.md).
  One pass at a time, no retries, each pass stopped after 60 min (at most 6 h in total). Nothing is written.
```

"At most … of repository text" is the sum of the passes' `B_k`. The per-pass scopes are not repeated in the notice; `--plan-only` prints them. With `--final-answer plain` the existing `Final answer:` line follows the `Context:` line, as today.

### `promptVersion` and `--json`

- `promptVersion` with `--passes`: `candidates-v3+<12 hex>+local-system-v3+<12 hex>+local-pass-v1+<12 hex>+plan-v1+<12 hex>`. Without `--passes` it is unchanged.
- `analyze --json` with `--passes` adds one top-level field after `warnings`. It is absent without `--passes`, so that document stays byte for byte:

```json
"passes": [
  { "index": 1, "kind": "documentation", "scope": ["docs/", "README.md"], "files": 41,
    "status": "ok", "candidates": 4, "bytesRead": 50176, "turns": 9, "outOfScope": 0, "correction": false }
]
```

`kind` is `documentation` or `source` (an open set). `scope` is the displayed prefixes, at most 5, and is not a complete file list. `status` is `ok` or the failure kind of that pass (an open set, the kinds above). `candidates` is how many of the final `candidates[]` came from that pass. Because candidates are in pass order, consecutive slices of `candidates[]` belong to consecutive passes. `bytesRead` is the job's `E`, as in the progress line. `correction` says whether the D38 correction was sent. `candidates[]` keeps its shape (INV-20 untouched); `schemaVersion` stays `1`.

### Measurement before any recommendation (Q10)

- **Method:** A02 as in the local-runner spec: the same blind copy of Pilot A and the same private baseline (17 rules plus 1 owner-added rule), scoring pre-registered on its own issue, judged by the owner, pass bar D18 unchanged.
- **One `n` per registration.** `n`, `--context`, `--timeout`, `--final-answer` and the expected `promptVersion` (with the plan hash) are fixed before the run. Results are **never pooled** with single-pass results, with each other, or across `n`. They are listed side by side for reference only.
- **Pre-checks before registration**, all outside the blind copy, except (2), which reads the blind copy's file tree but sends nothing:
  1. a full `--passes` run on a small repository (at least two passes) with this exact build and setup: exit `0`, a valid non-empty result;
  2. `--plan-only` on the blind copy: number of passes, files and bytes per pass, skip counts, and the plan hash recorded in the registration;
  3. a synthetic request at the chosen context, timed (as for #171 and #173);
  4. the worst-case wall time `n × --timeout` accepted in advance.
- **Repeat rule:** as for #171. The run may be repeated once, only when the server or the machine fails as a whole. A pass that ends with a model-side failure is a result of this run, recorded in the note, and never a reason to repeat.
- **Recorded with the result:** everything the local-runner spec lists, plus `n`, the plan hash, and per pass: status, candidates, bytes read, turns, out-of-scope calls, whether the correction was used, and wall time. As before, no machine, person, model or server-product names, and no pilot paths or file names. Scopes are given only as pass numbers and sizes.
- Docs keep the experimental label until a measurement passes; a pass is a statement about one model, one setup and one `n`.

## 📝 Delta

### Capability: local-runner

#### ADDED Requirement: Directed passes, opt-in

WHEN `analyze --runner local --passes <n>` is given with `n` from 2 to 12, THEN invariantly derives the plan without a model and runs at most `n` passes one after another, each a new conversation started once, each with its own read budget, turn cap, timeout and at most one D38 correction.

Frozen by: none (new behaviour; guarded by new `[INV-NN]` tests, the next unused id at implementation time).

##### Scenario: Default unchanged
- WHEN `--passes` is not given
- THEN requests, notice, progress lines, stdout, `--json` and `promptVersion` are byte for byte those of today

##### Scenario: Bad value or wrong runner
- WHEN `--passes` is 1, 13, not an integer, or given without `--runner local`, or on another command
- THEN exit `2`, nothing contacted

##### Scenario: Never in parallel, never repeated
- WHEN a run has several passes
- THEN the fake server never sees two requests open at once, each pass's first request is sent once, and no pass's messages are sent again after it ends

#### ADDED Requirement: Deterministic plan

##### Scenario: Same tree, same plan
- WHEN the plan is made twice for the same tree and `n`, with directory entries returned in different orders
- THEN both plans and their hashes are identical

##### Scenario: Disjoint and complete
- WHEN a plan is made
- THEN every walked regular file is either in exactly one pass or counted in exactly one skip category

##### Scenario: Dot-directories not entered (Q16)
- WHEN the tree has a directory whose name starts with a dot, at the root or nested
- THEN no file under it is in any pass, it is listed once under *directories not entered*, a file whose own name starts with a dot is still planned, and in passes mode the tools refuse a path under it as out of scope

##### Scenario: Documentation first
- WHEN the tree has documentation files
- THEN pass 1 holds exactly them; WHEN it has none, THEN no documentation pass exists

##### Scenario: Too many files
- WHEN the walk exceeds 20,000 files
- THEN exit `2`, nothing contacted

#### ADDED Requirement: Scope enforced by the tools

##### Scenario: Read outside the scope
- WHEN the model asks `read_file` for a planned file of another pass, or for a binary or skipped file
- THEN it gets the error result `outside this pass's scope`, the fake file system records no `lstat` and no open of that path, the refused-call count is unchanged and the pass's out-of-scope count rises

##### Scenario: Listing and search
- WHEN `list_files` or `search` is called without a path
- THEN only pass files (and directories leading to them) are listed or scanned

#### ADDED Requirement: Continue after a model-side pass failure

##### Scenario: One pass invalid, others fine
- WHEN pass 2 of 3 returns an invalid final answer (after its one correction) and passes 1 and 3 return candidates
- THEN exit `0`, `candidates[]` holds those of passes 1 and 3, and `warnings[]` holds `pass-failed: pass 2 of 3: invalid-output (…)`

##### Scenario: Server failure stops
- WHEN the server returns `500` in pass 2
- THEN no further request is sent, exit `2`, stdout empty, and the message names pass 2

##### Scenario: All passes fail
- WHEN every pass ends with `invalid-output`, `denied-tool` or `empty`
- THEN exit `1`, stdout empty; WHEN at least one of them ended in `timeout` after a reply, THEN exit `2`

##### Scenario: Hung server
- WHEN the server accepts pass 2's first request and never answers
- THEN pass 2 ends with `timeout` before any reply, the run stops with exit `2`, and pass 3 is never started

##### Scenario: Context exhausted
- WHEN any pass ends with `context-exhausted`
- THEN the run stops with exit `2`, nothing used

#### ADDED Requirement: Exact duplicates removed in passes mode

##### Scenario: Same statement in two passes
- WHEN passes 1 and 3 each return a candidate whose statements are equal after `normaliseStatement`
- THEN the first is kept, the second is dropped with `statement-repeated`, and a candidate that differs in any other word is kept

#### ADDED Requirement: `--plan-only`

##### Scenario: Plan without a connection
- WHEN `analyze --runner local --passes 4 --plan-only` is run
- THEN the plan is printed to stdout, exit `0`, and no connection is opened (the fake server sees nothing; no socket is created)

##### Scenario: With `--json`, or in CI
- WHEN `--json` is added, or `CI` is set
- THEN exit `2`, nothing printed to stdout

#### ADDED Requirement: Passes in `--json` and `promptVersion`

##### Scenario: Passes recorded
- WHEN `--passes` and `--json` are given and the run succeeds
- THEN the document has `passes[]` with one entry per planned pass, and `promptVersion` ends with `+local-pass-v1+<12 hex>+plan-v1+<12 hex>`

#### MODIFIED Requirement: At most two agents, one by default, never retried (INV-14)

WHEN the `local` runner runs, THEN it runs one job at a time (with `--passes`, the passes strictly one after another, each a new conversation started at most once), never repeats exploration or a pass, never retries a failed HTTP request, and asks for a job's final answer once more only after a format refusal under INV-32.

Frozen by: the existing `[INV-14]` tests in `packages/cli/test/local-runner.test.ts`, `local-analyze-boundary.test.ts`, `runner.test.ts` and `runner-boundary.test.ts`, run unchanged before the change.

#### MODIFIED Requirement: Context window never silently exceeded (INV-32)

WHEN a job runs (with `--passes`, each pass), THEN every limit and check of INV-32 applies to it on its own, including at most one D38 correction per pass. The exits INV-32 names (`2` for an exhausted context, `1` for a cut-off final answer) end the run in single-pass mode. With `--passes`, an exhausted context also ends the run with exit `2` (Q13 (c)), and a cut-off final answer ends only its pass.

Frozen by: the existing `[INV-32]` tests in `packages/cli/test/local-runner.test.ts` and `local-analyze-boundary.test.ts`, run unchanged before the change.

### Capability: analyze

#### MODIFIED Requirement: Exit codes and stdout (INV-16, INV-18)

WHEN `--passes` is given, THEN exit `0` also covers a run in which at least one candidate is kept and other passes ended with a model-side failure, reported in `warnings[]`; a server or environment failure is exit `2`; with no kept candidate the exit is `2` if any pass timed out, else `1`; stdout stays empty on every non-zero exit; `--json` is the E03 report plus `passes[]`.

Frozen by: the existing `[INV-16]` tests in `packages/cli/test/candidates.test.ts`, `local-runner.test.ts`, `local-analyze-boundary.test.ts`, `runner.test.ts` and `runner-boundary.test.ts`, and the `[INV-18]` tests in `analyze.test.ts`, `analyze-boundary.test.ts`, `local-analyze-boundary.test.ts` and `cli.test.ts`, run unchanged before the change.

## 📝 Architecture

```mermaid
flowchart TD
  A[analyze.ts: --passes, --plan-only — changed] --> P[local-plan.ts: walk, skip, pack, hash — new, pure over an fs seam]
  P -->|--plan-only| O[stdout: printed plan]
  P -->|plan| R[local-runner.ts: runLocalAgents, one job per pass — changed]
  R --> S[(user's server, unchanged boundary: local-http.ts)]
  R --> T[local-tools.ts: + scope filter — changed]
  R -->|per pass: candidates or failure| A
  A --> M[merge: checkSources, then normaliseStatement dedupe — imported from merge.ts, unchanged]
  M --> J[toJsonReport + passes[] — changed, additive]
```

Takeaway: the only new module is `local-plan.ts`, which makes no network call, no model call and no write. The network code (`local-http.ts`) is unchanged. The runner's job loop already runs jobs one at a time; what changes is that a model-side failure of one job no longer stops the others, in passes mode only.

- **`local-plan.ts`** (new; proposed as a contract path, since INV-31's confinement and the new rule depend on it): `makePlan(root, n, fs) → Plan`, using the same injectable file-system seam as `local-tools.ts`, so the walk follows the same confinement and can be tested with a fake tree. Plus `planHash(plan)` and `describePlan(plan)`.
- **`local-tools.ts`**: an optional `scope: ReadonlySet<string>` in the tool context. When it is absent, behaviour is byte for byte today's.
- **`local-runner.ts`**: `runLocalAgents` gains an option, `continueOnModelFailure` (set only by passes mode), plus per-job results (`status`, counts) for `passes[]`. The notice and progress gain their passes-mode lines. Without the option, "the first failure stops the rest" holds as today.
- **`analyze.ts`**: flag handling, plan, merge, the `passes[]` field, and the printed plan.
- **`merge.ts`, `propose.ts`**: unchanged. `analyze` imports the pure `normaliseStatement` that `merge.ts` already exports.
- **`prompts/local-pass-v1.md`**: new, copied into `dist/prompts` by the build.
- **Consumers:** only `analyze`. `propose`, `link`, `init` and the `claude` runner are unchanged; `propose --passes` is *Later*.

## 📝 Edge Cases & Failure Scenarios

| Case | Behaviour |
|---|---|
| Tree smaller than `n` units | fewer passes; notice and plan say `<m> passes (fewer than --passes <n>: the tree is small)` |
| Only documentation, or no documentation | one documentation pass only; or source passes only |
| No planned file at all (everything skipped) | exit `2`, `bad-options`, nothing contacted |
| A pass's files exceed its read budget | normal: the model chooses within the pass; the budget ends exploration as today |
| A file changes size between plan and read | the plan is not redone. The tools read the file as it is now, within their caps. The plan hash records the plan, not the contents |
| A planned file becomes a symbolic link or disappears | the tools' existing checks refuse it (INV-31), and it counts as a refused call as today |
| The model asks for a skipped file (lockfile, generated, large) | `outside this pass's scope`; skipped files are in no scope |
| The pass message exceeds 2 KiB | cut at a whole line, `… and N more`; enforcement is by the tools, not by the list |
| `F` grows with the pass message so `B_k < 8 KiB` | `bad-options` before any connection, naming the smallest `--context` that works (as today) |
| Timeout in pass 3 of 6 after at least one reply | pass 3 recorded as `timeout`; pass 4 starts with its own clock; worst case `n × --timeout` was stated in the notice |
| Timeout before any reply (server hung) | the run stops with exit `2` (Q13 (c)); at most two timeouts are spent on a hung server |
| Server down from pass 2 on | pass 2 fails `unreachable`, the run stops with exit `2`, and the candidates of pass 1 are not used (stdout empty, INV-18) |
| User presses Ctrl-C | as today: the process ends, nothing was written |
| Two passes propose the same rule in different words | both kept (near-duplicates are never dropped) |
| `CI` set with `--plan-only` | exit `2` (INV-12), before the walk |
| Real documentation or source under a dot-directory | not planned (Q16); listed as a directory not entered; the tools refuse it in passes mode as out of scope; a documented limit |

## 📝 Risks & Impact Review

- **Longer runs.** At `n = 12` and the default 60-minute timeout, the worst case is 12 hours of a model that answers slowly; a hung server stops the run after at most two timeouts (Q13 (c)). Mitigation: the notice states it before the first request, `--timeout` stays the user's choice, and the measurement accepts the worst case in advance.
- **More content sent.** Up to `n × B` of repository text instead of `B`. It is still sent only to the loopback endpoint the user named, and the notice states the total. Skipped categories reduce what is planned, never what INV-31 allows.
- **Exit `0` with failed passes.** Scripts that read only the exit code see success. Mitigation: the `pass-failed` warning and `passes[].status`; documented in `docs/commands.md`. This is a behaviour change only under the new flag.
- **Scope can hide context.** A pass cannot follow an import into another pass's files, so it may propose less, or propose with less evidence. That is accepted, and the measurement shows the net effect. User scopes stay a possible later answer (Q1 (c)).
- **Deterministic, not optimal.** The packing follows the tree, not relevance. A relevance ranking would add a model judgement and is out of scope.
- **Reversibility.** The flag is opt-in and experimental. Removing it later is a breaking change under §4, so it ships labelled experimental, as `--final-answer` did. No file format, registry field or credential path is added.
- **Contract surfaces.** INV-14, INV-16, INV-18 and INV-32 are re-worded, and one rule is added. `BACKWARD_COMPATIBILITY.md` §3 (`passes[]`, approved in D39) and §4 (`--passes`, `--plan-only`) are compatible additions.

## 📝 Proposed rules (Ask First; approved or changed by the maintainer in the implementation PR; re-check the next unused id before committing)

- **INV-14** (re-word): "The `claude` runner runs one agent at a time by default and never more than two at once, and starts each agent at most once; the `local` runner runs one job at a time — with `--passes`, the passes of one run strictly one after another, each a new conversation started at most once —, never repeats exploration or a pass, never retries failed HTTP requests, and asks for a job's final answer once more only after a format refusal under INV-32."
- **INV-32** (re-word): the start becomes "For each job (with `--passes`, each pass), the local runner stops it at its timeout, …". The exit clause becomes "…exits `2` without using any output (with `--passes`, the whole run) when … ; a final answer cut off by the limit exits `1` (with `--passes`, it ends only that pass)". Everything else is unchanged, so every limit, including the one D38 correction, holds per pass.
- **INV-16** (re-word, local part): add "with `--passes`, an invalid, empty or refused-tools outcome of one pass, or its timeout after a reply, ends only that pass and is reported as a warning; any other failure ends the run with exit 2; a run that keeps no candidate exits 2 if a pass timed out, else 1".
- **INV-18** (re-word): exit `0` "when at least one candidate is kept (with `--passes`, also when other passes failed on the model side)"; "with `--json` stdout is exactly the E03 report, plus `passes[]` with `--passes`".
- **INV-NN** (new): "With `--passes`, invariantly derives the plan from the work tree without a model or a connection; the same tree and flags give the same plan and plan hash; every planned file is in exactly one pass and every other walked file in one skip category; the local runner's tools refuse every path outside the current pass's files before opening it; `--plan-only` opens no connection." Components: `local-plan.ts`, `local-tools.ts`, `local-runner.ts`, `analyze.ts`. Check: integration.

## 📝 Constraints kept unchanged

- loopback only (INV-30);
- read-only, confined tools (INV-31);
- no credential except `INVARIANTLY_LOCAL_API_KEY`, sent only to the endpoint (INV-11, D36);
- model and server text never printed or logged (INV-16);
- never in CI (INV-12);
- docs name no model and no server product (INV-15);
- `analyze` writes nothing (INV-17);
- never a fallback to `claude`;
- no new runtime dependency.

Tests use the fake server only; no agent runs a real model. This spec names no content, file or path of the private pilot repository.

## 📝 Decisions in play

- **D39** (2026-12-16): the owner's answers to Q1–Q15 of this spec, including the additive `passes[]` field of `analyze --json`.
- **D40** (2026-12-16): the owner's decision Q16, amending D39 (Q2): the plan's walk enters no dot-directory.
- **Relied on, not changed:** D34 (local models, measured before recommended), D36 (the one credential variable), D38 (one correction per final answer, here per pass), D18 (A02 pass bar).
- None is superseded. Approver: project owner.

## 📝 Later

- `propose --passes` (and then `link` and `init`), each after a passes-mode measurement of `analyze`.
- User-given scopes (`--scope`, Q1 (c)), only if a measurement shows the derived plan is the limit.
- Passes for the `claude` runner (Q12): its own spec and measurement.
- A sweep over `n`, after the first passes-mode result.

## 📋 Phasing

| Phase | PR | Content | Gate |
|---|---|---|---|
| 1 | PR 1 (`contract-change`, `risk-high`) | `local-plan.ts`, scope filter, passes in `runLocalAgents`, `analyze --passes` and `--plan-only`, `local-pass-v1`, merge and `passes[]`, docs labelled experimental, `BACKWARD_COMPATIBILITY.md` §3 and §4, rule re-wordings and the new rule | Q1–Q15 answered (2026-12-16, D39) |
| 2 | measurement (no code; research note and docs numbers) | A02 on the blind copy with one pre-registered `n` | PR 1 released; the pre-checks done. **Measurement 6 recorded 2026-12-16: FAIL** (`n = 12`, context 32768, `plain`, `local-system-v3`, 44 proposals, coverage 23.5%, noise 45.5%; #179; `.ai/specs/research/2026-12-16-local-runner-a02-measurement-6.md`) |

## 📋 Implementation Plan

### Phase 1: `analyze --runner local --passes`

1. **Characterization.** Run the existing `[INV-14]`, `[INV-16]`, `[INV-18]` and `[INV-32]` tests unchanged. Add a test that pins today's single-pass requests, notice, progress and `--json` byte for byte against the fake server, if no such test exists. Everything passes before any change.
2. **Statement key.** `analyze` imports `normaliseStatement` from `merge.ts` (no change to `merge.ts` or `propose.ts`). A test asserts that `analyze`'s duplicate key and `propose`'s `statement-repeated` key agree on the same inputs.
3. **`local-plan.ts`.** Walk, skip categories, documentation pass, units, packing, hash and printed form, over a fake file-system seam. Tests: determinism under shuffled directory order, disjoint and complete, every skip category, the 20,000-file cap, small trees, no documentation, packing bounds (`k` groups, minimal largest group on hand-checked cases).
4. **Scope filter in `local-tools.ts`.** An optional scope set. Tests: each tool in and out of scope, the out-of-scope count, the refused-call count unchanged, and behaviour without a scope byte for byte.
5. **Passes in `local-runner.ts`.** `continueOnModelFailure`, per-job results, the pass message (`prompts/local-pass-v1.md`, build copy), `F` with the pass message, the passes-mode notice and progress lines. Tests against the fake server: strictly sequential requests, no repeat, a model-side failure continues, a server failure stops, one D38 correction per pass, per-pass budgets.
6. **`analyze.ts`.** `--passes`, `--plan-only` (no connection: assert no socket), the merge with `statement-repeated`, `passes[]`, `promptVersion` and exit codes. CLI tests run against `dist/`.
7. **Rules and docs.** Re-word INV-14, INV-16, INV-18 and INV-32; add the new rule with its `[INV-NN]` tests. Update `docs/agent-runner.md`, `docs/commands.md`, `BACKWARD_COMPATIBILITY.md` §3 and §4, and `CHANGELOG.md`. Add `local-plan.ts` to `contract_paths` and to AGENTS.md's task router. Then run `pnpm test`, `pnpm run validate` and `pnpm run check`.

### Phase 2: measurement

8. Do the pre-checks, then register the measurement on its own issue (with `n`, `--context`, `--timeout`, `--final-answer`, the expected `promptVersion` and the plan hash), run it once and record the research note. Update the docs' numbers; the experimental label stays unless the run passes.
   - **Recorded (2026-12-16), FAIL:** [measurement 6](research/2026-12-16-local-runner-a02-measurement-6.md), pre-registered on #179, `--passes 12`: 10 of 12 passes returned candidates, 2 ended `empty`; 44 proposals; coverage 23.5% (1 found, 6 partial, 10 missed), noise 45.5% (20 of 44); about 117 of about 583 KiB read; the D38 correction used in 2 passes, successful in both. Coverage roughly doubled against the single-pass measurements 4 and 5; noise did not change; the model still ends exploration early. The experimental label stays.
