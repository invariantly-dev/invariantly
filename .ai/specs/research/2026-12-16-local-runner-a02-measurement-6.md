# Local runner: A02 measurement 6 of `analyze --runner local --final-answer plain --passes 12` with `local-system-v3` at context 32768 (directed passes, phase 2, step 8)

[DATA] 2026-12-16. Phase 2, step 8 of `.ai/specs/2026-12-16-local-runner-directed-passes.md` (*Measurement before any recommendation*), and phase 2 of `.ai/specs/2026-12-15-local-runner.md` (*Measurement*), separately pre-registered on issue #179. **The first measurement of directed passes** (PR #177, D39, D40). The model, server, context (32768), final-answer mode (`plain`) and system message (`local-system-v3`) are the same as in measurement 4 (#171, `.ai/specs/research/2026-12-16-local-runner-a02-measurement-4.md`), so the intended difference is `--passes 12`. It is not a repeat of measurement 4, nor of measurement 1 (#161, `.ai/specs/research/2026-12-15-local-runner-a02-measurement.md`), measurement 2 (#164, `.ai/specs/research/2026-12-15-local-runner-a02-measurement-2.md`), measurement 3 (#168, `.ai/specs/research/2026-12-15-local-runner-a02-measurement-3.md`) or measurement 5 (#173, `.ai/specs/research/2026-12-16-local-runner-a02-measurement-5.md`), which stay recorded as fails. Per the specs, results in passes mode are not pooled with single-pass results or across `n`, results with `local-system-v1`, `local-system-v2` and `local-system-v3` are not pooled, and results at different contexts are listed side by side, not pooled. Numbers only: this note names no machine, person, server product or model; setups are described by class, as in the spec's R1. The measured repository is a private pilot repository: the Pilot A rule texts and the proposal texts stay private, no file path or directory name of the pilot repository is named, and no text produced by the model is quoted.

**Result: FAIL.** Coverage 23.5% (1 found, 6 partial, 10 missed); noise 45.5% (20 of 44 proposals). Pass bar: coverage ≥ 70% and noise ≤ 30% (D18); met on neither measure.

## Method

As pre-registered in #179, identical scoring to #161, #164, #168, #171 and #173, same method as `.ai/specs/research/a02-blind-test-rubric.md`:

