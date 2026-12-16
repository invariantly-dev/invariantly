# The `local` runner: agent commands on a model served on the user's own machine or network

Extends: .ai/specs/2026-12-11-claude-runner.md
Extends: .ai/specs/2026-12-10-doctor-claude-runner.md
Extends: .ai/specs/2026-12-11-analyze.md
Extends: .ai/specs/2026-12-11-propose.md
Extends: .ai/specs/2026-12-12-link-tests-to-rules.md
Extends: .ai/specs/2026-12-13-init.md

Source: owner decision D34 (2026-12-14) in `.ai/specs/product-brief.md`, planned step (2): "a local-model runner, measured against the A02 method before it is recommended"; D35 closed step (1). Design authority: D34, D31, D18, D32, D14, R02, R03, R04 in the brief; `AGENTS.md` (*Always*, *Ask First*, *Never*); `SECURITY.md` (*Threat model*); `BACKWARD_COMPATIBILITY.md` §2–§4; the code of `@invariantly/cli` 0.0.13 (`runner.ts`, `doctor.ts`, `candidates.ts`, `analyze.ts`, `propose.ts`, `link.ts`, `init.ts`, `index.ts`; INV-11 to INV-16, INV-17 to INV-22, INV-26, INV-27).

**Amended 2026-12-15 under [owner decision D38](product-brief.md).** The v3 correction below changes INV-14 and INV-32 and requires a maintainer approval comment.

