# Local runner: by-hand check against the maintainer's own server (step 5)

[DATA] 2026-12-15. Implementation Plan step 5 of `.ai/specs/2026-12-15-local-runner.md` (*Phase 1*), for the maintainer's own server from R1 only. Numbers only: this note names no machine, person, server product or model beyond what the spec's R1 already says.

## Setup
- The setup of R1: a 24 GB Apple Silicon machine, a 2-bit quantized Qwen-class model, 32K context, a local server that requires an API key (sent through `INVARIANTLY_LOCAL_API_KEY`, D36).
- Requests on `/v1/chat/completions`, non-streaming.
- Times are wall-clock per request, rounded.

## Single requests

| # | Request | Result |
|---|---|---|
| H1 | Small request without tools | about 15 s; 59 prompt tokens, 29 completion tokens |
| H2 | Small request with one tool | about 16 s; `finish_reason` `tool_calls` |
| H3 | First exploration request: the real `candidates-v3` prompt and the three tools | about 30 s; 1,115 prompt tokens; **two tool calls in one reply although `parallel_tool_calls` was `false`** |
| H4 | Final request without `tools` after a tool call, with `response_format` `json_schema` | accepted; about 103 s; 1,176 prompt tokens, 366 completion tokens of which 235 reasoning; valid JSON matching the schema |

## Observations
- `usage.prompt_tokens` reports totals.
- Cached tokens were reported as 0 on every request.
- Reasoning arrives in a separate field, not in `content`.
- Generation speed of the order of 4 tokens per second.

## Full run
- `invariantly analyze --runner local` on a tiny repository, CLI built at `105996b`.
- With `--timeout 30`: the job hit the timeout.
- With `--timeout 120`: exit `0` after 24 min 57 s; 4 candidates; no warnings.

## What this means for the spec's step 5 checks

| Check (step 5) | On this server |
|---|---|
| Tool calls on `/v1/chat/completions` | work (H2, H3) |
| `response_format` `json_schema` | accepted; output valid against the schema (H4) |
| Final request without `tools` after tool calls | accepted (H4); the `tool_choice: "none"` fallback is not needed here |
| `usage.prompt_tokens` reports totals on a warm cache | reports totals; the server reported 0 cached tokens on every request, so a warm cache was never observed as such |
| The server's default output-token cap | **not checked** |

H3 confirms R2 point 4 (*expect several tool calls in one reply even with `parallel_tool_calls: false`*) on this server as well.

## Not checked
- The server's default output-token cap.
- The four researched servers (R2): none was run.
