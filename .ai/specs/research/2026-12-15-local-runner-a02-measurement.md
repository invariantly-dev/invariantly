# Local runner: A02 measurement of `analyze --runner local` (phase 2, step 7)

[DATA] 2026-12-15. Phase 2, step 7 of `.ai/specs/2026-12-15-local-runner.md` (*Measurement before any recommendation*), pre-registered on issue #161. Numbers only: this note names no machine, person, server product or model; setups are described by class, as in the spec's R1. The Pilot A rule texts stay private.

**Result: FAIL.** Coverage 0% (0 found, 0 partial, 17 missed); noise not defined (no proposals). Pass bar: coverage ≥ 70% and noise ≤ 30% (D18).

## Method

As pre-registered in #161, same method as `.ai/specs/research/a02-blind-test-rubric.md`:

- **Baseline:** the 17 owner-reviewed rules of Pilot A, plus 1 owner-added rule scored separately.
- **Scoring:** found / partial (0.5) / missed, by meaning; one proposal covers at most one baseline rule; coverage = (found + 0.5 × partial) / 17; noise = noise proposals / all proposals.
- **Pass bar (D18, unchanged):** coverage ≥ 70% **and** noise ≤ 30%.
- **One run.** A run that fails for a technical reason may be repeated once, with the reason stated.
- **Command:** `analyze --runner local` from the released CLI **0.0.15**, `--context 32768`, `--timeout 180`.
- **Server settings:** model reasoning off.
- **Input:** the blind copy of Pilot A used in runs 1 and 2 (no registry, no invariant markers, no git history): 1,468 files, about 11.6 MB.
- **Known limit, stated up front:** at `--context 32768` the runner reads about 51 KiB of the repository, so a fail may reflect the context window and not the model.

## Common setup

| Field | Value |
|---|---|
| Hardware class | a 24 GB Apple Silicon machine |
| Server | a local OpenAI-compatible server (one product, one version for both attempts; not named) |
| Loaded context | 32768 |
| `--context` / `--timeout` | 32768 / 180 min |
| Sampling parameters | none sent; the server's and model's defaults apply |
| Model reasoning | off |
| `promptVersion` | `candidates-v3+529e7e6776cd+local-system-v1+32dfa202e5c2` |

## Attempt 1: technical failure, not scored

- **Model:** a 4-bit quantized Qwen-class model of about 27B parameters; model file about 16 GB.
- **Turn 1:** 1 tool call; 15 of 51 KiB read; 1,196 prompt tokens reported; 30 s.
- **Turn 2:** the server answered HTTP `400`. Its log shows it ran out of GPU memory on the larger request.
- **Outcome:** exit `2`, 0 bytes on stdout, 1 min 10 s.

This is a technical failure under the pre-registration (the server could not process the request), so the one allowed repeat was used.

## Before the repeat

The setup was changed to a smaller model so that the model and the context fit in memory:

- **Model:** a Qwen-class coder model of about 7B parameters; model file about 8 GB.
- **Pre-checks on synthetic requests** (no repository content), all passed:

| Check | Result |
|---|---|
| One tool call | returned in 3.6 s |
| Schema-constrained answer (`response_format` `json_schema`) | valid, 4.2 s |
| A 24,652-token request | processed in 2 min 15 s |

## Attempt 2: the one allowed repeat, scored

| Field | Value |
|---|---|
| Exploration turns | 1 |
| Tool calls | 0 |
| Bytes read | 0 of 51 KiB |
| Prompt tokens reported | 1,321 |
| Final answer | valid, with no candidates |
| Exit | `1` (`the model returned no candidate rules`) |
| Wall time | 1 min 55 s |

### Score

| Measure | Value |
|---|---|
| Proposals | 0 |
| Found / partial / missed | 0 / 0 / 17 |
| Coverage | **0%** |
| Noise | not defined (no proposals) |
| Owner-added rule | missed |
| **Result** | **FAIL** |

## After the measurement, outside the blind copy

Not part of the score; recorded to tell the model from the repository.

- **Small model, three-file repository** (after the measurement): also no tool call and no candidates, 1 min 07 s.
- **Large model, same three-file repository** (earlier the same day, reasoning off): finished in 7 min 59 s with 3 candidates, 5 turns, 5 of 51 KiB read.
- **Large model, same repository, one earlier run:** failed after 11 min 26 s because the server returned the answer in the reasoning field; fixed on `main` by PR #160 (the runner now reads the final answer from `reasoning_content` when `content` is empty).

## Comparison: the `claude` runner on the same copy

| Run | Coverage | Noise |
|---|---|---|
| `claude` run 1 | 56% | 15% |
| `claude` run 2 | 79% | 8% |
| `local`, attempt 2 | 0% | not defined |

## What this does and does not show

- It is a statement about **two models on one 24 GB machine**, with one server at one context, not about local models in general, the server, or the runner on other hardware.
- The larger model could explore (it made a tool call and read files) but did not fit in memory with a realistic request.
- The smaller one fit but did not use the tools with the full prompt, so it read nothing and proposed nothing.
- Nothing here says a local model cannot pass. No model has passed yet.
- A single synthetic tool call did not predict behaviour in the runner's loop: the smaller model answered the synthetic tool-call check, then made no tool call with the real prompt.

## Lessons for the next measurement

Before a run on the blind copy, require:

1. a full `analyze --runner local` run on a small throwaway repository that makes at least one tool call and returns candidates; and
2. a synthetic request close to `--context` that the server processes.

A next model is a new, separately pre-registered measurement, not a repeat of this one.