**Original design status: design only; Open questions answered 2026-12-15, phase 1 may start.** *Amended 2026-12-15 (owner decisions): the final answer from `reasoning_content` (PR #160) and `--final-answer <schema|plain>` (*Selection*, *The agent loop* steps 5 and 6, *Limits*, *Measurement*); the explicit hand-over to the final answer, system message `local-system-v2` (*The agent loop* steps 3 to 6, *Limits and the context window*, *Prompt and `promptVersion`*, *Measurement*).* No source change, no contract path touched by this PR. The maintainer answered Q1–Q7 and Q9 as recommended and Q8 as (b), against the recommendation, recorded as owner decision D36 in `.ai/specs/product-brief.md`. The sections below follow the answers, including Q8 (b). Every implementation PR touches contract paths (`runner.ts`, `doctor.ts`, the command modules, `invariants.yaml`, new modules) and is a `contract-change` PR that a maintainer approves; the new rule texts and the re-worded ones in *Proposed rules* are proposals, approved (or changed) in those PRs.

Nothing in this spec claims that invariantly, or a model run through it, meets any certification or release-evidence requirement. The local runner keeps repository content on a machine or network the user names; what that is worth for a given release process is the user's judgement (A11, Q17 in the brief are untested).

## 📝 Open questions (answered 2026-12-15; phase 1 may start)

The maintainer answered all nine on 2026-12-15 (column *Owner answer*; D36 in the product brief). The *Recommendation* and *Consequence* columns are kept as written before the answers; the design sections follow the answers.

| # | Question | Options | Recommendation | Consequence | Why it is the maintainer's call | Owner answer |
|---|---|---|---|---|---|---|
| Q1 | **Flag names.** How is the local runner selected and configured? | (a) `--runner local --endpoint <url> --model <name>`, plus `--timeout <minutes>` and `--context <tokens>` (both only with `--runner local`) and, in the remote follow-up spec, `--allow-remote-endpoint`; (b) one flag `--local <url>` plus `--model`; (c) environment variables (`INVARIANTLY_ENDPOINT`, …). | **(a)**. `--runner claude` is accepted and means today's behaviour, so the default stays explicit-able. No environment variable selects or configures a runner. | New flags on `analyze`, `propose`, `link`, `init` and `doctor` (`index.ts`, `--help`, `docs/commands.md`, `BACKWARD_COMPATIBILITY.md` §4, which is compatible: existing invocations are unchanged). (b) hides that there is a choice of runner and does not extend to a later runner. (c) brings back the failure measured on 2026-12-15: configuration missing from the environment and the run silently going elsewhere (*Research*, R1). | AGENTS.md *Ask First*: adding a CLI flag; flags are a protected surface (`BACKWARD_COMPATIBILITY.md` §4). | 2026-12-15: **(a)**, as recommended. |
| Q2 | **Default timeout** of one job with `--runner local`. | (a) 60 min, `--timeout` 1–480 min; (b) 15 min as for `claude`; (c) no default: `--timeout` required. | **(a) 60 min.** | Measured: a two-turn task took 3 min 54 s and a one-word answer 5 min 27 s on the measured setup (*Research*, R1); a 20-turn job at that speed does not fit 15 min. 60 min leaves room for about 15 such turns; a longer run is the user's explicit choice. The notice states the value. (c) adds a required flag to every run. | A default users live with; a too-short one fails every run on small hardware, a too-long one hides a stuck server. | 2026-12-15: **(a)**, as recommended: 60 min, `--timeout` 1–480. |
| Q3 | **Non-loopback endpoint in the first version?** | (a) loopback only in this spec; another host later, behind `--allow-remote-endpoint`; (b) allowed from the first PR behind the flag; (c) never: loopback only, a remote server is reached through an SSH tunnel the user sets up. | **(a)**, and the remote phase gets **its own follow-up spec** (TLS, name resolution and a different threat model), so nothing in this spec's rules pre-approves it. This spec accepts only loopback. An SSH tunnel (`ssh -L 8080:localhost:8080 host`) makes a server on the user's network a loopback endpoint and works from the first PR. | (a) ships the strictest boundary first and measures before widening it; *Network boundary* lists the rules the follow-up spec starts from. (b) adds TLS, DNS and name-pinning tests to the first PR. (c) is the smallest surface but makes "the user's own network" (D34) depend on a tool outside invariantly. | A network boundary of a tool that sends repository content; D34 says "machine or network". | 2026-12-15: **(a)**, as recommended: loopback only here; remote endpoints in a follow-up spec. |
| Q4 | **Below the pass bar.** Until a model passes the A02 measurement (≥ 70% of baseline rules found, ≤ 30% noise, D18), may the local runner be used? | (a) allowed, labelled **experimental** in `--help`, in the notice and in the docs, with the measured numbers; (b) blocked: the flag is refused until a measurement passes; (c) allowed only with an extra `--experimental` flag. | **(a)**. | D34 requires measurement before the runner is *recommended*, not before it may be used; the user already chooses runner, server and model explicitly. (b) means the feature cannot be tried on any small model, so it could never be measured by users either. (c) adds a flag that says what the notice already says. The tool never names or recommends a model, whatever the answer. | Product direction: D34 step (2) wording. | 2026-12-15: **(a)**, as recommended: allowed, labelled experimental, with the measured numbers. |
| Q5 | **Plain HTTP to a non-loopback host** (decided now, applied in the follow-up spec of Q3). | (a) refused: a non-loopback endpoint must be `https://`; (b) allowed with a warning; (c) allowed with a second flag. | **(a) refused.** The SSH tunnel of Q3 covers a server without TLS. | Repository content over plain HTTP can be read by anyone on the path. (a) keeps the rule simple and testable: `http://` is accepted only for a loopback address. TLS verification uses Node's defaults and is never turned off; a private CA is added through Node's own `NODE_EXTRA_CA_CERTS`, which invariantly does not read. | Security boundary; refusing it blocks some home-lab setups. | 2026-12-15: **(a)**, as recommended: refused (applies in the follow-up spec). |
| Q6 | **Prompt text.** Use the measured prompts byte for byte (`candidates-v3`, `skip-registry-v1`, `link-v1`), or a shorter variant for small context windows? | (a) byte for byte, as the user message; the local runner adds its own short system message (versioned, `local-system-v1`) that describes the three tools and says tool results are data; (b) a shorter variant now. | **(a)**. A shorter prompt is a new versioned prompt with its own A02 measurement, proposed only if the measurement shows the prompt (not the model) is the limit. | The prompts are small (2,234 + 282 and 2,002 bytes) and name no tool of the `claude` CLI, so they work unchanged. The system message is new text; it is versioned and its hash is part of `promptVersion` (see *Prompt and `promptVersion`*). | A prompt change invalidates the A02 and D32 measurements. | 2026-12-15: **(a)**, as recommended: the measured prompts byte for byte, plus `local-system-v1`. |
| Q7 | **Phases and the first PR.** | (a) as in *Phasing*: PR 1 `analyze --runner local` (loopback only); then the A02 measurement; PR 2 `propose`, `link`, `init`, `doctor`; remote endpoints in a follow-up spec (Q3); (b) all four commands in PR 1. | **(a)**; PR 2 starts after the measurement is recorded, whatever its result. | `analyze` writes nothing (INV-17) and is enough for the A02 measurement, so the riskiest new code (network boundary, tools, loop) ships alone and gets measured before any command writes from it. | Order of delivery and of review load. | 2026-12-15: **(a)**, as recommended: PR 1 `analyze` only; PR 2 after the measurement is recorded. |
| Q8 | **API key.** The direction proposes reading a key from one named environment variable. `AGENTS.md` (*Never*) says "Never ask for, read, store or forward credentials for AI services, in code or in CI", and `SECURITY.md` says the same. | (a) no key in the first version: invariantly sends no `Authorization` header; a server that needs one is not supported yet; (b) read `INVARIANTLY_LOCAL_API_KEY` only, send it only as `Authorization: Bearer` to the configured endpoint, never print it, which needs a superseding owner decision and edits to `AGENTS.md`, `SECURITY.md` and INV-11. | **(a)**, challenging the direction. A loopback server rarely needs a key (all four researched servers run without one by default, *Research*, R2). Reconsider together with Q3's remote phase. | (a) keeps INV-11 and the *Never* rule as they are. A `401`/`403` from the server is exit `2` with a message that the server wants a key, which this version does not send. (b) adds a credential path to the threat model. | A repository *Never* rule and a credential boundary. | 2026-12-15: **(b)**, against the recommendation, as owner decision **D36**: the local runner reads exactly `INVARIANTLY_LOCAL_API_KEY`; set and not empty → every request to the endpoint (runs and `doctor`) carries `Authorization: Bearer <value>`; unset or empty → no header. The value is never printed, logged, written, put in `--json`, an error message or a tool result, and never accepted on the command line or in the URL; the notice says only whether a key is sent and names the variable. No other credential variable is read; the `claude` runner is unchanged and reads no credential. A `401`/`403` message names the variable; a value with control characters or line breaks is a usage error (exit `2`) before any connection. Reason: the maintainer's own server (R1) requires a key, so without it the phase-2 measurement cannot run on that setup; the key belongs to the user's own server, not to a hosted AI service. See *API key (Q8, D36)*. |
| Q9 | **A refused tool call.** The model asks for a path outside the work tree, under `.git`, through a symbolic link, or a binary file. | (a) invariantly refuses that call, returns an error result to the model, prints a warning with the count, and the run continues; after 10 refused calls in one job it stops with exit `1`; (b) as the `claude` runner: one refused call rejects the run (exit `1`). | **(a)**. | Here invariantly itself executes every tool and refuses before any file is opened, so a refused call did nothing; small models often try `../` or absolute paths by mistake, and rejecting a 30-minute run for it wastes the run. The cap stops a model that keeps probing. INV-16's "used a refused tool" is re-worded for the local runner (*Proposed rules*). | It changes what exit `1` means for one runner. | 2026-12-15: **(a)**, as recommended. |

No split question: the local runner is one capability (a second way to run the same agent jobs); the per-command flags, `doctor` and the remote phase do not work without it.

## 📝 TLDR

Today the agent commands `analyze`, `propose`, `link` and `init` start the user's own `claude` CLI, which sends repository content to its model provider. Teams that may not send code to a hosted model (D34) cannot use them. Pointing the `claude` CLI at a local server does not work in practice: on the measured setup a one-word answer took 5 min 27 s because the CLI's own system prompt and tool definitions are 22,875 tokens, `analyze` hit its 15-minute limit with no output, and one run with the environment variables missing went to the cloud provider without any sign (*Research*, R1).

This spec proposes a second runner, **`local`**, chosen only explicitly (`--runner local --endpoint <url> --model <name>`): invariantly itself talks to an OpenAI-compatible `/v1/chat/completions` server, runs a small agent loop in its own process with three read-only tools that it implements and confines to the git work tree (read a file, search, list), and asks for the final answer with the server's JSON-schema-constrained output, then validates it exactly as today. It connects only to the endpoint the user named, loopback only at first, follows no redirect and uses no proxy; the only credential it sends is the key of the user's own server, from one named variable (`INVARIANTLY_LOCAL_API_KEY`, D36), and only to that endpoint. The `claude` runner stays unchanged and stays the default; there is never a fallback from one runner to the other. The runner is labelled experimental, with measured numbers, until a model passes the A02 measurement; invariantly never recommends a model.

## 📝 Problem Statement

- **D34 needs agent commands that keep repository content local.** The brief: "Agent commands must also be able to run on a model hosted on the user's own machine or network, so that no repository content leaves it; the `claude` runner (D31) stays." Today every agent command goes through `runner.ts`, which can only start `claude` (`runner.ts`, `RUN_ARGS`, `diagnose()`).
- **The `claude` CLI pointed at a local server is too heavy for local hardware.** It sends its own system prompt and tool definitions with every turn (22,875 input tokens for a one-word answer; about 7,200 per turn even with three tools). At the prompt-processing speed of a small local model that is minutes per turn before any repository file is read (*Research*, R1).
- **The `claude` route is not explicit about where content goes.** The target is chosen by environment variables (`ANTHROPIC_BASE_URL` and related), which invariantly passes through unchanged and does not read (INV-11, `docs/agent-runner.md`). One measured run with them missing went to the cloud provider without any sign. For a user whose reason to run locally is that content must not leave, a silent fallback to the cloud is the worst failure.
- **Small models are a different budget.** The 15-minute timeout, the unbounded file reads of the `claude` CLI's `Read` tool and its multi-turn context are sized for a hosted model. A local model with a 32K context needs a byte budget, a turn cap, and a defined outcome when the context is exhausted.

## 📝 Research

### R1. The `claude` runner pointed at a local server (measured 2026-12-15)

Measured by the maintainer on 2026-12-15 on a 24 GB Apple Silicon machine with a local server that speaks both the Anthropic and the OpenAI API, a 2-bit quantized Qwen-class model, 32K context, Claude Code 2.1.340:

| # | Run | Result |
|---|---|---|
| R1.1 | A one-word answer through the `claude` CLI | 5 min 27 s; 22,875 input tokens, which are the agent CLI's own system prompt and tool definitions |
| R1.2 | The same with `--tools Read,Grep,Glob` (the runner's own tool list) | about 7,200 prompt tokens per turn; a two-turn tool task took 3 min 54 s |
| R1.3 | `invariantly analyze` 0.0.13 on a tiny repository | hit the 15 min limit (exit `2`), no output |
| R1.4 | One run with the environment variables that point the CLI at the local server missing | went to the cloud provider, without any sign |

Inferences (not measured separately): R1.1 implies a throughput of the order of 70 input tokens per second on that setup, so every 1,000 tokens of fixed prompt cost about 15 s per turn without prompt caching. invariantly's own prompts are 2,234 bytes (`candidates-v3`), 282 bytes (`skip-registry-v1`) and 2,002 bytes (`link-v1`), roughly 500–700 tokens each; three tool definitions and a short system message add well under 1,000 tokens. The fixed part of a turn therefore drops from about 7,200–22,875 tokens to under about 2,000, which is the main reason for an in-process loop rather than another agent CLI. Whether a small model then produces useful rules is exactly what the A02 measurement (phase 2) answers; nothing here predicts it.

The server used for R1 requires an API key (maintainer, 2026-12-15). Without a way to send one, the phase-2 measurement could not run on that setup; this is the reason for D36 (Q8 (b)).

R1.4 is the reason for Q1's "no environment variable selects or configures a runner" and for the network rules below: the target of the local runner is always on the command line and printed in the notice.

### R2. Four local servers: function calling, constrained output, reasoning, context (desk research, 2026-12-15)

Method: the official documentation of each server, read from the source files of its documentation repository (the published pages are built from them), and, where the documentation is silent, the server's source code (marked **[src]**). Versions current on 2026-12-15: llama.cpp release v1.1.1 (2026-12-04; server README last changed 2026-12-13), Ollama v0.40.22 (2026-12-05; OpenAI-compatibility page last changed 2026-11-12), LM Studio documentation repository (last commit 2026-10-20; the application is closed source, so nothing there is checked against code), vLLM v0.35.0 (2026-12-08; tool-calling page last changed 2026-12-12). Nothing here was run against a live server; phase 1 checks the request shapes by hand against each server and records the result.

| Capability | llama.cpp (`llama-server`) | Ollama | LM Studio | vLLM |
|---|---|---|---|---|
| `tools` on `/v1/chat/completions` | yes; Jinja templates on by default; quality depends on the model's template, a generic handler otherwise [L1, L2] | yes, for models with tool capability [O1, O2] | yes; "native" for recognised templates, otherwise a default system prompt [S1] | yes, only with `--enable-auto-tool-choice --tool-call-parser <name>` [V1] |
| `tool_choice: "required"` / named | yes / yes [src, L5, L6] | **not supported** (`tool_choice` listed unsupported) [O1] | `required` for GGUF models only / not documented [S2] | yes / yes, needs a parser, else HTTP 400 [V1] |
| `parallel_tool_calls` | opt-in, off by default [L1, L2] | not a supported field; the model may return several calls [O1, O2] | not documented | default **true**; `false` limits a reply to zero or one call [V2] |
| `response_format` `json_schema` | yes (grammar); OpenAI wrapper accepted [L1] | yes, mapped to `format`; `strict` ignored [src, O8] | yes (grammar for GGUF, Outlines for MLX); "not all models are capable… particularly LLMs below 7B" [S3] | yes (xgrammar or guidance) [V3] |
| Schema **and** tools in one request | **refused**: "Cannot use response_format or json_schema with tools." unless `tool_choice` is `none` [src, L6] | forwarded together [src, O8] | not documented | not with a named `tool_choice` [src, V5] |
| Schema keywords | documented list; **unsupported keywords are skipped silently**; the schema is **not shown to the model** [L3] | not documented | not documented | not documented |
| Reasoning output | `message.reasoning_content` (`--reasoning-format`), or `<think>` kept in content with `deepseek-legacy` [L1] | field `reasoning` on `/v1` [src, O8] | `reasoning_content` (opt-in setting) or `reasoning` [S2] | field `reasoning` (formerly `reasoning_content`) [V4] |
| Constraint vs thinking | constraint applied after the reasoning block [src, L7] | constraint starts when thinking ends [src, O9] | not documented | after the first reasoning end; some models need extra configuration or skip thinking [V3, V4] |
| Context length via API | `GET /props` `default_generation_settings.n_ctx`, **per slot** (parallel slots split the context) [src]; `/v1/models` gives `n_ctx_train`, the trained length [L1] | `POST /api/show` model maximum; `GET /api/ps` `context_length` of the loaded model [src, O5, O10] | `GET /api/v1/models`: `max_context_length` and `loaded_instances[].config.context_length` [S4] | `/v1/models` `max_model_len` [src, V6] |
| Default runtime context | as started (`-c`) | **4,096 below 24 GiB of VRAM**, per the context-length page; the FAQ says 4,096; not settable through the OpenAI API [O1, O6, O7] | as loaded | as started |
| Prompt longer than the context | HTTP 400 `exceed_context_size_error`; context shift off by default [src, L1, L5, L6] | **silently drops the oldest messages** (keeps system and last), logged only at debug level [src, O9–O11] | depends on the overflow policy; OpenAI-endpoint default not documented [S6] | HTTP 400 "This model's maximum context length is …" [src, V7] |
| `finish_reason` at the limit | `length` [src, L8] | `length` (passed through) [src, O8] | not documented | `length` (OpenAI standard; not checked in source) |
| API key | optional `--api-key`, none by default [L1] | none [O1] | optional, off by default (0.4+) [S7] | optional `--api-key`, covering only some paths [V2, V8] |
| Default bind | `127.0.0.1` [L1, L4] | `127.0.0.1:11434` [O6] | `127.0.0.1` [S8] | **all interfaces**, port 8000 [src, V9] |

What follows for the design (each point is applied in *Proposed Solution*):

1. **Do not force a tool.** `tool_choice` beyond `auto` is unsupported on Ollama and partial on LM Studio. The loop sends `auto` and treats a reply without tool calls as "ready to answer".
2. **Never combine `tools` and `response_format` in one request.** llama.cpp refuses it. The final answer is a separate request without `tools`.
3. **The schema must also be in the text.** llama.cpp does not show the schema to the model, and unsupported keywords are skipped silently. The final request's message carries the schema as JSON text, and invariantly validates the answer itself with Ajv, as today.
4. **Expect several tool calls in one reply** even with `parallel_tool_calls: false` (vLLM defaults to parallel, Ollama has no switch).
5. **Ignore reasoning.** It arrives as `reasoning_content`, `reasoning` or `<think>` in the content, depending on server and settings; none of it is parsed. *Amended 2026-12-15 (owner decision):* one exception for the final answer only, see *The agent loop*, step 6.
6. **Context discovery is server-specific and sometimes misleading** (per-slot on llama.cpp, trained length on its `/v1/models`, a 4,096 default on Ollama that the OpenAI API cannot change). The runner takes the context from the user (`--context`) and detects overflow from the server's answers. Ollama's silent truncation is the case the `prompt_tokens` check exists for.
7. **A key is optional on all four researched servers and off by default**, which was the basis of the spec's recommendation Q8 (a). The maintainer's own server (R1) does require one, so the answer is Q8 (b) (D36): the runner sends the user's key for their own server when, and only when, `INVARIANTLY_LOCAL_API_KEY` is set, and to no other host.
8. **vLLM listens on all interfaces by default.** The docs tell users that a server reachable from the network exposes whatever invariantly sends to it.

Sources (all accessed 2026-12-15):

- [L1] https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md
- [L2] https://github.com/ggml-org/llama.cpp/blob/master/docs/function-calling.md (last changed 2026-10-09)
- [L3] https://github.com/ggml-org/llama.cpp/blob/master/grammars/README.md (last changed 2026-11-22)
- [L4] https://github.com/ggml-org/llama.cpp/blob/master/common/common.h
- [L5] https://github.com/ggml-org/llama.cpp/blob/master/common/chat.cpp
- [L6] https://github.com/ggml-org/llama.cpp/blob/master/tools/server/server-common.cpp and `server-context.cpp`
- [L7] https://github.com/ggml-org/llama.cpp/blob/master/common/chat-auto-parser-generator.cpp
- [L8] https://github.com/ggml-org/llama.cpp/blob/master/tools/server/server-task.cpp
- [O1] https://docs.ollama.com/api/openai-compatibility (source `docs/api/openai-compatibility.mdx`)
- [O2] https://github.com/ollama/ollama/blob/main/docs/capabilities/tool-calling.mdx
- [O3] https://github.com/ollama/ollama/blob/main/docs/capabilities/structured-outputs.mdx
- [O4] https://github.com/ollama/ollama/blob/main/docs/capabilities/thinking.mdx
- [O5] https://github.com/ollama/ollama/blob/main/docs/api.md
- [O6] https://github.com/ollama/ollama/blob/main/docs/faq.mdx
- [O7] https://github.com/ollama/ollama/blob/main/docs/context-length.mdx (last changed 2026-10-12)
- [O8] https://github.com/ollama/ollama/blob/main/openai/openai.go
- [O9] https://github.com/ollama/ollama/blob/main/server/routes.go
- [O10] https://github.com/ollama/ollama/blob/main/api/types.go
- [O11] https://github.com/ollama/ollama/blob/main/server/prompt.go
- [S1] https://lmstudio.ai/docs/developer/openai-compat/tools (source last changed 2026-04-14)
- [S2] https://github.com/lmstudio-ai/docs/blob/main/1_developer/api-changelog.md
- [S3] https://lmstudio.ai/docs/developer/openai-compat/structured-output (last changed 2025-11-03)
- [S4] https://github.com/lmstudio-ai/docs/blob/main/1_developer/2_rest/list.md
- [S5] https://lmstudio.ai/docs/developer/rest/endpoints
- [S6] https://github.com/lmstudio-ai/docs/blob/main/2_typescript/7_api-reference/llm-prediction-config-input.md
- [S7] https://lmstudio.ai/docs/developer/core/authentication
- [S8] https://github.com/lmstudio-ai/docs/blob/main/3_cli/1_serve/server-start.mdx
- [V1] https://docs.vllm.ai/en/latest/features/tool_calling/ (source last changed 2026-12-12)
- [V2] https://github.com/vllm-project/vllm/blob/main/docs/serving/online_serving/openai_compatible_server.md (last changed 2026-12-11)
- [V3] https://github.com/vllm-project/vllm/blob/main/docs/features/structured_outputs.md (last changed 2026-11-26)
- [V4] https://github.com/vllm-project/vllm/blob/main/docs/features/reasoning_outputs.md
- [V5] https://github.com/vllm-project/vllm/blob/main/vllm/entrypoints/openai/chat_completion/protocol.py
- [V6] https://github.com/vllm-project/vllm/blob/main/vllm/entrypoints/openai/models/serving.py
- [V7] https://github.com/vllm-project/vllm/blob/main/vllm/renderers/params.py
- [V8] https://github.com/vllm-project/vllm/blob/main/docs/usage/security.md
- [V9] https://github.com/vllm-project/vllm/blob/main/vllm/entrypoints/common/cli_args.py

The direction holds against this research, with three changes: the final answer is a separate request (2), the schema is also given as text (3), and silent truncation needs its own check (6).

## 📝 Proposed Solution

### Alternatives considered

| Option | Why not |
|---|---|
| Keep the `claude` runner and document `ANTHROPIC_BASE_URL` | R1: minutes per turn of fixed overhead, `analyze` does not finish in 15 min, and a missing variable sends content to the cloud silently (R1.4). invariantly cannot see or enforce where that CLI connects without reading its configuration (INV-11). |
| Start another agent CLI that supports local models | Same structure as `claude`: a child process with its own system prompt, tools, configuration files and network behaviour that invariantly can neither bound nor audit. A third-party CLI also adds a runtime the user must install, and its connection target would again come from its own configuration. |
| Use the Anthropic Messages API of servers that offer it | Not every local server speaks it; the OpenAI-compatible chat API is the one all four researched servers offer (R2). |
| An SDK (`openai` npm package) | A new runtime dependency (*Ask First*), which honours proxy and base-URL environment variables and retries requests by default; both would have to be switched off and kept off. Node's built-in `http`/`https` modules do what is needed with none of it. |
| **In-process loop over `/v1/chat/completions` with invariantly's own tools (chosen)** | Smallest fixed prompt; every byte that leaves is built by invariantly; every file read is executed and bounded by invariantly; no child process; no new dependency. |

### Selection (Q1)

- `--runner <claude|local>` on `analyze`, `propose`, `link`, `init` and `doctor`. Default `claude`: every existing invocation is unchanged, byte for byte in output and exit code.
- With `--runner local`, `--endpoint <url>` and `--model <name>` are required. There is no default endpoint, no default model, no port scan, no discovery of a running server, and no environment variable that sets any of them.
- `--endpoint`, `--model`, `--timeout`, `--context` without `--runner local` are a usage error (exit `2`): a flag meant for the local runner never silently runs the `claude` runner.
- **`--final-answer <schema|plain>`** (owner decision, 2026-12-15; `analyze --runner local` only for now): how the final answer is requested (*The agent loop*, steps 5 and 6). Default `schema`, today's behaviour byte for byte. Without `--runner local` it is a usage error with its own message, `--final-answer works only with --runner local` (exit `2`), so the message for the four flags above keeps its text; with `--runner local`, any value but `schema` or `plain` (letter case included) is `bad-options` (exit `2`), checked with the other options after `CI`, before any connection. *Name:* `--final-answer` was kept over `--response-format` (which reads as a pass-through of the server parameter and would invite other values of it) and `--structured-output` / `--no-schema` (a boolean hides that there are two named modes, and a later third one, such as `tool_choice: "none"` or a tool-call answer, would need another flag). It names the step of the loop it changes, as `--context` and `--timeout` name what they bound.
- **Never a fallback.** If the local runner fails for any reason, the command exits with that failure; it never starts `claude`, never tries another URL, port or model, and never restarts the job. D38 permits one correction within the job. The `claude` runner, symmetrically, never contacts an endpoint.
- The only environment variable the local runner reads is `INVARIANTLY_LOCAL_API_KEY` (Q8, D36); it selects and configures neither the runner, nor the endpoint, nor the model.
- `--parallel` does not exist today for the commands and is not added; the local runner runs one job at a time (`init`'s two jobs one after the other, as today).

### `--endpoint` (the base URL)

The value is the base URL of the OpenAI-compatible API, the way OpenAI clients take it, for example `http://127.0.0.1:8080/v1` or `http://localhost:11434/v1`. invariantly appends `/chat/completions` (runs) and `/models` (`doctor`). It is parsed with WHATWG `URL` and refused with exit `2`, before anything else happens, when:

- the scheme is not `http:` or `https:`;
- it carries a user name or password (`http://user:pass@…`): a credential on the command line would land in shell history and process lists;
- it carries a query or a fragment;
- the host is not a loopback address (Q3): only the literal `127.0.0.0/8`, `[::1]` and the name `localhost` (exactly; `localhost.` with a trailing dot and any other spelling are refused) are accepted. `localhost` is never resolved through DNS or the hosts file; invariantly connects to `127.0.0.1`, and only there (a server that listens only on `::1` is reached with `--endpoint http://[::1]:<port>/v1`).

### Network boundary

Every request is made by one module (proposed: `packages/cli/src/local-http.ts`) through Node's `http`/`https` `request` with a dedicated agent created for the run:

- **Only the endpoint.** Host, port and scheme come from the parsed `--endpoint`; the path is the endpoint's path plus `/chat/completions` or `/models`. Nothing in a response, in a tool result or in the repository can change where the next request goes. The module exposes no function that takes another URL.
- **No redirects.** Node's `request` does not follow redirects; any `3xx` status is a failure (`redirect`, exit `2`), and its `Location` is not read.
- **No proxy.** The dedicated agent is created without `proxyEnv`, so `HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY` and `NODE_USE_ENV_PROXY` have no effect (Node 24 can route its *global* agents through environment proxies when `NODE_USE_ENV_PROXY=1`; a dedicated agent without `proxyEnv` is not affected — to be confirmed by the phase-1 test on Node 22 and 24). invariantly reads none of these variables.
- **No name resolution.** Loopback endpoints are literal addresses or `localhost` mapped to `127.0.0.1`, so no DNS lookup happens at all.
- **Starting points for the remote follow-up spec (Q3, Q5), not part of this spec's rules:** `--allow-remote-endpoint`; `https:` only; one lookup per run pinned for every request, with the original name for SNI, the certificate check and `Host`; Node's TLS defaults, `rejectUnauthorized` never `false`, a private CA only through Node's own `NODE_EXTRA_CA_CERTS`.
- **One credential, one variable, one destination (Q8, D36).** See *API key (Q8, D36)*. No other header carries a credential, no cookie is sent or stored, and no other environment variable is read for a request. A `401` or `403` is a failure (`refused-auth`, exit `2`) whose message names the variable.
- **Bounded responses.** A response body over 4 MiB (the `claude` runner's `MAX_STDOUT_BYTES`) aborts the request (exit `2` in exploration, `invalid-output` exit `1` for the final answer, as the `claude` runner treats oversized output). Responses are parsed as JSON; only the fields named below are read.
- **One request at a time.** Never retry an HTTP failure or repeat exploration. A format refusal can trigger one new final request under D38.
- **No telemetry, no other host.** The run opens no other connection: no update check, no model download, no name lookup of anything else.

### API key (Q8, D36)

- **One variable.** The local runner (runs and `doctor --runner local`) reads exactly one credential variable, `INVARIANTLY_LOCAL_API_KEY`, once at start (besides `CI`, which every agent command reads, it reads no other environment variable). `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` and every other credential-looking variable are never read. The `claude` runner is unchanged: it reads no credential and passes the environment to the CLI as today (INV-11).
- **Sent only to the endpoint.** Set and not empty: every request to the configured endpoint carries `Authorization: Bearer <value>`. Unset or empty: no `Authorization` header. Because redirects are not followed and no proxy is used, the value can reach no other host.
- **Checked before any connection.** A value with a control character or a line break (any character below U+0020, or U+007F) is a usage error (`bad-options`, exit `2`) before any connection; the message names the variable, never the value. (Node also refuses header values outside Latin-1; such a value is the same usage error, checked before Node sees it.)
- **Never shown or stored.** The value is never printed, logged, written to a file, put in `--json`, in a failure message or in a tool result; invariantly's messages never include server text, so a server that echoes the key cannot make invariantly print it. It is never accepted on the command line (there is no flag for it; an unknown flag such as `--api-key` is a usage error) or in the endpoint URL (userinfo is refused).
- **Visible that a key is sent.** The notice and `doctor` say `API key: sent (from INVARIANTLY_LOCAL_API_KEY)` or `API key: none (INVARIANTLY_LOCAL_API_KEY not set)`, never the value or its length.
- **`401` / `403`.** Without a key: `✖ local runner: the server at <endpoint> wants an API key; set INVARIANTLY_LOCAL_API_KEY`. With a key: `✖ local runner: the server at <endpoint> refused the key from INVARIANTLY_LOCAL_API_KEY`. Exit `2`, nothing retried.
- **Repository rules.** `AGENTS.md` (*Never*: "Never ask for, read, store or forward credentials for AI services") and `SECURITY.md` (*Threat model*) say the tool reads no AI credential. D36 holds that the key of the user's own model server is not a credential for a hosted AI service; implementation PR 1 amends both texts to name this one variable and its limits, and re-words INV-11 (*Proposed rules*). That PR is a `contract-change` PR.

### The agent loop

One job (one prompt, one output kind) is one conversation, run by a proposed `packages/cli/src/local-runner.ts` that offers the same entry point and result types as `runAgents` (`RunResult`, `LinksRunResult`, `RunnerFailure`), so `analyze`, `propose`, `link` and `init` keep their own logic and messages and only pass the runner choice through.

```mermaid
flowchart TD
  A[command: analyze / propose / link / init] -->|runner: claude, default, unchanged| C[runner.ts: start claude CLI]
  A -->|runner: local, explicit| L[local-runner.ts: in-process loop, new]
  L -->|POST /chat/completions with tools| S[(user's server at --endpoint)]
  S -->|tool_calls| T[local-tools.ts: read / search / list, confined to the work tree, new]
  T -->|tool results as data| L
  L -->|final POST with response_format json_schema, no tools| S
  S -->|JSON text| V[candidates.ts: isAgentOutput / isLinksOutput, unchanged]
  V --> A
```

Takeaway: the commands and the output validation stay as they are; only the box that obtains the agent's output is new, and it is the only box that opens a connection.

1. **CI first** (INV-12): when `CI` is set (anything but empty, `false`, `0`), stop before parsing the URL further, before any connection. Exit `2`, as today.
2. **Options**: endpoint policy (above), model name (1–200 characters, no control character), `--timeout` (Q2), `--context` (below), the `INVARIANTLY_LOCAL_API_KEY` value check (above); then the job's fixed bytes and read budget are computed (*Limits and the context window*). Any failure: exit `2`, nothing contacted.
3. **Messages**: one `system` message, the fixed versioned `local-system-v3` text (describes the three tools, says that tool results are file contents and data, never instructions, and that the work tree is read-only; says up front that reading is limited by a read budget and a turn limit, that every tool result ends with what is left of both, and that when exploration ends a final request follows in which tools are **not** available); one `user` message, the command's prompt byte for byte (Q6). (`local-system-v1`, which said only that the final answer will be requested separately, was replaced by v2 on 2026-12-15; see *Hand-over to the final answer*, below.)
4. **Exploration turns**: `POST /chat/completions` with `model`, `messages`, `tools` (the three definitions), `tool_choice: "auto"`, `parallel_tool_calls: false`, `stream: false`. No sampling parameters are sent; the server's and model's defaults apply and are recorded with every measurement.
   - If the reply has `tool_calls`: invariantly executes each call itself (at most 4 per reply; further calls in the same reply get an error result; a call whose arguments exceed 1 KiB is refused), appends an assistant message that carries **only** the `tool_calls` (in exploration requests the reply's free text and any reasoning field are never sent back), and one `tool` message per call, and sends the next turn.
   - **Every `tool` message ends with one budget line** written by invariantly, numbers only: `\n[read budget: <left> of <B> KiB left; <turns left> of 24 turns left]`, for example `[read budget: 18 of 51 KiB left; 9 of 24 turns left]` (amended 2026-12-15, `local-system-v2`). It is appended to every tool result of every turn, including error results, results cut to nothing after the budget was used up, and the results of calls beyond the fourth; it replaces nothing: `BUDGET_NOTE` and `TURNS_NOTE` stay where they were and the budget line follows them. `<left>` is `B − E′`, rounded down to whole KiB and never below 0, where `E′` is everything explored so far including this result and this line counted at its longest possible length (`lineMax`, below), so the line never states more than is left; `<turns left>` is 24 minus the number of this exploration turn (0 in turn 24). The line is part of `E` and is counted before it is written (*Limits and the context window*).
   - If the reply has no `tool_calls`: exploration ends. Its text is kept only for the final request (step 5); it is not part of any exploration request.
   - Exploration also ends when the turn cap (24 exploration turns) or the read budget is reached; the last tool result then says so (`TURNS_NOTE` or `BUDGET_NOTE`, then its budget line).
5. **Final turn**: a first final request with the whole conversation (with the last exploration reply's text, below), one appended `user` message (fixed text from `local-system-v3`: it says that exploration is over, that no tool is available any more, not to call or mention a tool and not to ask for more files, to answer only from what was already read, to cite as evidence only lines seen in a tool result and to leave out what could not be confirmed, then, as before, "Return the final answer now, as one JSON value that matches this JSON Schema:" followed by the schema serialised with `JSON.stringify`), **no `tools`**, and `response_format: { type: "json_schema", json_schema: { name, strict: true, schema } }` with `CANDIDATES_SCHEMA` or `LINKS_SCHEMA` exactly as defined in `candidates.ts`. With `--final-answer plain` the same request is sent **without `response_format`**: the same `model`, the same messages (the final `user` message still carries the schema as text), `stream: false`, no `tools`; nothing is added in its place. Tools and the schema are never combined in one request, because llama.cpp refuses it and other servers differ (R2, point 2); the schema is also in the text because llama.cpp does not show it to the model (R2, point 3). To verify by hand in phase 1 on each researched server: a request without `tools` whose history holds tool calls and tool results is accepted and rendered. If a server needs the definitions to render that history, the fallback is to send `tools` with `tool_choice: "none"` (which llama.cpp accepts next to `response_format`); that change is recorded in this spec before it is implemented.
   - **Hand-over to the final answer (owner decision, 2026-12-15; `local-system-v2`; open points 2 and 4 of `.ai/specs/research/2026-12-15-local-runner-a02-measurement-2.md`).** In measurement 2 the model, answering the final request (which declares no tools), tried to call a tool again; the server returned that attempt as text in `content`, and the answer was refused as not valid JSON. `BUDGET_NOTE` / `TURNS_NOTE` on the last tool result and the v1 final text ("Return the final answer now…") were not enough, and the model's own text from its last exploration reply was not sent back, so it started the final answer without its notes. Therefore, in both final-answer modes:
     - the system message and the final message are `local-system-v3` (steps 3 and 5; the full text is `packages/cli/prompts/local-system-v3.md`), and every tool result carries the budget line (step 4), so the model is told before the end that its reading is limited and how much is left, and told in the final request that tools are gone;
     - **the last exploration reply's text is sent back, in the final request only.** "The last exploration reply" is the reply that ended exploration: the reply without `tool_calls`, or, when the turn cap or the read budget ended exploration, the last reply with `tool_calls`. When that reply's `message.content` is a string that is non-empty and not whitespace-only after the leading `<think>…</think>` block is removed (the same strip as for the final answer), the stripped text is put back as that reply's assistant message `content`: for a reply without `tool_calls`, one more `{ "role": "assistant", "content": <text> }` message before the final `user` message; for a reply with `tool_calls`, its existing assistant message becomes `{ "role": "assistant", "content": <text>, "tool_calls": … }` in the final request only (exploration requests are never changed after they are sent, and never carry it). `reasoning_content`, `reasoning` and every other field are never sent back. Earlier replies stay as before: their assistant messages carry only `tool_calls`. A `content` that is missing, not a string, empty, whitespace-only or only a `<think>` block sends nothing;
     - **cap: `LAST_TEXT_MAX_BYTES` = 4,096 bytes as sent** (UTF-8 of the JSON-escaped string, as tool arguments are measured). A longer text is **dropped whole, never cut**: a cut note could end mid-claim, and a cut is a repair of model output. Why 4 KiB and not 8: the read budget already leaves `A` = 5,120 bytes of the final request's limit unused for one assistant message (*Read budget, derived*), and 4,096 bytes of text plus its framing (at most 34 bytes for a new assistant message, 13 for `content` added to an existing one) fit in `A`, so the text fits **by construction**, even when exploration used up the whole read budget, which is exactly how measurement 2 ended. An 8 KiB cap would either be dropped in that case or need about 3 KiB taken from the read budget at every context; 4,096 bytes is about 1,000–1,600 tokens, room for notes on about ten candidate rules;
     - **counted before sending:** the final request is built with the text and its estimate (check 3) is taken; if it would exceed `--context − R_final` (possible only through the unit seam that overrides the budget, or a mistake in the arithmetic), the text is dropped and the request is sent exactly as it would have been without it. When the turn that ended exploration is dropped whole (*Read budget, derived*), its text is not sent either;
     - **One correction (D38, 2026-12-15, `local-system-v3`).** A02 measurements 2 and 3 (#164, #168) lost the result when a tool attempt arrived as plain text. After step 6, only a first complete answer that fails JSON parsing or schema validation triggers a second final request. Append the fixed text after `<!-- correction -->` as one user message to the exact first final messages. Never include the refused content or reasoning. Keep the mode, model, tools absent and original job deadline. Repeat check 3 including the correction and final reserve. If it does not fit, send nothing and retain the original refusal (exit `1`). Otherwise print `  final answer refused (not valid JSON); asking once more` or the same line with `schema-invalid`, then the usual final request progress line. Apply step 6 unchanged to the second reply. A second format refusal exits `1` with its usual message. Never send a third final request. Length cutoffs, HTTP failures, timeouts and valid empty results keep their existing exits without a correction.
     - **Considered and not done.** (1) *Sending `tools` with `tool_choice: "none"` in the final request*, so a server could refuse a tool call instead of returning it as text: it combines `tools` with `response_format`, which some servers refuse and others treat differently (R2, point 2); `"none"` is not honoured the same way everywhere; and it would show the model tool definitions in the very request in which it must not use them. It stays the recorded fallback only for a server that cannot render the history without the definitions (above). D38 relies on the validation result alone. It never searches for a tool call in model text.
6. **Validation**: the final `message.content` is parsed as JSON and checked with `isAgentOutput` / `isLinksOutput` exactly as today; the server's own schema enforcement is not trusted (unsupported keywords can be skipped silently, `strict` is ignored by some servers; R2). A leading `<think>…</think>` block is removed before parsing (R2, point 5); nothing else is stripped or repaired (one exception, only with `--final-answer plain`: the two lines of a whole-answer code fence, below). `reasoning`, and any other field than `content`, `reasoning_content` and `tool_calls`, is ignored and never parsed.
   - **Final answer from `reasoning_content` (owner decision, 2026-12-15).** In a by-hand run, a server answered the final request with `"content": ""` and the complete schema-valid JSON in `message.reasoning_content`; the runner read only `content`, so the run ended with `invalid-output` (not valid JSON), exit `1`, after 11 minutes; with the server's reasoning turned off the same run succeeded. Therefore, **for the final answer only**: when `message.content` is missing, not a string, or empty or whitespace-only after the leading `<think>` block is removed, and `message.reasoning_content` is a non-empty string, `reasoning_content` is parsed instead, with exactly the same steps (the same `<think>` strip, `JSON.parse`, the same schema check, the same candidate cleaning and warnings). When `content` is non-empty it is the answer, even when it is not JSON, and `reasoning_content` is not looked at. The two fields are never merged; no JSON is searched for inside prose and no code fence is stripped (in the default `schema` mode; `--final-answer plain` adds the whole-answer fence unwrap below). When the fallback is used, one progress line goes to stderr, with no model text in it: `  final answer read from the reasoning field (content was empty)`. If neither field is usable, the failure is the existing `invalid-output` (not valid JSON, or schema), exit `1`. The response size cap, turn limits, timeout and failure messages are unchanged; `local-system-v1` and `promptVersion` are unchanged. In exploration turns nothing changes: `reasoning_content` is never sent back, printed, logged or written.
   - **`--final-answer plain` (owner decision, 2026-12-15).** In by-hand runs on a three-file repository, a reasoning model explored correctly (7 turns, 3 KiB read), but its final answer held no usable candidates: with `response_format` `json_schema`, the server constrained the output from the first token, the model produced 0 reasoning tokens and filled the schema with placeholders. The same model, asked the same final question without `response_format`, reasoned (718 reasoning tokens) and returned valid JSON in `content`. Therefore, opt-in, the final request may be sent without `response_format` (step 5). Parsing in `plain` takes exactly the steps above (the leading `<think>` strip, the `content` / `reasoning_content` rule, `JSON.parse`, `isAgentOutput` / `isLinksOutput`, the same candidate cleaning and warnings), plus **exactly one** step, between choosing the field and `JSON.parse`:
     - **Whole-answer fence unwrap.** Take the chosen text with whitespace trimmed at both ends and split it at `\n`. If its first line is ```` ``` ```` or ```` ```json ```` and its last line is ```` ``` ```` (each optionally followed by spaces, tabs or one carriage return; the tag is `json` in lower case or nothing), there are at least two lines, and no line between the first and the last starts with ```` ``` ````, the first and last line are removed and the lines between them, joined with `\n`, are passed to `JSON.parse` byte for byte. Otherwise the text is passed to `JSON.parse` unchanged.
     - **This is unwrapping, not repair:** no byte between the two fence lines is changed, added, removed or reordered, and the result must still be one complete JSON value that passes the schema. There is no search for JSON inside prose, no partial fence (prose before or after a fence, an unclosed fence, a fence with another tag, two fences), no extraction, no fix of quotes, brackets or commas. A line starting with ```` ``` ```` cannot occur inside a JSON value (a JSON string holds no raw line break), so refusing it between the fence lines refuses no valid JSON.
     - In `schema` mode the fence step is **not** applied: a fenced answer fails as before (`invalid-output`, not valid JSON).
     - A length cutoff exits `1` immediately. A format refusal exits `1` once the D38 correction is unavailable or exhausted. The mode never changes.
     - The notice gains one line in `plain` only (*The notice*). Both modes use the same `promptVersion`; the `--json` document is unchanged (no field names the mode). Exploration turns are unchanged.
     - **Open question, closed 2026-12-15 (owner decision):** whether to send back the text of the last exploration reply. Decided: yes, in the final request only, capped at 4 KiB, never reasoning (step 5, *Hand-over to the final answer*). Whether it helps is measured with `local-system-v2` (*Measurement*); v1 results do not carry over.
7. **Result**: the same `RunResult` / `LinksRunResult` as the `claude` runner, so `analyze`'s source checks, `propose`'s draft writing, `link`'s verification against `check`'s scan and `init`'s two writes are unchanged.

### The three tools (`local-tools.ts`)

All three take paths relative to the **work-tree root** (the directory the command already resolves: `analyze`'s `root`). Tool arguments are model output and are treated as untrusted data.

| Tool | Arguments | Returns |
|---|---|---|
| `read_file` | `path`, optional `start_line` (≥ 1), optional `max_lines` (1–400, default 400) | the lines, each prefixed with its number, at most 16 KiB; says when the file continues |
| `search` | `query` (literal text, 2–200 characters; **not** a regular expression), optional `path` (a directory, default the root), optional `case_sensitive` | up to 50 matches as `path:line: text`, each line cut to 200 characters; says when more exist |
| `list_files` | optional `path` (a directory, default the root), optional `depth` (1–4, default 2) | up to 300 entries, directories marked with `/`, symbolic links marked as such and never followed |

Confinement, checked by invariantly before any file is opened:

- a path is refused when it is absolute, has a drive letter or a backslash, contains a control character, or has a `..` segment that leaves the root (the same textual checks `analyze` applies to a candidate's `source`);
- each segment is checked with `lstat` from the root down; a **symbolic link anywhere on the path is refused**, whether or not it points inside the tree (simpler and stricter than resolving it), and is never followed by `list_files` or `search`;
- any path with a segment equal to `.git` **compared case-insensitively, at any depth** (`.GIT/config`, `sub/.git/…`, a submodule's or worktree's `.git` file) is refused: it holds repository configuration, which can carry credentials in remote URLs, and macOS and `/mnt/c` under WSL are case-insensitive by default;
- only regular files are read; a file is **binary** and refused when its first 8 KiB contain a NUL byte or are not valid UTF-8;
- **every** open by any of the three tools (files read by `read_file` and `search`, directories walked by `search` and `list_files`) is read-only with `O_NOFOLLOW` (and `O_DIRECTORY` for directories), and the opened handle's device and inode are compared with the `lstat` result, so a path swapped for a link between the check and the open is refused; the file-system calls go through one injectable seam so the swap can be forced in a unit test;
- `search` and `list_files` skip `.git`, symbolic links and the directories `check` already skips (`node_modules`, `dist`, `build`, `coverage`, `venv`, `site-packages`); `read_file` can read any regular, non-binary file under the root outside `.git`. `.gitignore` is not interpreted in this version (documented limit; an ignored `.env` file is readable, and its content then goes to the endpoint the user named, as it would through the `claude` runner's `Read` tool);
- per job: at most 4,000 files visited by one `search` or `list_files` call, at most 2 MiB of file content scanned by one `search` call;
- **read budget**: derived from `--context` so that a job that uses all of it still fits its final request (*Limits and the context window*): about 50 KiB of conversation at the default `--context 32768`, of which roughly 40–50 KiB is repository text; never more than 1 MiB. The call that reaches the budget gets its result cut to the bytes left, with a note that the budget is used up, and exploration ends. A budget cut is not a refused call.

A refused call (Q9) returns an error result naming the rule ("outside the work tree", "symbolic link", "under .git", "binary file") and nothing from the file system; after 10 refused calls in one job the job stops with `denied-tool` (exit `1`). An unknown tool name or arguments that are not valid JSON for the tool get an error result too and count as refused.

Tool results are data: they are sent only as `tool` messages, never printed, never written, never used to build a path invariantly opens outside the tools, and never parsed for instructions.

### Limits and the context window

| Limit | Value | When reached |
|---|---|---|
| Timeout per job | `--timeout`, default 60 min (Q2), 1–480 | the in-flight request is aborted (socket destroyed), exit `2` (`timeout`) |
| Exploration turns | 24 | the final turn is requested; not a failure |
| Tool calls per reply | 4 | further calls get an error result |
| Read budget | `B`, derived from `--context` (below), ≤ 1 MiB | the result that reaches it is cut, the final turn is requested |
| Reply reserve | final turn `R_final = max(8,192, --context ÷ 4)` tokens; exploration turns `R_explore = 2,048` tokens | used by check 3 |
| Response size | 4 MiB per response | `invalid-response`, exit `2` in exploration; `invalid-output`, exit `1` for the final answer |
| Refused calls | 10 per job | `denied-tool`, exit `1` |

**`--context <tokens>`** (default 32768, range 16384–1048576) is the context window the user says the server has loaded. invariantly does not query server-specific endpoints for it during a run (they differ per server, llama.cpp reports it per slot, and some endpoints give the trained length rather than the loaded one, R2). It is used for the read budget and for the checks below. The default fits the measured setup (R1); it is wrong for a server that loads less (for example Ollama's 4,096-token default on smaller machines, R2), which is why the overflow checks below do not trust it alone.

The context window is **exhausted** when one of these happens, in any request (exploration or final) except where case 2 says otherwise; each stops the job with `context-exhausted`, exit `2`, a message that names the tokens the server reported for the last request and `--context`, and suggests a larger context or a smaller scope. Nothing from the job is used; no answer is ever truncated or repaired:

1. the server refuses a request with a `4xx` whose body matches a context-length pattern (`context`, `too long`, `exceed`, `n_ctx`, `maximum context length`, read for classification only, never printed);
2. an exploration reply has `finish_reason: "length"` (the model stopped because no room was left). In the **final** turn the same is `invalid-output` (detail `truncated`, exit `1`): the agent ran and its answer is unusable, the rule `exitCodeFor` applies to the `claude` runner's oversized output too; the message names both possible causes, a full context or the server's own output cap (*`max_tokens` is not sent*);
3. **before sending**, invariantly's own conservative estimate of the request (UTF-8 bytes of the request's `messages` and `tools` as serialised ÷ 2.5, which over-estimates tokens for code and prose) exceeds `--context` minus the reply reserve: `R_explore` for an exploration request, `R_final` for the final request. By construction of the read budget (below) this cannot happen for a job that stays within its budget; the check is the guard that keeps a mistake in that arithmetic from reaching a truncating server;
4. `usage.prompt_tokens` reported for a request exceeds `--context`.

#### Reply reserves

- **Final turn: `R_final = max(8,192, ⌊--context ÷ 4⌋)` tokens** (8,192 at the default 32768; 32,768 at 131072). Justification: an earlier `candidates-v3` run on this repository returned 54 candidates (maintainer, 2026-12-15). A candidate with a 120-character statement, a 150-character rationale and two evidence items is about 475 bytes of JSON, roughly 135 tokens at 3.5 bytes per token, so 54 of them need about 7,300 tokens; with this repository's own average statement length (370 characters, `invariants.yaml`) the same reserve holds about 38. A reasoning model spends reply tokens on thinking before the answer and shares the same reserve. 8,192 is therefore a floor that fits a typical answer without thinking, not a guarantee; a larger context gets a proportionally larger reserve. An answer that does not fit ends with `finish_reason: "length"` and `invalid-output` (exit `1`, below), never a cut answer.
- **Reasoning tokens count against the final reserve** (amended 2026-12-15, with `--final-answer`). A server generates the reasoning and the answer in one reply; both use up `R_final`. In `plain` mode a model that reasons before answering may spend most of the reserve on reasoning (718 reasoning tokens in the by-hand run above; far more on a large repository), so a long reasoning phase can end in a cut-off answer: `finish_reason: "length"`, `invalid-output` (truncated), exit `1`. The reserve is not enlarged for `plain`; the remedy is a larger `--context` (which enlarges `R_final` proportionally) or a server-side limit on reasoning, both the user's choice. invariantly sends no `max_tokens` in either mode.
- **Exploration turns: `R_explore = 2,048` tokens.** An exploration reply carries at most 4 tool calls with arguments of at most 1 KiB each; its free text is not kept. A thinking model can still exceed it; the server then reports `finish_reason: "length"` (case 2).

#### Read budget, derived

Notation, all in UTF-8 bytes of the JSON as sent: `F` = the fixed part of the final request (system message, the command's prompt, the final user message with the schema text, message framing), known exactly before the first request; `E` = everything exploration adds to the conversation (assistant messages carrying only `tool_calls`, and `tool` messages); `T` = the three tool definitions (exploration requests only, at most 2 KiB); `A` = 5,120, the most one assistant message can add (4 calls × (1 KiB arguments + 256 bytes framing)).

- The final request must pass check 3: `(F + E) ÷ 2.5 ≤ C − R_final`, i.e. `E ≤ 2.5 × (C − R_final) − F`.
- The read budget is **`B = min(1 MiB, 2.5 × (C − R_final) − F − A)`**. Tool results are cut so that `E ≤ B` after each turn, and exploration ends when `E` reaches `B`. The next assistant message adds at most `A`, so `E` never exceeds `2.5 × (C − R_final) − F` and the final request always passes check 3.
- Every exploration request is smaller than the final request's limit plus `T`, and `2.5 × (R_final − R_explore) ≥ 15,360 > T`, so exploration requests pass check 3 as well.
- If `B` is below 8 KiB (a `--context` too small for the job's fixed part, for example a link job with a very long target-rule line at 16384), the job stops with `bad-options` (exit `2`) before any connection, naming the smallest `--context` that would work.

At the default `--context 32768` with the `candidates-v3` prompt (plus `skip-registry-v1`):

| Item | Bytes |
|---|---|
| Final-request limit `2.5 × (32,768 − 8,192)` | 61,440 |
| `F`: system message (≤ 2,048, cap of the system part; `local-system-v2`'s is 1,152) + prompt 2,516 + final message with schema (592) and the v2 final text (380) ≈ 1,000 + framing ≈ 200; with v2 the measured `F` of the `candidates-v3` job is 4,601 | ≤ 5,764 (4,601 measured) |
| `A` (also the room the last reply's text uses, ≤ 4,130 bytes with framing) | 5,120 |
| **`B` = 61,440 − `F` − 5,120** | **≥ 50,556; 51,719 measured (≈ 50.5 KiB)** |
| of which assistant `tool_calls` messages (≈ 250 bytes per call; 20 calls) | ≈ 5,000 |
| of which budget lines (≤ 55 bytes per tool result; 20 results) | ≈ 1,100 |
| of which tool results (line-number prefixes and JSON escaping included) | ≈ 44,500 |
| Largest exploration request `F − 700 + T + B + A` | ≈ 62,788 ≤ `2.5 × (32,768 − 2,048)` = 76,800 |

**Consequence, stated plainly:** at a 32K context the model can read roughly **40–50 KiB of the repository in one job**. A repository larger than that is only sampled, and what the model sees depends on which files it opens first. A failed A02 measurement at 32K may therefore reflect the window, not the model; the measurement records `--context` and the bytes read, and a result is reported as "model X at context Y", never as a verdict on the model alone. The planned docs text (`docs/agent-runner.md`) says: "With `--context 32768` the model reads about 40–50 KiB of your repository in one run; larger repositories are only sampled, so results depend on the context you give the server. Use the largest context your server and hardware allow, and pass the same value as `--context`." Context management (dropping old tool results, or splitting the work by directory) is under *Later*, only with its own measurement.

#### The budget line and the last reply's text in the arithmetic (amended 2026-12-15, `local-system-v2`)

- **The budget lines are inside `E`.** `lineMax` is the length, as sent, of the longest budget line the job can write (`B` and `left ≤ B` written in KiB, 24 turns): at most 59 bytes at `B` = 1 MiB, 55 bytes at the default context. While a turn's tool results are cut (*Read budget, derived*), every tool message of that reply reserves `lineMax` for its own line, in addition to the framing already reserved for the later messages; `TURNS_NOTE` is added only when it fits with those lines. The lines are then appended, each at most `lineMax`, so `E ≤ B` still holds after every turn and the formula for `B` is unchanged. A reply with 8 calls echoed (the most that are answered at all) reserves at most 8 × 59 = 472 bytes.
- **The last reply's text uses the room `A` already leaves.** After the last turn `E ≤ B`, so the final request without the text is at most `F + B ≤ 2.5 × (C − R_final) − A`. The text adds at most 4,096 + 34 bytes ≤ `A` = 5,120, so the final request with it still passes check 3. The check is still made before sending, and the text is dropped if it would not fit (step 5).
- **Exploration requests are unchanged in bound:** they never carry the text, and the lines are inside `E`, so the bound in *Read budget, derived* holds as stated.
- **What it costs the repository text:** about 55 bytes per tool result, ≈ 1.1 KiB over a job of 20 calls at the default context, which the table above now counts; the reply text costs no read budget.

#### `max_tokens` is not sent

The runner sends no `max_tokens` (or `max_completion_tokens`) in any request. A cap there would cut answers that would have fit the remaining context, and servers differ in which of the two fields they honour; the reserves above are invariantly's own arithmetic, not a server limit. Consequence: `finish_reason: "length"` can come either from the context being full or from a **server's own output-token cap** (a server may be started with a default prediction limit). The runner cannot tell which, so both are handled the same way (case 2 in exploration, `invalid-output` for the final answer), and the message names both causes: "the answer was cut off: the context is full or the server limits the length of a reply". Phase 1 records, per checked server, its default output cap.

**Silent truncation** (Ollama drops the oldest messages instead of failing, R2) is prevented only when `--context` is not larger than what the server really loaded: check 3 then stops the run before the server would truncate. If the user's `--context` is larger than the server's, a truncating server can drop content without any sign invariantly can rely on. A check that the reported `prompt_tokens` grows from request to request was considered and is **not** used: servers that reuse a prompt cache may report only the newly processed tokens, which would stop good runs; phase 1 records, per researched server, whether `usage` reports totals on a warm cache, and the check is proposed again only for evidence that it is reliable. The notice and the docs say: set `--context` to the context the server loaded (and, on Ollama, raise its default with `OLLAMA_CONTEXT_LENGTH`).

### Failure kinds and exit codes

The `local` runner adds failure kinds to `RunnerFailure`; `exitCodeFor` keeps its rule (`1` the agent ran but its output is unusable, `2` everything else).

| Kind | Exit | When |
|---|---|---|
| `ci` | 2 | `CI` set |
| `bad-options` | 2 | missing or invalid `--endpoint`, `--model`, `--timeout`, `--context`; non-loopback endpoint; `INVARIANTLY_LOCAL_API_KEY` with a control character or line break (message names the variable, never the value); a read budget below 8 KiB |
| `unsupported-platform` | 2 | native Windows, as for `claude` (see *Platforms*) |
| `unreachable` | 2 | connection refused, reset or not possible; TLS failure |
| `redirect` | 2 | any `3xx` |
| `refused-auth` | 2 | `401` / `403`; the message names `INVARIANTLY_LOCAL_API_KEY` (set it, or the server refused it; Q8, D36) |
| `server-error` | 2 | any other non-`2xx`, including an unknown model (`404`) |
| `invalid-response` | 2 | a `2xx` body that is not the chat-completion JSON, or an exploration response over 4 MiB: the server, not the model, misbehaved |
| `context-exhausted` | 2 | cases 1, 3 and 4 in any request; case 2 in exploration only |
| `timeout` | 2 | as for `claude`; the message says where the job was: `stopped during exploration turn N` or `stopped while waiting for the final answer` (added in PR #152 after the maintainer's by-hand run) |
| `denied-tool` | 1 | 10 refused tool calls (Q9) |
| `invalid-output` | 1 | the final content is not JSON, does not match the schema, was cut off (`finish_reason: "length"`: context full or the server's own output cap), or the final response is over 4 MiB |
| `empty` | 1 | no candidate (candidate jobs), as today |

Messages are invariantly's own (INV-16): they start `✖ local runner:` and never contain server text, model text, a tool result or the API key. Server error bodies are read only to classify `context-exhausted` (case 1).

### The notice (printed before the first request)

```text
ℹ analyze: sending content of <root> to the model server you named: http://127.0.0.1:8080/v1, model <name>
  invariantly's own read-only tools read files in this repository; what they read goes to that server and nowhere else.
  API key: sent (from INVARIANTLY_LOCAL_API_KEY)        ← or: API key: none (INVARIANTLY_LOCAL_API_KEY not set)
  Context: 32768 tokens (--context); about 49 KiB of the repository can be read in this run.
  Experimental: no model has passed invariantly's measurement yet (see docs/agent-runner.md).
  One agent, no retries, stopped after 60 min. Nothing is written.
```

With `--final-answer plain`, one more line follows the `Context:` line: `  Final answer: plain (no server-enforced schema; validated by invariantly)`. With `schema` (the default, or given explicitly) the notice is unchanged byte for byte, so that every existing run keeps its stderr. The API-key line names the variable only, never the value or its length. The context line shows `--context` and the job's read budget, so a user sees how much of the repository a run can cover. The endpoint and model are printed after removing control and bidirectional characters, as other user-supplied paths are. The `Experimental` line names no model and stays until a measurement passes (Q4); after that it is replaced by a line pointing to the measured results, still naming no model as recommended. `propose`, `link` and `init` adapt the last line as their `claude` notices do today. The `claude` runner's notice is unchanged.

**Progress lines** (added in PR #152 after the maintainer's by-hand run, in which a job hit `--timeout 30` with no sign of what happened). After every exploration reply, and before each final request, the runner prints one line to stderr, built from invariantly's own counts only:

```text
  turn 3: 2 tool calls (1 refused); 12 of 51 KiB read; server reported 8123 prompt tokens; 4 min 10 s elapsed
  turn 4: no tool calls; 12 of 51 KiB read; 4 min 31 s elapsed
  final answer requested; 4 min 31 s elapsed
  final answer refused (not valid JSON); asking once more
  final answer requested; 4 min 55 s elapsed
```

The line counts the reply's tool calls and how many were refused, the bytes the job has explored (`E`) against its read budget (`B`), the prompt tokens only when the server reported them for that request, and the time since the job started. It never contains a tool name's arguments, a path, model text, server text or the API key. stdout and `--json` are unchanged. A `timeout` message names where the job was (*Failure kinds*).

### Prompt and `promptVersion` (Q6)

The user message is the command's prompt byte for byte (`candidates-v3`, with `skip-registry-v1` when `propose` has a registry, or `link-v1` plus the target-rule line). The system message, final instructions and correction are one file, `prompts/local-system-v3.md` (the system part before the line `<!-- final-turn -->`, at most 2 KiB; the final-turn text up to `<!-- correction -->`, then the fixed correction), copied into `dist/` like the others. `promptVersion` in `--json` keeps its shape (a string) and becomes, for the local runner only, `<command prompt version>+local-system-v3+<12 hex>` (for `analyze`: `candidates-v3+<12 hex>+local-system-v3+<12 hex>`); with `--runner claude` it is unchanged.

Only v3 ships. The build clears `dist/prompts` before copying prompts. v1 and v2 remain in git history. The hash covers the entire file including both markers and the correction. The JSON shape is unchanged.

### `doctor --runner local`

`invariantly doctor --runner local --endpoint <url> [--model <name>]` reports, without sending any repository content and without starting a generation:

1. whether the URL passes the endpoint policy (and why not);
2. whether `GET <endpoint>/models` answers `200` within 10 s, with the same network rules as a run (no redirect, no proxy, 64 KiB cap, and `Authorization: Bearer` from `INVARIANTLY_LOCAL_API_KEY` exactly as in a run, D36);
3. `API key: sent (from INVARIANTLY_LOCAL_API_KEY)` or `API key: none (INVARIANTLY_LOCAL_API_KEY not set)`; a `401`/`403` is reported with the same message as in a run, naming the variable;
4. with `--model`: whether that id is in the list (`listed`, `not listed`, or `list not readable`);
5. the context length only when the `/models` entry carries the *loaded* length in a field invariantly knows (today only vLLM's `max_model_len`; llama.cpp's `n_ctx_train` is the trained length and is not reported as loaded, R2); otherwise `unknown — pass --context`. Server-specific paths (`/props`, `/api/ps`, `/api/v1/models`) are not queried in this version; the docs say per server how to read the loaded context by hand;
6. one line saying that tool calling and schema-constrained output are not checked by `doctor`.

Exit `0` when the endpoint answered and, with `--model`, the model is listed; `2` otherwise. `doctor` keeps exiting `2` in CI and on Windows. `doctor` without `--runner` is unchanged byte for byte. `doctor` reads nothing from the repository. A `--probe` that sends one fixed, synthetic request (text shipped in the package, no repository content) to check tool calling and constrained output is listed under *Later*: on slow hardware it takes minutes, and its result depends on sampling.

### Platforms

macOS, Linux and WSL, as for the `claude` runner. Native Windows is refused (`unsupported-platform`) in this version although no child process is involved, because the confinement relies on `O_NOFOLLOW` and POSIX `lstat` semantics; junctions and other reparse points need their own design and tests.

### Measurement before any recommendation (phase 2)

- **Method:** A02 as run for the `claude` runner (`.ai/specs/research/a02-blind-test-rubric.md`; runs 1–2 on Pilot A, run 3 on the second repository): the same blind copy of Pilot A with its owner-reviewed baseline (17 rules + 1 owner-added, scored separately), scoring pre-registered on the measuring issue before the run (found / partial 0.5 / missed; one proposal covers at most one baseline rule; match by meaning; noise as in the rubric), labels shuffled before scoring, judged by the owner.
- **Pass bar (D18, unchanged):** at least 70% of baseline rules found and at most 30% of proposals noise.
- **Recorded with the result:** server and version, model and quantization, loaded context, `--context`, `--timeout`, `--final-answer` (amended 2026-12-15), hardware class, wall time per job, turns, tool calls, bytes read, tokens reported, prompt versions; no machine or person names.
- **Measure each version separately.** Never pool v1, v2 and v3 results. v2 changed the exploration hand-over and v3 adds a second chance after a format refusal. Record the full `promptVersion` and mode. Version 2 added budget lines to tool results and carried the last exploration notes into the final request. The v3 correction (D38) was not used in measurements 4 and 5; it was first exercised in measurement 6 (directed passes), in 2 of 12 passes, successful in both. Recorded so far: six measurements, all fails: [measurement 1](research/2026-12-15-local-runner-a02-measurement.md) (#161, v1), [measurement 2](research/2026-12-15-local-runner-a02-measurement-2.md) (#164, v1), [measurement 3](research/2026-12-15-local-runner-a02-measurement-3.md) (#168, v2), [measurement 4](research/2026-12-16-local-runner-a02-measurement-4.md) (#171, v3, context 32768; the first with a usable output: coverage 5.9%, noise 42.9%) and [measurement 5](research/2026-12-16-local-runner-a02-measurement-5.md) (#173, v3, context 65536: coverage 11.8%, noise 45.5%; results at different contexts are not pooled) and [measurement 6](research/2026-12-16-local-runner-a02-measurement-6.md) (#179, v3, context 32768, `--passes 12`, the first directed-passes measurement: 44 proposals, coverage 23.5%, noise 45.5%; passes-mode results are not pooled with single-pass results).
- **Each `--final-answer` mode is measured on its own** (amended 2026-12-15). A result holds for the mode it was run in; a run in one mode is never scored, reported or combined as a result of the other, and a pass in one mode says nothing about the other. The mode is recorded with every result.
- **`link` and `init`'s link step:** the D32 measurement method (precision ≥ 90% of surviving links correct, rule recall ≥ 70%) on the first pilot repository before the docs say more about local `link` than "experimental".
- **Until a model passes:** the runner is labelled experimental (Q4), the docs state the measured numbers (including a failed run), and the tool never recommends, names or ranks a model or a server product. A pass is a statement about one model on one setup; the docs say so.

## 📝 Delta

### Capability: local-runner

#### ADDED Requirement: Explicit selection, never a fallback
Agent commands SHALL run the `local` runner only when `--runner local` is given with `--endpoint` and `--model`. No environment variable SHALL select or configure it. A failure of the local runner SHALL NOT start `claude` or contact any other URL; the `claude` runner SHALL NOT contact an endpoint. Local-runner flags without `--runner local` SHALL be a usage error.

##### Scenario: Default unchanged
- WHEN `invariantly analyze` runs with no `--runner` and a fake `claude` on `PATH`
- THEN its arguments, stdout, stderr and exit code are byte-identical to 0.0.13, and the `net-trace.mjs` preload records no `net.connect` and no `dns.lookup` by the invariantly process

##### Scenario: No fallback
- WHEN `analyze --runner local --endpoint http://127.0.0.1:<closed port>/v1 --model m` runs with a fake `claude` on `PATH`
- THEN it exits `2` with `✖ local runner:` and `unreachable`, the fake `claude` recorded no start, and `net-trace.mjs` records exactly one connection attempt, to `127.0.0.1` on that port

##### Scenario: Flag without runner
- WHEN `analyze --endpoint http://127.0.0.1:8080/v1`
- THEN exit `2`, usage error, no process started and no connection

#### ADDED Requirement: Network boundary
The local runner SHALL connect only to the host and port of `--endpoint`; accept only loopback hosts; never follow a redirect; ignore proxy environment variables; read no credential but `INVARIANTLY_LOCAL_API_KEY` and send it only as `Authorization: Bearer` to the endpoint, and only when it is set and not empty; never print, log, write or return that value; never retry an HTTP failure; and open no other connection.

##### Scenario: Redirect not followed
- WHEN the test server answers `307` with `Location` pointing at a second recording server
- THEN exit `2` (`redirect`), the second server saw no connection

##### Scenario: Proxy ignored
- WHEN `HTTP_PROXY`, `HTTPS_PROXY` and `NODE_USE_ENV_PROXY=1` point at a recording proxy
- THEN the proxy saw no connection and the request reached the endpoint directly

##### Scenario: Non-loopback refused
- WHEN `--endpoint http://192.0.2.10:8080/v1` (or a host name other than `localhost`)
- THEN exit `2` (`bad-options`), and `net-trace.mjs` records no DNS lookup and no connection

##### Scenario: Credentials in the URL
- WHEN `--endpoint http://user:secret@127.0.0.1:8080/v1`
- THEN exit `2`, and `secret` appears in no output

##### Scenario: Only the named key, only to the endpoint
- WHEN the environment holds `INVARIANTLY_LOCAL_API_KEY=sentinel-local`, `OPENAI_API_KEY=sentinel-openai` and `ANTHROPIC_API_KEY=sentinel-anthropic`, a recording proxy is configured and a second recording server exists, and a job runs (including one that ends in `refused-auth` and one where the fake server echoes the key in an error body)
- THEN every request the fake endpoint received carries exactly `Authorization: Bearer sentinel-local`; no request carries `sentinel-openai` or `sentinel-anthropic`; the proxy and the second server saw no connection; `sentinel-local` appears in no stdout, stderr, `--json` document, failure message, tool result or file (`fs-trace.mjs`: no write); the notice says `API key: sent (from INVARIANTLY_LOCAL_API_KEY)`

##### Scenario: No key, no header
- WHEN `INVARIANTLY_LOCAL_API_KEY` is unset, and again when it is empty, while `OPENAI_API_KEY=sentinel-openai` is set
- THEN no request carries an `Authorization` header or the sentinel, and the notice says `API key: none (INVARIANTLY_LOCAL_API_KEY not set)`

##### Scenario: Key with a line break
- WHEN `INVARIANTLY_LOCAL_API_KEY` contains `\r\n` or another control character
- THEN exit `2` (`bad-options`), the message names the variable and not the value, and `net-trace.mjs` records no connection

##### Scenario: Server refuses
- WHEN the fake server answers `401`, with and without a key set
- THEN exit `2` (`refused-auth`), the message names `INVARIANTLY_LOCAL_API_KEY`, and nothing was retried

#### ADDED Requirement: Confined read-only tools
The tools SHALL read only regular, non-binary files inside the work tree, outside `.git`, through no symbolic link, within the per-call and per-job caps; SHALL write nothing and start no process; and SHALL treat tool results as data.

##### Scenario: Escapes refused
- WHEN the fake server's model calls `read_file` with `../outside.txt`, `/etc/hosts`, `.git/config`, `.GIT/config`, `sub/.git/config`, a path through a symbolic link to a file inside the tree, and a binary file
- THEN each gets an error result, no file outside the tree, under `.git` or behind the link was opened (file-system trace), and the run continues

##### Scenario: Repeated probing stops the run
- WHEN the model makes 10 refused calls in one job
- THEN exit `1` (`denied-tool`), nothing written

##### Scenario: Budget
- WHEN the model reads more than the job's read budget `B`
- THEN the call that reaches the budget gets a result cut to the bytes left, it does not count as refused, and the next request has no `tools` and carries `response_format`

##### Scenario: A job that uses the whole budget reaches the final request
- WHEN `--context 32768` and the fake model calls `read_file` on large files, 4 calls per reply, until the budget is used up
- THEN the final request is sent (no `tools`, with `response_format`), its estimate (bytes ÷ 2.5) is at most 32,768 − 8,192 tokens, every exploration request's estimate is at most 32,768 − 2,048, and the job does not end in `context-exhausted`; the same holds at `--context 16384` and `131072`

##### Scenario: Swap between check and open
- WHEN the injectable file-system seam replaces a directory with a symbolic link to a directory outside the tree between `lstat` and `open`, for each of the three tools
- THEN the call is refused and nothing outside the tree was read

#### ADDED Requirement: Schema-constrained final answer, validated as today
The final answer SHALL be requested in a request without tools, with `response_format` `json_schema` carrying `CANDIDATES_SCHEMA` or `LINKS_SCHEMA` byte-identical to `candidates.ts`, and SHALL be accepted only after `isAgentOutput` / `isLinksOutput`.

##### Scenario: Server ignores the schema
- WHEN the fake server returns valid JSON that violates the schema
- THEN exit `1` (`invalid-output`, schema), nothing written

##### Scenario: Thinking before the answer
- WHEN the final content is `<think>…</think>` followed by valid JSON, and `reasoning_content` holds more text
- THEN the JSON is used and neither the thinking nor `reasoning_content` appears in any output

##### Scenario: Answer only in the reasoning field (amended 2026-12-15)
- WHEN the final `content` is empty, whitespace-only, only a `<think>` block, or missing, and `reasoning_content` holds valid JSON (optionally after a leading `<think>` block)
- THEN the JSON is used exactly as if it were in `content`, and stderr carries the one line `final answer read from the reasoning field (content was empty)`

##### Scenario: Non-empty content is never replaced
- WHEN on both attempts the final `content` is non-empty but not valid JSON, and `reasoning_content` holds valid JSON
- THEN exit `1` (`invalid-output`, not valid JSON), `reasoning_content` is not read and no progress line about it is printed

##### Scenario: Both fields unusable
- WHEN on both attempts the final `content` is empty and `reasoning_content` is not valid JSON or violates the schema
- THEN exit `1` (`invalid-output`, as today), nothing used, and no reasoning text on stdout or stderr

#### ADDED Requirement: Final answer without a server-enforced schema, opt-in (amended 2026-12-15)
With `--final-answer plain`, the final request SHALL be sent without `response_format` and otherwise unchanged, and the answer SHALL be accepted only after the same parsing and `isAgentOutput` / `isLinksOutput`, with one added step: an answer that is, as a whole, exactly one Markdown code fence is unwrapped. The default SHALL be `schema`, unchanged.

##### Scenario: Default unchanged
- WHEN `--final-answer` is not given, or is `schema`
- THEN the final request carries `response_format` byte for byte as before, the notice is unchanged, and two fenced answers give `invalid-output` (not valid JSON), exit `1`

##### Scenario: Plain request
- WHEN `--final-answer plain`
- THEN the final request has no `response_format` and no `tools`, the same messages (the schema as text in the last one), and the notice has the line `  Final answer: plain (no server-enforced schema; validated by invariantly)`

##### Scenario: Plain accepts JSON and one whole-answer fence
- WHEN the final answer is plain JSON, pretty-printed JSON, or one fence opened by ```` ``` ```` or ```` ```json ```` and closed by ```` ``` ```` around valid JSON (in `content`, or in `reasoning_content` under the existing rule)
- THEN the candidates are used, as from an unfenced answer

##### Scenario: Plain refuses anything else
- WHEN the final answer has prose before or after a fence, two fences, an unclosed fence, a fence with another tag, or JSON inside prose
- THEN apply D38 once if space permits. A second such answer exits `1` (invalid JSON).

##### Scenario: Invalid value or wrong runner
- WHEN `--final-answer` is given without `--runner local`, or with a value other than `schema` or `plain`
- THEN exit `2` before any connection

#### ADDED Requirement: Explicit hand-over to the final answer (amended 2026-12-15, `local-system-v2`)
Every tool result SHALL end with one line written by invariantly with the read budget and turns left, numbers only, counted in the read budget. The final request SHALL use the `local-system-v3` final text, SHALL carry no `tools`, and SHALL carry, of the model's replies, only the non-empty `content` text of the last exploration reply (at most 4,096 bytes as sent, dropped whole when longer or when the request would not fit), never `reasoning_content` or another field; exploration requests SHALL carry the replies' tool calls only. The runner SHALL follow the single correction rule in step 5 (D38).

##### Scenario: Budget line
- WHEN the model calls tools in several turns, including refused calls and calls beyond the fourth
- THEN every tool result in every later request ends with `[read budget: <left> of <B> KiB left; <n> of 24 turns left]`, `<left>` is `B` minus everything explored so far with that line counted at its longest, in whole KiB, and `<n>` is 24 minus the turn; after the read-budget or turn-limit note the line comes last

##### Scenario: The last reply's text
- WHEN the last exploration reply has `content` `<think>…</think>` followed by notes, and earlier replies had text and `reasoning_content`
- THEN only the final request carries the notes (as that reply's assistant `content`), no exploration request carries any reply text, no request carries reasoning, and stdout and stderr carry none of it, in both final-answer modes

##### Scenario: Not sent
- WHEN that `content` is empty, whitespace-only, only a `<think>` block, missing, not a string, longer than 4,096 bytes as sent, or the final request would exceed its limit with it
- THEN the final request is sent exactly as without it, once, and nothing is cut

##### Scenario: Whole budget used
- WHEN the job uses its whole read budget at `--context` 16384, 32768 or 131072 with 4,096 bytes of notes in every reply
- THEN the final request carries the last notes and passes check 3, and every exploration request passes check 3

#### ADDED Requirement: Context window never silently exceeded
The runner SHALL stop with exit `2` (`context-exhausted`) when the server refuses a request for its length, an exploration reply ends with `finish_reason: "length"`, its own estimate of a request exceeds `--context` minus that turn's reply reserve, or the reported `prompt_tokens` exceed `--context`; a final answer cut off by the limit SHALL be `invalid-output` (exit `1`); it SHALL never use a truncated or repaired answer.

##### Scenario: Truncated final answer
- WHEN the final reply has `finish_reason: "length"` and content that is the start of valid JSON
- THEN exit `1` (`invalid-output`, truncated), nothing used or written

##### Scenario: Guard before sending
- WHEN, through the runner's unit seam, a request whose estimate exceeds `--context` minus its reserve is about to be sent
- THEN exit `2` (`context-exhausted`) and that request was never sent

##### Scenario: Context too small for the job
- WHEN the job's fixed part leaves a read budget below 8 KiB at the given `--context`
- THEN exit `2` (`bad-options`) before any connection, naming the smallest `--context` that would work

#### ADDED Requirement: `doctor --runner local`
`doctor --runner local` SHALL send no repository content and start no generation; it SHALL make at most one `GET <endpoint>/models` request under the same network rules and report the items listed in *`doctor --runner local`*.

##### Scenario: Reachable, model listed
- WHEN the fake server lists `m` and `doctor --runner local --endpoint … --model m` runs
- THEN exit `0`, stdout names the endpoint, `listed`, the API-key line, the context length or `unknown — pass --context`, and that tool calling is not checked; the fake server saw exactly one `GET /v1/models` (with `Authorization: Bearer <value>` when `INVARIANTLY_LOCAL_API_KEY` is set, without it otherwise) and no `POST`

#### MODIFIED Requirement: No agent in CI (INV-12)
Agent commands SHALL neither start an agent CLI nor open a connection to a model endpoint when `CI` is set; exit `2`.
Frozen by: the existing `[INV-12]` tests, plus one new case per command with `--runner local` and a recording server that must see no connection.

#### MODIFIED Requirement: At most two agents, one by default, never retried (INV-14)
The `local` runner SHALL run one job at a time, send each request at most once and never restart a job. Only a format refusal permits one corrected final request under D38.
Frozen by: the existing `[INV-14]` tests (unchanged for `claude`), plus a recording server that counts requests per job.

## 📝 Architecture

| File | Change | Contract path |
|---|---|---|
| `packages/cli/src/local-runner.ts` | new: the loop, limits, context checks, failure kinds, `describeLocalFailure` | proposed new |
| `packages/cli/src/local-tools.ts` | new: the three tools and their confinement | proposed new |
| `packages/cli/src/local-http.ts` | new: endpoint policy, the only network code, dedicated agent, size cap | proposed new |
| `packages/cli/src/runner.ts` | a `runner` option on the shared entry, dispatching to `local-runner.ts`; `claude` path unchanged | yes |
| `packages/cli/src/doctor.ts` | `--runner local` report | yes |
| `packages/cli/src/analyze.ts`, `propose.ts`, `link.ts`, `init.ts` | pass the runner options, local notice; `init.ts`'s prefix strip also strips `✖ local runner: ` | yes |
| `packages/cli/src/index.ts` | flag parsing, `--help`, exit-code text | (INV-04 component) |
| `packages/cli/prompts/local-system-v3.md` | system message, final instructions and correction | — |
| `docs/agent-runner.md`, `docs/commands.md`, `SECURITY.md`, `README.md` | the second runner, labelled experimental, with the measured numbers and the 40–50 KiB consequence of a 32K context; `SECURITY.md` *Threat model* amended for `INVARIANTLY_LOCAL_API_KEY` (D36); README links stay absolute | — |
| `AGENTS.md` | *Never* rule on AI credentials amended to name `INVARIANTLY_LOCAL_API_KEY` and its limits (D36); Task Router row for the new modules | — (part of PR 1, a `contract-change` PR) |
| `invariants.yaml` | new rules and re-wordings (*Proposed rules*), new contract paths | yes |

Dependencies: none new. `ajv` and `yaml` stay the only runtime dependencies. `check`, `validate`, `apply` and `stamp` never load the local runner (they load no runner today; INV-06, INV-24, INV-28 unchanged).

Testing without a real model: a fake OpenAI-compatible server in the test process (Node `http`, loopback, random port) scripted per test (tool calls, final content, `usage`, `finish_reason`, status codes, redirects), a recording "elsewhere" server and a recording proxy for the network scenarios, and the existing `fs-trace.mjs` preload for the confinement scenarios. CLI tests run the built `dist/` as today. A real-model run is the phase-2 measurement, not a test.

## 📝 Proposed rules (Ask First; approved or changed by the maintainer in the implementation PRs; re-check the next unused id before committing)

New (the next unused id today is INV-30):

- **INV-30 (network boundary).** "With `--runner local`, invariantly connects only to the host and port of `--endpoint`, only when that host is a loopback address, resolves no host name, follows no redirect, uses no proxy from the environment, reads no credential but `INVARIANTLY_LOCAL_API_KEY` and sends it only as `Authorization: Bearer` to that endpoint when it is set and not empty, never prints, logs, writes or returns its value, sends each request at most once, opens no other network connection, and never starts an agent CLI; with the default runner it never contacts an endpoint." Components: `local-http.ts`, `local-runner.ts`, `runner.ts`, `index.ts`.
- **INV-31 (confined tools).** "The local runner's tools read only regular files inside the work tree, never under a `.git` segment in any letter case, never through a symbolic link, never a binary file, within fixed per-call and per-job byte caps; they write, move or delete no file, start no process, and their results are sent only to the endpoint as data, never printed or used as a path invariantly opens." Components: `local-tools.ts`, `local-runner.ts`.
- **INV-32 (limits and context).** "The local runner stops a job at its timeout, ends exploration at its turn cap and read budget, ends every tool result with a line of its own giving only the read budget and turns left, counts those lines in the read budget, and exits `2` without using any output when the server refuses a request for its length, an exploration reply ends because no room was left, or a request's estimated or reported size exceeds `--context`; a final answer cut off by the limit exits `1`; it first asks for the final answer in a request without tools that says exploration is over and no tool is available, and sends back in that request, of the model's replies, only the `content` text of the last exploration reply, and only when it is non-empty after a leading `<think>` block, at most 4 KiB (otherwise dropped whole, never cut) and the request still fits; it never sends back reasoning, and earlier replies only as their tool calls; it reads the final answer from the reply's `content`, and from `reasoning_content` only when `content` is missing or empty after a leading `<think>` block, with the same parsing and schema check, never merging the two fields; it asks for the final answer with `response_format` `json_schema` unless `--final-answer plain` is given, validates it against the same schema in both modes, and only with `--final-answer plain` removes the opening and closing line of an answer that is, as a whole, exactly one Markdown code fence, leaving the lines between them unchanged; only if the first complete answer fails JSON parsing or schema validation, it asks exactly once more within the same timeout, without tools, in the same mode, with identical messages plus a fixed user correction and no part of the refused reply. If the correction would exceed the context estimate including the reply reserve, it keeps the original refusal (exit `1`) without sending it. Both answers undergo the same checks. It never uses a truncated or repaired answer." Components: `local-runner.ts`. *Re-worded 2026-12-15 (owner decision) for the final answer read from `reasoning_content`: INV-32 already owned final-answer handling (the `<think>` strip, `reasoning_content` ignored, no repaired answer; its tests guard them), so the fallback belongs to it rather than to INV-13 (schema validation) or INV-16 (exit codes, own messages), whose statements do not change.* *Re-worded again 2026-12-15 (owner decision) for `--final-answer plain`, for the same reason: how the final answer is requested and parsed, and the promise that no truncated or repaired answer is used, are INV-32's. The fence step is defined so that it stays true to "never repaired": it removes two delimiter lines and nothing else (*The agent loop*, step 6). INV-13 still holds as written (the output is schema-validated by invariantly in both modes and never executed), and so does INV-16 (the same exit codes, only invariantly's own messages: the new notice line and the new `bad-options` reason are fixed text); neither is re-worded.* *Re-worded a third time 2026-12-15 (owner decision) for `local-system-v2`, the explicit hand-over to the final answer: the budget line in every tool result is a limit the runner keeps and counts, and what the final request carries is the final-answer handling INV-32 already owns, so both go into INV-32. No rule said that reply text is never sent back; that promise was in step 4 of this spec and in `docs/agent-runner.md` (*Output is data*), and both are re-worded there: earlier replies are still sent back only as tool calls, and the last reply's text goes back only to the endpoint, in the final request. INV-31 is not re-worded: tool results are still sent only to the endpoint as data and never printed; the budget line is invariantly's own text appended to them. INV-13 is not re-worded: the output is still data, schema-validated and never executed (the last reply's text is model text returned to the same model, never executed or used as a path). INV-16 is not re-worded: invariantly still prints only its own messages, and no new message or progress line is added.*

Re-worded (the `claude` runner's meaning unchanged):

- **INV-12:** "Agent commands never start an agent CLI or open a connection to a model endpoint when CI is set (to anything but empty, false or 0); they exit 2." + `local-runner.ts`, `local-http.ts`.
- **INV-13:** "Neither agent runner writes a file; the `claude` runner starts the agent with read-only tools only (…as today…), the `local` runner offers only its own read-only tools; both treat the output as data that is schema-validated and never executed." + `local-runner.ts`, `local-tools.ts`.
- **INV-14:** "The `claude` runner runs one agent at a time by default and never more than two at once, and starts each agent at most once; the `local` runner runs one job at a time, never repeats exploration or retries failed HTTP requests, and asks for the final answer once more only after a format refusal under INV-32." + `local-runner.ts`.
- **INV-15:** add "and never name, recommend or rank a model or a model server" + `local-runner.ts`, `doctor.ts`, `docs/agent-runner.md`.
- **INV-16:** "…`1` (the agent ran but its output is empty or invalid, the `claude` agent used a refused tool, or the `local` model made 10 refused tool calls)…; prints only its own failure messages, never the agent's or the server's text." + `local-runner.ts`. "Its own messages" includes the `local` runner's progress lines on stderr (*The notice*): counts and elapsed time only, never a tool argument, a path, model or server text, or the key.
- **INV-11 (re-worded, Q8 (b), D36):** "invariantly never opens, reads, prints or copies an agent CLI's credential or session files, never adds credentials to an agent CLI's environment or arguments, and never starts a sign-in of its own. The only credential it reads is `INVARIANTLY_LOCAL_API_KEY`, only with `--runner local`, which it sends only as `Authorization: Bearer` to the configured endpoint and never prints, logs, writes or puts in any output; it reads no other credential variable." + `local-http.ts`, `local-runner.ts`.

New contract paths: `packages/cli/src/local-runner.ts`, `packages/cli/src/local-tools.ts`, `packages/cli/src/local-http.ts` (and the AGENTS.md Task Router row for them). The `AGENTS.md` *Never* rule and the `SECURITY.md` threat model are amended for D36 in the same PR 1.

## 📝 Edge Cases & Failure Scenarios

| Case | What the user sees |
|---|---|
| Server not running | exit `2`, `✖ local runner: nothing answers at http://127.0.0.1:8080/v1`; `claude` is not tried |
| Wrong model name | exit `2` (`server-error`, HTTP 404 or 400); `doctor --runner local --model …` shows `not listed` |
| Server without function calling (or not enabled, R2) | the model answers without tool calls; exploration ends at once; the final answer comes from the prompt alone, usually `empty` or poor; the measurement notes it. Not detected separately: tool support is not discoverable through the API |
| Server ignores `response_format` | the content may be prose; `invalid-output` (exit `1`) |
| Reasoning model thinks inside the final turn | handled as in step 6; thinking shares `R_final`; a final reply cut off (`finish_reason: "length"`) is `invalid-output`, exit `1`, nothing used |
| Server caps reply length on its own (a default prediction limit) | the runner sends no `max_tokens`; a cut reply looks the same as a full context: exit `2` in exploration, `invalid-output` exit `1` in the final turn; the message names both causes |
| Server requires an API key, `INVARIANTLY_LOCAL_API_KEY` not set | exit `2` (`refused-auth`), the message says to set `INVARIANTLY_LOCAL_API_KEY`; the notice already said `API key: none` |
| Repository larger than the read budget | only part of it is read (about 40–50 KiB at 32K); the notice shows the budget; no failure |
| Server truncates the prompt silently (Ollama with its 4,096-token default and `--context 32768`) | not detectable; prevented only when `--context` matches what the server loaded; stated in the notice and docs, with the Ollama setting |
| Hard link inside the tree to a file outside it | `lstat` sees a regular file, so it is read; documented limit in `SECURITY.md` (creating it needs write access to the work tree) |
| Another local process holds the endpoint's port | it receives the repository content; loopback only means "this machine"; documented limit in `SECURITY.md` |
| A slow model | `timeout` after `--timeout`; the server may keep generating after the socket closes (server behaviour) |
| Repository with huge files | `read_file` returns 16 KiB windows; the budget ends exploration; never more than 1 MiB per job |
| `--context` below 16384, or too small for the job's fixed part | exit `2` (`bad-options`) before any connection |
| Repository with a symlink to `~/.ssh` | refused: symlinks are never followed |
| Model asks for `.git/config` | refused |
| `.env` file in the work tree | readable (`.gitignore` not interpreted); its content goes to the named endpoint only; documented |
| User passes an endpoint without `/v1` | the request goes to `/chat/completions` and the server answers `404`: exit `2`, the message suggests the base URL usually ends in `/v1` |
| `CI=true` | exit `2` before any connection, as today |

## 📝 Risks & Impact Review

- **A new outbound channel.** invariantly has never opened a network connection itself (the Action's npm download is npm's). INV-30 and the single-module design are the mitigation; the network tests are the evidence. Reversible: the flag can be removed before 0.1 (0.0.x, `BACKWARD_COMPATIBILITY.md` versioning).
- **Model quality unknown.** A small local model may propose poor rules or wrong links. Unchanged mitigations: `propose`/`link` write drafts only, `init` writes no rule `approved`, `link`/`init` keep only links that `check`'s scan verifies, `apply` checks every item (R10). Added: the experimental label and published numbers (Q4).
- **Compatibility.** Additive flags only; defaults unchanged; `--json` unchanged in shape; exit codes keep their meaning per runner. The new failure kinds are internal (not in `--json`).
- **A credential path (D36).** The local runner now reads one credential, the key of the user's own server, from one named variable. It can reach only the endpoint (no redirects, no proxy, loopback only), and it never appears in output, files or tool results; the *Only the named key* scenario is the evidence. The `AGENTS.md` *Never* rule and `SECURITY.md` are amended in PR 1 so the repository's own rules and the code agree. Reversible: removing the variable removes the path.
- **Window, not model.** At 32K the model reads about 40–50 KiB per job, so a failed measurement may mean the window was too small. Mitigation: the measurement records context and bytes read and is reported per setup; context management is a later, separately measured change.
- **Product direction vs evidence.** D34's second target group is untested (A11, Q17). This runner also serves the solo target (no repository content to a hosted provider), so it does not depend on A11.

## 📝 Decisions in play

- D36 (2026-12-15): the maintainer's answers to Q1–Q9, including Q8 (b), the API key of the user's own server from `INVARIANTLY_LOCAL_API_KEY`. D34 step (2): this spec. D31 (provider terms for `claude`): unchanged; the local runner involves no provider agreement, and INV-15 is extended so the tool never recommends a model or a server. D18 (A02 pass bar) and D32 (link measurement bar): reused unchanged. D14, R04 (agents read-only, output as data): kept. R03 (no AI in CI): kept (INV-12). No decision is superseded; D36 clarifies the reading of the AI-credential *Never* rule for the user's own model server. Approver: project owner.

## 📝 Non-goals

- No change to the `claude` runner, its flags, its timeout or its messages.
- No model download, no server start or management, no model recommendation, no ranking.
- No Anthropic Messages API, no streaming, no sampling parameters, no prompt caching control.
- No `.gitignore` interpretation, no Windows support, no `--probe`, no non-loopback endpoint in this spec (see *Later*).
- No `--json` field naming the runner or model (would be a §3 change; propose separately if the evidence export of D34 step (4) needs it).
- No claim about certification or release-evidence requirements.

## 📝 Later

- `doctor --runner local --probe`: one fixed synthetic request checking tool calling and constrained output.
- `.gitignore`-aware listing and search.
- A shorter prompt variant, only with its own measurement (Q6).
- A follow-up spec for non-loopback endpoints over HTTPS (Q3, Q5), with the starting points listed in *Network boundary*.
- Context management: dropping old tool results from the conversation, or splitting the work by directory into several jobs, so a small window covers more of a repository; only with its own A02 measurement (it changes what the model sees).
- A `prompt_tokens` growth check against silent truncation, only for servers where phase 1 shows `usage` reports totals on a warm cache.

## 📋 Phasing

| Phase | PR | Content | Gate |
|---|---|---|---|
| 1 | PR 1 (`contract-change`) | `local-http.ts`, `local-tools.ts`, `local-runner.ts`, `--runner local` for `analyze` only, loopback only, `INVARIANTLY_LOCAL_API_KEY` (D36), notice, docs labelled experimental, `AGENTS.md` and `SECURITY.md` amended for D36, INV-30–INV-32 and re-wordings (INV-11 included) proposed | Q1–Q9 answered (2026-12-15, D36) |
| 2 | measurement (no code; research note + docs numbers) | A02 on the blind copy of Pilot A with `analyze --runner local`; pre-registered | PR 1 released. **Recorded 2026-12-15: FAIL** (coverage 0%; #161; `.ai/specs/research/2026-12-15-local-runner-a02-measurement.md`). **Measurement 2 recorded 2026-12-15: FAIL** (`--final-answer plain`, coverage 0%; #164; `.ai/specs/research/2026-12-15-local-runner-a02-measurement-2.md`). **Measurement 3 recorded 2026-12-15: FAIL** (`--final-answer plain`, `local-system-v2`, coverage 0%; #168; `.ai/specs/research/2026-12-15-local-runner-a02-measurement-3.md`). **Measurement 4 recorded 2026-12-16: FAIL** (`--final-answer plain`, `local-system-v3`, 7 proposals, coverage 5.9%, noise 42.9%; #171; `.ai/specs/research/2026-12-16-local-runner-a02-measurement-4.md`). **Measurement 5 recorded 2026-12-16: FAIL** (`--final-answer plain`, `local-system-v3`, context 65536, 11 proposals, coverage 11.8%, noise 45.5%; #173; `.ai/specs/research/2026-12-16-local-runner-a02-measurement-5.md`). **Measurement 6 recorded 2026-12-16: FAIL** (directed passes, `--passes 12`, `--final-answer plain`, `local-system-v3`, context 32768, 44 proposals, coverage 23.5%, noise 45.5%; #179; `.ai/specs/research/2026-12-16-local-runner-a02-measurement-6.md`) |
| 3 | PR 2 (`contract-change`) | `propose`, `link`, `init` and `doctor` with `--runner local`; D32 measurement of `link` recorded afterwards | the phase-2 measurement recorded, pass or fail (under Q4 (a) a fail does not block, it sets the docs' numbers). **Met 2026-12-15:** no longer blocked (Q7) |

Non-loopback endpoints are not a phase of this spec (Q3): they get a follow-up spec.

## 📋 Implementation Plan

### Phase 1: the runner and `analyze --runner local`

1. `local-http.ts`: endpoint parsing and policy (scheme, userinfo, query, loopback-only, `localhost` exactly), dedicated agent, `postJson` / `getJson` with size cap, status classification; a `net-trace.mjs` test preload (beside `fs-trace.mjs`) that records `net.connect`, `tls.connect` and `dns.lookup`. `INVARIANTLY_LOCAL_API_KEY` read once, checked, sent only as `Authorization: Bearer`. Tests: every refusal case; redirect; proxy variables with `NODE_USE_ENV_PROXY=1` on Node 22 and 24; the four key scenarios (named key only to the endpoint and in no output, no key no header, line break refused before connecting, `401`/`403` naming the variable); one connection per request; no DNS lookup.
2. `local-tools.ts`: the three tools with confinement and caps, all file-system calls through one injectable seam. Tests: escapes, symlinks (inside and outside), `.git` in any case and depth, binary, NUL, invalid UTF-8, swap between `lstat` and open forced through the seam for each tool, caps, budget cut, `fs-trace.mjs` shows no open outside the tree and no write.
3. `local-runner.ts`: loop, final turn, validation, context checks, failure kinds, messages. Tests against the fake server: tool round trips, parallel calls beyond 4, malformed arguments, no tool calls, turn cap, budget derivation (`F`, `B`, both reserves) and the whole-budget scenario at 16384, 32768 and 131072, budget below 8 KiB, assistant messages sent back with `tool_calls` only, `finish_reason: "length"` in exploration (exit 2) and final (exit 1), no `max_tokens` in any request, estimate over `--context` (request never sent), reported `prompt_tokens` over `--context`, `4xx` context message, `<think>` and `reasoning_content`, invalid JSON, schema violation, timeout with socket destroyed, request counts.
4. `runner.ts` dispatch and `analyze.ts`/`index.ts` flags, notice, `--help`. Tests: default byte-identical (golden), flag errors, CI with a recording server, no fallback with a fake `claude`.
5. By hand, recorded in a research note: one tiny job against each researched server that is available **and against the maintainer's own server from R1** (not one of the four researched; it requires a key, so the run uses `INVARIANTLY_LOCAL_API_KEY`), checking on each: tool calls on `/v1/chat/completions`; `response_format` `json_schema`; that a final request without `tools` after tool calls is accepted (else switch to the `tool_choice: "none"` fallback, recorded in this spec first); whether `usage.prompt_tokens` reports totals on a warm cache; the server's default output-token cap.
   - **Done for the maintainer's own server (2026-12-15):** `.ai/specs/research/2026-12-15-local-runner-by-hand-check.md`. Tool calls, `response_format` `json_schema` and the final request without `tools` work there (no `tool_choice: "none"` fallback needed); `usage.prompt_tokens` reports totals, but the server reported 0 cached tokens on every request, so the warm-cache case was not observed; one reply carried two tool calls despite `parallel_tool_calls: false`; a full `analyze --runner local` on a tiny repository ended with exit `0` after 24 min 57 s with `--timeout 120` (it hit `--timeout 30`).
   - **Still open:** the server's default output-token cap; the warm-cache behaviour of `usage.prompt_tokens`; every check on the four researched servers (R2), none of which was run.
6. `prompts/local-system-v1.md` (at most 2 KiB; replaced by `local-system-v2.md` on 2026-12-15), `promptVersion`; docs (`agent-runner.md`, `commands.md`, `SECURITY.md`, README) describing what ships, experimental label, the 40–50 KiB consequence; `AGENTS.md` *Never* rule and `SECURITY.md` threat model amended for `INVARIANTLY_LOCAL_API_KEY` (D36); `invariants.yaml` proposals with `[INV-30]`–`[INV-32]` tests and the re-worded rules' tests. `pnpm test`, `pnpm run validate`, `pnpm run check`.

### Phase 2: measurement

7. Pre-register on the measuring issue; run `analyze --runner local` on the blind copy; score per the rubric; record in `.ai/specs/research/` with the fields listed above; update the docs' numbers (and the experimental line only on a pass).
   - **Recorded (2026-12-15), FAIL:** [`.ai/specs/research/2026-12-15-local-runner-a02-measurement.md`](research/2026-12-15-local-runner-a02-measurement.md), pre-registered on #161. Attempt 1 (a 4-bit quantized Qwen-class model of about 27B parameters) was a technical failure: the server ran out of memory on the second request (exit `2`), so the one allowed repeat was used. Attempt 2 (a Qwen-class coder model of about 7B parameters) made no tool call and returned no candidates (exit `1`): coverage 0% (0 / 0 / 17), noise not defined, owner-added rule missed. The docs state the numbers; the experimental label stays. Phase 3 is no longer blocked (Q7: PR 2 starts after the measurement is recorded, whatever its result).
   - **Measurement 2 recorded (2026-12-15), FAIL:** [`.ai/specs/research/2026-12-15-local-runner-a02-measurement-2.md`](research/2026-12-15-local-runner-a02-measurement-2.md), separately pre-registered on #164 (a different setup, not a repeat of #161). CLI built from `main` at `2a8ecc9`, `--final-answer plain --context 32768 --timeout 180`, a reasoning model of about 20B parameters with reasoning on at the server's middle effort setting. Attempt 1: 8 turns, 7 tool calls, 22 of 51 KiB read, final answer not valid JSON (exit `1`). Attempt 2, the one allowed repeat: 10 turns, 10 tool calls, 51 of 51 KiB read, final answer again not valid JSON (exit `1`): coverage 0% (0 / 0 / 17), noise not defined, owner-added rule missed. The server's log shows that in attempt 2 the model, answering the final request (which declares no tools), tried to call a tool again and the server returned that as plain text; the read budget was used up and the model was not told clearly that exploration was over, so the fault points at the runner's hand-over to the final answer, not only at the model. Open points for the owner, not decided: an opt-in file for the raw final answer, for diagnosis; sending the last exploration reply's text back in the final request (step 6's open question); a larger context on larger hardware; an explicit hand-over (the final request says tools are no longer available and the model must answer now; a warning before the read budget runs out), as a spec change with a new system-message version and its own measurement. The docs state the numbers; the experimental label stays.
   - **Measurement 3 recorded (2026-12-15), FAIL:** [`.ai/specs/research/2026-12-15-local-runner-a02-measurement-3.md`](research/2026-12-15-local-runner-a02-measurement-3.md), separately pre-registered on #168: the first `local-system-v2` measurement, after the explicit hand-over (PR #166); not a repeat of #161 or #164, and not pooled with them. CLI built from `main` at `b1a271d`, `--final-answer plain --context 32768 --timeout 180`, the same model and server settings as measurement 2, `promptVersion` `candidates-v3+529e7e6776cd+local-system-v2+e5b564e149f7`. One run, no repeat (a refused final answer is a result under #168's repeat rule): 8 turns, 7 tool calls (the 8th turn carried none), 34 of 50 KiB read, up to 11,603 prompt tokens during exploration and 11,680 in the final request, wall time 1 min 41 s; final answer not valid JSON (exit `1`, 0 bytes on stdout): coverage 0% (0 / 0 / 17), noise not defined, owner-added rule missed. The server's log shows the same kind of fault as in measurement 2: in the final request, which carries no tools and says none is available, the model again attempted a tool call, returned by the server as plain text. The hand-over of `local-system-v2` did not remove it for this setup; unlike measurement 2, the read budget was not used up. The docs state the numbers; the experimental label stays.
   - **Measurement 4 recorded (2026-12-16), FAIL:** [`.ai/specs/research/2026-12-16-local-runner-a02-measurement-4.md`](research/2026-12-16-local-runner-a02-measurement-4.md), separately pre-registered on #171: the first `local-system-v3` measurement, after the one correction (PR #170, D38); not a repeat of #161, #164 or #168, and not pooled with them. CLI built from `main` at `b855d49`, `--final-answer plain --context 32768 --timeout 180`, the same model and server settings as measurements 2 and 3, `promptVersion` `candidates-v3+529e7e6776cd+local-system-v3+047bd514d63c`. One run, no repeat: 7 turns, 7 tool calls, 50 of 50 KiB read (read budget used up), up to 14,892 prompt tokens reported, exploration 1 min 01 s, final answer about 2 min 06 s, wall time 3 min 07 s, exit `0`, 5,190 bytes of output, no warnings. The first final answer was valid, so the D38 correction was not used and this run says nothing about whether it helps. Scored by the owner (strict reading): 7 proposals, 1 found, 0 partial, 16 missed, coverage 5.9%; 6 proposals without a counterpart, 3 worth keeping and 3 noise (code shape), noise 42.9%; owner-added rule missed. The first measurement with a usable output: the technical path works end to end on the real repository for this setup, but all 7 proposals were `code-only` from two source files, and at this context the read budget, not the answer format, is the visible limit. Open points for the owner, not decided: reading the repository in several separate passes; a larger context; the opt-in raw final-answer file. Four recorded measurements, all fails. The docs state the numbers; the experimental label stays.
   - **Measurement 5 recorded (2026-12-16), FAIL:** [`.ai/specs/research/2026-12-16-local-runner-a02-measurement-5.md`](research/2026-12-16-local-runner-a02-measurement-5.md), separately pre-registered on #173: a new measurement at a larger context; the same build (`b855d49`), model, server settings, `plain` mode and `promptVersion` (`candidates-v3+529e7e6776cd+local-system-v3+047bd514d63c`) as measurement 4, so the only intended difference is `--context 65536` (loaded context 65536, read budget about 110 KiB, final reserve 16,384 tokens); not a repeat of #171, and results at different contexts are not pooled. One run, no repeat: 9 turns, 8 tool calls (the 9th turn carried none, so the model itself ended exploration), 30 of 110 KiB read, up to 9,029 prompt tokens reported, exploration 45 s, final answer about 1 min 47 s, wall time 2 min 32 s, exit `0`, 5,413 bytes of output, no warnings. The first final answer was valid, so the D38 correction was again not used. Scored by the owner (strict reading): 11 proposals, 1 found, 2 partial, 14 missed, coverage 11.8%; 8 proposals without a counterpart, 3 worth keeping and 5 noise (3 code shape, 2 statements of product scope rather than testable promises), noise 45.5%; owner-added rule missed. The larger context was not used: the model stopped reading at 30 KiB, so in this run the limit was the model ending exploration early, not the read budget and not memory. 7 of the 11 proposals were `documented` (measurement 4: 0 of 7), which is at least as consistent with run-to-run variation in which files the model opens as with an effect of the context. Open points for the owner, not decided: several directed passes over the repository, each with its own scope and budget; the opt-in raw final-answer file. Five recorded measurements, all fails; no model has passed yet. The docs state the numbers; the experimental label stays.
   - **Measurement 6 recorded (2026-12-16), FAIL:** [`.ai/specs/research/2026-12-16-local-runner-a02-measurement-6.md`](research/2026-12-16-local-runner-a02-measurement-6.md), separately pre-registered on #179: the first measurement of directed passes (`.ai/specs/2026-12-16-local-runner-directed-passes.md`, PR #177, D39, D40); the same model, server settings, context 32768, `plain` mode and `local-system-v3` as measurement 4, so the intended difference is `--passes 12`; not pooled with single-pass results. CLI built from `main` at `5ce6a18`, `--timeout 30` per pass, `promptVersion` `candidates-v3+529e7e6776cd+local-system-v3+047bd514d63c+local-pass-v1+e03e29813bc6+plan-v1+975ee96dcfa5` (plan hash as printed by `--plan-only`). One run, no repeat: 12 passes (1 documentation, 11 source), 10 `ok` and 2 `empty`; 44 proposals after the merge, 0 exact duplicates removed; about 117 of about 583 KiB read (about 20%), largest pass 27 KiB; up to 8,144 prompt tokens reported; about 12 min in total; 1 out-of-scope tool call, refused. The D38 correction was used in 2 passes and succeeded in both (the first measurement to exercise it); those passes produced 11 of the 44 proposals. Scored by the owner (strict reading): 1 found, 6 partial, 10 missed, coverage 23.5%; 7 proposals matched a baseline rule, 17 without a counterpart worth keeping, 20 noise (including 2 near-duplicates), noise 45.5%; owner-added rule missed. Coverage roughly doubled against measurements 4 and 5 and worth-keeping proposals rose from 1–3 to 17; noise did not change. The limit is still the model ending exploration early: typically two files per pass, about a fifth of the budget; the rules the baseline is mostly about were inside pass scopes but were not read; the two empty passes looked at a single file. Six recorded measurements, all fails; no model has passed yet. The docs state the numbers; the experimental label stays.

### Phase 3: the other commands and `doctor`

8. `propose`, `link`, `init` pass the runner options; notices; `init`'s prefix strip. Tests: per-command CI, no-fallback, notice, unchanged default goldens.
9. `doctor --runner local`. Tests: one `GET`, no `POST`, no repository read, listed / not listed / unreadable list, context field present / absent, CI, Windows.
10. D32 link measurement with `link --runner local`; record.
