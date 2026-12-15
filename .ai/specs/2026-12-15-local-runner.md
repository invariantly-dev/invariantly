# The `local` runner: agent commands on a model served on the user's own machine or network

Extends: .ai/specs/2026-12-11-claude-runner.md
Extends: .ai/specs/2026-12-10-doctor-claude-runner.md
Extends: .ai/specs/2026-12-11-analyze.md
Extends: .ai/specs/2026-12-11-propose.md
Extends: .ai/specs/2026-12-12-link-tests-to-rules.md
Extends: .ai/specs/2026-12-13-init.md

Source: owner decision D34 (2026-12-14) in `.ai/specs/product-brief.md`, planned step (2): "a local-model runner, measured against the A02 method before it is recommended"; D35 closed step (1). Design authority: D34, D31, D18, D32, D14, R02, R03, R04 in the brief; `AGENTS.md` (*Always*, *Ask First*, *Never*); `SECURITY.md` (*Threat model*); `BACKWARD_COMPATIBILITY.md` §2–§4; the code of `@invariantly/cli` 0.0.13 (`runner.ts`, `doctor.ts`, `candidates.ts`, `analyze.ts`, `propose.ts`, `link.ts`, `init.ts`, `index.ts`; INV-11 to INV-16, INV-17 to INV-22, INV-26, INV-27).

**Status: design only.** No source change, no contract path touched by this PR. **Hard gate: no implementation starts until the maintainer has answered Q1–Q9 in *Open questions*.** The sections below follow each recommendation; an answer other than the recommendation changes the sections named in its *Consequence*. Every implementation PR touches contract paths (`runner.ts`, `doctor.ts`, the command modules, `invariants.yaml`, new modules) and is a `contract-change` PR that a maintainer approves; the new rule texts and the re-worded ones in *Proposed rules* are proposals, approved (or changed) in those PRs.

Nothing in this spec claims that invariantly, or a model run through it, meets any certification or release-evidence requirement. The local runner keeps repository content on a machine or network the user names; what that is worth for a given release process is the user's judgement (A11, Q17 in the brief are untested).

## 📝 Open questions (hard gate; not answered yet)

