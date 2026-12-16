# Local runner: A02 measurement 5 of `analyze --runner local --final-answer plain` with `local-system-v3` at context 65536 (phase 2, step 7)

[DATA] 2026-12-16. Phase 2, step 7 of `.ai/specs/2026-12-15-local-runner.md` (*Measurement before any recommendation*), separately pre-registered on issue #173. A new measurement at a larger context: the same CLI build, model, server, final-answer mode and runner prompt (`local-system-v3`) as measurement 4 (#171, `.ai/specs/research/2026-12-16-local-runner-a02-measurement-4.md`), so the only intended difference is the context (65536 instead of 32768). It is not a repeat of measurement 4, nor of measurement 1 (#161, `.ai/specs/research/2026-12-15-local-runner-a02-measurement.md`), measurement 2 (#164, `.ai/specs/research/2026-12-15-local-runner-a02-measurement-2.md`) or measurement 3 (#168, `.ai/specs/research/2026-12-15-local-runner-a02-measurement-3.md`), which stay recorded as fails. Per the spec, results with `local-system-v1`, `local-system-v2` and `local-system-v3` are not pooled, and results at different contexts are listed side by side, not pooled. Numbers only: this note names no machine, person, server product or model; setups are described by class, as in the spec's R1. The Pilot A rule texts stay private, no file path of the pilot repository is named, and no text produced by the model is quoted.

**Result: FAIL.** Coverage 11.8% (1 found, 2 partial, 14 missed); noise 45.5% (5 of 11 proposals). Pass bar: coverage ≥ 70% and noise ≤ 30% (D18); met on neither measure.

## Method

As pre-registered in #173, identical scoring to #161, #164, #168 and #171, same method as `.ai/specs/research/a02-blind-test-rubric.md`:

