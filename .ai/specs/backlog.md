# Backlogs

## D49 · Native evidence · 2027-01-01

[Decision](product-brief.md#decision-summary) · [Migration plan](2027-01-01-d49-native-evidence.md) · [Issue map](2027-01-01-d49-issue-map.md)

Start with M1. Keep the 19 historical entries below for traceability. Use GitHub for live status.

## .ai/specs/product-brief.md
Backlog source: .ai/specs/product-brief.md
Last filed: 2026-12-10
Filed in three runs: on 2026-12-05, E01 as the research backlog (Problems and Target group rest on `[ASSUMPTION]`) and E02 as the delivery backlog for D15 step 1, after the owner answered Q03–Q06 (D15–D18); on 2026-12-10, E03 for D15 step 2 (`analyze`/`propose` with the `claude` runner), after the A02 results (#11, #53) and owner decision D30. D15 steps 3–4 (`generate`; panel and sandbox) stay held until the owner marks them ready (Q14 open).

| Id | Issue | Title | Epic | Depends on | Adopted |
|---|---|---|---|---|---|
| E01 | [#6](https://github.com/invariantly-dev/invariantly/issues/6) | Discovery | — | — | no |
| E01-T01 | [#7](https://github.com/invariantly-dev/invariantly/issues/7) | Find out from the project owner the last real case of an agent breaking a promise (Q01) | #6 | — | no |
| E01-T02 | [#8](https://github.com/invariantly-dev/invariantly/issues/8) | Find out from developers outside the project whether agents silently break their rules (Q02) | #6 | — | no |
| E01-T02b | [#32](https://github.com/invariantly-dev/invariantly/issues/32) | Interview 3–5 developers outside the project on A01′ | #6 | — | no |
| E01-T03 | [#9](https://github.com/invariantly-dev/invariantly/issues/9) | Find out what the five named comparable tools actually do (A03) | #6 | — | no |
| E01-T04 | [#10](https://github.com/invariantly-dev/invariantly/issues/10) | Owner review of the 18 agent-proposed Pilot A rules as the A02 baseline (D15 step 0a) | #6 | — | no |
| E01-T05 | [#11](https://github.com/invariantly-dev/invariantly/issues/11) | Blind rule proposals by two models compared with the baseline (D15 step 0b) | #6 | E01-T04 (#10) | no |
| E02 | [#12](https://github.com/invariantly-dev/invariantly/issues/12) | Deterministic checker: check, marker collection and GitHub Action | — | — | no |
| E02-S01 | [#13](https://github.com/invariantly-dev/invariantly/issues/13) | A maintainer runs check on a vitest repo and sees rules without an active test and markers naming unknown rules | #12 | — | no |
| E02-S02 | [#14](https://github.com/invariantly-dev/invariantly/issues/14) | check reads pytest invariant markers without running Python | #12 | E02-S01 (#13) | no |
| E02-S03 | [#15](https://github.com/invariantly-dev/invariantly/issues/15) | check --base reports a contract-change and its reasons | #12 | E02-S01 (#13) | no |
| E02-S04 | [#16](https://github.com/invariantly-dev/invariantly/issues/16) | A GitHub Action runs check on every pull request without AI | #12 | E02-S02 (#14), E02-S03 (#15) | no |
| E02-S05 | [#17](https://github.com/invariantly-dev/invariantly/issues/17) | invariantly's own CI runs the check Action on its rules | #12 | E02-S04 (#16) | no |
| E03 | [#66](https://github.com/invariantly-dev/invariantly/issues/66) | A draft registry from the repository (analyze and propose with the claude runner) | — | — | no |
| E03-S01 | [#67](https://github.com/invariantly-dev/invariantly/issues/67) | A solo builder runs invariantly doctor and sees whether their claude CLI can be used | #66 | — | no |
| E03-S02 | [#68](https://github.com/invariantly-dev/invariantly/issues/68) | A solo builder runs invariantly analyze and previews the candidate rules, each with a source, while the repository stays untouched | #66 | E03-S01 (#67) | no |
| E03-S02-T01 | [#69](https://github.com/invariantly-dev/invariantly/issues/69) | The claude runner | #66 | E03-S01 (#67) | no |
| E03-S03 | [#70](https://github.com/invariantly-dev/invariantly/issues/70) | A solo builder runs invariantly propose and gets a draft registry in invariants.proposed.yaml, which they complete and approve | #66 | E03-S02 (#68) | no |
| E03-T01 | [#72](https://github.com/invariantly-dev/invariantly/issues/72) | Measure proposal acceptance (D25) at the first real use of propose | #66 | E03-S03 (#70) | no |

Notes:
- E01-T02b (#32, research): Release gate R1 (Definition of Ready): agent-driven 0.1 features and public announcement wait for this item and Q02. Added on 2026-12-06 as the follow-up to E01-T02 (#8, closed: desk research completed in #33).
- E03 (2026-12-10): owner answers recorded on #66 — exit codes 0/1/2, the `--json` shape, draft location `invariants.proposed.yaml` (no branch); `propose` runs the analysis itself and `analyze` is the same run without writing. E03-S01 (#67) needs a spec before code (credential and provider-terms boundary). Each story adds its own `[INV-NN]`-tested rules in a `contract-change` PR with maintainer approval.

Reserved ids: E01, E01-T01 … E01-T05, E01-T02b, E02, E02-S01 … E02-S05, E03, E03-S01 … E03-S03, E03-S02-T01, E03-T01. The next epic for this source is E04.
