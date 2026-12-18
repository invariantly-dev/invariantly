# Probes: the manual run on a private pilot repository (step 14)

[DATA] 2026-12-18. Step 14 of `.ai/specs/2026-12-18-recorded-violation-probe.md` (*Phase 2*; the *Informative* part of the phase-2 acceptance probe), done by the owner by hand. Numbers only: this note names no repository, person, company, rule text, test name or file path of the pilot; it calls it "a private pilot repository".

Probes have now been used once, by the owner, on one private pilot repository. They are still not validated with outside users, and still advisory: no exit code of `check` changes for a probe state.

## Setup
- `@invariantly/cli` 0.0.23 from npm, on the owner's machine.
- A local branch of the private pilot repository that was not pushed. No CI run was involved.
- One approved rule; one probe for it, without `expect`.
- Four linked tests of that rule, across three runners or suites. The stamped reports covered two of them (pytest); the other two did not run in the reports.

## Rounds

| Round | Tests | What happened |
|---|---|---|
| 1 | full tests | `probe record`: *detected* by 2 of 4 linked tests, 2 *inconclusive* (they did not run in the reports). `check` then showed 2 of 4 confirmed. |
| 2 | one linked test with its deciding case removed | The ordinary test run was green. `check` showed *needs re-confirmation* for that test. After recording again it showed *not confirmed … no longer detects planted violation*, 1 of 4 confirmed, while another linked test still detected the violation. |
| 3 | the test restored | 2 of 4 confirmed again. |
| 4 | on an isolated copy: the test restructured safely, without losing the assertion | *needs re-confirmation*, then, after recording again, 2 of 4 confirmed. |

Round 2 is the pilot finding of 0.0.20 (*Evidence from a pilot* in the spec) seen through the shipped probe loop: a green test run, the rule still detected by another layer, and one linked test that no longer detects the planted violation, now named per test. Rounds 2 and 4 read the same (*needs re-confirmation*) before recording again and apart after it (*not confirmed* versus *confirmed*), as the gating acceptance probe on our own minimal example expects.

## Cost
- About 10 minutes for rounds 1 to 3 on the owner's machine.
- Nine manual commands per round.

## Noise measure
Not taken in this run. The two *needs re-confirmation* states observed (rounds 2 and 4) followed deliberate changes to the linked test itself; no count was kept of states caused by an edit elsewhere in the same file.

## Frictions observed
Observations for the owner. This note proposes no change.

1. A missing probe file was reported only by `probe record`, after the planted run and the revert, because `stamp --probe` checks the id syntax only and opens no probe file.
2. Linked tests that the quick run does not execute, or that by their nature cannot detect this kind of violation, stay *not confirmed*, so "2 of 4" reads as a gap. A probe cannot say which linked tests it is about.
3. `probe record` exits `1` after a successful write when any linked test is inconclusive.
4. `probe record` does not notice a planted change that is still in the work tree.
5. Without `expect`, every confirmation is *failure not compared*.
6. Whether a person reads these messages correctly without help (step -2 of D42) was not measured.

## What this does and does not show
- Shows: the loop runs end to end on one real repository with the released CLI, and a linked test that stopped detecting the planted violation while the ordinary run stayed green is named after recording again.
- Does not show: anything about outside users (steps -2 to 0), more than one rule, one probe or one repository, a probe with `expect`, CI use, or the noise measure.
- One probe is one violation; a confirmation says nothing about other violations of the same rule.

## Consequences
- Step 14 is done. D44 phase 1 has now been used on the pilot (the review trigger of D44, D45 and D46). The opt-in gate spec (Q6, Q9) may now be asked for; it is not started here.
- The bounded scanner experiment of D47 point 3 may now be commissioned by the owner. It is not commissioned and not started by this note.