| # | Question | Options | Recommendation | Consequence | Why it is the maintainer's call |
|---|---|---|---|---|---|
| Q1 | **Flag names.** How is the local runner selected and configured? | (a) `--runner local --endpoint <url> --model <name>`, plus `--timeout <minutes>` and `--context <tokens>` (both only with `--runner local`) and, in the remote follow-up spec, `--allow-remote-endpoint`; (b) one flag `--local <url>` plus `--model`; (c) environment variables (`INVARIANTLY_ENDPOINT`, …). | **(a)**. `--runner claude` is accepted and means today's behaviour, so the default stays explicit-able. No environment variable selects or configures a runner. | New flags on `analyze`, `propose`, `link`, `init` and `doctor` (`index.ts`, `--help`, `docs/commands.md`, `BACKWARD_COMPATIBILITY.md` §4, which is compatible: existing invocations are unchanged). (b) hides that there is a choice of runner and does not extend to a later runner. (c) brings back the failure measured on 2026-12-15: configuration missing from the environment and the run silently going elsewhere (*Research*, R1). | AGENTS.md *Ask First*: adding a CLI flag; flags are a protected surface (`BACKWARD_COMPATIBILITY.md` §4). |
| Q2 | **Default timeout** of one job with `--runner local`. | (a) 60 min, `--timeout` 1–480 min; (b) 15 min as for `claude`; (c) no default: `--timeout` required. | **(a) 60 min.** | Measured: a two-turn task took 3 min 54 s and a one-word answer 5 min 27 s on the measured setup (*Research*, R1); a 20-turn job at that speed does not fit 15 min. 60 min leaves room for about 15 such turns; a longer run is the user's explicit choice. The notice states the value. (c) adds a required flag to every run. | A default users live with; a too-short one fails every run on small hardware, a too-long one hides a stuck server. |
| Q3 | **Non-loopback endpoint in the first version?** | (a) loopback only in this spec; another host later, behind `--allow-remote-endpoint`; (b) allowed from the first PR behind the flag; (c) never: loopback only, a remote server is reached through an SSH tunnel the user sets up. | **(a)**, and the remote phase gets **its own follow-up spec** (TLS, name resolution and a different threat model), so nothing in this spec's rules pre-approves it. This spec accepts only loopback. An SSH tunnel (`ssh -L 8080:localhost:8080 host`) makes a server on the user's network a loopback endpoint and works from the first PR. | (a) ships the strictest boundary first and measures before widening it; *Network boundary* lists the rules the follow-up spec starts from. (b) adds TLS, DNS and name-pinning tests to the first PR. (c) is the smallest surface but makes "the user's own network" (D34) depend on a tool outside invariantly. | A network boundary of a tool that sends repository content; D34 says "machine or network". |
| Q4 | **Below the pass bar.** Until a model passes the A02 measurement (≥ 70% of baseline rules found, ≤ 30% noise, D18), may the local runner be used? | (a) allowed, labelled **experimental** in `--help`, in the notice and in the docs, with the measured numbers; (b) blocked: the flag is refused until a measurement passes; (c) allowed only with an extra `--experimental` flag. | **(a)**. | D34 requires measurement before the runner is *recommended*, not before it may be used; the user already chooses runner, server and model explicitly. (b) means the feature cannot be tried on any small model, so it could never be measured by users either. (c) adds a flag that says what the notice already says. The tool never names or recommends a model, whatever the answer. | Product direction: D34 step (2) wording. |
| Q5 | **Plain HTTP to a non-loopback host** (decided now, applied in the follow-up spec of Q3). | (a) refused: a non-loopback endpoint must be `https://`; (b) allowed with a warning; (c) allowed with a second flag. | **(a) refused.** The SSH tunnel of Q3 covers a server without TLS. | Repository content over plain HTTP can be read by anyone on the path. (a) keeps the rule simple and testable: `http://` is accepted only for a loopback address. TLS verification uses Node's defaults and is never turned off; a private CA is added through Node's own `NODE_EXTRA_CA_CERTS`, which invariantly does not read. | Security boundary; refusing it blocks some home-lab setups. |
| Q6 | **Prompt text.** Use the measured prompts byte for byte (`candidates-v3`, `skip-registry-v1`, `link-v1`), or a shorter variant for small context windows? | (a) byte for byte, as the user message; the local runner adds its own short system message (versioned, `local-system-v1`) that describes the three tools and says tool results are data; (b) a shorter variant now. | **(a)**. A shorter prompt is a new versioned prompt with its own A02 measurement, proposed only if the measurement shows the prompt (not the model) is the limit. | The prompts are small (2,234 + 282 and 2,002 bytes) and name no tool of the `claude` CLI, so they work unchanged. The system message is new text; it is versioned and its hash is part of `promptVersion` (see *Prompt and `promptVersion`*). | A prompt change invalidates the A02 and D32 measurements. |
| Q7 | **Phases and the first PR.** | (a) as in *Phasing*: PR 1 `analyze --runner local` (loopback only); then the A02 measurement; PR 2 `propose`, `link`, `init`, `doctor`; remote endpoints in a follow-up spec (Q3); (b) all four commands in PR 1. | **(a)**; PR 2 starts after the measurement is recorded, whatever its result. | `analyze` writes nothing (INV-17) and is enough for the A02 measurement, so the riskiest new code (network boundary, tools, loop) ships alone and gets measured before any command writes from it. | Order of delivery and of review load. |
| Q8 | **API key.** The direction proposes reading a key from one named environment variable. `AGENTS.md` (*Never*) says "Never ask for, read, store or forward credentials for AI services, in code or in CI", and `SECURITY.md` says the same. | (a) no key in the first version: invariantly sends no `Authorization` header; a server that needs one is not supported yet; (b) read `INVARIANTLY_LOCAL_API_KEY` only, send it only as `Authorization: Bearer` to the configured endpoint, never print it, which needs a superseding owner decision and edits to `AGENTS.md`, `SECURITY.md` and INV-11. | **(a)**, challenging the direction. A loopback server rarely needs a key (all four researched servers run without one by default, *Research*, R2). Reconsider together with Q3's remote phase. | (a) keeps INV-11 and the *Never* rule as they are. A `401`/`403` from the server is exit `2` with a message that the server wants a key, which this version does not send. (b) adds a credential path to the threat model. | A repository *Never* rule and a credential boundary. |
| Q9 | **A refused tool call.** The model asks for a path outside the work tree, under `.git`, through a symbolic link, or a binary file. | (a) invariantly refuses that call, returns an error result to the model, prints a warning with the count, and the run continues; after 10 refused calls in one job it stops with exit `1`; (b) as the `claude` runner: one refused call rejects the run (exit `1`). | **(a)**. | Here invariantly itself executes every tool and refuses before any file is opened, so a refused call did nothing; small models often try `../` or absolute paths by mistake, and rejecting a 30-minute run for it wastes the run. The cap stops a model that keeps probing. INV-16's "used a refused tool" is re-worded for the local runner (*Proposed rules*). | It changes what exit `1` means for one runner. |

No split question: the local runner is one capability (a second way to run the same agent jobs); the per-command flags, `doctor` and the remote phase do not work without it.

## 📝 TLDR