- **Baseline:** the 17 owner-reviewed rules of Pilot A, plus 1 owner-added rule scored separately.
- **Scoring:** found / partial (0.5) / missed, by meaning; one proposal covers at most one baseline rule; coverage = (found + 0.5 × partial) / 17; proposals without a counterpart are classed as worth keeping or noise (code shape, platitude, error, duplicate); noise = noise proposals / all proposals.
- **Added for passes mode (#179):** proposals are scored after invariantly's own merge (exact duplicates already removed with `statement-repeated`); a near-duplicate of an earlier proposal counts as noise (duplicate); coverage and noise are computed over the merged output of the whole run, not per pass.
- **Pass bar (D18, unchanged):** coverage ≥ 70% **and** noise ≤ 30%.
- **Judged by the owner** against the private baseline on 2026-12-16, strict reading (approved by the owner); only the numbers go to the repository. One output, so label shuffling does not apply (stated in #164, #168, #171, #173 and #179).
- **One run.** Repeat rule, as pre-registered in #179 and applied to the whole run: the run may be repeated once, with the reason stated, only when the server or the machine fails. A pass that fails on the model side (`invalid-output`, `denied-tool`, `empty`, or `timeout` after a first reply) is part of the result, and nothing is repeated. The runner's own second final request under D38, per pass, is part of the one run, not a repeat.
- **CLI:** built from `main` at commit `5ce6a1867c84cb5410df4b2e1a5a916516f9be8f`.
- **Command:** `analyze --runner local --final-answer plain --context 32768 --timeout 30 --passes 12` (`--timeout` is per pass).
- **Input:** the blind copy of Pilot A used in #161, #164, #168, #171, #173 and in the `claude` runs 1 and 2 (no registry, no invariant markers, no git history): 1,468 files, about 11.6 MB. The blind-copy marker check was clean before the run.
- **Plan** (`plan-v1+975ee96dcfa5`, inspected with `--plan-only` before registration, nothing sent): 12 passes for 904 files (4.9 MiB); pass 1 documentation (112 files, 329 KiB), passes 2 to 12 source; each pass can read 48 to 49 KiB. The plan hash in the run's `promptVersion` equals the one printed by `--plan-only`.
- **Known limits, stated up front:** at most about 590 KiB of the 4.9 MiB planned can be read; dot-directories and the skipped categories are not planned; worst-case duration 12 × 30 min (6 h).

## Common setup

| Field | Value |
|---|---|
| Hardware class | a 24 GB Apple Silicon machine |
| Server | the same local OpenAI-compatible server as in #161, #164, #168, #171 and #173 (not named) |
| Model | the same as in #164, #168, #171 and #173: a reasoning model of about 20B parameters; model file about 12 GB |
| Loaded context | 32768 |
| `--context` / `--timeout` / `--passes` | 32768 / 30 min per pass / 12 |
| Final-answer mode | `plain` |
| Sampling parameters | none sent; the server's and model's defaults apply |
| Model reasoning | on, at the server's middle effort setting |
| `promptVersion` | `candidates-v3+529e7e6776cd+local-system-v3+047bd514d63c+local-pass-v1+e03e29813bc6+plan-v1+975ee96dcfa5` (as expected in #179) |

## Pre-checks (done before registration)

As listed in #179.

| Check | Result |
|---|---|
| Passes-mode run on a three-file repository, this exact build and setup, `--passes 2` | exit 0, 2 passes, 1 + 3 candidates, 57.5 s, valid output (2,653 bytes) |
| `--plan-only` on the blind copy | the plan above; reads the file tree, sends nothing |
| Synthetic request of 18,927 prompt tokens (same model and server; done for #164) | processed in 51 s |
| Worst-case wall time of 12 × 30 min | accepted in advance |

## The run

| Field | Value |
|---|---|
| Passes | 12: 1 documentation, 11 source |
| Pass status | 10 `ok` (returned candidates), 2 `empty` (`pass-failed` warnings) |
| Turns | 44 across all passes (2 to 7 per pass) |
| Bytes read | about 117 of about 583 KiB allowed across all passes (about 20%); mean about 10 KiB of 48–49 KiB per pass; largest single pass 27 KiB |
| Prompt tokens reported | up to 8,144 |
| Out-of-scope tool calls | 1 across the run, refused |
| D38 correction | **used in 2 passes, succeeded in both**; those 2 passes produced 11 of the 44 proposals |
| Proposals after invariantly's merge | 44 |
| Exact duplicates removed | 0 (no `statement-repeated` warning) |
| Pass time | shortest about 10 s, longest 1 min 37 s |
| Total time | about 12 min (sum of pass times from the progress log) |

The one allowed repeat was not used: the server and the machine did not fail.

### Per pass

Scopes are given only as pass numbers and kinds.

| Pass | Kind | Status | Proposals | KiB read | Turns | Correction used |
|---|---|---|---|---|---|---|
| 1 | documentation | ok | 5 | 5.6 | 3 | no |
| 2 | source | ok | 1 | 7.5 | 3 | no |
| 3 | source | ok | 4 | 27.0 | 6 | yes |
| 4 | source | empty | 0 | 0.8 | 2 | no |
| 5 | source | ok | 7 | 9.5 | 3 | yes |
| 6 | source | ok | 5 | 9.9 | 3 | no |
| 7 | source | ok | 6 | 12.1 | 3 | no |
| 8 | source | ok | 3 | 16.7 | 5 | no |
| 9 | source | ok | 4 | 4.8 | 3 | no |
| 10 | source | ok | 4 | 6.2 | 3 | no |
| 11 | source | ok | 5 | 16.1 | 7 | no |
| 12 | source | empty | 0 | 0.6 | 3 | no |
| **Total** | | 10 ok, 2 empty | **44** | **116.8** | **44** | **2** |

### Score

| Measure | Value |
|---|---|
| Proposals | 44 |
| Found / partial / missed | 1 / 6 / 10 |
| Coverage | **23.5%** (4 / 17) |
| Proposals matched to a baseline rule | 7 |
| Proposals without a counterpart | 37: 17 worth keeping, 20 noise (including 2 near-duplicates of an earlier proposal) |
| Noise | **45.5%** (20 / 44) |
| Owner-added rule | missed |
| **Result** | **FAIL** (neither coverage nor noise meets D18) |

## Comparison: earlier runs on the same copy

| Run | Mode | System message | Context | Proposals | Coverage | Noise |
|---|---|---|---|---|---|---|
| `claude` run 1 | — | — | — | — | 56% | 15% |
| `claude` run 2 | — | — | — | — | 79% | 8% |
| `local` measurement 1 (#161) | single pass | `local-system-v1` | 32768 | 0 | 0% | not defined |
| `local` measurement 2 (#164) | single pass | `local-system-v1` | 32768 | 0 | 0% | not defined |
| `local` measurement 3 (#168) | single pass | `local-system-v2` | 32768 | 0 | 0% | not defined |
| `local` measurement 4 (#171) | single pass | `local-system-v3` | 32768 | 7 | 5.9% | 42.9% |
| `local` measurement 5 (#173) | single pass | `local-system-v3` | 65536 | 11 | 11.8% | 45.5% |
| `local` measurement 6 (#179, this note) | `--passes 12` | `local-system-v3` | 32768 | 44 | 23.5% | 45.5% |

The `local` rows are listed side by side for reference only; passes-mode and single-pass results are not pooled, v1, v2 and v3 results are not pooled, and results at different contexts are not pooled.

## What this does and does not show

- **Directed passes roughly doubled coverage** compared with the single-pass measurements 4 and 5 (23.5% against 5.9% and 11.8%), and raised the number of proposals without a baseline counterpart judged worth keeping from 1–3 to 17. **Noise did not change** (45.5%, as in measurement 5).
- **The limit is still that the model ends exploration early.** Typically it read two files per pass, about a fifth of the allowed budget across the run (about 117 of about 583 KiB); the documentation pass read 5.6 KiB of about 49 KiB. In this run the limit was not the read budget.
- **The rules the baseline is mostly about were inside pass scopes but were not read.**
- **Two passes were empty** after the model looked at a single file (0.8 and 0.6 KiB read). Under #179 a model-side pass failure is part of the result.
- **The first measurement in which D38 was exercised.** The one correction was used in 2 passes and succeeded in both; those 2 passes produced 11 of the 44 proposals. Two corrections in one run is a small number: it shows the step works on this setup, not how often it is needed or how often it succeeds elsewhere.
- **The merge removed nothing:** 0 exact duplicates; 2 near-duplicates were kept by design and scored as noise.
- It is a statement about **one setup, one model, one run, one `n`**: one model on one 24 GB machine, with one server at context 32768, in `plain` mode, with `local-system-v3`, `local-pass-v1`, `plan-v1` and `n = 12`. Nothing is claimed about other models, servers, hardware or `n`.
- Nothing here says a local model cannot pass. No model has passed yet.

## Open points for the owner (not decided)

1. Ways to make the model read more of each pass's scope before it answers.
2. The opt-in file for the raw final answer, for diagnosis (carried over from measurements 2 to 5).

Each would change what is measured; a next model, setup, `n` or runner version is a new, separately pre-registered measurement, not a repeat of this one.
