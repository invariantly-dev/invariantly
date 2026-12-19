# `probe record` refuses while the planted violation is still in the work tree

Extends: .ai/specs/2026-12-18-recorded-violation-probe.md

Step of the definition of success (D42): **-4**, knowing what a test detects, without putting the user's code at risk.

**Status: design only.** Records owner decision **D48** of 2026-12-18 (product brief, *Decisions*). This PR changes no code, no rule and no contract path. `probe.ts`, `probe-read.ts` and `invariants.yaml` are contract paths, so the implementation PR is a `contract-change` PR that the owner approves by hand. The owner answered both questions of the design (Q1, Q2) on 2026-12-19, each as (a) (*Owner answers* below); no question is open.

## 📝 TLDR

After a probe run the planted change can stay in the work tree: a revert that failed silently, a `git revert` of the wrong commit, an agent that stopped half way. `probe record` 0.0.23 still writes the record and prints that the tests detected the planted violation, because it compares files only between the correct and the planted commit and never looks at the work tree for the planted files. We propose one check: for every file that differs between the two commits, `probe record` compares the work tree with both versions. Equal to the correct commit's version: allowed. Equal to the planted commit's version, for any file: nothing is written, the paths are named, exit `2`. Neither, or unreadable: the same refusal, with the reason. The tool still changes no file of the user's, and the index and HEAD stay with the documented procedure, which now plants every probe in a separate worktree.

## 📝 Owner decision D48 (2026-12-18)

Taken after the manual run on the pilot (step 14, `.ai/specs/research/2026-12-18-probe-pilot-walkthrough.md`, *Frictions observed* 1 to 4).