- **Baseline:** the 17 owner-reviewed rules of Pilot A, plus 1 owner-added rule scored separately.
- **Scoring:** found / partial (0.5) / missed, by meaning; one proposal covers at most one baseline rule; coverage = (found + 0.5 × partial) / 17; proposals without a counterpart are classed as worth keeping or noise (code shape, platitude, error, duplicate); noise = noise proposals / all proposals.
- **Pass bar (D18, unchanged):** coverage ≥ 70% **and** noise ≤ 30%.
- **Judged by the owner** against the private baseline on 2026-12-16, strict reading (approved by the owner); only the numbers go to the repository. One output, so label shuffling does not apply (stated in #164, #168, #171 and #173).
- **One run.** Repeat rule, as pre-registered in #173: the run may be repeated once, with the reason stated, only when the server or the machine fails (out of memory, a server error, the timeout). A final answer that is refused (not valid JSON, schema-invalid, cut off, or with no candidates) is a result of this setup and is not repeated. The runner's own second final request under D38 is part of the one run, not a repeat.
- **CLI:** built from `main` at commit `b855d497303f9e9a96c43502e627d4bb2be12aac` (the same build as measurement 4).
- **Command:** `analyze --runner local --final-answer plain --context 65536 --timeout 180`.
- **Input:** the blind copy of Pilot A used in #161, #164, #168, #171 and in the `claude` runs 1 and 2 (no registry, no invariant markers, no git history): 1,468 files, about 11.6 MB. The blind-copy marker check was clean before the run.
- **Known limits, stated up front:** at `--context 65536` the runner reads about 110 KiB of the repository (the remaining-budget lines count against the read budget); the model's reasoning and its answer share the final reserve, a quarter of the context: 16,384 tokens.

## Common setup

| Field | Value |
|---|---|
| Hardware class | a 24 GB Apple Silicon machine |
| Server | the same local OpenAI-compatible server as in #161, #164, #168 and #171 (not named) |
| Model | the same as in #164, #168 and #171: a reasoning model of about 20B parameters; model file about 12 GB |
| Loaded context | 65536 |
| `--context` / `--timeout` | 65536 / 180 min |
| Final-answer mode | `plain` |
| Sampling parameters | none sent; the server's and model's defaults apply |
| Model reasoning | on, at the server's middle effort setting |
| `promptVersion` | `candidates-v3+529e7e6776cd+local-system-v3+047bd514d63c` (as expected in #173) |

## Pre-checks (done before registration, outside the blind copy)

All at loaded context 65536.

| Check | Result |
|---|---|
| Full run on a three-file repository, this exact build and setup | exit 0, 5 turns, 4 tool calls, 3 of 110 KiB read, a valid non-empty result (1,689 bytes), 1 min 38 s; the D38 correction was not needed |
| Synthetic request of 48,474 prompt tokens (same model and server) | processed in 3 min 03 s, answered correctly, no memory error |

## The run

| Field | Value |
|---|---|
| Exploration turns | 9 (the 9th carried no tool call, so the model itself ended exploration) |
| Tool calls | 8 |
| Bytes read | 30 of 110 KiB (read budget not used up) |
| Prompt tokens reported | up to 9,029 |
| Exploration time | 45 s |
| Final answer | about 1 min 47 s; the first final answer was valid |
| D38 correction | **not used** (no `final answer refused (...); asking once more` line) |
| Exit | `0` |
| Bytes on stdout | 5,413 |
| Warnings | none |
| Wall time | 2 min 32 s |

The one allowed repeat was not used: the server and the machine did not fail.

### Score

| Measure | Value |
|---|---|
| Proposals | 11 |
| Found / partial / missed | 1 / 2 / 14 |
| Coverage | **11.8%** (2 / 17) |
| Proposals without a counterpart | 8: 3 worth keeping, 5 noise (3 code shape, 2 statements of product scope rather than testable promises) |
| Noise | **45.5%** (5 / 11) |
| Owner-added rule | missed |
| **Result** | **FAIL** (neither coverage nor noise meets D18) |

## What the output looked like

Described by shape only; no proposal text is quoted.

- 7 of the 11 proposals were of kind `documented` and 4 `code-only` (measurement 4: 0 of 7 `documented`).
- The run read 30 KiB of a read budget of about 110 KiB, in a repository of about 11.6 MB. The model ended exploration itself, with budget left.

## Comparison: earlier runs on the same copy

| Run | System message | Context | Coverage | Noise |
|---|---|---|---|---|
| `claude` run 1 | — | — | 56% | 15% |
| `claude` run 2 | — | — | 79% | 8% |
| `local` measurement 1 (#161) | `local-system-v1` | 32768 | 0% | not defined |
| `local` measurement 2 (#164) | `local-system-v1` | 32768 | 0% | not defined |
| `local` measurement 3 (#168) | `local-system-v2` | 32768 | 0% | not defined |
| `local` measurement 4 (#171) | `local-system-v3` | 32768 | 5.9% | 42.9% |
| `local` measurement 5 (#173, this note) | `local-system-v3` | 65536 | 11.8% | 45.5% |

The `local` rows are listed side by side for reference only; v1, v2 and v3 results are not pooled, and results at different contexts are not pooled.

## What this does and does not show

- **The larger context was not used.** The read budget more than doubled (50 to 110 KiB), but the model stopped reading at 30 KiB. In this run the limit was the model ending exploration early, not the read budget and not memory.
- 7 of the 11 proposals were `documented` (measurement 4: 0 of 7), 4 `code-only`. The difference between measurements 4 and 5 is at least as consistent with run-to-run variation in which files the model opens as with an effect of the context.
- It is a statement about **one setup, one model, one run**: one model on one 24 GB machine, with one server at one context, in `plain` mode, with `local-system-v3`. Nothing is claimed about other models, servers or hardware. Results at different contexts are listed side by side, not pooled.
- **It again says nothing about whether D38 helps.** The correction was not used: the first final answer was valid.
- Nothing here says a local model cannot pass. No model has passed yet.

## Open points for the owner (not decided)

1. Several directed passes over the repository, each with its own scope and budget (the spec's *Context management* follow-up).
2. The opt-in file for the raw final answer, for diagnosis (carried over from measurements 2, 3 and 4).

Each would change what is measured; a next model, setup or runner version is a new, separately pre-registered measurement, not a repeat of this one.
