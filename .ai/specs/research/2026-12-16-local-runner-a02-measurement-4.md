# Local runner: A02 measurement 4 of `analyze --runner local --final-answer plain` with `local-system-v3` (phase 2, step 7)

[DATA] 2026-12-16. Phase 2, step 7 of `.ai/specs/2026-12-15-local-runner.md` (*Measurement before any recommendation*), separately pre-registered on issue #171. A new measurement after the one-correction change (PR #170, owner decision D38, system message `local-system-v3`). It is not a repeat of measurement 1 (#161, `.ai/specs/research/2026-12-15-local-runner-a02-measurement.md`), measurement 2 (#164, `.ai/specs/research/2026-12-15-local-runner-a02-measurement-2.md`) or measurement 3 (#168, `.ai/specs/research/2026-12-15-local-runner-a02-measurement-3.md`), which stay recorded as fails. Model and server settings are the same as in measurements 2 and 3, so the only intended difference is the runner version. Per the spec, results with `local-system-v1`, `local-system-v2` and `local-system-v3` are not pooled. Numbers only: this note names no machine, person, server product or model; setups are described by class, as in the spec's R1. The Pilot A rule texts stay private, no file path of the pilot repository is named, and no text produced by the model is quoted.

**Result: FAIL**, but the first measurement with a usable output. Coverage 5.9% (1 found, 0 partial, 16 missed); noise 42.9% (3 of 7 proposals). Pass bar: coverage ≥ 70% and noise ≤ 30% (D18); met on neither measure.

## Method

As pre-registered in #171, identical scoring to #161, #164 and #168, same method as `.ai/specs/research/a02-blind-test-rubric.md`:

- **Baseline:** the 17 owner-reviewed rules of Pilot A, plus 1 owner-added rule scored separately.
- **Scoring:** found / partial (0.5) / missed, by meaning; one proposal covers at most one baseline rule; coverage = (found + 0.5 × partial) / 17; proposals without a counterpart are classed as worth keeping or noise (code shape, platitude, error, duplicate); noise = noise proposals / all proposals.
- **Pass bar (D18, unchanged):** coverage ≥ 70% **and** noise ≤ 30%.
- **Judged by the owner** against the private baseline on 2026-12-16, strict reading (approved by the owner); only the numbers go to the repository. One output, so label shuffling does not apply (stated in #164, #168 and #171).
- **One run.** Repeat rule, as pre-registered in #171: the run may be repeated once, with the reason stated, only when the server or the machine fails (out of memory, a server error, the timeout). A final answer that is refused (not valid JSON, schema-invalid, cut off, or with no candidates) is a result of this setup and is not repeated. The runner's own second final request under D38 is part of the one run, not a repeat.
- **CLI:** built from `main` at commit `b855d497303f9e9a96c43502e627d4bb2be12aac`.
- **Command:** `analyze --runner local --final-answer plain --context 32768 --timeout 180`.
- **Input:** the blind copy of Pilot A used in #161, #164, #168 and in the `claude` runs 1 and 2 (no registry, no invariant markers, no git history): 1,468 files, about 11.6 MB. The blind-copy marker check was clean before the run.
- **Known limits, stated up front:** at `--context 32768` the runner reads about 50 KiB of the repository (the remaining-budget lines count against the read budget); the model's reasoning and its answer share the final reserve of 8,192 tokens.

## Common setup

| Field | Value |
|---|---|
| Hardware class | a 24 GB Apple Silicon machine |
| Server | the same local OpenAI-compatible server as in #161, #164 and #168 (not named) |
| Model | the same as in #164 and #168: a reasoning model of about 20B parameters; model file about 12 GB |
| Loaded context | 32768 |
| `--context` / `--timeout` | 32768 / 180 min |
| Final-answer mode | `plain` |
| Sampling parameters | none sent; the server's and model's defaults apply |
| Model reasoning | on, at the server's middle effort setting |
| `promptVersion` | `candidates-v3+529e7e6776cd+local-system-v3+047bd514d63c` (as expected in #171) |

## Pre-checks (done before registration, outside the blind copy)

| Check | Result |
|---|---|
| Full run on a three-file repository, this exact build and setup | exit 0, 5 turns, 4 tool calls, 3 of 50 KiB read, a valid non-empty result (1,446 bytes), 1 min 54 s; the D38 correction was not needed |
| Synthetic request of 18,927 prompt tokens (same model and server; done for #164) | processed in 51 s |

## The run

| Field | Value |
|---|---|
| Exploration turns | 7 |
| Tool calls | 7 |
| Bytes read | 50 of 50 KiB (read budget used up) |
| Prompt tokens reported | up to 14,892 |
| Exploration time | 1 min 01 s |
| Final answer | about 2 min 06 s; the first final answer was valid |
| D38 correction | **not used** (no `final answer refused (...); asking once more` line) |
| Exit | `0` |
| Bytes on stdout | 5,190 |
| Warnings | none |
| Wall time | 3 min 07 s |

The one allowed repeat was not used: the server and the machine did not fail.

### Score

| Measure | Value |
|---|---|
| Proposals | 7 |
| Found / partial / missed | 1 / 0 / 16 |
| Coverage | **5.9%** (1 / 17) |
| Proposals without a counterpart | 6: 3 worth keeping, 3 noise (code shape) |
| Noise | **42.9%** (3 / 7) |
| Owner-added rule | missed |
| **Result** | **FAIL** (neither coverage nor noise meets D18) |

## What the output looked like

Described by shape only; no proposal text is quoted.

- All 7 proposals were of kind `code-only`, and all came from two source files. None came from documentation.
- The `lens` values in the answer were a running number from 1 to 7, not lenses.
- The run read 50 KiB of a repository of about 11.6 MB, and the read budget was used up. At this context, the read budget, not the answer format, is the visible limit in this run.

## Comparison: earlier runs on the same copy

| Run | System message | Coverage | Noise |
|---|---|---|---|
| `claude` run 1 | — | 56% | 15% |
| `claude` run 2 | — | 79% | 8% |
| `local` measurement 1 (#161) | `local-system-v1` | 0% | not defined |
| `local` measurement 2 (#164) | `local-system-v1` | 0% | not defined |
| `local` measurement 3 (#168) | `local-system-v2` | 0% | not defined |
| `local` measurement 4 (#171, this note) | `local-system-v3` | 5.9% | 42.9% |

The `local` rows are listed side by side for reference only; v1, v2 and v3 results are not pooled.

## What this does and does not show

- It is a statement about **one setup, one model, one run**: one model on one 24 GB machine, with one server at one context, in `plain` mode, with `local-system-v3`. Nothing is claimed about other models, servers or hardware. It is not pooled with the v1 and v2 results.
- **It says nothing about whether D38 helps.** The correction was not used: the first final answer was valid. That valid first answer may be run-to-run variation rather than an effect of the version change.
- The technical path now works end to end on the real repository for this setup: exploration, the final request, validation and output, with exit `0` and no warnings.
- The answer covered very little of the repository: 7 `code-only` proposals from two source files, nothing from documentation, after reading 50 KiB of about 11.6 MB. At this context the read budget is the visible limit.
- Nothing here says a local model cannot pass. No model has passed yet.

## Open points for the owner (not decided)

1. Reading the repository in several separate passes, so that a small window covers more of it (the spec's *Context management* follow-up).
2. A larger context on larger hardware.
3. The opt-in file for the raw final answer, for diagnosis (carried over from measurements 2 and 3).

Each would change what is measured; a next model, setup or runner version is a new, separately pre-registered measurement, not a repeat of this one.
