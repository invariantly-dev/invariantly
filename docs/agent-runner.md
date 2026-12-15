# How agent commands run `claude`, or a model server you name

> `analyze` and `propose` (since 0.0.5) and `link` (since 0.0.7) use the `claude` runner. `analyze` can also use the experimental [`local` runner](#the-local-runner-experimental) (unreleased; in the release after 0.0.13).

## What leaves your machine

`validate` and `check` only read files as text: they never run your tests and make no network or AI call. The GitHub Action makes no AI call and reads no secret, but it downloads the pinned `@invariantly/cli` from npm at run time (and Node, if the runner has none), so it needs access to the npm registry. `doctor` starts only `claude --version`.

The agent commands `analyze`, `propose`, `link` and `init` run the `claude` CLI you installed and signed in to yourself, with read-only tools, and never in CI. invariantly does not sign it in and never reads its credentials. Before the agent starts, each command prints a notice: the agent reads files in your repository and sends their content to the model provider through your own CLI. You are responsible for staying within your own agreement with the provider. `propose` and `link` each write one draft file and nothing else; `init` creates only `invariants.yaml` ([details](commands.md#start-with-no-registry-init)). See also the [threat model](../SECURITY.md).

With `--runner local` (experimental, `analyze` only), no agent CLI is started: invariantly itself connects only to the loopback endpoint you name with `--endpoint`, and to nothing else; where that address leads (a server on this machine, or a tunnel you set up) is your setup. See [the `local` runner](#the-local-runner-experimental).

## How the runner starts `claude`

Agent commands run the `claude` CLI you installed and signed in to yourself. invariantly does not sign it in, does not choose how it authenticates and never reads its credentials. You are responsible for staying within your own agreement with the provider when your CLI runs through invariantly. invariantly passes your environment to the CLI unchanged, so if `ANTHROPIC_API_KEY` is set in your shell, your CLI may use that key and bill API usage to it.

The runner starts only the `claude` that `doctor` finds, in the analysed repository, without a shell, and writes the prompt to its standard input:

```text
claude -p --output-format json --json-schema <candidate format> --tools Read,Grep,Glob
       --disallowedTools 'mcp__*' --permission-mode dontAsk --strict-mcp-config
       --setting-sources user --no-session-persistence
```

`link` uses exactly the same arguments, except that `--json-schema` is the link format (`{ "links": [ { "id", "test", "reason" } ] }`).

- **Read-only.** The agent gets only the `Read`, `Grep` and `Glob` tools: no shell, no file edits, no web access and no MCP servers. Anything that would need a permission prompt is refused, and a run that reports a refused tool is rejected. The runner itself writes no file; the only files an agent command creates are `propose`'s and `link`'s drafts, each written by its command after the agent has finished.
- **The repository cannot configure your CLI.** `--setting-sources user` and `--strict-mcp-config` load your own user settings but not the analysed repository's `.claude/settings.json`, `.claude/settings.local.json` or `.mcp.json`, so hooks, `env` values or an `apiKeyHelper` set there are not used. Sign-in configured only in a repository's project settings is not used either.
- **Bounded.** One agent at a time by default, never more than two at once, each started once and never retried. Each agent is stopped after 15 minutes, and its output is limited to 4 MiB.
- **Output is data.** The result is checked against the candidate format (for `link`, the link format) before use and is never executed. invariantly prints only its own messages, never the CLI's text.
- **Never in CI.** When `CI` is set to anything but empty, `false` or `0`, agent commands stop before looking for `claude`.

Exit codes for agent commands: `0` candidate rules produced (for `link`, any valid list of links, even an empty one); `1` the agent ran but its output is empty, invalid or used a refused tool; `2` usage or environment error: `CI` set, native Windows, `claude` missing or not usable, the CLI reports it is not signed in or fails, or the timeout. If the CLI rejects one of these flags, update it yourself; they were verified with Claude Code 2.1.340 on 2026-12-11.

## The `local` runner (experimental)

> Unreleased; in the release after 0.0.13. `analyze` only for now; `propose`, `link`, `init` and `doctor` follow after the measurement below. Design: `.ai/specs/2026-12-15-local-runner.md`.

```bash
invariantly analyze [dir] --runner local --endpoint <url> --model <name> [--timeout <minutes>] [--context <tokens>] [--json]
```

Instead of starting an agent CLI, invariantly itself talks to an OpenAI-compatible chat-completions server you run, runs a small agent loop in its own process with three read-only tools it implements, and asks for the final answer in a separate request with a JSON schema. The answer is checked exactly as the `claude` runner's is.

**Experimental.** No model has passed invariantly's measurement yet (at least 70% of a reviewed baseline of rules found, at most 30% of proposals noise, on a blind copy of a pilot repository). No measurement of the `local` runner has been run so far; its numbers, including a failed run, will be published here. invariantly never names, recommends or ranks a model or a model server: a result is a statement about one model on one setup.

- **Chosen only explicitly.** `--runner local` needs `--endpoint` and `--model`; there is no default endpoint or model, no discovery of a running server, and no environment variable that selects or configures the runner. `--endpoint`, `--model`, `--timeout` and `--context` without `--runner local` are a usage error. **Never a fallback:** if the local runner fails, the command exits with that failure; it never starts `claude`, never tries another URL, port or model, and never retries. `--runner claude` is the default and unchanged.
- **`--endpoint` is the base URL**, as OpenAI clients take it, for example `http://127.0.0.1:8080/v1` or `http://localhost:11434/v1`; invariantly appends `/chat/completions`. Only loopback hosts are accepted in this version: a literal in `127.0.0.0/8`, `[::1]`, or `localhost` written exactly so (connected as `127.0.0.1`, never looked up). A URL with a user name or password, a query or a fragment is refused. To use a server elsewhere on your network, make it a loopback endpoint with an SSH tunnel you set up yourself (`ssh -L 8080:localhost:8080 host`).
- **Where content goes.** invariantly itself connects only to the loopback endpoint you named, and to nothing else. If that address forwards elsewhere (an SSH tunnel, a server that proxies to another host), the content goes where it leads; that is your setup, not something invariantly can see or check. invariantly follows no redirect (a `3xx` is an error), uses no proxy (`HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY` and `NODE_USE_ENV_PROXY` have no effect), resolves no host name, sends each request once and opens no other connection. Anything else that listens on that port of this machine receives what invariantly sends; a server you start may listen on more than loopback, so check how your server is bound.
- **API key.** If your server wants one, set `INVARIANTLY_LOCAL_API_KEY`. When it is set and not empty, every request carries `Authorization: Bearer <value>`, to the endpoint only; when it is unset or empty, no `Authorization` header is sent. It is the only credential invariantly reads, only with `--runner local`; it is never printed, logged, written to a file, put in `--json` or a message, and never accepted on the command line or in the URL. A value with a line break or another control character is a usage error before any connection. `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` and other variables are never read. A `401` or `403` stops the run with a message that names the variable.
- **The tools.** `read_file` (numbered lines, at most 400 lines and 16 KiB per call), `search` (literal text, not a regular expression; at most 50 matches) and `list_files` (at most 300 entries, depth 1–4). Paths are relative to the work-tree root. invariantly refuses, before opening anything, a path outside the work tree, any path with a `.git` segment in any letter case, any path through a symbolic link (even one that points inside the tree), and binary files; every open is read-only and does not follow a symbolic link. A refused call returns an error to the model and the run continues; after 10 refused calls in one job the run stops with exit `1`. `.gitignore` is not interpreted: an ignored file such as `.env` can be read, and its content then goes to your endpoint.
- **Context and how much is read.** `--context` (default 32768, range 16384–1048576) is the context window your server loaded; set it to that value. invariantly does not ask the server. From it, invariantly derives a read budget and a reserve for the answer. **With `--context 32768` the model reads about 40–50 KiB of your repository in one run; larger repositories are only sampled, so results depend on the context you give the server. Use the largest context your server and hardware allow, and pass the same value as `--context`.** Some servers load a smaller context than the model supports and drop the oldest messages silently when a request is too long; invariantly's own checks prevent that only when `--context` is not larger than what the server really loaded. The run stops with exit `2` when the server refuses a request for its length, reports more prompt tokens than `--context`, or cuts an exploration reply short; a final answer cut short exits `1`. No answer is ever truncated or repaired. invariantly sends no `max_tokens`, so a server's own reply-length limit looks the same as a full context.
- **Bounded.** One job, at most 24 exploration turns, at most 4 tool calls per reply, responses up to 4 MiB, stopped after `--timeout` minutes (default 60, range 1–480).
- **Output is data.** Tool results go only to the server; the reply text and any reasoning are not sent back or printed. invariantly prints only its own messages (`✖ local runner: …`), never the server's or the model's text. `promptVersion` becomes `candidates-v3+<hash>+local-system-v1+<hash>`, naming the short system message invariantly adds.
- **Notice.** Before the first request, `analyze` prints the endpoint, the model, whether an API key is sent, `--context` and the read budget, the experimental label and the timeout.
- **Never in CI, not on native Windows.** Exit codes are those of the `claude` runner: `1` the model ran but its answer is unusable, empty, or it made 10 refused tool calls; `2` everything else (options, an unreachable server, a redirect, a refused key, a server error, an exhausted context, the timeout).
