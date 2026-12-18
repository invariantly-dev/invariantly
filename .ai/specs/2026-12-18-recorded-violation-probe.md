# A recorded violation probe: evidence that a linked test detects a breach of its rule

Extends: .ai/specs/2026-12-14-report-provenance.md
Extends: .ai/specs/2026-12-15-check-report-require-execution.md
Extends: .ai/specs/2026-12-17-report-directory-binding.md

Steps of the definition of success (D42): **-4**, "for a rule there is a positive and a negative probe: the test passes on correct code and fails on the right assertion after a deliberate violation", and **-3**, "a changed or weakened test does not silently inherit an earlier confirmation".

**Status: phase 1 released in 0.0.21; phase 2 steps 12, 13 and 15 and phase 1d (D45) released in 0.0.22; Amendment D46 released in 0.0.23; step 14 done on 2026-12-18** (phase 1: 1a `stamp --probe` and the `planted` status: PR #214, with PR #215; 1b `probe record`: PR #216; 1c probe states in `check`: PR #217). Phase 2: steps 12, 13 and 15 (the Action's *Probes* line, the walkthrough in `docs/getting-started.md`, the archived Delta) are implemented (PR #219) and released in 0.0.22, with the gating acceptance probe as tests on our own minimal example; step 14, the manual run on the pilot (the *Informative* part of the phase-2 acceptance probe), was **done on 2026-12-18** by the owner with CLI 0.0.23 on a private pilot repository (`.ai/specs/research/2026-12-18-probe-pilot-walkthrough.md`): probes have now been used once, by the owner, on one private pilot repository; they are still not validated with outside users and still advisory. **Amended 2026-12-18 by owner decision D45** (*Amendment D45* below): a JUnit `<error>` is not a detection without `expect`, the summary counts compared and not-compared confirmations apart, and a confirmation belongs to the criteria it was recorded under; implemented as phase 1d (PR #220) and released in 0.0.22. Upgrade note: probe records written by 0.0.21 read as *needs re-confirmation* (`recorded before criteria were kept`) and must be recorded again with 0.0.22 or later; the Action shows the *Probes* line only when its CLI is 0.0.21 or later, and the two confirmed counts only with 0.0.22 or later. **Amended 2026-12-18 by owner decision D46** (*Amendment D46* below): `probe record` refuses reports made under another statement of the rule; implemented (PR #222, tests in PR #223) and released in 0.0.23. *Status at design time:* design only. The owner answered Q1 to Q9 on 2026-12-18. This PR changes no code, no rule and no contract path. `stamp.ts`, `report.ts` and `check.ts` are contract paths, and the new `probe.ts` is proposed as one, so each implementation PR is a `contract-change` PR that the owner approves by hand. The new `probe` command is a CLI command (Ask First); the answers below approve its shape for implementation, not its final wording.

## 📝 TLDR

A person working alone with AI agents sees "every rule has an active test that ran" and reads it as "the test would catch a breach". Today nothing records that a linked test ever caught one, and nothing shows when a later edit took that ability away. We propose a **probe**: a named, hand-applied deliberate violation of one rule, described in `invariants.probes.yaml`. The person runs their tests on correct code and on the violation, stamps both reports, and `invariantly probe record` writes, **per linked test**, whether it detected the planted violation, with a fingerprint of the test file and of the files the probe lists. `check` then shows, advisory only, whether each confirmation still applies to the tests as they are now. invariantly never edits product code and never runs a test; a probe shows detection of one named violation, never that a test is sufficient.

## 📝 Owner answers (2026-12-18)

All questions were answered on one decision card. Q1 to Q8 as recommended; Q9 not as recommended.

| # | Question | Owner answer | Consequence in this spec |
|---|---|---|---|
| Q1 | How is a probe described? | **(a)** a hand-written `invariants.probes.yaml` beside the registry | No registry format change. *Probe file* below. |
| Q2 | Where is the result kept? | **(a)** a committed, tool-written `invariants.probes.record.json` beside the registry, written by `invariantly probe record` | The provenance manifest stays version 1 and is not copied, only referred to. *Record file* below. |
| Q3 | What invalidates a confirmation? | **(a)** SHA-256 of the whole test file plus the files the probe lists by hand | Errs towards re-confirmation; what it cannot see is stated in *What a fingerprint can and cannot see*. |
| Q4 | "Right assertion" | **(a)** optional expected text per linked test, compared with the report's failure message | A mismatch is inconclusive; without the text the record says `assertion not compared`. |
| Q5 | What `check` shows | **(a)** states only when a probe file exists; one summary line; additive `probes` in `--json` | Without `invariants.probes.yaml`, `check` is byte for byte as on 0.0.20. |
| Q6 | Can it fail a job? | **(a)** advisory now, an opt-in flag later | Nothing in this spec changes an exit code of `check`. |
| Q7 | Planted versus real | **(a)** `stamp --probe <id>` marks the manifest; fixed vocabulary | A planted report is never counted as evidence by `check`; under `--require-provenance` it is refused. This amends D35 (Q5) for planted reports only; see *Decisions in play*. |
| Q8 | First phase | **(a)** probe file + `probe record` + advisory states | Left out: automatic mutation, running tests, applying patches, AI-written probes, the gate. |
| Q9 | One spec or two? | **(b)** two specs | This spec ends at the advisory states. The opt-in gate (`check --require-confirmation` was the working name) is designed in its own spec, after phase 1 has been used. |

## 📝 Amendment D45 (owner decision, 2026-12-18)

Two facts measured on the released 0.0.21 with our own minimal example:

1. Without `expect`, any failed entry counts as *detected*, including a JUnit `<error>` (for example a fixture that fails on setup, so the test body never ran). `check` then shows it as *confirmed*, and the *Probes* line does not tell it apart from a compared assertion.
2. After a probe is recorded, changing the probe's `expect` text or the statement of its rule leaves the state *confirmed*, because the fingerprint covers only the test file and the `depends` files.

The owner decided (D45 in the product brief), amending this spec:

| # | Decision | Where in this spec |
|---|---|---|
| A | **An error is not a detection.** In `probe record`, a linked test whose only non-passing entries in the violation run are JUnit `<error>` entries is *inconclusive: it ended with an error, not a failed assertion*, unless the probe has an `expect` for that test and the message contains it (then *detected*, `assertion: compared`; a message without it stays *failed for another reason*). A test with at least one `<failure>` entry is judged as before. Vitest/Jest JSON has no such distinction and is judged as before. The correct run is unchanged: an error there is still *not green*. | *Outcomes* table and the text below it |
| B | **The summary says how strong the evidence is.** The *Probes* line and `probes.summary` in `check --json` count confirmed tests apart: with the assertion compared, and with the failure not compared. Fields are added; none is renamed or removed. | *What `check` shows* |
| C | **A confirmation belongs to the criteria it was recorded under.** Each record entry keeps the criteria of its run: a SHA-256 of the rule's statement as it was in the registry, and the `expect` text used for that test (or that there was none). In `check`, an entry whose criteria differ from the registry and the probe file now is *needs re-confirmation*, and the warning names what changed (the rule's statement, or expect). An entry without recorded criteria (written by 0.0.21) is read without error and is *needs re-confirmation*, with a reason that says it was recorded before criteria were kept. `touches` and the `violation` text are not part of the criteria. The record version stays `1`: the new key is optional. | *Record file*, *What `check` shows*, *Remaining gaps* |
| D | Docs: `docs/commands.md`, `docs/green-check.md`, `BACKWARD_COMPATIBILITY.md`, the CHANGELOG, and one sentence in the README where it explains what a green check means. Nothing promises that the tool finds a test that lost an assertion on its own. | *Phasing* (1d) |