| # | Decision | Where |
|---|---|---|
| 1 | Probe runs plant the violation in a separate worktree; the directory a change is merged from never contains it. The docs give this procedure, with stop conditions, as the recommended way. | *The documented procedure* |
| 2 | `probe record` refuses to write when it can see that a planted file is still in the work tree. | *The work tree check* (this spec's one code change) |
| 3 | A warning in `check` about a planted commit in history is not built now. A pull request that carries only probe material is guarded by an allowed-paths condition in the repository's own CI, outside this tool. | *Not in this change* |
| 4 | The exit codes of `probe record` stay: `0` every linked test detected; `1` written, with some not detected or inconclusive; `2` an error, or every linked test inconclusive. The output states separately whether the record was written and what the tests detected. | *Output: written and detected, apart* (a proposal) |
| 5 | Letting a probe name the linked tests it is about is decided only after the study with two outside users. The default scope (every active linked test of the rule) stays. | *Not in this change* |
| 6 | A missing probe file: no change to `stamp`. The documented procedure starts with `check` before anything is planted, confirming the probe id, its rule and its linked tests. | *The documented procedure*, step 0 |

## 📝 Problem Statement

**Who:** a person working alone with AI agents who runs the probe loop of `docs/getting-started.md`, by hand or through an agent.

**What goes wrong:** the loop plants the violation in the same work tree the person merges from, and takes it back with `git revert`. `probe record` reads the two commits from `.git` and checks the work tree only for the linked test files and the `depends` files (the *tests differ between the runs* row). It never compares a planted product file with the work tree. So when the planted change is still there, the command exits `0`, writes the record, and the next step of the loop (`git add invariants.probes.record.json && git commit`) can carry on with planted code in the work tree. Observed on the pilot run with 0.0.23 (*Frictions observed*, 4): "`probe record` does not notice a planted change that is still in the work tree."

The record's content is not wrong in that case: it is about the two stamped commits, not about the work tree. What is at risk is the user's code. A tool that writes a confirmation at that moment reads, to a person or an agent, as "the loop is finished", which it is not.

**Acceptance probe (from the owner's order):**

| # | State of the main work tree when `probe record` runs | Result |
|---|---|---|
| 1 | HEAD, index and files are the correct version; the planted violation exists only in a separate worktree | **written** (as today) |
| 2 | one planted file in the work tree is identical to its version in the planted commit | **refused**: nothing written, the path named, exit `2` |
| 3 | the planted version is only in the index (staged); the file on disk is the correct version | **written** by the tool (it does not read the index); **stopped by the documented procedure** (its stop condition on `git status`) |
| 4 | the planted change is on disk with an extra comment added | a *third version*: the tool does not say or imply that the planted violation is gone; **refused**: nothing written, the path named with the reason, exit `2` |

## 📝 Proposed Solution

### The work tree check

Runs in `probe record` after the preconditions (reports, sidecars, the two commits) and before any test is judged. It needs no new input.

**Which files.** Every path that differs between the tree of the correct commit and the tree of the planted commit, as `diffTrees` in `git.ts` already lists them for *violation not applied*: added, deleted and modified files, anywhere in the work tree, not only below the registry's directory. A path whose bytes are equal in both commits (after CRLF → LF, as every fingerprint compares) is dropped: a mode-only change never blocks.

**How `touches` relates.** It does not narrow the set. `touches` stays what it is today: a statement by the person that at least one of these files must differ, used only for *violation not applied*. A planted commit that also changed a file outside `touches` (an import, a fixture, a forgotten edit) is still checked, because that file is just as planted. `touches` is not read by the work tree check at all, so a probe without `touches` is checked exactly as one with it.

**Exempt paths** (Q2, decided 2026-12-19). Three kinds of path in the diff are not compared:

- the probe file beside the registry (`invariants.probes.yaml`), which the person may write in the same commit as the violation and must keep, or `probe record` cannot run;
- the record file beside it (`invariants.probes.record.json`), which `probe record` itself replaces;
- every `patch` path the probe file names, for any probe: `probe record` never opens a `patch` (INV-37), and a patch file is probe material the person keeps.

The exemption is by path only; none of these files is opened for it. Every other path in the diff is compared, including the registry, the linked test files and the `depends` files.

**Per file, three versions.** The version in the correct commit (`C`), in the planted commit (`P`), and in the work tree (`W`), each read as the fingerprint reads it today: the blob from `.git` through `git.ts`, the work tree file through `workTreeState` (a regular file, no symbolic link in the path, at most 64 MiB), bytes after CRLF → LF, or *absent*.

| `W` is | Result for this file |
|---|---|
| equal to `C` | **allowed** |
| equal to `P` | **planted version in the work tree** |
| equal to neither (a *third version*) | **cannot be confirmed** |
| unreadable (`W`, `C` or `P`: a symbolic link, not a regular file, larger than 64 MiB, a read error) | **cannot be confirmed**, with the reason |

Added and deleted files fall out of the same table, with *absent* as a version:

| Planted commit | `C` | `P` | `W` absent | `W` present |
|---|---|---|---|---|
| **added** the file | absent | content | equals `C`: allowed | equals `P`: planted version; else third version |
| **deleted** the file | content | absent | equals `P`: planted version (the planted deletion is still in the work tree) | equals `C`: allowed; else third version |

**For the whole run.** If any file is *planted version in the work tree*, `probe record` refuses. If none is, but any file *cannot be confirmed*, it refuses too. Otherwise it goes on to judge the tests exactly as 0.0.23 does.

**A refusal:**

- writes nothing: no temporary file is created, and an existing record file stays byte for byte as it was;
- judges no test and prints no outcome, so a refusal cannot be read as a result;
- names every path, in path order, with what was found, on stderr; stdout stays empty (INV-38);
- exits `2`.

```text
✖ planted violation INV-01-no-clamp is still in the work tree:
  src/price.ts: equal to its version in the planted commit ecdfde6
  src/util/round.ts: absent, as the planted commit ecdfde6 left it (it is in the correct commit 82b2eab)
✖ cannot confirm that the work tree no longer holds planted violation INV-01-no-clamp:
  src/cart.ts: equal neither to the correct commit 82b2eab nor to the planted commit ecdfde6
  src/fixtures/big.bin: cannot be read (larger than 64 MiB)
Record: not written; invariants.probes.record.json is unchanged
Planted violation INV-01-no-clamp: no test judged; record again when every listed file equals its version in the correct commit 82b2eab
```

The words follow the probe spec's *Vocabulary*: *planted violation*, *probe*, *the correct commit*, *the planted commit*. The output never says *reverted*, *restored*, *clean* or *safe*, also not when the check passes: a passing check prints nothing of its own, because "no planted file is visible in the work tree" is not a statement the tool can make about the index or HEAD.

**What the tool never does:** it never resets, restores, checks out, stashes, deletes or edits a file of the user's, and never writes outside the record file and its temporary file. It reads the files in the diff and nothing more. It reads neither the index nor HEAD, starts no `git` process, opens no network connection, makes no AI call and adds no dependency.

### Q1: a third version, or a file that cannot be read (decided 2026-12-19: (a))

The owner answered (a) on 2026-12-19: `probe record` refuses. The comparison below is kept as the recorded reasoning. The owner's order fixed one constraint: the tool must not state or imply that the planted violation was taken back. Two behaviours meet it.

| | (a) refuse, exit `2` (**decided**) | (b) write, with a visible statement that the state could not be confirmed |
|---|---|---|
| State 4 (planted change plus a comment) | refused: the person sees the path | written, exit `0` or `1`; a line says the file could not be confirmed |
| A legitimate edit made after taking the violation back, before recording | refused (a false refusal); the person records from a work tree where the file equals the correct commit, which the documented procedure gives anyway | written, with the line |
| What an agent driving the loop sees | exit `2`: it stops | exit `0` when every test detected: it goes on to commit; the line may not be read |
| Exit code contract (D48 4) | kept: `2` is already *an error, nothing written* | kept, but `0` then no longer means *nothing left to do* |

**Reasons for (a), from D47.** Point 4: *missing evidence never raises the level of trust* and *ambiguity is visible to the user*. Point 5: *every limitation of the available evidence must be visible to the user*. A third version is exactly a case where the tool lacks evidence; under (b) the run can still end in exit `0`, the strongest signal `probe record` gives, so missing evidence would sit next to the highest level of trust, and the limitation would be visible only to someone reading every line. State 4, the owner's own acceptance case, is a planted change that is still there; (b) would write the record in the very situation this spec exists to stop. The cost of (a) is a false refusal when a file was edited legitimately after the violation was taken back; nothing is lost, and recording from a work tree where every planted file equals the correct commit (the documented procedure) removes it.

A file that cannot be read is treated the same way and for the same reasons: the tool cannot see it, so it cannot say anything about it.

D47 leans clearly to (a), but whether a false refusal is an acceptable cost is a product choice, so it was put to the owner as **Q1**; the owner chose (a) on 2026-12-19.

### Not checked by the tool: the index and HEAD

This change does **not** check the index (staged changes) or whether HEAD is the correct commit, and does not check that the work tree is otherwise clean. Both stay with the documented procedure (its stop conditions). State 3 is the consequence: the planted version staged, the file on disk correct, the tool writes; `git status` in the procedure stops it. Reading the index would mean parsing `.git/index` in `git.ts`, a new parser this change does not need; a HEAD check would refuse the common case where the record is made on a later commit than the correct one. Both can be proposed later as their own change.

### Output: written and detected, apart (D48 4, a proposal)

Today the last two lines on success are `✔ invariants.probes.record.json: 2 entries written` and `Planted violation …: detected by …`, and on every exit `2` the reason and `nothing written` share one line. Exit `1` is given both for *written, some not detected* and *written, some inconclusive* (pilot friction 3). The exit codes stay; the output always ends with two lines with fixed first words, one for the record and one for the tests:

```text
Record: written; invariants.probes.record.json, 2 entries
Planted violation INV-01-no-clamp: detected by 2 of 2 linked tests of INV-01
```

```text
Record: written; invariants.probes.record.json, 1 entry; no entry for 1 inconclusive test (its earlier entry, if any, is kept)
Planted violation INV-01-no-clamp: detected by 1 of 2 linked tests of INV-01; 1 inconclusive
```

```text
Record: not written; invariants.probes.record.json is unchanged
Planted violation INV-01-no-clamp: no linked test of INV-01 could be judged (2 inconclusive)
```

- `Record:` is `written; <file>, <n> entries` or `not written; <file> is unchanged` (or `… does not exist` when there was none). It is printed on every exit, also for a usage, report or provenance error once the record file is known; on exit `2` it goes to stderr with the rest, so stdout stays empty on failure (INV-38).
- The second line says only what the tests showed, or that none was judged and why. It never says whether the record was written.
- The `Record:` line replaces today's `✔ … written` line and the trailing `nothing written`; per-test lines and their wording do not change. `probe record` has no `--json`, and none is added.
- This changes human output that tests and `docs/getting-started.md` quote; the implementation PR updates them in the same change. The wording is a proposal; the owner approves the final text in that PR.

### The documented procedure (D48 1 and 6)

Replaces the loop in `docs/getting-started.md` (*2. Run the loop*) and the short loop in `docs/commands.md` (*Record a probe*) as the recommended way. The violation is planted only in a separate worktree; the main work tree, the one changes are merged from, never contains it.

```bash
# 0. Before anything is planted, in the main work tree, on the correct commit:
npx @invariantly/cli check --json > "$TMP/before.json"
#    STOP unless probes.tests lists the probe id, its rule and every linked test you expect it to judge.
git status --porcelain
#    STOP unless this prints nothing (no change on disk, none staged).
npx vitest run --reporter=json --outputFile="$TMP/ok.json"
npx @invariantly/cli stamp "$TMP/ok.json"

# 1. Plant the violation in a separate worktree, never in the main one.
git worktree add --detach "$TMP/probe-INV-01" HEAD
cd "$TMP/probe-INV-01"
#    apply the violation by hand (or: git apply <patch>), then:
git commit -am "probe INV-01-no-clamp (planted, never merged)"
npx vitest run --reporter=json --outputFile="$TMP/planted.json"
npx @invariantly/cli stamp "$TMP/planted.json" --probe INV-01-no-clamp
cd -

# 2. Record from the main work tree.
git status --porcelain
#    STOP unless this prints nothing.
npx @invariantly/cli probe record INV-01-no-clamp --correct "$TMP/ok.json" --violation "$TMP/planted.json"
#    STOP on exit 2; read the Record: line.
git worktree remove --force "$TMP/probe-INV-01"
git add invariants.probes.record.json && git commit -m "record probe INV-01-no-clamp"
```

The stop conditions, written out in the docs:

1. `check` does not list the probe id, its rule, or the linked tests you expect (a missing or misspelled probe file, a rule id that is not in the registry, a test that is not linked): fix the probe file first. This replaces a `stamp` check for a missing probe file (D48 6): `stamp --probe` still checks the id syntax only.
2. `git status --porcelain` prints anything before planting or before recording: stop. This is the check for the index and for files the tool does not compare (state 3).
3. `probe record` exits `2`: nothing was written; do what the reason says. For a planted file in the work tree, make it equal to the correct commit by hand or record from a fresh worktree of the correct commit; the tool does neither.
4. The planted commit is never pushed and never merged. It stays in `.git` by its id (the record names it) until the person's own `git gc` removes it, which `probe record` does not need afterwards.

A worktree shares `.git` with the main work tree, so the planted commit is readable from the main work tree, as `probe record` reads it today. The docs keep one sentence for the old single-tree loop: it still works, and the work tree check now refuses when the planted change is visibly left behind, but the index is not checked.

### Not in this change

- **A warning in `check` about a planted commit in history** (D48 3). Not built. A pull request that carries only probe material is guarded by an allowed-paths condition in the repository's own CI, outside this tool; the docs may name the paths such a condition allows (the probe file, the record file, the `patch` files) but ship no workflow.
- **A probe that names its tests** (D48 5). Not built; the default scope stays every active linked test of the rule.
- **`stamp`** (D48 6). Unchanged; it still opens no probe file.
- **Plain `check`.** Untouched: no new read, warning, state or output. Only `probe record` changes.

## 📝 Edge Cases & Failure Scenarios

- **Partial revert:** three files planted, two taken back, one left: refused, naming the one.
- **Run interrupted before `probe record`:** the planted commit is still checked out in the main work tree (the old loop stopped after step 1): every planted file equals `P`, refused. HEAD is the planted commit, which the tool does not check; the file comparison is enough here.
- **The planted commit modified the registry** (another rule's text, say): the registry is compared like any file; equal to `P`, refused. D46 still applies to the rule's own statement.
- **The planted commit edited a linked test or a `depends` file:** compared like any file, and those tests are already *inconclusive: tests differ between the runs*; the refusal comes first.
- **The correct and the planted commit are far apart** (not parent and child): every differing file is compared, so unrelated work done in between can give third versions or planted versions. Refused; the procedure plants on the correct commit, so the diff is the violation only.
- **A file the planted commit turned into a symbolic link, or a directory:** `W` or `P` unreadable for the comparison; *cannot be confirmed*, with the reason.
- **A submodule pointer in the diff:** `readBlob` reads no gitlink, so both versions read as absent and equal; it never blocks. The tool does not enter submodules (a stated limit).
- **Git filters** (`text=auto` is covered by CRLF → LF; `ident`, smudge filters, LFS pointers): the work tree bytes may differ from the blob; such a file is a third version. Refused; stated in the docs.
- **Case of file names** on a case-insensitive file system, a path renamed only in case by the planted commit: read through `workTreeState`, which follows the file system; the result may be *allowed* or *planted version* depending on the file system. Stated, not handled.
- **The record file is absent:** a refusal leaves it absent.
- **A leftover `.invariants.probes.record.json.tmp`:** unchanged behaviour; the work tree check runs before the temporary file is created, so a refusal does not touch it.

## 📝 Risks & Impact Review

- **False refusals** (the accepted cost of Q1): a legitimate edit after taking the violation back blocks recording. Mitigation: the procedure records from a work tree that is the correct commit. Measure in the next pilot run: count refusals for a third version that were not a planted change.
- **More reading:** `probe record` reads every file in the diff from the work tree and from both commits, each at most 64 MiB. A planted commit is small by design; no count limit is proposed. INV-37's list of files it reads grows (*Rules* below).
- **False comfort from a passing check:** it says only that no differing file is visible as planted on disk. The index, HEAD, untracked files the planted commit did not track, and files outside the diff are not seen. The output therefore says nothing when the check passes, and the docs list what it does not see.
- **Output change:** scripts that parse `✔ … entries written` or `nothing written` break; there is no `--json` to point them to. `probe record` is advisory and recent (0.0.21); the CHANGELOG names the change.

## 📝 Delta

### Capability: violation-probe

#### MODIFIED Requirement: Recording a probe
The system SHALL, before judging any linked test, compare the work tree with the correct and the planted commit for every path whose bytes differ between the two commits (added, deleted or modified; all paths, not only `touches`; except the probe file, the record file and every `patch` path of the probe file), and SHALL write nothing and exit `2`, naming every path, when any file in the work tree is equal to its version in the planted commit (for a file the planted commit deleted: absent), or is equal to neither version or cannot be read. It SHALL NOT read the index or HEAD for this, and SHALL NOT change, restore or delete any file but the record file and its temporary file. The existing scenarios stay.

##### Scenario: Violation only in a separate worktree (state 1)
- WHEN the main work tree holds the correct commit's version of every planted file and the planted commit was made in another worktree
- THEN the record is written as before and the exit code is the outcome's

##### Scenario: Planted file left in the work tree (state 2)
- WHEN one planted file in the work tree equals its version in the planted commit
- THEN nothing is written, an existing record file is unchanged byte for byte, stderr names the path, stdout is empty, and the exit code is `2`

##### Scenario: Partial revert
- WHEN the planted commit changed three files and only two equal the correct commit in the work tree
- THEN the run is refused, naming only the third file

##### Scenario: Run interrupted before recording
- WHEN `probe record` runs with the planted commit still checked out
- THEN it is refused, naming every planted file

##### Scenario: Planted version only in the index (state 3)
- WHEN the planted version is staged and the file on disk equals the correct commit
- THEN the record is written (the index is not read)

##### Scenario: Third version (state 4)
- WHEN a planted file in the work tree equals neither commit's version (the planted change with a comment added)
- THEN no output says or implies that the planted violation is gone, nothing is written and the exit code is `2`

##### Scenario: Added and deleted files
- WHEN the planted commit added a file and deleted another
- THEN the added file present with the planted content, or the deleted file absent, refuses the run; the added file absent and the deleted file present with the correct content allow it

##### Scenario: Unreadable file
- WHEN a planted file in the work tree is a symbolic link, not a regular file, larger than 64 MiB, or cannot be read
- THEN the reason is named, nothing is written and the exit code is `2`

##### Scenario: Identical in both commits
- WHEN a path is in the tree diff only because its mode changed
- THEN it never refuses the run

##### Scenario: Not detected, with a clean work tree
- WHEN every planted file equals the correct commit and a linked test passed in the planted run
- THEN its entry is `not detected` and the exit code is `1`, as before

##### Scenario: Record kept on refusal
- WHEN a record file exists and the run is refused
- THEN the record file's bytes are unchanged and no temporary file is left

#### MODIFIED Requirement: Output of `probe record`
The system SHALL end every run of `probe record` with a `Record:` line saying whether the record file was written (and how many entries) or not (and that it is unchanged), apart from a line saying what the linked tests detected or why none was judged; the exit codes are unchanged.

## 📝 Architecture

| File | Change |
|---|---|
| `packages/cli/src/probe.ts` (contract path) | the work tree check between reading the commits and judging; the refusal; the `Record:` line |
| `packages/cli/src/probe-read.ts` (contract path) | none expected: `workTreeState`, `stateOf`, `sameState` and `fingerprint` are reused; if a helper is shared it stays read-only (no write API, INV-39's rule for this file) |
| `packages/cli/src/git.ts` (contract path) | none expected: `diffTrees` and `readBlob` exist |
| `packages/cli/src/check.ts` | none |
| `docs/getting-started.md`, `docs/commands.md` | the documented procedure with its stop conditions; the new output; what the check does not see |
| `invariants.yaml` | INV-37 and INV-38 re-worded (below); Ask First |

**Rules to propose in the implementation PR** (the owner approves the final text):

- **INV-37 (statement change):** the files `probe record` reads gain *the files that differ between the correct and the planted commit, in the work tree and in both commits*; it still never opens a `patch`. Add: it writes nothing while a file in the work tree equals its version in the planted commit (and while one equals neither or cannot be read), and it never changes, restores or deletes a file but the record file and its temporary file.
- **INV-38 (statement change):** exit `2` also when the work tree check refuses; every run says on its own line whether the record was written.

## 📝 Decisions in play

D48 (this change), D46 and D45 (unchanged; the check runs before them), D44 (the probe design), D47 points 4 and 5 (the basis for the answer to Q1), D05 and R01 (no repository code run, no product file edited), D13 and R03 (no AI), D42 step -4.

## 📝 Owner answers (2026-12-19)

Both questions were answered by the owner on 2026-12-19, each as recommended. No question is open.

| # | Question | Options | Owner answer (project owner, 2026-12-19) |
|---|---|---|---|
| Q1 | When a planted file in the work tree is a third version, or cannot be read, does `probe record` refuse or write? | (a) refuse, exit `2`, nothing written; (b) write, with a line saying that the state of the named files could not be confirmed, exit code by outcome | **(a).** `probe record` refuses: nothing written, the paths named with the reason, exit `2`. Reasoning: D47 points 4 and 5 (*Q1* above); the accepted cost is a false refusal after a legitimate edit. |
| Q2 | Are the probe file, the record file and the `patch` files exempt from the work tree check? | (a) exempt, by path, never opened; (b) no exemption: every differing path is compared | **(a).** The probe file, the record file and every `patch` path named in the probe file are exempt, by path only, never opened. Reasoning: a probe file written in the planted commit and kept would otherwise refuse every run, and comparing a `patch` would mean opening it, which INV-37 forbids; these are probe material, not the planted violation. |

## 📋 Phasing

One implementation PR (`contract-change`). Q1 and Q2 were answered on 2026-12-19; nothing in the design waits for the owner.

| Phase | What ships | Acceptance probe |
|---|---|---|
| 1 | the work tree check, the `Record:` line, INV-37 and INV-38 re-worded, docs | The four states of the *Problem Statement* through the built CLI, on the minimal example of the probe spec, give the listed results; plus the tests below. Plain `check` output byte for byte unchanged (the existing goldens). |

## 📋 Implementation Plan

1. **Characterize.** The existing `probe record` goldens stay green except the two output lines this spec changes; record which.
2. **The check.** In `probe.ts`, between reading the commits and judging. Tests through the built CLI, named `[INV-37]` or `[INV-38]`:
   - state 1: planted in a separate `git worktree`, recorded from the main one: written;
   - state 2: one planted file left: refused, path named, exit `2`;
   - partial revert: one of three planted files left: refused, only that one named;
   - a run interrupted before record (planted commit still checked out): refused;
   - state 3: planted version staged, file on disk correct: written;
   - state 4: planted change plus a comment: no wording of a taken-back violation; refused, path named with the reason, exit `2`;
   - a result of *not detected* with a clean work tree: written, exit `1`;
   - an added file and a deleted file, each left planted and each taken back;
   - an unreadable file (a symbolic link; a directory in place of the file): refused, the reason named, exit `2`;
   - a mode-only change: never refuses;
   - existing record preserved on refusal, byte for byte, and no temporary file left;
   - the exempt paths (the probe file, the record file, every `patch` path) do not refuse, and none of them is opened;
   - a grep of every output for the probe spec's *never used* words, and for *reverted*, *restored*, *clean* and *safe*.
3. **Output.** The `Record:` line on every exit; update the goldens.
4. **Docs.** `docs/getting-started.md` and `docs/commands.md`: the procedure, the stop conditions, the new output, what the check does not see; CHANGELOG.
5. **Rules.** INV-37 and INV-38 text in `invariants.yaml`, approved by the owner in the PR.

## 📝 Remaining gaps

- The index, HEAD and untracked files are not seen by the tool; only the procedure covers them.
- A planted commit that is pushed or merged is not detected by anything in this tool (D48 3).
- Git filters and case-insensitive file systems can make an unchanged file look like a third version, or a planted rename look allowed.