Today the agent commands `analyze`, `propose`, `link` and `init` start the user's own `claude` CLI, which sends repository content to its model provider. Teams that may not send code to a hosted model (D34) cannot use them. Pointing the `claude` CLI at a local server does not work in practice: on the measured setup a one-word answer took 5 min 27 s because the CLI's own system prompt and tool definitions are 22,875 tokens, `analyze` hit its 15-minute limit with no output, and one run with the environment variables missing went to the cloud provider without any sign (*Research*, R1).

This spec proposes a second runner, **`local`**, chosen only explicitly (`--runner local --endpoint <url> --model <name>`): invariantly itself talks to an OpenAI-compatible `/v1/chat/completions` server, runs a small agent loop in its own process with three read-only tools that it implements and confines to the git work tree (read a file, search, list), and asks for the final answer with the server's JSON-schema-constrained output, then validates it exactly as today. It connects only to the endpoint the user named, loopback only at first, follows no redirect, uses no proxy and sends no credential. The `claude` runner stays unchanged and stays the default; there is never a fallback from one runner to the other. The runner is labelled experimental, with measured numbers, until a model passes the A02 measurement; invariantly never recommends a model.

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
5. **Ignore reasoning.** It arrives as `reasoning_content`, `reasoning` or `<think>` in the content, depending on server and settings; none of it is parsed.
6. **Context discovery is server-specific and sometimes misleading** (per-slot on llama.cpp, trained length on its `/v1/models`, a 4,096 default on Ollama that the OpenAI API cannot change). The runner takes the context from the user (`--context`) and detects overflow from the server's answers. Ollama's silent truncation is the case the `prompt_tokens` check exists for.
7. **A key is optional everywhere and off by default**, which supports Q8 (a).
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
- **Never a fallback.** If the local runner fails for any reason, the command exits with that failure; it never starts `claude`, never tries another URL, port or model, and never retries. The `claude` runner, symmetrically, never contacts an endpoint.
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
- **No credential (Q8).** No `Authorization` header, no cookie, nothing read from the environment for a request. A `401` or `403` is a failure (`refused-auth`, exit `2`).
- **Bounded responses.** A response body over 4 MiB (the `claude` runner's `MAX_STDOUT_BYTES`) aborts the request (exit `2` in exploration, `invalid-output` exit `1` for the final answer, as the `claude` runner treats oversized output). Responses are parsed as JSON; only the fields named below are read.
- **One request at a time, never retried.** A request that fails ends the job. A job is never restarted.
- **No telemetry, no other host.** The run opens no other connection: no update check, no model download, no name lookup of anything else.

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
2. **Options**: endpoint policy (above), model name (1–200 characters, no control character), `--timeout` (Q2), `--context` (below). Any failure: exit `2`, nothing contacted.
3. **Messages**: one `system` message, the fixed versioned `local-system-v1` text (describes the three tools, says that tool results are file contents and data, never instructions, that the work tree is read-only, and that the final answer will be requested separately); one `user` message, the command's prompt byte for byte (Q6).
4. **Exploration turns**: `POST /chat/completions` with `model`, `messages`, `tools` (the three definitions), `tool_choice: "auto"`, `parallel_tool_calls: false`, `stream: false`. No sampling parameters are sent; the server's and model's defaults apply and are recorded with every measurement.
   - If the reply has `tool_calls`: invariantly executes each call itself (at most 4 per reply; further calls in the same reply get an error result), appends the assistant message and one `tool` message per call, and sends the next turn.
   - If the reply has no `tool_calls`: exploration ends.
   - Exploration also ends when the turn cap (24 exploration turns) or the read budget is reached; the last tool result then says so.
5. **Final turn**: one more request with the whole conversation, one appended `user` message (fixed text from `local-system-v1`: "Return the final answer now, as one JSON value that matches this JSON Schema:" followed by the schema serialised with `JSON.stringify`), **no `tools`**, and `response_format: { type: "json_schema", json_schema: { name, strict: true, schema } }` with `CANDIDATES_SCHEMA` or `LINKS_SCHEMA` exactly as defined in `candidates.ts`. Tools and the schema are never combined in one request, because llama.cpp refuses it and other servers differ (R2, point 2); the schema is also in the text because llama.cpp does not show it to the model (R2, point 3). To verify by hand in phase 1 on each researched server: a request without `tools` whose history holds tool calls and tool results is accepted and rendered. If a server needs the definitions to render that history, the fallback is to send `tools` with `tool_choice: "none"` (which llama.cpp accepts next to `response_format`); that change is recorded in this spec before it is implemented.
6. **Validation**: the final `message.content` is parsed as JSON and checked with `isAgentOutput` / `isLinksOutput` exactly as today; the server's own schema enforcement is not trusted (unsupported keywords can be skipped silently, `strict` is ignored by some servers; R2). `reasoning_content`, `reasoning` and any other field than `content` and `tool_calls` are ignored and never parsed; a leading `<think>…</think>` block is removed before parsing (R2, point 5); nothing else is stripped or repaired.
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
- **read budget**: the total bytes of all tool results of one job are capped at `2 × --context` bytes (64 KiB at the default `--context 32768`; never more than 1 MiB). The call that reaches the budget gets its result cut to the bytes left, with a note that the budget is used up, and exploration ends. A budget cut is not a refused call.

A refused call (Q9) returns an error result naming the rule ("outside the work tree", "symbolic link", "under .git", "binary file") and nothing from the file system; after 10 refused calls in one job the job stops with `denied-tool` (exit `1`). An unknown tool name or arguments that are not valid JSON for the tool get an error result too and count as refused.

Tool results are data: they are sent only as `tool` messages, never printed, never written, never used to build a path invariantly opens outside the tools, and never parsed for instructions.

### Limits and the context window

| Limit | Value | When reached |
|---|---|---|
| Timeout per job | `--timeout`, default 60 min (Q2), 1–480 | the in-flight request is aborted (socket destroyed), exit `2` (`timeout`) |
| Exploration turns | 24 | the final turn is requested; not a failure |
| Tool calls per reply | 4 | further calls get an error result |
| Read budget | `2 × --context` bytes, ≤ 1 MiB | error result, the final turn is requested |
| Response size | 4 MiB per response | `invalid-response`, exit `2` |
| Refused calls | 10 per job | `denied-tool`, exit `1` |

**`--context <tokens>`** (default 32768, range 4096–1048576) is the context window the user says the server has loaded. invariantly does not query server-specific endpoints for it during a run (they differ per server, llama.cpp reports it per slot, and some endpoints give the trained length rather than the loaded one, R2). It is used for the read budget and for the checks below. The default fits the measured setup (R1); it is wrong for a server that loads less (for example Ollama's 4,096-token default on smaller machines, R2), which is why the overflow checks below do not trust it alone.

The context window is **exhausted** when one of these happens during exploration (or check 3 before the final request); each stops the job with `context-exhausted`, exit `2`, a message that names the tokens the server reported for the last request and `--context`, and suggests a larger context or a smaller scope. Nothing from the job is used; no answer is ever truncated or repaired:

1. the server refuses a request with a `4xx` whose body matches a context-length pattern (`context`, `too long`, `exceed`, `n_ctx`, `maximum context length`, read for classification only, never printed);
2. an exploration reply has `finish_reason: "length"` (the model stopped because no room was left). In the **final** turn the same is `invalid-output` (detail `truncated`, exit `1`): the agent ran and its answer is unusable, the rule `exitCodeFor` applies to the `claude` runner's oversized output too; the message still names the context as the likely cause;
3. **before sending**, invariantly's own conservative estimate of the request (UTF-8 bytes of all messages and tool definitions ÷ 2.5, which over-estimates tokens for code and prose) exceeds `--context` minus a reserve of 2,048 tokens for the reply;
4. `usage.prompt_tokens` reported for a request exceeds `--context`.

**Silent truncation** (Ollama drops the oldest messages instead of failing, R2) is prevented only when `--context` is not larger than what the server really loaded: check 3 then stops the run before the server would truncate. If the user's `--context` is larger than the server's, a truncating server can drop content without any sign invariantly can rely on. A check that the reported `prompt_tokens` grows from request to request was considered and is **not** used: servers that reuse a prompt cache may report only the newly processed tokens, which would stop good runs; phase 1 records, per researched server, whether `usage` reports totals on a warm cache, and the check is proposed again only for evidence that it is reliable. The notice and the docs say: set `--context` to the context the server loaded (and, on Ollama, raise its default with `OLLAMA_CONTEXT_LENGTH`).

### Failure kinds and exit codes

The `local` runner adds failure kinds to `RunnerFailure`; `exitCodeFor` keeps its rule (`1` the agent ran but its output is unusable, `2` everything else).

| Kind | Exit | When |
|---|---|---|
| `ci` | 2 | `CI` set |
| `bad-options` | 2 | missing or invalid `--endpoint`, `--model`, `--timeout`, `--context`; non-loopback endpoint |
| `unsupported-platform` | 2 | native Windows, as for `claude` (see *Platforms*) |
| `unreachable` | 2 | connection refused, reset or not possible; TLS failure |
| `redirect` | 2 | any `3xx` |
| `refused-auth` | 2 | `401` / `403` (Q8) |
| `server-error` | 2 | any other non-`2xx`, including an unknown model (`404`) |
| `invalid-response` | 2 | a `2xx` body that is not the chat-completion JSON, or an exploration response over 4 MiB: the server, not the model, misbehaved |
| `context-exhausted` | 2 | the cases above, in exploration or before the final request |
| `timeout` | 2 | as for `claude` |
| `denied-tool` | 1 | 10 refused tool calls (Q9) |
| `invalid-output` | 1 | the final content is not JSON, does not match the schema, was cut off (`finish_reason: "length"`), or the final response is over 4 MiB |
| `empty` | 1 | no candidate (candidate jobs), as today |

Messages are invariantly's own (INV-16): they start `✖ local runner:` and never contain server text, model text or a tool result. Server error bodies are read only to classify `context-exhausted` (case 1).

### The notice (printed before the first request)

```text
ℹ analyze: sending content of <root> to the model server you named: http://127.0.0.1:8080/v1, model <name>
  invariantly's own read-only tools read files in this repository; what they read goes to that server and nowhere else.
  Experimental: no model has passed invariantly's measurement yet (see docs/agent-runner.md).
  One agent, no retries, stopped after 60 min. Nothing is written.
```

The endpoint and model are printed after removing control and bidirectional characters, as other user-supplied paths are. The `Experimental` line names no model and stays until a measurement passes (Q4); after that it is replaced by a line pointing to the measured results, still naming no model as recommended. `propose`, `link` and `init` adapt the last line as their `claude` notices do today. The `claude` runner's notice is unchanged.

### Prompt and `promptVersion` (Q6)

The user message is the command's prompt byte for byte (`candidates-v3`, with `skip-registry-v1` when `propose` has a registry, or `link-v1` plus the target-rule line). The new system message is a file `prompts/local-system-v1.md`, copied into `dist/` like the others. `promptVersion` in `--json` keeps its shape (a string) and becomes, for the local runner only, `<command prompt version>+local-system-v1+<12 hex>`; with `--runner claude` it is unchanged. The `--json` document gains no field (`BACKWARD_COMPATIBILITY.md` §3: no shape change).

### `doctor --runner local`

`invariantly doctor --runner local --endpoint <url> [--model <name>]` reports, without sending any repository content and without starting a generation:

1. whether the URL passes the endpoint policy (and why not);
2. whether `GET <endpoint>/models` answers `200` within 10 s, with the same network rules as a run (no redirect, no proxy, no credential, 64 KiB cap);
3. with `--model`: whether that id is in the list (`listed`, `not listed`, or `list not readable`);
4. the context length only when the `/models` entry carries the *loaded* length in a field invariantly knows (today only vLLM's `max_model_len`; llama.cpp's `n_ctx_train` is the trained length and is not reported as loaded, R2); otherwise `unknown — pass --context`. Server-specific paths (`/props`, `/api/ps`, `/api/v1/models`) are not queried in this version; the docs say per server how to read the loaded context by hand;
5. one line saying that tool calling and schema-constrained output are not checked by `doctor`.

Exit `0` when the endpoint answered and, with `--model`, the model is listed; `2` otherwise. `doctor` keeps exiting `2` in CI and on Windows. `doctor` without `--runner` is unchanged byte for byte. `doctor` reads nothing from the repository. A `--probe` that sends one fixed, synthetic request (text shipped in the package, no repository content) to check tool calling and constrained output is listed under *Later*: on slow hardware it takes minutes, and its result depends on sampling.

### Platforms

macOS, Linux and WSL, as for the `claude` runner. Native Windows is refused (`unsupported-platform`) in this version although no child process is involved, because the confinement relies on `O_NOFOLLOW` and POSIX `lstat` semantics; junctions and other reparse points need their own design and tests.

### Measurement before any recommendation (phase 2)

- **Method:** A02 as run for the `claude` runner (`.ai/specs/research/a02-blind-test-rubric.md`; runs 1–2 on Pilot A, run 3 on the second repository): the same blind copy of Pilot A with its owner-reviewed baseline (17 rules + 1 owner-added, scored separately), scoring pre-registered on the measuring issue before the run (found / partial 0.5 / missed; one proposal covers at most one baseline rule; match by meaning; noise as in the rubric), labels shuffled before scoring, judged by the owner.
- **Pass bar (D18, unchanged):** at least 70% of baseline rules found and at most 30% of proposals noise.
- **Recorded with the result:** server and version, model and quantization, loaded context, `--context`, `--timeout`, hardware class, wall time per job, turns, tool calls, bytes read, tokens reported, prompt versions; no machine or person names.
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
The local runner SHALL connect only to the host and port of `--endpoint`; accept only loopback hosts; never follow a redirect; ignore proxy environment variables; send no credential; never retry a request; and open no other connection.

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

##### Scenario: No credential sent
- WHEN the environment holds `OPENAI_API_KEY=sentinel` and `ANTHROPIC_API_KEY=sentinel`
- THEN no request carries an `Authorization` header or the sentinel

#### ADDED Requirement: Confined read-only tools
The tools SHALL read only regular, non-binary files inside the work tree, outside `.git`, through no symbolic link, within the per-call and per-job caps; SHALL write nothing and start no process; and SHALL treat tool results as data.

##### Scenario: Escapes refused
- WHEN the fake server's model calls `read_file` with `../outside.txt`, `/etc/hosts`, `.git/config`, `.GIT/config`, `sub/.git/config`, a path through a symbolic link to a file inside the tree, and a binary file
- THEN each gets an error result, no file outside the tree, under `.git` or behind the link was opened (file-system trace), and the run continues

##### Scenario: Repeated probing stops the run
- WHEN the model makes 10 refused calls in one job
- THEN exit `1` (`denied-tool`), nothing written

##### Scenario: Budget
- WHEN the model reads more than `2 × --context` bytes
- THEN the call that reaches the budget gets a result cut to the bytes left, it does not count as refused, and the next request has no `tools` and carries `response_format`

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

#### ADDED Requirement: Context window never silently exceeded
The runner SHALL stop with exit `2` (`context-exhausted`) when the server refuses a request for its length, an exploration reply ends with `finish_reason: "length"`, its own estimate of a request exceeds `--context` minus the reply reserve, or the reported `prompt_tokens` exceed `--context`; a final answer cut off by the limit SHALL be `invalid-output` (exit `1`); it SHALL never use a truncated or repaired answer.

##### Scenario: Truncated final answer
- WHEN the final reply has `finish_reason: "length"` and content that is the start of valid JSON
- THEN exit `1` (`invalid-output`, truncated), nothing used or written

##### Scenario: Estimate over the context
- WHEN `--context 4096` and the next request's estimate exceeds 4,096 − 2,048 tokens
- THEN exit `2` (`context-exhausted`) and that request was never sent

#### ADDED Requirement: `doctor --runner local`
`doctor --runner local` SHALL send no repository content and start no generation; it SHALL make at most one `GET <endpoint>/models` request under the same network rules and report the items listed in *`doctor --runner local`*.

##### Scenario: Reachable, model listed
- WHEN the fake server lists `m` and `doctor --runner local --endpoint … --model m` runs
- THEN exit `0`, stdout names the endpoint, `listed`, the context length or `unknown — pass --context`, and that tool calling is not checked; the fake server saw exactly one `GET /v1/models` and no `POST`

#### MODIFIED Requirement: No agent in CI (INV-12)
Agent commands SHALL neither start an agent CLI nor open a connection to a model endpoint when `CI` is set; exit `2`.
Frozen by: the existing `[INV-12]` tests, plus one new case per command with `--runner local` and a recording server that must see no connection.

#### MODIFIED Requirement: At most two agents, one by default, never retried (INV-14)
The `local` runner SHALL run one job at a time, send each request at most once and never restart a job.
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
| `packages/cli/prompts/local-system-v1.md` | new prompt file | — |
| `docs/agent-runner.md`, `docs/commands.md`, `SECURITY.md`, `README.md` | the second runner, labelled experimental, with the measured numbers; README links stay absolute | — |
| `invariants.yaml` | new rules and re-wordings (*Proposed rules*), new contract paths | yes |

Dependencies: none new. `ajv` and `yaml` stay the only runtime dependencies. `check`, `validate`, `apply` and `stamp` never load the local runner (they load no runner today; INV-06, INV-24, INV-28 unchanged).

Testing without a real model: a fake OpenAI-compatible server in the test process (Node `http`, loopback, random port) scripted per test (tool calls, final content, `usage`, `finish_reason`, status codes, redirects), a recording "elsewhere" server and a recording proxy for the network scenarios, and the existing `fs-trace.mjs` preload for the confinement scenarios. CLI tests run the built `dist/` as today. A real-model run is the phase-2 measurement, not a test.

## 📝 Proposed rules (Ask First; approved or changed by the maintainer in the implementation PRs; re-check the next unused id before committing)

New (the next unused id today is INV-30):

- **INV-30 (network boundary).** "With `--runner local`, invariantly connects only to the host and port of `--endpoint`, only when that host is a loopback address, resolves no host name, follows no redirect, uses no proxy from the environment, sends no credential, sends each request at most once, opens no other network connection, and never starts an agent CLI; with the default runner it never contacts an endpoint." Components: `local-http.ts`, `local-runner.ts`, `runner.ts`, `index.ts`.
- **INV-31 (confined tools).** "The local runner's tools read only regular files inside the work tree, never under a `.git` segment in any letter case, never through a symbolic link, never a binary file, within fixed per-call and per-job byte caps; they write, move or delete no file, start no process, and their results are sent only to the endpoint as data, never printed or used as a path invariantly opens." Components: `local-tools.ts`, `local-runner.ts`.
- **INV-32 (limits and context).** "The local runner stops a job at its timeout, ends exploration at its turn cap and read budget, and exits `2` without using any output when the server refuses a request for its length, an exploration reply ends because no room was left, or a request's estimated or reported size exceeds `--context`; a final answer cut off by the limit exits `1`; it never uses a truncated or repaired answer." Components: `local-runner.ts`.

Re-worded (the `claude` runner's meaning unchanged):

- **INV-12:** "Agent commands never start an agent CLI or open a connection to a model endpoint when CI is set (to anything but empty, false or 0); they exit 2." + `local-runner.ts`, `local-http.ts`.
- **INV-13:** "Neither agent runner writes a file; the `claude` runner starts the agent with read-only tools only (…as today…), the `local` runner offers only its own read-only tools; both treat the output as data that is schema-validated and never executed." + `local-runner.ts`, `local-tools.ts`.
- **INV-14:** "The `claude` runner runs one agent at a time by default and never more than two at once, and starts each agent at most once; the `local` runner runs one job at a time and sends each request at most once." + `local-runner.ts`.
- **INV-15:** add "and never name, recommend or rank a model or a model server" + `local-runner.ts`, `doctor.ts`, `docs/agent-runner.md`.
- **INV-16:** "…`1` (the agent ran but its output is empty or invalid, the `claude` agent used a refused tool, or the `local` model made 10 refused tool calls)…; prints only its own failure messages, never the agent's or the server's text." + `local-runner.ts`.
- **INV-11:** unchanged if Q8 is answered (a); the local runner reads no credential. Re-worded with Q8 (b) only.

New contract paths: `packages/cli/src/local-runner.ts`, `packages/cli/src/local-tools.ts`, `packages/cli/src/local-http.ts` (and the AGENTS.md Task Router row for them).

## 📝 Edge Cases & Failure Scenarios

| Case | What the user sees |
|---|---|
| Server not running | exit `2`, `✖ local runner: nothing answers at http://127.0.0.1:8080/v1`; `claude` is not tried |
| Wrong model name | exit `2` (`server-error`, HTTP 404 or 400); `doctor --runner local --model …` shows `not listed` |
| Server without function calling (or not enabled, R2) | the model answers without tool calls; exploration ends at once; the final answer comes from the prompt alone, usually `empty` or poor; the measurement notes it. Not detected separately: tool support is not discoverable through the API |
| Server ignores `response_format` | the content may be prose; `invalid-output` (exit `1`) |
| Reasoning model thinks inside the final turn | handled as in step 6; thinking counts against the context; `finish_reason: "length"` → `context-exhausted` |
| Server truncates the prompt silently (Ollama with its 4,096-token default and `--context 32768`) | not detectable; prevented only when `--context` matches what the server loaded; stated in the notice and docs, with the Ollama setting |
| Hard link inside the tree to a file outside it | `lstat` sees a regular file, so it is read; documented limit in `SECURITY.md` (creating it needs write access to the work tree) |
| Another local process holds the endpoint's port | it receives the repository content; loopback only means "this machine"; documented limit in `SECURITY.md` |
| A slow model | `timeout` after `--timeout`; the server may keep generating after the socket closes (server behaviour) |
| Repository with huge files | `read_file` returns 16 KiB windows; the budget ends exploration; never more than 1 MiB per job |
| Repository with a symlink to `~/.ssh` | refused: symlinks are never followed |
| Model asks for `.git/config` | refused |
| `.env` file in the work tree | readable (`.gitignore` not interpreted); its content goes to the named endpoint only; documented |
| User passes an endpoint without `/v1` | the request goes to `/chat/completions` and the server answers `404`: exit `2`, the message suggests the base URL usually ends in `/v1` |
| `CI=true` | exit `2` before any connection, as today |

## 📝 Risks & Impact Review

- **A new outbound channel.** invariantly has never opened a network connection itself (the Action's npm download is npm's). INV-30 and the single-module design are the mitigation; the network tests are the evidence. Reversible: the flag can be removed before 0.1 (0.0.x, `BACKWARD_COMPATIBILITY.md` versioning).
- **Model quality unknown.** A small local model may propose poor rules or wrong links. Unchanged mitigations: `propose`/`link` write drafts only, `init` writes no rule `approved`, `link`/`init` keep only links that `check`'s scan verifies, `apply` checks every item (R10). Added: the experimental label and published numbers (Q4).
- **Compatibility.** Additive flags only; defaults unchanged; `--json` unchanged in shape; exit codes keep their meaning per runner. The new failure kinds are internal (not in `--json`).
- **Q8 challenges the direction** on the API key because of a *Never* rule; the maintainer decides.
- **Product direction vs evidence.** D34's second target group is untested (A11, Q17). This runner also serves the solo target (no repository content to a hosted provider), so it does not depend on A11.

## 📝 Decisions in play

- D34 step (2): this spec. D31 (provider terms for `claude`): unchanged; the local runner involves no provider agreement, and INV-15 is extended so the tool never recommends a model or a server. D18 (A02 pass bar) and D32 (link measurement bar): reused unchanged. D14, R04 (agents read-only, output as data): kept. R03 (no AI in CI): kept (INV-12). No decision is superseded. Approver: project owner.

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
- An API key from one named variable, only with a superseding decision (Q8).
- A `prompt_tokens` growth check against silent truncation, only for servers where phase 1 shows `usage` reports totals on a warm cache.

## 📋 Phasing

| Phase | PR | Content | Gate |
|---|---|---|---|
| 1 | PR 1 (`contract-change`) | `local-http.ts`, `local-tools.ts`, `local-runner.ts`, `--runner local` for `analyze` only, loopback only, notice, docs labelled experimental, INV-30–INV-32 and re-wordings proposed | Q1–Q9 answered |
| 2 | measurement (no code; research note + docs numbers) | A02 on the blind copy of Pilot A with `analyze --runner local`; pre-registered | PR 1 released |
| 3 | PR 2 (`contract-change`) | `propose`, `link`, `init` and `doctor` with `--runner local`; D32 measurement of `link` recorded afterwards | the phase-2 measurement recorded, pass or fail (under Q4 (a) a fail does not block, it sets the docs' numbers) |

Non-loopback endpoints are not a phase of this spec (Q3): they get a follow-up spec.

## 📋 Implementation Plan

### Phase 1: the runner and `analyze --runner local`

1. `local-http.ts`: endpoint parsing and policy (scheme, userinfo, query, loopback-only, `localhost` exactly), dedicated agent, `postJson` / `getJson` with size cap, status classification; a `net-trace.mjs` test preload (beside `fs-trace.mjs`) that records `net.connect`, `tls.connect` and `dns.lookup`. Tests: every refusal case; redirect; proxy variables with `NODE_USE_ENV_PROXY=1` on Node 22 and 24; no `Authorization`; one connection per request; no DNS lookup.
2. `local-tools.ts`: the three tools with confinement and caps, all file-system calls through one injectable seam. Tests: escapes, symlinks (inside and outside), `.git` in any case and depth, binary, NUL, invalid UTF-8, swap between `lstat` and open forced through the seam for each tool, caps, budget cut, `fs-trace.mjs` shows no open outside the tree and no write.
3. `local-runner.ts`: loop, final turn, validation, context checks, failure kinds, messages. Tests against the fake server: tool round trips, parallel calls beyond 4, malformed arguments, no tool calls, turn cap, budget, `finish_reason: "length"` in exploration (exit 2) and final (exit 1), estimate over `--context` (request never sent), reported `prompt_tokens` over `--context`, `4xx` context message, `<think>` and `reasoning_content`, invalid JSON, schema violation, timeout with socket destroyed, request counts.
4. `runner.ts` dispatch and `analyze.ts`/`index.ts` flags, notice, `--help`. Tests: default byte-identical (golden), flag errors, CI with a recording server, no fallback with a fake `claude`.
5. By hand, recorded in a research note: one tiny job against each researched server that is available, checking that a final request without `tools` after tool calls is accepted (else switch to the `tool_choice: "none"` fallback, recorded in this spec first) and whether `usage.prompt_tokens` reports totals on a warm cache.
6. `prompts/local-system-v1.md`, `promptVersion`; docs (`agent-runner.md`, `commands.md`, `SECURITY.md`, README) describing what ships, experimental label; `invariants.yaml` proposals with `[INV-30]`–`[INV-32]` tests and the re-worded rules' tests. `pnpm test`, `pnpm run validate`, `pnpm run check`.

### Phase 2: measurement

7. Pre-register on the measuring issue; run `analyze --runner local` on the blind copy; score per the rubric; record in `.ai/specs/research/` with the fields listed above; update the docs' numbers (and the experimental line only on a pass).

### Phase 3: the other commands and `doctor`

8. `propose`, `link`, `init` pass the runner options; notices; `init`'s prefix strip. Tests: per-command CI, no-fallback, notice, unchanged default goldens.
9. `doctor --runner local`. Tests: one `GET`, no `POST`, no repository read, listed / not listed / unreadable list, context field present / absent, CI, Windows.
10. D32 link measurement with `link --runner local`; record.