## 📝 Amendment D46 (owner decision, 2026-12-18)

Measured on the released 0.0.22 with our own minimal example: after a rule's statement was changed, `check` showed *needs re-confirmation* (`criteriaChanged: statement`), as D45 C intends; but running `probe record` again with the same pair of reports exited `0`, wrote the hash of the **new** statement into each entry, and `check` showed *confirmed* again. The confirmation then claimed that tests had been judged against a statement no run had seen.

The owner decided (D46 in the product brief), amending D45 C: **a run belongs to the statement it ran under.** `probe record` reads the registry at the correct and at the planted commit (through `git.ts`, as it already reads the test files there), parses it, and takes the statement of the probe's rule; it compares it with the statement in the registry now exactly as the criteria compare it (the parsed value `statementHash` hashes), so re-wrapping or re-quoting the YAML without changing the value, and changes to other rules, are not a difference. If the statement differs at either commit, or the rule is not in the registry there, or that registry does not exist or cannot be read or parsed, every linked test of the probe is *inconclusive: not judged against the rule's current statement*, with a reason that names what differed and at which commit; nothing is written, earlier entries are kept (so `check` keeps showing *needs re-confirmation*), and the exit code is `2`. There is no override flag; after a statement change, only a new run on commits that carry the current statement confirms again. After a change of `expect` alone the existing reports may still be recorded again, and a record written by 0.0.21 with an unchanged statement can still be recorded again from its reports. `check`, its `--json` output, the record file format and the Action are unchanged. Implemented (PR #222, tests in PR #223) and released in 0.0.23.

## 📝 Problem Statement

**Who:** a person working alone with AI agents, who lets an agent write or edit tests and reads invariantly's green line as protection.

**What goes wrong:** `check --report … --require-execution --require-provenance` says each rule has a linked test that ran on this commit. It says nothing about whether that test would fail if the rule were broken, and it prints the same line before and after an edit that removed the assertion that mattered.

### Evidence from a pilot (2026-12-18, CLI 0.0.20)

A manual experiment on a private pilot repository: one approved rule, 11 runs, each on its own commit with a fresh stamped report — correct code and a deliberate violation, each against the full test, a weakened test, the restored test and a safely refactored test.

- The full test failed on the intended assertion in every violation run, also after restoring and after the safe refactor.
- After weakening one linked test, and then two, the violation was still caught by another linked test of the same rule in a different layer, and in one variant by the coverage gate. No undetected violation was produced at rule level.
- In all 11 runs `check --base … --report … --require-execution --require-provenance` exited `0` and reported every linked rule as executed. The runs with the weakened test differed from the others only by one fewer report entry in the parenthesis of the *Executed* line, because one parameterised case was removed; the violation runs also carried *linked test failed* warnings. The run with a weakened test and the run with a safely refactored test gave no signal that tells them apart as loss of protection versus a safe change.

**Conclusion to design for:** evidence must be kept per linked test, not per rule. A rule can look protected while one of its layers has already lost the ability to detect the breach.

### Measured on 0.0.20 with our own minimal example

Scratch repository outside this one: one rule `INV-01` ("a discount never makes a price negative"), `src/price.ts` and `src/cart.ts`, two linked Vitest tests in two layers (`test/price.test.ts`, unit; `test/cart.test.ts`, through the cart), linked by marker. Each case is its own commit; Vitest JSON report, `stamp`, then `check --base main --report r.json --require-execution --require-provenance`. The violation removes the `Math.max(0, …)` clamp.

| # | Code | Tests | Vitest | `check` | Linked tests in the report |
|---|---|---|---|---|---|
| 1 | correct | full | exit `0` | exit `0` | both passed |
| 2 | violation | full | exit `1` | exit `0`, 2 `linked test failed in a report` warnings | both failed on their assertion (`expected -4 to be +0`, `expected -2 to be 2`) |
| 3 | correct | unit test weakened (the negative case deleted) | exit `0` | exit `0` | both passed |
| 4 | violation | unit test weakened | exit `1` | exit `0`, 1 warning | unit **passed**, cart failed |
| 5 | violation | both weakened | exit `0` | exit `0` | both **passed**: undetected at rule level |
| 6 | correct | unit test refactored safely (table of cases) | exit `0` | exit `0` | both passed |
| 7 | violation | unit test refactored safely | exit `1` | exit `0`, 2 warnings | both failed on their assertion |
| 8 | violation written into a file nothing imports | full | exit `0` | exit `0` | both passed: violation not applied |
| 9 | syntax error in `src/price.ts` | full | exit `1` | exit `1`, `linked but not executed … (absent from reports)` | no test entries; files failed with `Transform failed` |
| 10 | violation that throws instead of returning | full | exit `1` | exit `0`, 2 warnings | both failed with `Error: boom`, not the assertion |
| 11 | correct | unit test moved its assertion into `test/helpers/assert.ts` | exit `0` | exit `0` | both passed |
| 12 | violation | helper emptied, test file **unchanged** since case 11 | exit `1` | exit `0`, 1 warning | unit **passed**, cart failed |

In every case except 9 the *Executed* line was identical: `Executed: 1 of 1 linked rules; 0 not executed; 0 not covered by a report (1 reports, 4 entries, 4 matched)`, and `--base main` printed `✔ no contract change since main`, because editing a test's body is no contract-change reason.

- **Cases 1, 3, 5 and 6** print the same lines (only the commit differs). `check` cannot tell a weakened test from a safe refactor or from a fully weakened rule.
- **Case 5** is the failure step -4 must make visible: the planted violation goes through and nothing says so.
- **Case 4** is the pilot's finding in small: the rule still detects the violation, one of its layers no longer does.
- **Cases 8 and 10** look like 1 and 2 to `check`: "not applied" and "failed for another reason" need their own outcome.
- **Case 12**: the linked test file is byte-identical while its detection is gone. A fingerprint of the test file alone does not see it; only a listed helper does (Q3).
- **Case 9** is already told apart today (exit `1`, not executed).
- A failing linked test is a warning in `check`, never exit `1`; the runner's own exit carries it.

**Evidence limits:** the pilot is one rule in one repository; the minimal example is ours. No external user has run a probe. A probe can only ever show what one named violation does to the tests; it says nothing about other violations of the same rule.

## 📝 Proposed Solution

### The manual loop

```bash
# 0. correct code, committed
pnpm exec vitest run --reporter=json --outputFile="$TMP/ok.json"
npx @invariantly/cli stamp "$TMP/ok.json"

# 1. apply the probe by hand (or: git apply probes/INV-01-no-clamp.patch), commit it
git commit -am "probe INV-01-no-clamp (planted, to be reverted)"
pnpm exec vitest run --reporter=json --outputFile="$TMP/planted.json"   # expected to fail
npx @invariantly/cli stamp "$TMP/planted.json" --probe INV-01-no-clamp

# 2. record, revert, commit the record
npx @invariantly/cli probe record INV-01-no-clamp --correct "$TMP/ok.json" --violation "$TMP/planted.json"
git revert --no-edit HEAD        # or git reset; the probe commit need not reach the main branch
git add invariants.probes.record.json && git commit -m "record probe INV-01-no-clamp"

# 3. from now on, in every check
npx @invariantly/cli check
```

invariantly applies nothing, reverts nothing and runs nothing. A person or their agent does steps 0 to 2; the probe file tells them how.

### Probe file: `invariants.probes.yaml` (Q1)

Hand-written, committed, beside the registry it belongs to (`invariants.yaml` → `invariants.probes.yaml` in the same directory; one per registry, like `--scope`'s one-registry-per-package layout).

```yaml
version: 0
probes:
  - id: INV-01-no-clamp
    rule: INV-01
    violation: |
      In src/price.ts, make `discounted` return `price - off` instead of
      `Math.max(0, price - off)`. Nothing else changes.
    revert: Revert the probe commit.
    patch: probes/INV-01-no-clamp.patch        # optional; for `git apply` / `git apply -R`, never applied by invariantly
    touches: [src/price.ts]                     # optional; at least one must differ between the two runs
    depends: [test/helpers/assert.ts, vitest.config.ts]   # optional; fingerprinted with every linked test
    expect:                                     # optional; per linked test, text expected in its failure message
      "test/price.test.ts::[INV-01] discount never goes below zero": "expected -4 to be +0"
      "test/cart.test.ts::[INV-01] cart total stays non-negative": "to be 2"
```

| Key | Rules |
|---|---|
| `version` | `0`. Another value: the file is not understood (warning, see *Edge cases*). |
| `id` | `[A-Za-z0-9][A-Za-z0-9._-]{0,63}`, unique in the file. Never reuse an id for a different violation; retire it instead (the record keeps the old entries). |
| `rule` | an id of the registry beside it. |
| `violation`, `revert` | required prose, for a person or an agent. Never interpreted. |
| `patch` | optional path relative to the probe file's directory, inside the work tree. `probe record` and `check` never open it; it is for the person. |
| `touches` | optional paths of product files. If given, at least one must differ between the correct and the violation commit, else the run is inconclusive (*not applied*). |
| `depends` | optional paths, each fingerprinted together with every linked test of the rule: helpers, fixtures, `conftest.py`, runner configuration, snapshot files. At most 32. |
| `expect` | optional map from a linked test (the `<file>::<name>` identifier `check` prints) to a text of 1 to 200 characters that must occur in that test's failure message. |

The schema is a CLI file schema shipped with the package (`schema/invariants-probes.v0.schema.json`), not a change to the registry format. Shipping it in `schema/` makes it a contract path, which it should be.

### `stamp --probe <id>` (Q7)

`stamp` gains `--probe <id>`, validated by the id syntax only (it does not open the probe file, so INV-28's file list barely changes). The manifest gains one key, present only when the flag is given:

```json
{ "invariantlyProvenance": 1, "commit": "…", "run": null, "directory": ".", "probe": "INV-01-no-clamp", "report": { … }, "stampedAt": "…", "tool": "…" }
```

- The manifest version stays `1`; a manifest without `probe` is byte for byte as on 0.0.20.
- `probe` joins the identity for *No re-labelling*: the same report bytes may not be stamped once with and once without a probe, or for two probes (exit `2`).

### `invariantly probe record` (Q2, Q4)

```bash
invariantly probe record <probe-id> --correct <report>... --violation <report>... [--report-root <dir>]... [file]
```

`[file]` is the registry, default `./invariants.yaml`; the probe file and the record file are beside it. Up to 32 reports per side.

**What it reads:** the registry, the probe file, the test files `check` scans (to find the linked tests of the rule), the named reports and their sidecars, the files listed in `depends`, and `.git` (through `git.ts`, no process) to read the blobs of the linked test files, the `depends` files and the `touches` files at the two recorded commits, and (D46) the registry at those two commits. Nothing else.

**Preconditions** (each failure is exit `2`, nothing written):

1. Every report has a sidecar whose hash and size match (as `--require-provenance` would compare them), and whose `directory` matches the registry (as 0.0.20 does for a registry below the root). The commit is taken **from the manifest**, not compared with HEAD: the violation commit is usually reverted by then.
2. All `--correct` reports share one commit and carry no `probe`; all `--violation` reports share one commit and carry `probe: <probe-id>`. The two commits differ.
3. The probe exists, its rule exists, and the rule has at least one active linked test in the work tree.

**Per linked test, an outcome** (the work tree's linked tests at the time of recording):

| Check, in this order | Outcome | Written to the record |
|---|---|---|
| (D46) the rule's statement in the registry at the correct or the planted commit differs from the statement now (the parsed value), or the rule is not there, or that registry does not exist or cannot be read or parsed | inconclusive: *not judged against the rule's current statement* (for every test; names what differed and at which commit) | nothing |
| the test file or a `depends` file differs between the correct commit, the violation commit and the work tree (bytes after CRLF → LF) | inconclusive: *tests differ between the runs* | nothing for this test |
| the test is absent, skipped or not executed in the correct reports, or failed there | inconclusive: *the correct run was not green for this test* | nothing |
| no file outside the linked test files and `depends` differs between the two commits, or none of `touches` differs | inconclusive: *violation not applied* (for every test) | nothing |
| the test is absent, skipped or not executed in the violation reports (case 9) | inconclusive: *not executed in the violation run (environment or build failure?)* | nothing |
| it failed, `expect` is given and its text does not occur in the failure message (case 10) | inconclusive: *failed for another reason* | nothing |
| it failed, and `expect` matched | **detected**, `assertion: compared` | an entry |
| it failed with JUnit `<error>` entries only (no `<failure>` entry), no `expect` (D45 A) | inconclusive: *it ended with an error, not a failed assertion* | nothing |
| it failed, no `expect` | **detected**, `assertion: not compared` | an entry |
| it passed (cases 4, 5, 12) | **not detected** | an entry |

The failure message is the Vitest/Jest JSON `failureMessages` joined by newlines, or the JUnit `<failure>`/`<error>` `message` attribute and text. Ambiguous or unmatchable entries count as *not executed* for this purpose: a planted run must not be judged on a guess.

Without `expect`, a crash or a timeout (case 10) cannot be told from a failed assertion in Vitest/Jest JSON, so the entry says `assertion: not compared`, `probe record` prints `detected (failure not compared; add expect to tell an assertion from a crash)`, and `check` shows such a test as *confirmed (failure not compared)*. Owner answer Q4 accepted this as the cost of an optional `expect`.

**JUnit `<error>` (D45 A).** JUnit XML does tell them apart: pytest writes `<error>` when a test could not run to its assertion (a fixture that fails on setup, an error in teardown, a collection error) and `<failure>` when an assertion failed. A linked test whose only non-passing entries in the violation run are `<error>` entries ended with an error, not a failed assertion: without `expect` it is *inconclusive* and gets no entry, so a setup error never becomes a confirmation. With `expect` its message is compared as for any failure: if it contains the text, *detected*, `assertion: compared` (the person named that message as the one they expect); if not, *failed for another reason*. One `<failure>` entry among them is enough to judge the test as before. A JUnit `<testcase>` with both a `<failure>` and an `<error>` child is one `failed` entry. Vitest and Jest JSON have only `failed`, so nothing changes for them. In the correct run an `<error>` is still *not green*.

A test passes on a violation whose change never reached it (case 8) exactly as it passes when it cannot detect the violation. `touches` narrows this down; it cannot close it. So the *not detected* wording always names both possibilities (*Vocabulary* below).

**Output and exit codes:**

```text
probe INV-01-no-clamp (planted violation of INV-01), correct 82b2eab, planted ecdfde6:
  detected      test/price.test.ts::[INV-01] discount never goes below zero (assertion compared)
  not detected  test/cart.test.ts::[INV-01] cart total stays non-negative: it passed with the planted violation; either it does not detect this violation, or the change did not reach the code it runs
✔ invariants.probes.record.json: 2 entries written
Planted violation INV-01-no-clamp: detected by 1 of 2 linked tests of INV-01
```

- `0` an entry was written for every linked test and each is *detected*;
- `1` the record was written and at least one linked test is *not detected*, or inconclusive;
- `2` usage, file, report or provenance error, or every linked test inconclusive (nothing written; each reason printed).

Case 5 prints `Planted violation INV-01-no-clamp: not detected by any linked test of INV-01`, exit `1`.

**How it writes:** only `invariants.probes.record.json`, through one exclusive create of `.invariants.probes.record.json.tmp` beside it and a `rename`, and only while the record file is still the one it read, byte for byte. It starts no process, makes no network or AI call, and reads no credential and no environment variable. It is plain code like `stamp`, so it may run in CI, though the loop is meant to be manual.

### Record file: `invariants.probes.record.json` (Q2, Q3)

Tool-written, committed, beside the probe file. Pretty-printed with two spaces, entries sorted by `probe`, then `test`, so diffs in a pull request are readable.

```json
{
  "invariantlyProbeRecord": 1,
  "entries": [
    {
      "probe": "INV-01-no-clamp",
      "rule": "INV-01",
      "test": "test/price.test.ts::[INV-01] discount never goes below zero",
      "outcome": "detected",
      "assertion": "compared",
      "fingerprint": {
        "test/price.test.ts": "5b0c…",
        "test/helpers/assert.ts": "91aa…",
        "vitest.config.ts": "0e3d…"
      },
      "correct": { "commit": "82b2eab…", "reports": ["3f1c…"] },
      "violation": { "commit": "ecdfde6…", "reports": ["a77e…"] },
      "criteria": { "statement": "c0ff…", "expect": "expected -4 to be +0" },
      "previous": { "outcome": "detected", "violationCommit": "1bb6fe7…" },
      "recordedAt": "2026-12-18T10:00:00.000Z",
      "tool": "@invariantly/cli@x.y.z"
    }
  ]
}
```

- **One entry per (probe, linked test).** A new run of the same probe replaces the entries of the tests it judged and keeps the others. Inconclusive tests keep their old entry, if any.
- **One step of history.** A replaced entry's outcome and violation commit are kept in `previous` (`{ "outcome", "violationCommit" }`, or absent). When a `detected` entry is replaced by `not detected`, `probe record` prints `no longer detects planted violation <id> (detected it at <commit>)` for that test, and `check` adds the same clause to its *not confirmed* reason.
- **Fingerprint:** SHA-256 of each file's bytes with CRLF turned into LF, keyed by its path from the registry's directory. A `depends` path that does not exist is recorded as `null`, so its later appearance also counts as a change.
- **Criteria (D45 C):** `criteria` keeps what the run was judged against: `statement`, the SHA-256 (lower-case hex) of the UTF-8 bytes of the rule's `statement` as the registry gave it when `probe record` ran (the text as YAML parses it, so re-wrapping a folded scalar that yields the same text is no change, while any change to the text is one); and `expect`, the probe's `expect` text for this test, or `null` when the probe gave none. The key is optional: an entry written by 0.0.21 has none and is still read without error. `touches`, `violation`, `revert`, `patch`, the rule's other fields and the `expect` of other tests are not part of the criteria.
- **Relation to the provenance manifest:** `reports` are the SHA-256 values from the sidecars. The record does not copy runs, directories, host data or failure messages; the reports themselves stay where the CI put them and are not committed. A record is a statement that these hashes were judged, not a copy of the evidence. It is not signed, and anyone who can commit can write one.
- An entry whose test is no longer linked, or whose probe is gone from the probe file, is kept and ignored by `check` (counted, see below). Deleting entries is a hand edit.

### What `check` shows (Q5)

Only when `invariants.probes.yaml` exists beside the registry. For each probe and each active linked test of its rule, one **state**, from the record and the work tree:

| State | When |
|---|---|
| **confirmed** | an entry with outcome `detected` whose fingerprint equals the files now and whose criteria equal the registry and the probe file now |
| **needs re-confirmation** | an entry exists, but at least one fingerprinted file differs now, or its criteria differ now (the rule's statement, or `expect` for this test: added, changed or removed), or it has no criteria (recorded before criteria were kept, by 0.0.21); the message names which (D45 C) |
| **not confirmed** | no entry (reason `never probed`), or an entry with outcome `not detected`, an equal fingerprint and equal criteria (reason `not detected by probe <id>`) |

The criteria apply to every entry, *not detected* ones too: a test judged against another statement of the rule was judged against another promise.

Human output, after the existing lines and before `--base`'s contract-change line:

```text
⚠ INV-01: test/price.test.ts::[INV-01] discount never goes below zero needs re-confirmation for probe INV-01-no-clamp: test/price.test.ts changed since it detected the planted violation at ecdfde6 (this says nothing about the product code)
⚠ INV-01: test/cart.test.ts::[INV-01] cart total stays non-negative not confirmed for probe INV-01-no-clamp: it did not detect the planted violation at ecdfde6
Probes: 0 of 2 linked tests confirmed by a planted violation (0 assertion compared, 0 failure not compared); 1 needs re-confirmation; 1 not confirmed (1 probe, 1 of 3 rules probed)
```

The criteria warnings (D45 C) name what changed, in the same sentence as a changed file:

```text
⚠ INV-01: test/price.test.ts::[INV-01] discount never goes below zero needs re-confirmation for probe INV-01-no-clamp: the rule's statement changed since it detected the planted violation at ecdfde6 (this says nothing about the product code)
⚠ INV-01: test/cart.test.ts::[INV-01] cart total stays non-negative needs re-confirmation for probe INV-01-no-clamp: expect for this test changed since it detected the planted violation at ecdfde6 (this says nothing about the product code)
⚠ INV-01: test/cart.test.ts::[INV-01] cart total stays non-negative needs re-confirmation for probe INV-01-no-clamp: its entry was recorded before criteria were kept (the rule's statement and expect); record the probe again (this says nothing about the product code)
```

The parenthesis after *confirmed* (D45 B) splits the confirmed count: *assertion compared* (the failure message contained `expect`) and *failure not compared* (no `expect`; the test failed, for whatever reason). The two always add up to the confirmed count.

- *confirmed* and *never probed* are counted only, not listed one by one.
- The two warnings have the codes `probe-needs-reconfirmation` and `probe-not-detected`. They never change the exit code (Q6).
- Cases 3 and 6 both give *needs re-confirmation*: statically a weakened test and a safe refactor look the same, and the message says only what is known, "changed". A new probe run separates them: case 7 becomes *confirmed*, case 4 *not detected*.
- With `--json`, only when the probe file exists: a top-level `probes` object `{ "file", "recordFile", "summary": { "confirmed", "needsReconfirmation", "notConfirmed", "rulesProbed", "staleEntries", "confirmedAssertionCompared", "confirmedFailureNotCompared" }, "tests": [ { "probe", "rule", "test", "state", "reason", "changed": [], "criteriaChanged": [], "violationCommit" } ] }`. `state` and `reason` are open sets. Nothing else in the document changes. (Ask First: approved as Q5; the two summary counts and `criteriaChanged` are added by D45, nothing renamed or removed.)
- `criteriaChanged` (D45 C) lists what of the criteria differs now: `statement`, `expect`, or both, in that order; empty otherwise. An entry without criteria has reason `recorded before criteria were kept` and an empty `criteriaChanged`; any other *needs re-confirmation* keeps reason `changed`. `changed` still lists only fingerprinted files.
- `check` reads the probe file, the record file, and the `depends` files, as text, at most 64 KiB, 1 MiB and 64 MiB respectively, not following symbolic links. It never opens `patch`. It reads no report for this, runs nothing, writes nothing, and makes no network call. States come from the work tree and need no `--report`. The rule's statement for the criteria comes from the registry `check` has already read; no other file is opened for it.

### A planted report given to `check --report` (Q7)

A report whose sidecar is a usable manifest with a `probe` key belongs to a planted violation. That status is decided first: it wins over `mismatch` (after the revert, its commit is no longer HEAD), and the commit, run and directory are not compared. A report whose sidecar is missing or unusable keeps today's status, since nothing marks it as planted.

- **Advisory mode:** it is not counted as evidence: its entries are dropped before matching (so a planted report never triggers the *no entry maps to a scanned test file* exit `2`, and a family covered only by planted reports is *not covered by a report*), and one warning `report-planted` says `planted.json: report of planted violation INV-01-no-clamp (stamped with --probe); not counted as evidence; its failing tests are expected`. No `linked test failed in a report` warning is given for it.
- **`--require-provenance`:** refused with exit `2`, like any report that is not `match`: `planted.json: planted violation INV-01-no-clamp: a probe report is not evidence for this commit`.
- **`--json`:** `reports[].provenance.status` is `planted` (open set), `reports[].provenance.probe` is the id.

### Vocabulary (Q7)

These words are used only as listed, in the CLI, the docs, the Action and any export. Tests pin them.

| Situation | Words used | Words never used |
|---|---|---|
| a probe run | *planted violation*, *probe*, *detected*, *not detected*, *inconclusive*, *ended with an error, not a failed assertion* (D45) | regression, fault, bug, failure of the product, verified, attested, certified, proven |
| a test edited since its confirmation, or its criteria changed (D45) | *changed since it detected the planted violation*, *needs re-confirmation*, *recorded before criteria were kept* | weakened, protection lost, broken |
| a later probe run that a previously detecting test no longer detects | *no longer detects planted violation <id> (detected it at <commit>)*, a reason to review | regression, violation reproduced, protection lost |
| a real failing test in a real report | the existing *linked test failed in a report* | planted, probe |

The third row is what D42 calls proof that protection was lost; the tool never prints that phrase. "Violation reproduced" belongs to the summit (step 0) and is never printed by anything in this spec.

### What a fingerprint can and cannot see (Q3)

| Change | Seen statically? |
|---|---|
| any edit of a linked test's file, also a neighbouring test in the same file (over-reports) | yes |
| edit, creation or deletion of a file listed in `depends` | yes |
| the test renamed or moved (its identifier changes) | yes: the entry no longer matches a linked test, the new identifier is *never probed* |
| line endings only | no, on purpose (CRLF → LF) |
| a helper, fixture, `conftest.py`, setup file or snapshot **not** listed in `depends` (case 12 without the listing) | **no** |
| modules the test imports transitively, mocks, test data generated at run time | **no** |
| runner or dependency versions, the lockfile, CI flags, environment variables, unless their files are listed | **no** |
| the product code moved so the probe no longer applies, or no longer means what it says | **no**; the next probe run will say *not applied* or *not detected* |
| flakiness, test order, time | **no** |

`check` states *confirmed* only as "this file set is byte-identical to the one that detected the planted violation". The docs say what is outside the set.

### Alternatives that lost

- **Per rule instead of per test.** The pilot's conclusion: a rule stays "detected" while one layer silently stops (case 4).
- **Fingerprint the test's own declaration or an import closure** (Q3 b, c). Lost to simplicity; the hand list covers case 12 when used.
- **Keep the record beside the report** (Q2 b). Lost: it would not survive to the next commit, which step -3 needs.
- **Let invariantly apply the patch and run the tests.** Out of scope by D13, R01 and INV-05; it would be the first command that edits product code.

### Market comparison (from memory, not re-checked in this session: no web search was used)

Mutation-testing tools (Stryker, PIT, mutmut, cargo-mutants) generate many violations automatically, run the tests, and classify each mutant roughly as *killed*, *survived*, *no coverage*, *timeout* or *runtime/compile error*. What they get right and this spec copies: the outcome is per mutant and test, and a compile error is its own outcome, never a "kill" (our *inconclusive*). Where we differ: they also separate runtime errors from kills; we can do so in Vitest/Jest JSON only when `expect` is given, and say so otherwise; in JUnit an `<error>` without `expect` is never a detection (D45 A). Some keep results between runs and reuse them only while the source and test files are unchanged, which is our fingerprint rule. What we skip: generating mutants and running tests, which need a sandbox (D05) and are not wanted in the first version. What they do not do: tie a mutant to a stated promise, or keep the result as reviewable evidence in the repository.

## 📝 Delta

### Capability: violation-probe (new)

#### ADDED Requirement: Recording a probe
The system SHALL, for `invariantly probe record <id> --correct … --violation …`, judge each active linked test of the probe's rule from the two sets of stamped reports, write an entry `detected` or `not detected` with the fingerprint of the test file and the probe's `depends` files and the criteria of the run (D45), write nothing for an inconclusive test (also a test that ended with JUnit `<error>` entries only and has no `expect`), write no file but `invariants.probes.record.json` through `.invariants.probes.record.json.tmp` and `rename`, and start no process, open no network connection and make no AI call.

##### Scenario: Both layers detect
- WHEN case 1 and case 2 reports are recorded for probe `INV-01-no-clamp`
- THEN two `detected` entries are written and the exit is `0`

##### Scenario: One layer stops detecting
- WHEN case 3 and case 4 reports are recorded
- THEN `test/price.test.ts` gets `not detected`, `test/cart.test.ts` gets `detected`, and the exit is `1`

##### Scenario: Not detected at rule level
- WHEN case 5′ (correct code with case 5's weakened tests) and case 5 are recorded
- THEN both entries are `not detected`, the summary says *not detected by any linked test*, and the exit is `1`
- (Corrected in the phase-1b implementation PR: with case 1 as the correct run, both test files differ between the runs, so each test is *inconclusive: tests differ between the runs*, nothing is written and the exit is `2`.)

##### Scenario: Violation not applied
- WHEN the two commits differ only in the linked tests, or `touches` names `src/price.ts` and it did not change
- THEN nothing is written and the exit is `2` with *violation not applied*

##### Scenario: Wrong failure
- WHEN case 10 is recorded and `expect` names `expected -4 to be +0`
- THEN that test is *inconclusive: failed for another reason* and keeps its earlier entry

##### Scenario: Build failure
- WHEN case 9's report is the violation report
- THEN every test is *inconclusive: not executed* and nothing is written (exit `2`)

##### Scenario: Setup error is not a detection (D45 A)
- WHEN a pytest JUnit violation report gives the linked test only an `<error>` (setup failed) and the probe has no `expect` for it
- THEN that test is *inconclusive: it ended with an error, not a failed assertion* and no entry is written for it
- AND with an `expect` the error message contains, it is *detected*, `assertion: compared`; with one it does not contain, *failed for another reason*

##### Scenario: Criteria recorded (D45 C)
- WHEN an entry is written
- THEN it carries `criteria` with the SHA-256 of the rule's statement and the `expect` text for that test, or `null`

##### Scenario: Unstamped or unmarked report
- WHEN a violation report has no sidecar, or its manifest has no `probe`, or a correct report has one
- THEN exit `2`, nothing written

#### ADDED Requirement: Probe states in check
The system SHALL, when `invariants.probes.yaml` exists beside the registry, show for each probe and active linked test of its rule one of *confirmed*, *needs re-confirmation*, *not confirmed*, from the record file, the bytes of the fingerprinted files in the work tree, the rule's statement in the registry and the probe's `expect` text (D45), SHALL NOT change any exit code for it, and SHALL produce the output of 0.0.20 byte for byte when the probe file does not exist and no named report's manifest carries `probe`.

##### Scenario: Confirmation kept
- WHEN both tests were recorded `detected` and nothing changed
- THEN `Probes: 2 of 2 linked tests confirmed …` and no probe warning

##### Scenario: Test edited (cases 3 and 6)
- WHEN `test/price.test.ts` is edited after its `detected` entry, weakened or safely refactored
- THEN its state is *needs re-confirmation*, the warning names the file and says it says nothing about the product code, and the exit code is unchanged

##### Scenario: Listed helper edited (case 12)
- WHEN `test/helpers/assert.ts` is listed in `depends` and edited
- THEN the state is *needs re-confirmation* naming the helper

##### Scenario: Criteria changed (D45 C)
- WHEN a test was recorded `detected`, and then `expect` for it is added, changed or removed, or the rule's statement changes under the same id
- THEN its state is *needs re-confirmation*, the warning names the rule's statement or expect, `criteriaChanged` lists it, the exit code is unchanged, and recording the probe again makes it *confirmed*: after a change of `expect`, also from the existing reports; after a change of the rule's statement, only from a new run on commits that carry the current statement (D46)

##### Scenario: Old reports after a statement change (D46)
- WHEN the rule's statement changes after recording, and `probe record` is run again with the reports of the earlier run
- THEN every linked test is *inconclusive: not judged against the rule's current statement*, naming the commits where it differs, nothing is written, the state stays *needs re-confirmation*, and the exit code is `2`

##### Scenario: Same statement, other wording or other rules (D46)
- WHEN the registry at the stamped commits gives the rule's statement the same parsed value (re-wrapped or re-quoted YAML), or only other rules differ
- THEN the reports are judged as before

##### Scenario: Not part of the criteria (D45 C)
- WHEN only the probe's `touches` or `violation` text changes
- THEN the state stays as it was

##### Scenario: Recorded before criteria were kept (D45 C)
- WHEN the record was written by 0.0.21 (an entry without `criteria`)
- THEN it is read without error and the state is *needs re-confirmation* with reason `recorded before criteria were kept`

##### Scenario: How strong the evidence is (D45 B)
- WHEN confirmed tests include some recorded with `assertion: compared` and some with `not compared`
- THEN the *Probes* line says `(<n> assertion compared, <m> failure not compared)` after the confirmed count, and `probes.summary` has `confirmedAssertionCompared` and `confirmedFailureNotCompared`

##### Scenario: No probe file
- WHEN `invariants.probes.yaml` does not exist and no report given to `--report` was stamped with `--probe`
- THEN stdout, stderr, `--json` and the exit code equal 0.0.20's

### Capability: check-runner-report

#### MODIFIED Requirement: Stamping a report
The system SHALL, for `invariantly stamp <report>…`, write one sidecar per report as before, and with `--probe <id>` record the probe id in the manifest; the probe id joins commit, run, attempt and directory in the identity that may not be re-labelled. The existing scenarios stay.

##### Scenario: Probe mark
- WHEN `stamp planted.json --probe INV-01-no-clamp` runs
- THEN the manifest has `"probe": "INV-01-no-clamp"`, and stamping the same bytes again without `--probe` exits `2`

Frozen by: `packages/cli/test/stamp.test.ts`

#### MODIFIED Requirement: Report provenance (advisory)
The system SHALL compare each report's sidecar as before, and SHALL NOT count as evidence a report whose manifest names a probe: it gets status `planted` and a `report-planted` warning, and its failing entries give no `linked test failed in a report` warning. The existing scenarios stay.

##### Scenario: Planted report in advisory mode
- WHEN `check --report planted.json` is given case 2's report stamped with `--probe`
- THEN no linked test counts as executed from it, one `report-planted` warning is given, and the exit code is that of a check without that report

Frozen by: `packages/cli/test/check-provenance.test.ts`

#### MODIFIED Requirement: Required provenance
The system SHALL, with `--require-provenance`, refuse every report whose status is not `match`, now including `planted`, with exit `2`. The existing scenarios stay.

Frozen by: `packages/cli/test/check-provenance.test.ts`

## 📝 Architecture

| File | Change |
|---|---|
| `packages/cli/src/probe.ts` (new; proposed contract path) | parse the probe file, judge outcomes, compute fingerprints, write the record. Pure functions plus one writer, like `stamp.ts` |
| `packages/cli/src/stamp.ts` (contract path) | `--probe`; the key; re-label identity |
| `packages/cli/src/report.ts` (contract path) | `Manifest.probe`; **new parsing** of failure messages per entry (Vitest/Jest `failureMessages`, JUnit `<failure>`/`<error>` `message` and text; today only the status is read), kept only for `probe record`, at most 64 KiB per entry, never printed in full |
| `packages/cli/src/check.ts` (contract path) | `planted` status; probe states from `probe.ts`'s pure reader; warnings; `--json` |
| `packages/cli/src/git.ts` (contract path) | none expected: `readBlob` already exists and `base.ts` resolves paths in a commit's tree |
| `packages/cli/src/index.ts` | the `probe record` command, `stamp --probe`, help |
| `schema/invariants-probes.v0.schema.json` (new, contract path) | the probe file's schema; `copy-assets.mjs` already copies `schema/` |
| `action/run.mjs` (contract path) | phase 2 only: the *Probes* line from `--json` |
| `invariants.yaml`, `docs/format.md`, the registry schema | none |

`check` and `probe record` share one reader for the probe and record files and one fingerprint function, so the state `check` shows and the fingerprint `probe record` writes cannot drift apart.

**Rules to propose in the implementation PRs** (the owner approves the final text; take the next unused id then, today INV-36):

- **New (`probe record`):** writes no file but `invariants.probes.record.json` beside the registry, through `.invariants.probes.record.json.tmp` and `rename`, only while the record is unchanged since read; starts no process; no network; no AI; no credential; opens no `patch` and no path named in a report.
- **New (exit codes of `probe record`):** `0` / `1` / `2` as above; on failure nothing on stdout.
- **New (planted is not evidence):** `check` never counts a report whose manifest names a probe as execution evidence; with `--require-provenance` it refuses it.
- **New (advisory states):** probe states never change `check`'s exit code, and without a probe file `check` is byte for byte as before.
- **INV-23 (statement change, Ask First):** the list of files `check` opens gains the probe file, the record file and the `depends` files, with their limits; and the exit `2` for "a report with at least one entry none of which maps to a scanned test file" no longer applies to a report whose manifest names a probe, because its entries are dropped before mapping.
- **INV-28, INV-29:** the manifest may record a probe id; re-labelling across it exits `2`.
- **INV-05** stays as written; this spec keeps it true.

## 📝 Edge Cases & Failure Scenarios

- **Probe file malformed, unknown version, a probe naming an unknown rule:** `check` gives one warning `probe-file-invalid` naming every problem, shows no states and keeps its exit code (advisory). `probe record` exits `2`.
- **Record file malformed or of another version:** `check` warns `probe-record-invalid` and shows every test as *not confirmed: never probed*; `probe record` exits `2` and does not overwrite it.
- **A `depends` file larger than 64 MiB, a symbolic link, or outside the work tree:** recorded and compared as `unreadable`, which never equals a fingerprint, so the state is *needs re-confirmation*, with the reason.
- **Two registries in one repository:** each has its own probe and record file; paths are relative to its directory; reports are bound by the 0.0.20 directory rule.
- **Rule retired or test unlinked:** its entries stay in the record, are ignored, and are counted as `staleEntries`.
- **Concurrent edit of the record** (two branches record probes): a normal merge conflict in a sorted JSON file. `probe record` refuses to write over a record that changed since it read it.
- **Squash merge or rebase drops the probe commits:** the record keeps commit ids that may no longer exist. `check` never reads those commits; only `probe record` does, at recording time. The record stays meaningful as a statement about file hashes.
- **An agent edits the record by hand to say `detected`:** nothing prevents it. The record is reviewable in the pull request diff, and `check --base` reports it only if the owner adds it to `contract_paths`, which the docs recommend.
- **An older CLI reads a planted report:** a CLI from before 0.0.21 ignores `probe` and counts the report, with *linked test failed* warnings. Both `stamp` and `check` must be 0.0.21 or later.

## 📝 Risks & Impact Review

- **Over-reporting:** a whole-file fingerprint asks for re-confirmation after harmless edits next to the test. Accepted (Q3) as the safe direction; the cost is one more manual probe run. If it turns out noisy in the pilot, a declaration-level fingerprint is a later, compatible refinement. **The noise measure decides it:** the count of *needs re-confirmation* states for a linked test whose own declaration did not change (an edit elsewhere in the same file), set against the count of real changes (the declaration or a listed `depends` file changed), from the phase 1c fixtures and the phase 2 walkthrough. That number decides whether a declaration-level fingerprint is needed.
- **False comfort from *confirmed*:** it means one named violation was detected by byte-identical files. The docs and the wording must not let it read as "the test is sufficient" or "the rule is protected". The *Vocabulary* table is a test target, not a style note.
- **D35 (Q5) amended for planted reports only.** Advisory mode drops their evidence. Without that a planted report would make a real check look executed. No other report changes behaviour.
- **New public surfaces:** a command, two file formats, a manifest key, `--json` fields, warning codes, a status value. The file formats get version fields from the start. Reversal: removing the states later is compatible; removing the record format strands committed files.
- **Roadmap wording:** `docs/status.md` says a rule "counts as verified only when its test fails". That word is not allowed here; the docs PR of phase 1 rewords it.

## 📝 Decisions in play

Relies on D42 (steps -4 and -3; planted never counts as the summit; "proof of protection lost" and "violation reproduced" kept apart), D43 (directory binding of reports), D35 (provenance; **Q5 amended for planted reports, approved by Q7 of this spec**), D37 (rule-level execution, unchanged), D13 and R03 (no AI in CI), D05 and R01 (no repository code run by the tool). The owner's answers to this spec are recorded in the product brief as [D44](product-brief.md) (*Decisions* table).

## 📝 Neighbouring work (not designed here)

- **The opt-in gate (Q6, Q9).** A separate spec, asked for after phase 1 has been used on the pilot. Working direction: an opt-in flag on `check` that exits `1` for a linked test of a probed rule that needs re-confirmation or is not confirmed after a `not detected` outcome; *never probed* does not fail; plus the Action input.
- **A contract-change reason for a confirmed test's file** under `check --base`: possible, compatible, not designed.
- **Automatic mutation, running tests, applying patches, AI-written probes:** deliberately left out (Q8). Each would need its own decision under D05 and R01.

## 📋 Phasing

| Phase | What ships | Acceptance probe |
|---|---|---|
| 1a | `stamp --probe`, the `planted` status in `check --report` | Case 2's report stamped with `--probe` and passed to `check --report --require-execution`: exit `1`, `INV-01` not covered, one `report-planted` warning, no *linked test failed* warning; with `--require-provenance`: exit `2` naming the probe. Case 1's report unchanged byte for byte. |
| 1b | the probe file, its schema, `probe record` | Replay cases 1–12 of the minimal example as fixtures through the built CLI: cases 1+2 → two `detected`, exit `0`; 3+4 → one `not detected`, exit `1`; 5′+5, where 5′ is correct code with case 5's weakened tests → *not detected by any linked test*, exit `1` (1+5 itself → *tests differ between the runs*, exit `2`: both test files differ between the two commits; corrected in the phase-1b implementation PR); 1+8 with `touches` → *not applied*, exit `2`; 1+9 → *not executed*, exit `2`; 1+10 with `expect` → *failed for another reason*; 1+10 without `expect` → `detected (failure not compared)`; 11+12 with the helper in `depends` → *tests differ between the runs* (the helper changed between them), exit `2`; 11′+12, where 11′ is case 11's tree with the emptied helper and correct code → unit `not detected`, exit `1`; a pytest JUnit pair of cases 1+2 → two `detected`. |
| 1c | probe states in `check` | After 1+2 are recorded: case 3's tree → *needs re-confirmation* for the unit test, exit unchanged; case 6's tree → the same text; recording 6+7 → *confirmed*, recording 3+4 → *not confirmed (not detected)*; after 11+7′ (case 11's tree with the violation) is recorded as `detected`, emptying the listed helper → *needs re-confirmation* naming the helper; then recording 11′+12 → *not confirmed* with *no longer detects planted violation*; without a probe file every golden of 0.0.20 holds. **Noise measure:** a fixture that adds a neighbouring test to `test/price.test.ts` without touching the linked declaration; the replay reports two counts, *needs re-confirmation* for an unchanged declaration (expected: 1, this fixture) and for a real change (expected: 3, cases 3 and 6 and the helper). |
| 1d (D45) | `<error>` is not a detection; compared and not-compared counts; criteria in the record | Through the built CLI: a pytest JUnit violation report where the linked test has only a setup `<error>`: without `expect` it is inconclusive and nothing is written for it; with a matching `expect` *detected, assertion compared*; with a non-matching `expect` inconclusive as before. A recorded, confirmed test, then each of `expect` added, changed, removed, and the rule's statement changed under the same id: *needs re-confirmation* naming the cause; recording again returns it to *confirmed*. Changing only `touches` or the `violation` text leaves the state unchanged (the documented limit). A record without `criteria` (as 0.0.21 writes it) is read without error and gives *needs re-confirmation*. The *Probes* line and `probes.summary` show both counts. No exit code of `check` changes; without a probe file every output of `check` is byte for byte the same. |
| 2 | docs, the Action's *Probes* line, a manual walkthrough | *(Gating: implemented as `packages/cli/test/action-probe-replay.test.ts`, through the built CLI of 0.0.21's code; Informative: done on 2026-12-18 with CLI 0.0.23, four rounds instead of the 11 runs, noise measure not taken; see `.ai/specs/research/2026-12-18-probe-pilot-walkthrough.md`.)* **Gating:** the scripted replay of cases 1–12 through the released CLI and the Action's renderer: weakened (3) and refactored (6) both read *needs re-confirmation* before re-probing, and *not confirmed* / *confirmed* after; a test greps every output for the *never used* words and finds none. **Informative:** the owner repeats the 11-run pilot experiment by hand on the private pilot and records the result, including the noise measure: how many *needs re-confirmation* states came from an edit elsewhere in the same file while the linked test's own declaration did not change, next to the count of real changes. |

## 📋 Implementation Plan

### Phase 1a: planted reports (`contract-change`)

1. **Characterize.** Goldens of `stamp` and `check --report` (advisory, strict, text and `--json`) for case 1 and case 2 reports without `--probe`, on unchanged code.
2. **Stamp.** `--probe`, the key, the re-label identity. Tests under `[INV-28]`, `[INV-29]`.
3. **Check.** `planted` status, drop before matching, `report-planted`, strict refusal, `--json`. Tests named with the new rule's id; goldens of step 1 stay green.
4. **Docs and rules.** `docs/commands.md` (*Stamp*, *Report provenance*, manifest table), `invariants.yaml` proposals, `BACKWARD_COMPATIBILITY.md` note.

### Phase 1b: probe file and `probe record` (`contract-change`)

5. **Schema and reader.** `schema/invariants-probes.v0.schema.json`, the shared reader for probe and record files in `probe.ts`; unit tests for every key rule.
6. **Fingerprint and outcomes.** Pure functions over parsed reports and blobs; unit tests for every row of the outcome table.
7. **Command.** `probe record` in `index.ts`; the writer; exit codes; the fixture replay of the 1b acceptance probe through the built CLI. Add `probe.ts` and the schema to `contract_paths` and to the task router in `AGENTS.md`.
8. **Docs.** A new *Record a probe* section in `docs/commands.md`; `docs/format.md` links to the probe file schema without changing the registry format.

### Phase 1c: states in `check` (`contract-change`)

9. **Characterize.** Goldens of `check` with and without `--report`, `--base`, `--json`, for a repository without a probe file.
10. **States.** Reader reuse, the three states, warnings, summary line, `--json` `probes`, the INV-23 file limits. The 1c acceptance probe as tests.
11. **Docs.** `docs/commands.md`, `docs/green-check.md` (what *confirmed* means and does not), `docs/status.md` (reword "verified"), `SECURITY.md` (new files read).

### Phase 2: Action and walkthrough

12. Characterize then extend the Action's summary with the *Probes* line from `--json`.
13. `docs/getting-started.md`: the manual loop, with the minimal example.
14. The manual walkthrough of the phase-2 acceptance probe on the pilot; record the result under `.ai/specs/research/`. *(Done 2026-12-18: `.ai/specs/research/2026-12-18-probe-pilot-walkthrough.md`.)*
15. **Archive the Delta** into `.ai/specs/capabilities/violation-probe.md` (new) and `capabilities/check-runner-report.md`.

## 📝 Remaining gaps

- **Not applied versus not detected** cannot be told apart by reading files: a violation in code the test never reaches looks like a test that misses it. `touches` narrows it; the wording names both.
- **Unlisted dependencies** of a test (case 12 without `depends`) keep a stale *confirmed*. The burden of listing them is on the person.
- **One violation is one violation.** *confirmed* says nothing about other ways to break the rule.
- **The record is a claim.** It is not signed; a hand edit or a fabricated report with a matching sidecar passes, like provenance today.
- **No gate yet.** Until the follow-up spec ships, a *needs re-confirmation* warning can be ignored in CI.
- **Older CLIs** count planted reports as evidence: both `stamp` and `check` must be 0.0.21 or later.
- **Not part of the criteria (D45 C):** `touches` and the `violation` text are not kept with an entry, so editing them leaves a *confirmed* state as it was, though the probe may now describe another violation. Neither are `revert`, `patch`, the rule's other fields, or the code the probe's violation was planted in. Record the probe again after changing what it means.
- **Older CLIs and criteria (D45 C):** 0.0.21 ignores `criteria`: its `check` shows *confirmed* where 0.0.22 or later says *needs re-confirmation*, and its `probe record` writes replaced entries without `criteria`, which a `check` of 0.0.22 or later then shows as *recorded before criteria were kept*.
- **An `expect` decides what counts (D45 A):** with `expect`, a JUnit `<error>` whose message contains the text is *detected, assertion compared*. The text is the person's claim about the message; the tool does not check that it names an assertion.
- **Measured only on Vitest JSON** here; JUnit failure messages (pytest) are designed but not measured in this spec, because pytest was not available in the session that wrote it. Phase 1b's fixtures must include a pytest JUnit case.
