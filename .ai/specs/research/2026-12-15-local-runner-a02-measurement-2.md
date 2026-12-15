# Local runner: A02 measurement 2 of `analyze --runner local --final-answer plain` (phase 2, step 7)

[DATA] 2026-12-15. Phase 2, step 7 of `.ai/specs/2026-12-15-local-runner.md` (*Measurement before any recommendation*), separately pre-registered on issue #164. A different setup from measurement 1 (#161, `.ai/specs/research/2026-12-15-local-runner-a02-measurement.md`), which stays recorded as a fail; this is not a repeat of it. Numbers only: this note names no machine, person, server product or model; setups are described by class, as in the spec's R1. The Pilot A rule texts stay private.

**Result: FAIL.** Coverage 0% (0 found, 0 partial, 17 missed); noise not defined (no proposals). Pass bar: coverage ≥ 70% and noise ≤ 30% (D18).

## Method

As pre-registered in #164, identical scoring to #161, same method as `.ai/specs/research/a02-blind-test-rubric.md`:

- **Baseline:** the 17 owner-reviewed rules of Pilot A, plus 1 owner-added rule scored separately.
- **Scoring:** found / partial (0.5) / missed, by meaning; one proposal covers at most one baseline rule; coverage = (found + 0.5 × partial) / 17; noise = noise proposals / all proposals.
- **Pass bar (D18, unchanged):** coverage ≥ 70% **and** noise ≤ 30%.
- **Judged by the owner.** One output, so label shuffling does not apply (stated in #164).
- **One run.** A run that fails for a technical reason may be repeated once, with the reason stated. A final answer cut off by the limit (exit 1) counts as a result of this setup, not as a technical failure.
- **CLI:** built from `main` at commit `2a8ecc9e4404b59585743fb708426d66005a3a5a` (`--final-answer` is not in a release yet).
- **Command:** `analyze --runner local --final-answer plain --context 32768 --timeout 180`.
- **Input:** the blind copy of Pilot A used in #161 and in the `claude` runs 1 and 2 (no registry, no invariant markers, no git history): 1,468 files, about 11.6 MB.
- **Known limits, stated up front:** at `--context 32768` the runner reads about 51 KiB of the repository; the model's reasoning and its answer share the final reserve of 8,192 tokens.

## Common setup

| Field | Value |
|---|---|
| Hardware class | a 24 GB Apple Silicon machine |
| Server | the same local OpenAI-compatible server as in #161 (one product, one version for both attempts; not named) |
| Model | a reasoning model of about 20B parameters; model file about 12 GB |
| Loaded context | 32768 |
| `--context` / `--timeout` | 32768 / 180 min |
| Final-answer mode | `plain` |
| Sampling parameters | none sent; the server's and model's defaults apply |
| Model reasoning | on, at the server's middle effort setting |
| `promptVersion` | `candidates-v3+529e7e6776cd+local-system-v1+32dfa202e5c2` |

## Pre-checks (done before registration, outside the blind copy)

As required by the lessons of measurement 1, all passed:

| Check | Result |
|---|---|
| Full run on a three-file repository, this exact setup | exit 0, 5 turns, 4 tool calls, 3 of 51 KiB read, 3 candidates, 1 min 58 s |
| The same, at the server's highest effort setting | exit 0, 10 turns, 5 candidates, 12 min 08 s |
| The same model in the default `schema` mode | no candidates |
| Synthetic request of 18,927 prompt tokens | processed in 51 s |

## Attempt 1

| Field | Value |
|---|---|
| Exploration turns | 8 |
| Tool calls | 7 |
| Bytes read | 22 of 51 KiB |
| Prompt tokens reported | up to 8,151 |
| Final answer requested after | 44 s |
| Final answer | refused: not valid JSON (not reported as cut off) |
| Exit | `1` |
| Bytes on stdout | 0 |
| Wall time | 1 min 13 s |

The one allowed repeat was used, with the same build, command and settings.

## Attempt 2: the one allowed repeat

| Field | Value |
|---|---|
| Exploration turns | 10 |
| Tool calls | 10 |
| Bytes read | 51 of 51 KiB (read budget used up) |
| Prompt tokens reported | up to 15,715 |
| Final answer requested after | 1 min 23 s |
| Final answer | refused: not valid JSON |
| Exit | `1` |
| Bytes on stdout | 0 |
| Wall time | 2 min 08 s |

### Score

| Measure | Value |
|---|---|
| Proposals | 0 |
| Found / partial / missed | 0 / 0 / 17 |
| Coverage | **0%** |
| Noise | not defined (no proposals) |
| Owner-added rule | missed |
| **Result** | **FAIL** |

Attempt 1 would score the same: it produced no proposals either.

## Comparison: earlier runs on the same copy

| Run | Coverage | Noise |
|---|---|---|
| `claude` run 1 | 56% | 15% |
| `claude` run 2 | 79% | 8% |
| `local` measurement 1 (#161) | 0% | not defined |
| `local` measurement 2 (#164, this note) | 0% | not defined |

## What this does and does not show

- It is a statement about **one model on one 24 GB machine**, with one server at one context and in `plain` mode, not about local models in general, the server, or the runner on other hardware.
- With this setup, exploration worked and was fast: attempt 2 used the whole read budget in under 90 s, and on a three-file repository the same setup returned valid candidates.
- On the real repository the `plain` final answer was not valid JSON, twice.
- The server's log shows the kind of fault in attempt 2: in its reply to the final request, which declares no tools, the model tried to call a tool again (to read more lines for its evidence), and the server returned that attempt as plain text in `content`, which is not JSON. The model's reasoning in that reply already listed about ten candidate rules. The read budget had been used up, so the runner moved to the final request; the model was not told clearly that exploration was over. This points at the runner's hand-over to the final answer, not only at the model: in `schema` mode the server-enforced format hides the same situation.
- Three models on one 24 GB machine have now failed, each for a different reason: memory (measurement 1, attempt 1), no tool use (measurement 1, attempt 2), an invalid final answer (this measurement).
- Nothing here says a local model cannot pass. No model has passed yet.

## Open points for the owner (not decided)

1. An opt-in way to save the raw final answer to a file the user names, for diagnosis, so that a refused answer can be inspected.
2. Sending the text of the last exploration reply back in the final request (already an open question in the spec, *The agent loop*, step 6).
3. A larger context on larger hardware.
4. Make the hand-over to the final answer explicit: tell the model in the final request that tools are no longer available and it must answer now, and warn it before the read budget runs out. A spec change with a new system-message version (after `local-system-v1`) and its own measurement.

Each would change what is measured; a next model or setup is a new, separately pre-registered measurement, not a repeat of this one.
