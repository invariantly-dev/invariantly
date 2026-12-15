# Local runner: A02 measurement 3 of `analyze --runner local --final-answer plain` with `local-system-v2` (phase 2, step 7)

[DATA] 2026-12-15. Phase 2, step 7 of `.ai/specs/2026-12-15-local-runner.md` (*Measurement before any recommendation*), separately pre-registered on issue #168. A new measurement after the explicit hand-over to the final answer (PR #166, system message `local-system-v2`). It is not a repeat of measurement 1 (#161, `.ai/specs/research/2026-12-15-local-runner-a02-measurement.md`) or measurement 2 (#164, `.ai/specs/research/2026-12-15-local-runner-a02-measurement-2.md`), which stay recorded as fails. Model and server settings are the same as in measurement 2, so the only intended difference is the runner version. Per the spec, results with `local-system-v1` and `local-system-v2` are not pooled. Numbers only: this note names no machine, person, server product or model; setups are described by class, as in the spec's R1. The Pilot A rule texts stay private, and no text produced by the model is quoted.

**Result: FAIL.** Coverage 0% (0 found, 0 partial, 17 missed); noise not defined (no proposals). Pass bar: coverage ≥ 70% and noise ≤ 30% (D18).

## Method

As pre-registered in #168, identical scoring to #161 and #164, same method as `.ai/specs/research/a02-blind-test-rubric.md`:

- **Baseline:** the 17 owner-reviewed rules of Pilot A, plus 1 owner-added rule scored separately.
- **Scoring:** found / partial (0.5) / missed, by meaning; one proposal covers at most one baseline rule; coverage = (found + 0.5 × partial) / 17; noise = noise proposals / all proposals.
- **Pass bar (D18, unchanged):** coverage ≥ 70% **and** noise ≤ 30%.
- **Judged by the owner** against the private baseline; only the numbers go to the repository. One output, so label shuffling does not apply (stated in #164 and #168).
- **One run.** Repeat rule, as pre-registered in #168: the run may be repeated once, with the reason stated, only when the server or the machine fails (out of memory, a server error, the timeout). A final answer that is refused (not valid JSON, schema-invalid, cut off, or with no candidates) is a result of this setup and is not repeated.
- **CLI:** built from `main` at commit `b1a271dab9e8da67216346cc76a2abd2369a7583`.
- **Command:** `analyze --runner local --final-answer plain --context 32768 --timeout 180`.
- **Input:** the blind copy of Pilot A used in #161, #164 and in the `claude` runs 1 and 2 (no registry, no invariant markers, no git history): 1,468 files, about 11.6 MB. The blind-copy marker check was clean before the run.
- **Known limits, stated up front:** at `--context 32768` the runner reads about 50 KiB of the repository (the remaining-budget lines now count against the read budget); the model's reasoning and its answer share the final reserve of 8,192 tokens.

## Common setup

| Field | Value |
|---|---|
| Hardware class | a 24 GB Apple Silicon machine |
| Server | the same local OpenAI-compatible server as in #161 and #164 (not named) |
| Model | the same as in #164: a reasoning model of about 20B parameters; model file about 12 GB |
| Loaded context | 32768 |
| `--context` / `--timeout` | 32768 / 180 min |
| Final-answer mode | `plain` |
| Sampling parameters | none sent; the server's and model's defaults apply |
| Model reasoning | on, at the server's middle effort setting |
| `promptVersion` | `candidates-v3+529e7e6776cd+local-system-v2+e5b564e149f7` |

## Pre-checks (done before registration, outside the blind copy)

| Check | Result |
|---|---|
| Full run on a three-file repository, this exact build and setup | exit 0, 5 turns, 4 tool calls, 3 of 50 KiB read, 3 candidates, 1 min 13 s, `promptVersion` as above |
| Synthetic request of 18,927 prompt tokens (same model and server; done for #164) | processed in 51 s |

## The run

| Field | Value |
|---|---|
| Exploration turns | 8 (the 8th carried no tool call, so exploration ended before the read budget was used up) |
| Tool calls | 7 |
| Bytes read | 34 of 50 KiB |
| Prompt tokens reported | up to 11,603 during exploration; 11,680 in the final request |
| Exploration time | 1 min 08 s |
| Final answer | about 33 s; refused: "the model's answer could not be used (not valid JSON)" |
| Exit | `1` |
| Bytes on stdout | 0 |
| Wall time | 1 min 41 s |

No repeat was used: under the rule pre-registered in #168, a refused final answer is a result of this setup and is not repeated.

### Score

| Measure | Value |
|---|---|
| Proposals | 0 |
| Found / partial / missed | 0 / 0 / 17 |
| Coverage | **0%** |
| Noise | not defined (no proposals) |
| Owner-added rule | missed |
| **Result** | **FAIL** |

## Kind of fault

Known from the server's log on the owner's machine; the log is private and is not quoted here. In the final request, which carries no tools and whose text says no tool is available, the model again attempted a tool call instead of answering. The server returned that attempt as plain text in `content`, which is not JSON, so invariantly refused it.

This is the same kind of fault as in measurement 2. The explicit hand-over of PR #166 (`local-system-v2`) therefore did not remove it for this setup. One difference from measurement 2: the read budget was not used up (34 of 50 KiB) when exploration ended; the model itself stopped calling tools, and was then told that no tool is available.

## Comparison: earlier runs on the same copy

| Run | System message | Coverage | Noise |
|---|---|---|---|
| `claude` run 1 | — | 56% | 15% |
| `claude` run 2 | — | 79% | 8% |
| `local` measurement 1 (#161) | `local-system-v1` | 0% | not defined |
| `local` measurement 2 (#164) | `local-system-v1` | 0% | not defined |
| `local` measurement 3 (#168, this note) | `local-system-v2` | 0% | not defined |

The `local` rows are listed side by side for reference only; v1 and v2 results are not pooled.

## What this does and does not show

- It is a statement about **one setup, one model, one run**: one model on one 24 GB machine, with one server at one context, in `plain` mode, with `local-system-v2`. Nothing is claimed about other models, servers or hardware.
- It is the first and only `local-system-v2` result. It is not pooled with the two `local-system-v1` results.
- With this setup, exploration worked: the model used the tools, stopped on its own and reached the final request in about a minute; on a three-file repository the same build and setup returned valid candidates.
- On the real repository the `plain` final answer was again not valid JSON, for the same kind of reason as in measurement 2: the model attempted a tool call in a request that declares no tools and says none is available.
- The hand-over change does not remove that fault for this model and setup. Whether it helps other models is not measured.
- Nothing here says a local model cannot pass. No model has passed yet.

## Open points for the owner (not decided)

Carried over from measurement 2; points 2 and 4 of that note (sending the last reply's text back, an explicit hand-over) shipped as `local-system-v2` and are what this measurement tested.

1. An opt-in way to save the raw final answer to a file the user names, for diagnosis, so that a refused answer can be inspected without the server's log.
2. A larger context on larger hardware.

Each would change what is measured; a next model or setup is a new, separately pre-registered measurement, not a repeat of this one.
