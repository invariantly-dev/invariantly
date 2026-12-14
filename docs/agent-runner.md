# How agent commands run `claude`

> `analyze` and `propose` (since 0.0.5) and `link` (since 0.0.7) use this runner.

## What leaves your machine

`validate` and `check` only read files as text: they never run your tests and make no network or AI call. The GitHub Action makes no AI call and reads no secret, but it downloads the pinned `@invariantly/cli` from npm at run time (and Node, if the runner has none), so it needs access to the npm registry. `doctor` starts only `claude --version`.

The agent commands `analyze`, `propose`, `link` and `init` run the `claude` CLI you installed and signed in to yourself, with read-only tools, and never in CI. invariantly does not sign it in and never reads its credentials. Before the agent starts, each command prints a notice: the agent reads files in your repository and sends their content to the model provider through your own CLI. You are responsible for staying within your own agreement with the provider. `propose` and `link` each write one draft file and nothing else; `init` creates only `invariants.yaml` ([details](commands.md#start-with-no-registry-init)). See also the [threat model](../SECURITY.md).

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
