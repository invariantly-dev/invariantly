import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CANDIDATES_SCHEMA, LINKS_SCHEMA } from "../dist/candidates.js";
import { createClient, parseEndpoint, readApiKey } from "../dist/local-http.js";
import {
  BUDGET_CAP,
  budgetLine,
  BYTES_PER_TOKEN,
  describeLocalFailure,
  LAST_TEXT_MAX_BYTES,
  describeProgress,
  formatElapsed,
  finalReserve,
  readBudget,
  loadSystemPrompt,
  LOCAL_FAILURE_KINDS,
  localExitCodeFor,
  MAX_TURNS,
  planJob,
  R_EXPLORE,
  runLocalAgents,
  SYSTEM_MAX_BYTES,
  unwrapFence,
  validateLocalOptions,
  type LocalFailure,
  type LocalNoticeFacts,
  type LocalProgress,
  type LocalRunnerDeps,
} from "../dist/local-runner.js";
import { CANDIDATE, closedPort, finalAnswer, isFinal, startFakeServer, startRecorder, text, toolCalls, type FakeServer, type Recorded, type Script } from "./local-fake-server.js";

// Unit tests of the local runner (local-runner.ts) and its network module (local-http.ts) against a
// fake OpenAI-compatible server in this process (loopback, random port). No model, no `claude`.

const servers: Array<{ close(): Promise<void> }> = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
});
async function fake(script: Script): Promise<FakeServer> {
  const server = await startFakeServer(script);
  servers.push(server);
  return server;
}

const system = await loadSystemPrompt();
const PROMPT = "Find the promises of this repository.";
const KEY = "sentinel-local-7f3a";

function repo() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "invariantly-local-")));
  mkdirSync(join(root, "src"));
  mkdirSync(join(root, ".git"));
  writeFileSync(join(root, ".git", "config"), "SECRET-git-config\n");
  writeFileSync(join(root, "README.md"), "# demo\nRefunds never exceed the charge.\n");
  writeFileSync(join(root, "src", "refund.ts"), "export const refund = (a: number) => a;\n");
  for (let i = 0; i < 6; i++) writeFileSync(join(root, `big${i}.txt`), `${"lorem ipsum dolor sit amet ".repeat(4)}\n`.repeat(4_000));
  return root;
}

async function run(server: { url: string }, extra: { env?: Record<string, string | undefined>; context?: string; timeout?: string; finalAnswer?: string; output?: "links"; deps?: Partial<LocalRunnerDeps>; root?: string } = {}) {
  const notices: LocalNoticeFacts[] = [];
  const selection = { endpoint: server.url, model: "test-model", context: extra.context, timeout: extra.timeout, ...(extra.finalAnswer !== undefined ? { finalAnswer: extra.finalAnswer } : {}) };
  const result = await runLocalAgents(
    [{ prompt: PROMPT, ...(extra.output ? { output: extra.output } : {}) }] as never,
    { cwd: extra.root ?? repo(), selection, system },
    { env: extra.env ?? {}, onReady: (facts) => notices.push(facts), ...(extra.deps ?? {}) },
  );
  return { result: result as { ok: true; candidates: unknown[]; links?: unknown[]; warnings: string[] } | { ok: false; failure: LocalFailure }, notices };
}
const failureOf = (r: Awaited<ReturnType<typeof run>>) => {
  expect(r.result.ok).toBe(false);
  return (r.result as { failure: LocalFailure }).failure;
};
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");
/** The budget line invariantly appends to every tool result, numbers only. */
const LINE = /\n\[read budget: (\d+) of (\d+) KiB left; (\d+) of 24 turns left\]$/;
/** A tool result without its budget line. */
const unlined = (content: string) => content.replace(LINE, "");
/** check 3's estimate of a recorded request: its messages and tools ÷ 2.5. */
const estimate = (request: Recorded) => (bytes(request.body.messages) + (request.body.tools ? bytes(request.body.tools) : 0)) / BYTES_PER_TOKEN;

describe("local runner: the loop", () => {
  it("[INV-13] runs read-only tools for the model, sends back only the tool calls during exploration, then asks for the final answer without tools and with the schema", async () => {
    const server = await fake((request, i) =>
      isFinal(request) ? finalAnswer() : i === 0 ? toolCalls([{ name: "read_file", args: { path: "README.md" } }, { name: "list_files", args: {} }], { content: "thinking aloud", reasoning: "SECRET-reasoning" }) : text("ready"),
    );
    const r = await run(server);
    expect(r.result).toEqual({ ok: true, candidates: [CANDIDATE], warnings: [] });
    expect(server.requests).toHaveLength(3);
    const [first, second, final] = server.requests;
    expect(first!.body).toEqual({
      model: "test-model",
      messages: [
        { role: "system", content: system.system },
        { role: "user", content: PROMPT },
      ],
      tools: expect.any(Array),
      tool_choice: "auto",
      parallel_tool_calls: false,
      stream: false,
    });
    // The assistant message carries only the tool calls: no text, no reasoning.
    const assistant = second!.body.messages[2];
    expect(Object.keys(assistant).sort()).toEqual(["role", "tool_calls"]);
    expect(JSON.stringify(second!.body)).not.toMatch(/thinking aloud|SECRET-reasoning/);
    const tool = second!.body.messages[3];
    expect(tool).toMatchObject({ role: "tool", tool_call_id: assistant.tool_calls[0].id });
    expect(unlined(tool.content)).toBe("1: # demo\n2: Refunds never exceed the charge.");
    expect(tool.content).toMatch(LINE);
    // The final request: no tools, response_format with CANDIDATES_SCHEMA byte for byte, the schema also as text.
    expect(final!.body.tools).toBeUndefined();
    expect(final!.body.tool_choice).toBeUndefined();
    expect(JSON.stringify(final!.body.response_format)).toBe(JSON.stringify({ type: "json_schema", json_schema: { name: "candidates", strict: true, schema: CANDIDATES_SCHEMA } }));
    expect(final!.body.messages.at(-1)).toEqual({ role: "user", content: `${system.finalPrefix}\n${JSON.stringify(CANDIDATES_SCHEMA)}` });
    // local-system-v3: the last exploration reply's text (here the reply without tool calls) is sent back in the final request only.
    expect(final!.body.messages.at(-2)).toEqual({ role: "assistant", content: "ready" });
    expect(final!.body.messages.map((m: { role: string }) => m.role)).toEqual(["system", "user", "assistant", "tool", "tool", "assistant", "user"]);
    expect(Object.keys(final!.body.messages[2]).sort()).toEqual(["role", "tool_calls"]); // an earlier reply: tool calls only
    expect(JSON.stringify(final!.body)).not.toMatch(/thinking aloud|SECRET-reasoning/);
    for (const request of server.requests) {
      expect(request.body).not.toHaveProperty("max_tokens");
      expect(request.body).not.toHaveProperty("max_completion_tokens");
      expect(request.body).not.toHaveProperty("temperature");
    }
  });

  it("[INV-13] a link job's final request carries LINKS_SCHEMA byte for byte", async () => {
    const server = await fake((request) => (isFinal(request) ? text(JSON.stringify({ links: [] })) : text("none")));
    const r = await run(server, { output: "links" });
    expect(r.result).toEqual({ ok: true, links: [], warnings: [] });
    expect(JSON.stringify(server.requests[1]!.body.response_format.json_schema.schema)).toBe(JSON.stringify(LINKS_SCHEMA));
  });

  it("[INV-14] sends each request once, one connection per request, and never retries a failed one", async () => {
    const ok = await fake((request, i) => (isFinal(request) ? finalAnswer() : i < 2 ? toolCalls([{ name: "list_files", args: {} }]) : text("done")));
    await run(ok);
    expect(ok.requests).toHaveLength(4);
    expect(ok.connections()).toBe(4);
    const failing = await fake(() => ({ status: 500, json: { error: "boom" } }));
    const r = await run(failing);
    expect(failureOf(r)).toMatchObject({ kind: "server-error", status: 500 });
    expect(failing.requests).toHaveLength(1);
    const refused = await fake((request) => isFinal(request) ? text("invalid") : text("ready"));
    await run(refused);
    expect(refused.requests.map(isFinal)).toEqual([false, true, true]);
    expect(refused.connections()).toBe(3);
  });

  it("[INV-16] answers a reply's calls beyond the fourth with an error result, refuses malformed or oversized arguments, and warns with the count", async () => {
    const server = await fake((request, i) => {
      if (isFinal(request)) return finalAnswer();
      if (i === 0) return toolCalls([1, 2, 3, 4, 5, 6].map(() => ({ name: "list_files", args: {} })));
      if (i === 1) return toolCalls([{ name: "read_file", args: "{not json" }, { name: "read_file", args: { path: "x".repeat(2_000) } }, { name: "rm_rf", args: {} }]);
      return text("done");
    });
    const r = await run(server);
    expect(r.result).toMatchObject({ ok: true, warnings: ["refused-tool-calls: job 1: the model made 3 refused tool call(s); each got an error result and the run continued"] });
    const second = server.requests[1]!.body.messages;
    const results = second.filter((m: { role: string }) => m.role === "tool").map((m: { content: string }) => unlined(m.content));
    expect(results.slice(4)).toEqual(["error: at most 4 tool calls per reply; this call was not run", "error: at most 4 tool calls per reply; this call was not run"]);
    const third = server.requests[2]!.body.messages;
    const echoed = third.filter((m: { role: string }) => m.role === "assistant").at(-1).tool_calls;
    expect(echoed[1].function.arguments).toBe("{}"); // the oversized arguments are not sent back
    expect(third.filter((m: { role: string }) => m.role === "tool").slice(-3).map((m: { content: string }) => unlined(m.content))).toEqual([
      "error: refused (invalid arguments)",
      "error: refused (invalid arguments)",
      "error: refused (unknown tool)",
    ]);
  });

  it("[INV-16] stops with denied-tool (exit 1) after 10 refused calls in one job, and never sends the final request", async () => {
    const server = await fake((request) => (isFinal(request) ? finalAnswer() : toolCalls([{ name: "read_file", args: { path: ".git/config" } }, { name: "read_file", args: { path: "../x" } }, { name: "read_file", args: { path: "/etc/hosts" } }])));
    const failure = failureOf(await run(server));
    expect(failure.kind).toBe("denied-tool");
    expect(localExitCodeFor(failure)).toBe(1);
    expect(server.requests.some(isFinal)).toBe(false);
    expect(server.requests).toHaveLength(4);
    expect(JSON.stringify(server.requests)).not.toContain("SECRET-git-config");
  });

  it("[INV-32] ends exploration after 24 turns, says so in the last tool result, and then asks for the final answer", async () => {
    const server = await fake((request) => (isFinal(request) ? finalAnswer() : toolCalls([{ name: "search", args: { query: "zz-nothing" } }])));
    const r = await run(server);
    expect(r.result.ok).toBe(true);
    expect(server.requests).toHaveLength(MAX_TURNS + 1);
    const final = server.requests.at(-1)!;
    expect(isFinal(final)).toBe(true);
    expect(final.body.messages.at(-2).content).toMatch(/turn limit reached/);
  });

  it("[INV-30] sends Authorization: Bearer only from INVARIANTLY_LOCAL_API_KEY, reads no other credential, and no failure message carries the key", async () => {
    const server = await fake((request) => (isFinal(request) ? finalAnswer() : text("done")));
    const r = await run(server, { env: { INVARIANTLY_LOCAL_API_KEY: KEY, OPENAI_API_KEY: "sentinel-openai", ANTHROPIC_API_KEY: "sentinel-anthropic" } });
    expect(r.result.ok).toBe(true);
    expect(r.notices[0]!.keySent).toBe(true);
    expect(JSON.stringify(r)).not.toContain(KEY);
    for (const request of server.requests) {
      expect(request.headers.authorization).toBe(`Bearer ${KEY}`);
      expect(JSON.stringify(request)).not.toMatch(/sentinel-openai|sentinel-anthropic/);
    }
    for (const env of [{}, { INVARIANTLY_LOCAL_API_KEY: "" }]) {
      const none = await fake((request) => (isFinal(request) ? finalAnswer() : text("done")));
      const n = await run(none, { env: { ...env, OPENAI_API_KEY: "sentinel-openai" } });
      expect(n.notices[0]!.keySent).toBe(false);
      for (const request of none.requests) expect(request.headers.authorization).toBeUndefined();
    }
    // An environment that throws on any other key: only CI and INVARIANTLY_LOCAL_API_KEY are read.
    const read: string[] = [];
    const env = new Proxy({ INVARIANTLY_LOCAL_API_KEY: KEY } as Record<string, string>, {
      get(target, key) {
        read.push(String(key));
        return target[key as string];
      },
    });
    const watched = await fake((request) => (isFinal(request) ? finalAnswer() : text("done")));
    await run(watched, { env });
    expect(new Set(read)).toEqual(new Set(["CI", "INVARIANTLY_LOCAL_API_KEY"]));
  });

  it("[INV-30] a 401 or 403 is refused-auth (exit 2), names the variable, never the key or the server's text, and is not retried", async () => {
    for (const status of [401, 403]) {
      for (const env of [{}, { INVARIANTLY_LOCAL_API_KEY: KEY }]) {
        const server = await fake(() => ({ status, json: { error: `bad key ${KEY} SERVER-TEXT` } }));
        const failure = failureOf(await run(server, { env }));
        expect(failure).toMatchObject({ kind: "refused-auth", status, keySent: "INVARIANTLY_LOCAL_API_KEY" in env });
        const lines = describeLocalFailure(failure).join("\n");
        expect(lines).toContain("INVARIANTLY_LOCAL_API_KEY");
        expect(lines).not.toMatch(new RegExp(`${KEY}|SERVER-TEXT`));
        expect(localExitCodeFor(failure)).toBe(2);
        expect(server.requests).toHaveLength(1);
      }
    }
  });

  it("[INV-30] a key with a line break or another control character is bad-options before any connection, and the message does not show it", async () => {
    const server = await fake(() => finalAnswer());
    for (const value of [`${KEY}\r\nX-Evil: 1`, `${KEY}\n`, `${KEY}\u0000`, `${KEY}\u007f`, `${KEY}€`]) {
      const failure = failureOf(await run(server, { env: { INVARIANTLY_LOCAL_API_KEY: value } }));
      expect(failure.kind).toBe("bad-options");
      const lines = describeLocalFailure(failure).join("\n");
      expect(lines).toContain("INVARIANTLY_LOCAL_API_KEY");
      expect(lines).not.toContain(KEY);
    }
    expect(server.connections()).toBe(0);
    expect(readApiKey({ INVARIANTLY_LOCAL_API_KEY: "é-latin1" })).toEqual({ ok: true, key: "é-latin1" });
  });

  it("[INV-30] a redirect is never followed: exit 2, and the server it points to sees no connection", async () => {
    const elsewhere = await startRecorder();
    servers.push(elsewhere);
    for (const status of [301, 302, 307, 308]) {
      const server = await fake(() => ({ status, headers: { Location: `${elsewhere.url}/v1/chat/completions` }, raw: "" }));
      const failure = failureOf(await run(server));
      expect(failure).toMatchObject({ kind: "redirect", status });
      expect(server.requests).toHaveLength(1);
    }
    expect(elsewhere.connections()).toBe(0);
  });

  it("[INV-30] a closed port is unreachable (exit 2), tried once", async () => {
    const port = await closedPort();
    const failure = failureOf(await run({ url: `http://127.0.0.1:${port}/v1` }));
    expect(failure).toMatchObject({ kind: "unreachable", code: "ECONNREFUSED" });
    expect(describeLocalFailure(failure)[0]).toBe(`✖ local runner: nothing answers at http://127.0.0.1:${port}/v1 (ECONNREFUSED)`);
  });

  it("[INV-30] the endpoint policy accepts only loopback literals and localhost, and refuses credentials, queries and fragments", () => {
    for (const ok of ["http://127.0.0.1:8080/v1", "http://localhost:11434/v1", "http://[::1]:8080/v1", "https://localhost/v1", "http://127.4.5.6/v1/"]) {
      expect(parseEndpoint(ok).ok, ok).toBe(true);
    }
    expect(parseEndpoint("http://localhost:11434/v1")).toMatchObject({ ok: true, endpoint: { address: "127.0.0.1", port: 11434, basePath: "/v1", hostHeader: "localhost:11434" } });
    for (const bad of [
      "ftp://127.0.0.1/v1",
      "file:///etc/hosts",
      "http://user:secret@127.0.0.1:8080/v1",
      "http://:secret@127.0.0.1/v1",
      "http://127.0.0.1:8080/v1?x=1",
      "http://127.0.0.1:8080/v1#frag",
      "http://192.0.2.10:8080/v1",
      "http://example.com/v1",
      "http://localhost./v1",
      "http://LOCALHOST/v1",
      "http://localhost.localdomain/v1",
      "http://0.0.0.0/v1",
      "http://[::ffff:127.0.0.1]/v1",
      "http://127.0.0.1 /v1",
      "",
    ]) {
      const parsed = parseEndpoint(bad);
      expect(parsed.ok, bad).toBe(false);
      expect(JSON.stringify(parsed)).not.toContain("secret");
    }
  });

  it("[INV-30] a response over 4 MiB aborts the request: invalid-response in exploration, invalid-output for the final answer", async () => {
    const huge = "x".repeat(4 * 1024 * 1024 + 10);
    const exploring = await fake(() => ({ raw: huge }));
    expect(failureOf(await run(exploring))).toMatchObject({ kind: "invalid-response", detail: "too-large" });
    const finalHuge = await fake((request) => (isFinal(request) ? { raw: huge } : text("done")));
    const failure = failureOf(await run(finalHuge));
    expect(failure).toMatchObject({ kind: "invalid-output", detail: "too-large" });
    expect(localExitCodeFor(failure)).toBe(1);
  });

  it("[INV-30] the client connects to the endpoint's literal address with Host from the URL and a dedicated agent", async () => {
    const server = await fake(() => text("{}"));
    const parsed = parseEndpoint(`http://localhost:${server.port}/v1`);
    if (!parsed.ok) throw new Error("parse");
    const client = createClient(parsed.endpoint, undefined);
    const outcome = await client.post("chat/completions", { a: 1 }, new AbortController().signal);
    client.close();
    expect(outcome).toMatchObject({ kind: "response", status: 200 });
    expect(server.requests[0]).toMatchObject({ method: "POST", url: "/v1/chat/completions", headers: { host: `localhost:${server.port}` } });
    expect(server.requests[0]!.headers.authorization).toBeUndefined();
  });
});

describe("local runner: final answer and context", () => {
  it("[INV-32] uses JSON after a leading <think> block and ignores reasoning_content", async () => {
    const server = await fake((request) => (isFinal(request) ? text(`<think>SECRET-thinking {"candidates":[]}</think>\n${JSON.stringify({ candidates: [CANDIDATE] })}`, { reasoning: "SECRET-reasoning" }) : text("done")));
    const r = await run(server);
    expect(r.result).toEqual({ ok: true, candidates: [CANDIDATE], warnings: [] });
    expect(JSON.stringify(r)).not.toMatch(/SECRET/);
  });

  /** A final reply whose message has exactly these fields (no `content` key when it is undefined). */
  const finalReply = (message: { content?: unknown; reasoning?: string }) => ({
    json: {
      choices: [
        {
          index: 0,
          finish_reason: "stop",
          message: {
            role: "assistant",
            ...(message.content !== undefined ? { content: message.content } : {}),
            ...(message.reasoning !== undefined ? { reasoning_content: message.reasoning } : {}),
          },
        },
      ],
    },
  });
  async function finalWith(message: { content?: unknown; reasoning?: string }) {
    const events: LocalProgress[] = [];
    const server = await fake((request) => (isFinal(request) ? finalReply(message) : text("done")));
    const r = await run(server, { deps: { onProgress: (event) => events.push(event) } });
    return { ...r, fallback: events.filter((e) => e.phase === "final-from-reasoning").length };
  }
  const ANSWER = JSON.stringify({ candidates: [CANDIDATE] });

  it("[INV-32] an empty, whitespace-only, missing or non-text content: the final answer is read from reasoning_content, with the same result as from content", async () => {
    const reference = await finalWith({ content: ANSWER });
    expect(reference.result).toEqual({ ok: true, candidates: [CANDIDATE], warnings: [] });
    expect(reference.fallback).toBe(0);
    for (const content of ["", "  \n\t ", undefined, null, "<think>SECRET-thinking</think>\n"]) {
      const r = await finalWith({ content, reasoning: ANSWER });
      expect(r.result, String(content)).toEqual(reference.result);
      expect(r.fallback).toBe(1);
    }
    // The links output takes the same path.
    const links = { links: [{ id: "INV-01", test: "test/a.test.ts::[INV-01] t", reason: "r" }] };
    const server = await fake((request) => (isFinal(request) ? finalReply({ content: "", reasoning: JSON.stringify(links) }) : text("done")));
    const viaContent = await fake((request) => (isFinal(request) ? finalReply({ content: JSON.stringify(links) }) : text("done")));
    const fromReasoning = (await run(server, { output: "links" })).result;
    expect(fromReasoning).toMatchObject({ ok: true, links: links.links });
    expect(fromReasoning).toEqual((await run(viaContent, { output: "links" })).result);
  });

  it("[INV-32] reasoning_content with a leading <think> block before the JSON is accepted, like content", async () => {
    const r = await finalWith({ content: "", reasoning: `<think>SECRET-thinking {"candidates":[]}</think>\n${ANSWER}` });
    expect(r.result).toEqual({ ok: true, candidates: [CANDIDATE], warnings: [] });
    expect(r.fallback).toBe(1);
  });

  it("[INV-32] a non-empty content is the answer even when it is not JSON: reasoning_content is never read, never merged", async () => {
    for (const content of ["Here are the rules: …", "```json\n" + ANSWER + "\n```", '{"candidates":']) {
      const r = await finalWith({ content, reasoning: ANSWER });
      const failure = failureOf(r);
      expect(failure).toMatchObject({ kind: "invalid-output", detail: "not-json" });
      expect(localExitCodeFor(failure)).toBe(1);
      expect(r.fallback).toBe(0);
    }
  });

  it("[INV-32] an empty content and an unusable reasoning_content fail as before: not JSON, schema, empty; the reasoning text is never in the failure", async () => {
    const cases: Array<[{ content?: unknown; reasoning?: string }, Partial<LocalFailure>, number]> = [
      [{ content: "", reasoning: "SECRET-reasoning, not JSON" }, { kind: "invalid-output", detail: "not-json" }, 2],
      [{ content: "", reasoning: JSON.stringify({ candidates: [{ statement: "SECRET-reasoning" }] }) }, { kind: "invalid-output", detail: "schema" }, 2],
      [{ content: "", reasoning: JSON.stringify({ candidates: [] }) }, { kind: "empty" }, 1],
      [{ content: "", reasoning: "" }, { kind: "invalid-output", detail: "not-json" }, 0],
      [{ content: "" }, { kind: "invalid-output", detail: "not-json" }, 0],
      [{}, { kind: "invalid-output", detail: "not-json" }, 0],
    ];
    for (const [message, expected, fallback] of cases) {
      const r = await finalWith(message);
      const failure = failureOf(r);
      expect(failure, JSON.stringify(message)).toMatchObject(expected);
      expect(localExitCodeFor(failure)).toBe(1);
      expect(r.fallback).toBe(fallback);
      expect(JSON.stringify(r.result) + describeLocalFailure(failure).join("\n")).not.toMatch(/SECRET/);
    }
  });

  it("[INV-32] the fallback progress line is fixed text, with no model text", () => {
    expect(describeProgress({ phase: "final-from-reasoning" })).toBe("  final answer read from the reasoning field (content was empty)");
  });

  it("[INV-16] a final answer that is not JSON, violates the schema, or is empty: exit 1, nothing used", async () => {
    const cases: Array<[string, Partial<LocalFailure>]> = [
      ["Here are the rules: …", { kind: "invalid-output", detail: "not-json" }],
      [JSON.stringify({ candidates: [{ statement: "x" }] }), { kind: "invalid-output", detail: "schema" }],
      [JSON.stringify({ candidates: [] }), { kind: "empty" }],
    ];
    for (const [content, expected] of cases) {
      const server = await fake((request) => (isFinal(request) ? text(content) : text("done")));
      const failure = failureOf(await run(server));
      expect(failure).toMatchObject(expected);
      expect(localExitCodeFor(failure)).toBe(1);
      expect(describeLocalFailure(failure).join("\n")).not.toContain("Here are the rules");
    }
  });

  it("[INV-32] finish_reason length: context-exhausted (exit 2) in exploration, invalid-output truncated (exit 1) in the final turn", async () => {
    const exploring = await fake(() => toolCalls([{ name: "list_files", args: {} }], { finish: "length", promptTokens: 30_000 }));
    const e = failureOf(await run(exploring));
    expect(e).toMatchObject({ kind: "context-exhausted", cause: "length", tokens: 30_000, context: 32_768 });
    expect(localExitCodeFor(e)).toBe(2);
    expect(describeLocalFailure(e)[0]).toMatch(/the context is full or the server limits the length of a reply.*30000 tokens.*--context 32768/);
    expect(exploring.requests).toHaveLength(1);
    const final = await fake((request) => (isFinal(request) ? text(`{"candidates":[${JSON.stringify(CANDIDATE)}`, { finish: "length" }) : text("done")));
    const f = failureOf(await run(final));
    expect(f).toMatchObject({ kind: "invalid-output", detail: "truncated" });
    expect(localExitCodeFor(f)).toBe(1);
  });

  it("[INV-32] reported prompt_tokens over --context and a 4xx naming the context: context-exhausted, exit 2, server text never printed", async () => {
    const reported = await fake(() => text("done", { promptTokens: 40_000 }));
    expect(failureOf(await run(reported))).toMatchObject({ kind: "context-exhausted", cause: "reported", tokens: 40_000 });
    const refused = await fake(() => ({ status: 400, json: { error: { message: "SERVER-TEXT: the request exceeds the available context size (n_ctx 4096)" } } }));
    const failure = failureOf(await run(refused));
    expect(failure).toMatchObject({ kind: "context-exhausted", cause: "refused" });
    expect(describeLocalFailure(failure).join("\n")).not.toContain("SERVER-TEXT");
    const notFound = await fake(() => ({ status: 404, json: { error: "SERVER-TEXT model not found" } }));
    const nf = failureOf(await run(notFound));
    expect(nf).toMatchObject({ kind: "server-error", status: 404 });
    expect(describeLocalFailure(nf).join("\n")).toMatch(/usually ends in \/v1/);
  });

  it("[INV-32] the reply reserves and the read budget, pinned with literal numbers", async () => {
    // Literals, not finalReserve() itself: a mutant reserve must fail here.
    expect(finalReserve(16_384)).toBe(8_192);
    expect(finalReserve(32_768)).toBe(8_192);
    expect(finalReserve(131_072)).toBe(32_768);
    expect(R_EXPLORE).toBe(2_048);
    // The candidates-v3 job at --context 32768: B = 2.5 × (32768 − 8192) − F − 5120 = 61440 − F − 5120,
    // about 50 KiB as the spec's table states (≈ 50,856 bytes).
    const { prompt } = await import("../dist/analyze.js").then((m) => m.loadPrompt());
    const planned = planJob({ prompt }, "candidates", system, 32_768);
    if (!planned.ok) throw new Error("plan");
    expect(planned.plan.budget).toBe(61_440 - planned.plan.fixedBytes - 5_120);
    expect(planned.plan.budget).toBeGreaterThanOrEqual(48 * 1024);
    expect(planned.plan.budget).toBeLessThanOrEqual(52 * 1024);
    expect(readBudget(32_768, planned.plan.fixedBytes)).toBe(planned.plan.budget);
    expect(readBudget(1_048_576, 0)).toBe(1024 * 1024);
  });

  it("[INV-32] preserves the refusal when adding the correction exceeds the final context limit", async () => {
    const server = await fake((request) => isFinal(request) ? text("bad") : text("ready"));
    const result = await runLocalAgents([{ prompt: PROMPT }], {
      cwd: repo(),
      selection: { endpoint: server.url, model: "m", context: "32768" },
      system: { ...system, correction: "x".repeat(61_440) },
    }, { env: {} });
    expect(result).toMatchObject({ ok: false, failure: { kind: "invalid-output", detail: "not-json" } });
    expect(server.requests.filter(isFinal)).toHaveLength(1);
  });

  it("[INV-32] sends one final request for a valid answer or an HTTP error", async () => {
    for (const status of [200, 500]) {
      const server = await fake((request) => !isFinal(request) ? text("ready") : status === 200 ? finalAnswer() : { status, json: {} });
      const { result } = await run(server);
      expect(result.ok).toBe(status === 200);
      expect(server.requests.filter(isFinal)).toHaveLength(1);
    }
  });

  it("[INV-32] at --context 32768 a final request over 2.5 × (32768 − 8192) bytes of messages is never sent", async () => {
    // A read budget the arithmetic would not allow (unit seam): the final messages land between
    // 61,440 and 76,800 bytes, so only the 8,192-token final reserve keeps the request from being sent.
    const server = await fake((request, i) => (isFinal(request) ? finalAnswer() : i < 30 ? toolCalls([0, 1, 2, 3].map((n) => ({ name: "read_file", args: { path: `big${n}.txt`, start_line: 1 + i * 50 } }))) : text("done")));
    const failure = failureOf(await run(server, { deps: { budgetOverride: 66_000 } }));
    expect(failure).toMatchObject({ kind: "context-exhausted", cause: "estimate", context: 32_768 });
    expect(failure.tokens).toBeGreaterThan(24_576);
    expect(failure.tokens).toBeLessThanOrEqual(30_720);
    expect(server.requests.some(isFinal)).toBe(false);
    for (const request of server.requests) expect(estimate(request)).toBeLessThanOrEqual(30_720);
  });

  it("[INV-32] the guard before sending: a request whose estimate exceeds --context minus its reserve is never sent", async () => {
    // A read budget far beyond what the arithmetic allows (unit seam), so the final request would not fit.
    const server = await fake((request, i) => (isFinal(request) ? finalAnswer() : i < 30 ? toolCalls([0, 1, 2, 3].map((n) => ({ name: "read_file", args: { path: `big${n}.txt` } }))) : text("done")));
    const failure = failureOf(await run(server, { deps: { budgetOverride: 400_000 } }));
    expect(failure).toMatchObject({ kind: "context-exhausted", cause: "estimate" });
    expect(server.requests.some(isFinal)).toBe(false);
    for (const request of server.requests) expect(estimate(request)).toBeLessThanOrEqual(32_768 - R_EXPLORE);
  });

  for (const context of [16_384, 32_768, 131_072]) {
    it(`[INV-32] a job that uses its whole read budget reaches the final request within the limits (--context ${context})`, async () => {
      const server = await fake((request, i) => (isFinal(request) ? finalAnswer() : toolCalls([0, 1, 2, 3].map((n) => ({ name: "read_file", args: { path: `big${(n + i) % 6}.txt`, start_line: 1 + i * 10 } })))));
      const r = await run(server, { context: String(context) });
      expect(r.result.ok, JSON.stringify(r.result)).toBe(true);
      const final = server.requests.at(-1)!;
      expect(isFinal(final)).toBe(true);
      expect(estimate(final)).toBeLessThanOrEqual(context - finalReserve(context));
      for (const request of server.requests.slice(0, -1)) expect(estimate(request)).toBeLessThanOrEqual(context - R_EXPLORE);
      // The call that reached the budget was cut with a note; it is not a refused call.
      const lastTurn = final.body.messages.slice(final.body.messages.findLastIndex((m: { role: string }) => m.role === "assistant") + 1, -1);
      expect(lastTurn.some((m: { content: string }) => /read budget used up/.test(m.content))).toBe(true);
      expect(r.result).toMatchObject({ warnings: [] });
      const explored = bytes(final.body.messages.slice(0, -1)) - bytes(final.body.messages.slice(0, 2));
      // E stays within B after every turn, so the final request fits.
      expect(explored).toBeLessThanOrEqual(r.notices[0]!.budgetBytes);
      expect(r.notices[0]!.budgetBytes).toBeGreaterThan(8 * 1024);
    });
  }

  it("[INV-32] arguments that grow when JSON-escaped, and calls beyond the fourth, never push a job past its read budget", async () => {
    const tabs = "\t".repeat(1_000);
    const server = await fake((request, i) =>
      isFinal(request)
        ? finalAnswer()
        : i < 2
          ? toolCalls([0, 1, 2, 3].map((n) => ({ name: "read_file", args: { path: `big${n}.txt`, start_line: 1 + i * 50 } })))
          : toolCalls([0, 1, 2, 3, 4, 5, 6, 7].map(() => ({ name: "list_files", args: `{"path":"${tabs}"}` }))),
    );
    const r = await run(server, { context: "16384" });
    expect(r.result.ok, JSON.stringify(r.result)).toBe(true);
    const final = server.requests.at(-1)!;
    expect(isFinal(final)).toBe(true);
    expect(estimate(final)).toBeLessThanOrEqual(16_384 - finalReserve(16_384));
    const explored = bytes(final.body.messages.slice(0, -1)) - bytes(final.body.messages.slice(0, 2));
    expect(explored).toBeLessThanOrEqual(r.notices[0]!.budgetBytes);
  });

  it("[INV-30] a request started with an already-aborted signal settles as aborted and sends nothing", async () => {
    const server = await fake(() => finalAnswer());
    const parsed = parseEndpoint(server.url);
    if (!parsed.ok) throw new Error("parse");
    const client = createClient(parsed.endpoint, undefined);
    const controller = new AbortController();
    controller.abort();
    expect(await client.post("chat/completions", {}, controller.signal)).toEqual({ kind: "aborted" });
    client.close();
    expect(server.connections()).toBe(0);
  });

  it("[INV-32] a context too small for the job is bad-options before any connection, naming the smallest --context that works", async () => {
    const server = await fake(() => finalAnswer());
    const long = `${PROMPT}\n${"rule ".repeat(9_000)}`;
    const planned = planJob({ prompt: long }, "links", system, 16_384);
    expect(planned.ok).toBe(false);
    const failure = (planned as { failure: LocalFailure }).failure;
    expect(failure.kind).toBe("bad-options");
    expect(failure.minContext).toBeGreaterThan(16_384);
    expect(planJob({ prompt: long }, "links", system, failure.minContext!).ok).toBe(true);
    expect(planJob({ prompt: long }, "links", system, failure.minContext! - 1).ok).toBe(false);
    expect(describeLocalFailure(failure)[0]).toContain(`use --context ${failure.minContext} or more`);
    const r = await runLocalAgents([{ prompt: long }], { cwd: repo(), selection: { endpoint: server.url, model: "m", context: "16384" }, system }, { env: {} });
    expect(r).toMatchObject({ ok: false, failure: { kind: "bad-options" } });
    expect(server.connections()).toBe(0);
  });

  it("[INV-32] stops a job at its timeout: the socket is destroyed, exit 2, nothing retried", async () => {
    const server = await fake(() => ({ hang: true }));
    // --timeout takes whole minutes; the unit seam replaces the client's signal timing through a short timeout value.
    const { validateLocalOptions } = await import("../dist/local-runner.js");
    expect(validateLocalOptions({ endpoint: server.url, model: "m", timeout: "0" }, {}).ok).toBe(false);
    expect(validateLocalOptions({ endpoint: server.url, model: "m", timeout: "481" }, {}).ok).toBe(false);
    const parsed = parseEndpoint(server.url);
    if (!parsed.ok) throw new Error("parse");
    const client = createClient(parsed.endpoint, undefined);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 100);
    const outcome = await client.post("chat/completions", {}, controller.signal);
    client.close();
    expect(outcome).toEqual({ kind: "aborted" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(server.closedWhileHanging()).toBe(1);
    expect(server.requests).toHaveLength(1);
    expect(describeLocalFailure({ runner: "local", kind: "timeout", timeoutMs: 3_600_000 })[0]).toBe("✖ local runner: no result within 60 min; the request was stopped.");
  });
});

describe("local runner: progress", () => {
  it("[INV-16] reports each exploration reply and the final request in order, with its own numbers only", async () => {
    let clock = 0;
    const server = await fake((request, i) => {
      clock += 65_000; // each request takes 65 s on the fake clock
      if (isFinal(request)) return finalAnswer();
      if (i === 0) return toolCalls([{ name: "read_file", args: { path: "README.md" } }, { name: "read_file", args: { path: ".git/config" } }], { promptTokens: 8123, content: "SECRET-model-text" });
      return text("SECRET-model-text ready");
    });
    const events: LocalProgress[] = [];
    const r = await run(server, { env: { INVARIANTLY_LOCAL_API_KEY: KEY }, deps: { onProgress: (e) => events.push(e), now: () => clock } });
    expect(r.result.ok).toBe(true);
    const [, second, final] = server.requests;
    const readAfterTurn1 = bytes(second!.body.messages) - bytes(second!.body.messages.slice(0, 2));
    const budget = r.notices[0]!.budgetBytes;
    expect(events).toEqual([
      { phase: "turn", turn: 1, calls: 2, refused: 1, readBytes: readAfterTurn1, budgetBytes: budget, promptTokens: 8123, elapsedMs: 65_000 },
      { phase: "turn", turn: 2, calls: 0, refused: 0, readBytes: readAfterTurn1, budgetBytes: budget, elapsedMs: 130_000 },
      { phase: "final", elapsedMs: 130_000 },
    ]);
    expect(isFinal(final!)).toBe(true);
    const lines = events.map(describeProgress);
    const kib = (n: number) => Math.floor(n / 1024);
    expect(lines).toEqual([
      `  turn 1: 2 tool calls (1 refused); ${kib(readAfterTurn1)} of ${kib(budget)} KiB read; server reported 8123 prompt tokens; 1 min 05 s elapsed`,
      `  turn 2: no tool calls; ${kib(readAfterTurn1)} of ${kib(budget)} KiB read; 2 min 10 s elapsed`,
      "  final answer requested; 2 min 10 s elapsed",
    ]);
    for (const line of lines) expect(line).not.toMatch(new RegExp(`SECRET|README|\\.git|read_file|${KEY}`));
  });

  it("[INV-16] formats elapsed time as minutes and zero-padded seconds, and a single call without a refusal", () => {
    expect([0, 999, 45_000, 60_000, 250_000, 362_000, 3_600_000].map(formatElapsed)).toEqual(["0 s", "0 s", "45 s", "1 min 00 s", "4 min 10 s", "6 min 02 s", "60 min 00 s"]);
    expect(describeProgress({ phase: "turn", turn: 3, calls: 1, refused: 0, readBytes: 12 * 1024 + 5, budgetBytes: 51 * 1024 + 900, elapsedMs: 250_000 })).toBe(
      "  turn 3: 1 tool call; 12 of 51 KiB read; 4 min 10 s elapsed",
    );
  });

  it("[INV-32] a timeout names where the job was: an exploration turn, or waiting for the final answer", async () => {
    for (const [abortAt, expected, line] of [
      [1, { stage: "explore", turn: 2 }, "✖ local runner: no result within 60 min; stopped during exploration turn 2."],
      [2, { stage: "final" }, "✖ local runner: no result within 60 min; stopped while waiting for the final answer."],
    ] as const) {
      let n = 0;
      const client = () => ({
        close: () => {},
        post: async (_route: string, body: unknown) => {
          const index = n++;
          if (index === abortAt) return { kind: "aborted" as const };
          const reply = index === 0 ? toolCalls([{ name: "list_files", args: {} }]) : text("ready");
          void body;
          return { kind: "response" as const, status: 200, body: Buffer.from(JSON.stringify(reply.json)) };
        },
      });
      const r = await runLocalAgents([{ prompt: PROMPT }], { cwd: repo(), selection: { endpoint: "http://127.0.0.1:9/v1", model: "m" }, system }, { env: {}, client });
      expect(n).toBe(abortAt + 1);
      expect(r).toMatchObject({ ok: false, failure: { kind: "timeout", ...expected } });
      const failure = (r as { failure: LocalFailure }).failure;
      if (expected.stage === "final") expect(failure.turn).toBeUndefined();
      expect(describeLocalFailure(failure)[0]).toBe(line);
      expect(localExitCodeFor(failure)).toBe(2);
    }
  });
});

describe("local runner: options and messages", () => {
  it("[INV-12] with CI set, stops before any connection (exit 2)", async () => {
    const server = await fake(() => finalAnswer());
    for (const ci of ["true", "1", "yes"]) {
      const failure = failureOf(await run(server, { env: { CI: ci } }));
      expect(failure).toMatchObject({ kind: "ci", ci });
    }
    expect(server.connections()).toBe(0);
  });

  it("[INV-16] refuses a bad model, --timeout or --context, and native Windows, before any connection", async () => {
    const server = await fake(() => finalAnswer());
    const bad = [
      { model: "" },
      { model: "a\u0007b" },
      { model: "m".repeat(201) },
      { timeout: "0" },
      { timeout: "1.5" },
      { context: "16383" },
      { context: "1048577" },
      { context: "32k" },
    ];
    for (const change of bad) {
      const r = await runLocalAgents([{ prompt: PROMPT }], { cwd: repo(), selection: { endpoint: server.url, model: "m", ...change }, system }, { env: {} });
      expect(r, JSON.stringify(change)).toMatchObject({ ok: false, failure: { kind: "bad-options" } });
    }
    const win = await runLocalAgents([{ prompt: PROMPT }], { cwd: repo(), selection: { endpoint: server.url, model: "m" }, system }, { env: {}, platform: "win32" });
    expect(win).toMatchObject({ ok: false, failure: { kind: "unsupported-platform" } });
    expect(server.connections()).toBe(0);
  });

  it("[INV-16] every failure message is invariantly's own, starts with ✖ local runner:, and maps to exit 1 or 2 by the claude runner's rule", () => {
    for (const kind of LOCAL_FAILURE_KINDS) {
      const lines = describeLocalFailure({ runner: "local", kind, endpoint: "http://127.0.0.1:8080/v1\u001b[31m", status: 500, reason: "x", ci: "true", context: 32_768, tokens: 1 });
      expect(lines[0]!.startsWith("✖ local runner: "), kind).toBe(true);
      expect(lines.join("\n")).not.toContain("\u001b");
      expect(localExitCodeFor({ runner: "local", kind })).toBe(["invalid-output", "empty", "denied-tool"].includes(kind) ? 1 : 2);
    }
  });

  it("[INV-15] the local runner's messages and its system prompt name, recommend or rank no model or server product", () => {
    const products = /llama|ollama|lm ?studio|vllm|qwen|mistral|gemma|deepseek|gpt|claude (pro|max)|recommend|best model/i;
    const texts = [
      ...LOCAL_FAILURE_KINDS.flatMap((kind) => describeLocalFailure({ runner: "local", kind, endpoint: "http://127.0.0.1:8080/v1", status: 404 })),
      system.system,
      system.finalPrefix,
    ];
    for (const line of texts) expect(line).not.toMatch(products);
    expect(Buffer.byteLength(system.system)).toBeLessThanOrEqual(SYSTEM_MAX_BYTES);
    expect(system.version).toMatch(/^local-system-v3\+[0-9a-f]{12}$/);
    expect(readFileSync(new URL("../prompts/local-system-v3.md", import.meta.url), "utf8")).toContain("<!-- final-turn -->");
  });
});

describe("local runner: --final-answer", () => {
  const ANSWER = JSON.stringify({ candidates: [CANDIDATE] });
  const PRETTY = JSON.stringify({ candidates: [CANDIDATE] }, null, 2);
  const SCHEMA_FORMAT = JSON.stringify({ type: "json_schema", json_schema: { name: "candidates", strict: true, schema: CANDIDATES_SCHEMA } });
  const reply = (message: { content?: unknown; reasoning?: string }, finish = "stop") => ({
    json: {
      choices: [
        {
          index: 0,
          finish_reason: finish,
          message: { role: "assistant", ...(message.content !== undefined ? { content: message.content } : {}), ...(message.reasoning !== undefined ? { reasoning_content: message.reasoning } : {}) },
        },
      ],
    },
  });
  async function answerWith(finalAnswer: string | undefined, message: { content?: unknown; reasoning?: string }, finish?: string) {
    const events: LocalProgress[] = [];
    const server = await fake((request, i) => (isFinal(request) ? reply(message, finish) : i === 0 ? toolCalls([{ name: "read_file", args: { path: "README.md" } }]) : text("ready")));
    const r = await run(server, { ...(finalAnswer !== undefined ? { finalAnswer } : {}), deps: { onProgress: (event) => events.push(event) } });
    return { ...r, server, fallback: events.filter((e) => e.phase === "final-from-reasoning").length };
  }
  const OK = { ok: true, candidates: [CANDIDATE], warnings: [] };

  it("[INV-32] plain sends the final request without response_format and otherwise unchanged; schema (the default) still sends it byte for byte", async () => {
    const byDefault = await answerWith(undefined, { content: ANSWER });
    const schema = await answerWith("schema", { content: ANSWER });
    const plain = await answerWith("plain", { content: ANSWER });
    for (const r of [byDefault, schema, plain]) expect(r.result).toEqual(OK);
    for (const r of [byDefault, schema]) {
      const final = r.server.requests.at(-1)!;
      expect(Object.keys(final.body)).toEqual(["model", "messages", "stream", "response_format"]);
      expect(JSON.stringify(final.body.response_format)).toBe(SCHEMA_FORMAT);
    }
    const final = plain.server.requests.at(-1)!;
    expect(final.body).not.toHaveProperty("response_format");
    expect(final.body).not.toHaveProperty("tools");
    expect(final.body).not.toHaveProperty("tool_choice");
    expect(Object.keys(final.body)).toEqual(["model", "messages", "stream"]);
    // The same final message with the schema as text, the same conversation, the same exploration requests.
    expect(final.body.messages.at(-1)).toEqual({ role: "user", content: `${system.finalPrefix}\n${JSON.stringify(CANDIDATES_SCHEMA)}` });
    const { response_format: _, ...schemaFinal } = schema.server.requests.at(-1)!.body;
    expect(JSON.stringify(final.body).replace(/call_\d+/g, "call")).toBe(JSON.stringify(schemaFinal).replace(/call_\d+/g, "call"));
    expect(plain.server.requests).toHaveLength(schema.server.requests.length);
    for (const [i, request] of plain.server.requests.slice(0, -1).entries()) {
      expect(JSON.stringify(request.body).replace(/call_\d+/g, "call")).toBe(JSON.stringify(schema.server.requests[i]!.body).replace(/call_\d+/g, "call"));
    }
  });

  it("[INV-32] the default is schema; only schema and plain are accepted, before any connection", async () => {
    const server = await fake(() => finalAnswer());
    const checked = (finalAnswer?: unknown) => validateLocalOptions({ endpoint: server.url, model: "m", ...(finalAnswer !== undefined ? { finalAnswer } : {}) }, {});
    expect(checked()).toMatchObject({ ok: true, options: { finalAnswer: "schema" } });
    expect(checked("schema")).toMatchObject({ ok: true, options: { finalAnswer: "schema" } });
    expect(checked("plain")).toMatchObject({ ok: true, options: { finalAnswer: "plain" } });
    for (const bad of ["", "Plain", "PLAIN", "json", "none", "text", " plain", "plain ", 1]) {
      expect(checked(bad), String(bad)).toEqual({ ok: false, failure: { runner: "local", kind: "bad-options", reason: "--final-answer must be schema or plain" } });
      const r = await run(server, { finalAnswer: bad as string });
      expect(failureOf(r)).toMatchObject({ kind: "bad-options" });
      expect(localExitCodeFor(failureOf(r))).toBe(2);
    }
    expect(describeLocalFailure({ runner: "local", kind: "bad-options", reason: "--final-answer must be schema or plain" })).toEqual(["✖ local runner: invalid options — --final-answer must be schema or plain"]);
    expect(server.connections()).toBe(0);
    // The notice facts carry the mode.
    const ok = await fake((request) => (isFinal(request) ? finalAnswer() : text("ready")));
    expect((await run(ok)).notices[0]).toMatchObject({ finalAnswer: "schema" });
    expect((await run(ok, { finalAnswer: "plain" })).notices[0]).toMatchObject({ finalAnswer: "plain" });
  });

  it("[INV-32] plain accepts plain JSON, pretty-printed JSON, and one whole-answer code fence with or without the json tag", async () => {
    const accepted = [
      ANSWER,
      PRETTY,
      `\n  ${ANSWER}\n\n`,
      "```json\n" + ANSWER + "\n```",
      "```\n" + ANSWER + "\n```",
      "```json\n" + PRETTY + "\n```",
      "\n\n```json\n" + PRETTY + "\n```\n  ",
      "```json \r\n" + PRETTY.replace(/\n/g, "\r\n") + "\r\n```\r\n",
      "<think>SECRET-thinking</think>\n```json\n" + ANSWER + "\n```",
    ];
    for (const content of accepted) {
      const r = await answerWith("plain", { content });
      expect(r.result, content).toEqual(OK);
      expect(r.fallback).toBe(0);
      expect(r.server.requests.filter(isFinal)).toHaveLength(1);
    }
  });

  it("[INV-32] plain rejects prose before or after a fence, two fences, an unclosed fence, another tag and JSON inside prose: not valid JSON, exit 1 after two refusals", async () => {
    const rejected = [
      "Here is the answer:\n```json\n" + ANSWER + "\n```",
      "```json\n" + ANSWER + "\n```\nHope this helps.",
      "```json\n" + ANSWER + "\n```\n```json\n" + ANSWER + "\n```",
      "```json\n" + ANSWER + "\n```\n\n```\n{}\n```",
      "```json\n" + ANSWER,
      "```json\n" + ANSWER + "\n``",
      ANSWER + "\n```",
      "```javascript\n" + ANSWER + "\n```",
      "```JSON\n" + ANSWER + "\n```",
      "~~~json\n" + ANSWER + "\n~~~",
      "```json " + ANSWER + " ```",
      "```json\n```",
      `The rules are ${ANSWER} as requested.`,
      `Sure! ${ANSWER}`,
      `${ANSWER}\nDone.`,
    ];
    for (const content of rejected) {
      const r = await answerWith("plain", { content, reasoning: ANSWER });
      const failure = failureOf(r);
      expect(failure, content).toMatchObject({ kind: "invalid-output", detail: "not-json" });
      expect(localExitCodeFor(failure)).toBe(1);
      expect(r.fallback).toBe(0); // a non-empty content is the answer; reasoning_content is not read
      expect(r.server.requests.filter(isFinal)).toHaveLength(2); // both refused in the same mode
      expect(r.server.requests.at(-1)!.body).not.toHaveProperty("response_format"); // the run was in plain mode
      expect(describeLocalFailure(failure).join("\n")).not.toMatch(/Here is|Hope|Sure|Done/);
    }
  });

  it("[INV-32] schema mode rejects a fenced answer, as before: the fence is unwrapped only in plain", async () => {
    for (const finalAnswer of [undefined, "schema"]) {
      for (const content of ["```json\n" + ANSWER + "\n```", "```\n" + ANSWER + "\n```"]) {
        const r = await answerWith(finalAnswer, { content });
        expect(failureOf(r), `${finalAnswer} ${content}`).toMatchObject({ kind: "invalid-output", detail: "not-json" });
        const fromReasoning = await answerWith(finalAnswer, { content: "", reasoning: content });
        expect(failureOf(fromReasoning)).toMatchObject({ kind: "invalid-output", detail: "not-json" });
        expect(fromReasoning.fallback).toBe(2);
        // The same answer is accepted in plain: the difference is the mode, nothing else.
        expect((await answerWith("plain", { content })).result).toEqual(OK);
      }
    }
  });

  it("[INV-32] the reasoning_content fallback works the same in both modes; in plain a fenced reasoning_content is unwrapped too", async () => {
    for (const finalAnswer of ["schema", "plain"]) {
      for (const content of ["", "  ", undefined, "<think>SECRET</think>"]) {
        const r = await answerWith(finalAnswer, { content, reasoning: ANSWER });
        expect(r.result, `${finalAnswer} ${String(content)}`).toEqual(OK);
        expect(r.fallback).toBe(1);
      }
    }
    const fenced = await answerWith("plain", { content: "", reasoning: "```json\n" + PRETTY + "\n```" });
    expect(fenced.result).toEqual(OK);
    expect(fenced.fallback).toBe(1);
  });

  it("[INV-32] in plain, a cut-off answer exits 1 (truncated), and an invalid or schema-violating one exits 1 with today's failures; only format refusals get a second request", async () => {
    const truncated = await answerWith("plain", { content: "```json\n" + ANSWER + "\n```" }, "length");
    expect(failureOf(truncated)).toMatchObject({ kind: "invalid-output", detail: "truncated" });
    expect(localExitCodeFor(failureOf(truncated))).toBe(1);
    expect(truncated.server.requests.filter(isFinal)).toHaveLength(1);
    const cases: Array<[string, Partial<LocalFailure>]> = [
      ['{"candidates":', { kind: "invalid-output", detail: "not-json" }],
      ["```json\n" + JSON.stringify({ candidates: [{ statement: "x" }] }) + "\n```", { kind: "invalid-output", detail: "schema" }],
      ["```json\n" + JSON.stringify({ candidates: [] }) + "\n```", { kind: "empty" }],
    ];
    for (const [content, expected] of cases) {
      const r = await answerWith("plain", { content });
      expect(failureOf(r)).toMatchObject(expected);
      expect(localExitCodeFor(failureOf(r))).toBe(1);
      expect(r.server.requests.filter(isFinal)).toHaveLength(expected.kind === "empty" ? 1 : 2);
    }
  });

  it("[INV-32] unwrapFence removes only the two fence lines and returns the lines between them byte for byte; anything else is returned unchanged", () => {
    expect(unwrapFence("```json\n{\n  \"a\": \"```\"\n}\n```")).toBe('{\n  "a": "```"\n}');
    expect(unwrapFence("  ```\n[1, 2]\r\n```  ")).toBe("[1, 2]\r");
    for (const unchanged of ["```json\n{}", "x\n```\n{}\n```", "```\n{}\n```\ny", "```json\n```x\n```", "{}", "```", "```json```"]) {
      expect(unwrapFence(unchanged)).toBe(unchanged);
    }
  });
});

describe("local runner: hand-over to the final answer (local-system-v3)", () => {
  type Msg = { role: string; content?: string; tool_calls?: unknown[] };
  const roles = (messages: Msg[]) => messages.map((m) => m.role);
  const SCHEMA_TEXT = JSON.stringify(CANDIDATES_SCHEMA);

  it("[INV-32] the budget line is numbers only, rounds KiB down and never shows less than 0", () => {
    expect(budgetLine(18 * 1024 + 1_000, 51 * 1024 + 900, 9)).toBe("\n[read budget: 18 of 51 KiB left; 9 of 24 turns left]");
    expect(budgetLine(-5, 50_856, 0)).toBe("\n[read budget: 0 of 49 KiB left; 0 of 24 turns left]");
    // The longest line any job can write: at most 62 bytes as sent, so 8 per reply stay under 512 bytes.
    expect(bytes(budgetLine(BUDGET_CAP, BUDGET_CAP, MAX_TURNS)) - 2).toBeLessThanOrEqual(62);
  });

  it("[INV-32] every tool result of every turn ends with the budget line, with the bytes and turns left after it, counted at its longest", async () => {
    const server = await fake((request, i) => {
      if (isFinal(request)) return finalAnswer();
      if (i === 0) return toolCalls([0, 1, 2, 3, 4, 5].map(() => ({ name: "list_files", args: {} })));
      if (i === 1) return toolCalls([{ name: "read_file", args: { path: "big0.txt" } }, { name: "read_file", args: { path: ".git/config" } }]);
      if (i === 2) return toolCalls([{ name: "read_file", args: { path: "big1.txt", max_lines: 50 } }, { name: "search", args: { query: "Refunds" } }]);
      return text("ready");
    });
    const r = await run(server);
    expect(r.result.ok).toBe(true);
    const budget = r.notices[0]!.budgetBytes;
    const lineMax = bytes(budgetLine(budget, budget, MAX_TURNS)) - 2;
    const final = server.requests.at(-1)!.body.messages as Msg[];
    const base = bytes(final.slice(0, 2));
    let turn = 0;
    let checked = 0;
    for (const [index, message] of final.entries()) {
      if (message.role === "assistant" && message.tool_calls) turn += 1;
      if (message.role !== "tool") continue;
      const match = LINE.exec(message.content!);
      expect(match, message.content!.slice(-120)).not.toBeNull();
      // E with this result (without its line) and every earlier one, plus this line at its longest.
      const before = [...final.slice(0, index), { ...message, content: unlined(message.content!) }];
      const left = Math.max(0, budget - (bytes(before) - base) - lineMax);
      expect(Number(match![1])).toBe(Math.floor(left / 1024));
      expect(Number(match![2])).toBe(Math.floor(budget / 1024));
      expect(Number(match![3])).toBe(MAX_TURNS - turn);
      checked += 1;
    }
    // 6 results (2 of them "at most 4" errors), a read and a refused read, a read and a search.
    expect(checked).toBe(10);
    // The lines are part of what was explored, and E stays within B.
    expect(bytes(final.slice(0, -2)) - base).toBeLessThanOrEqual(budget);
    // An exploration request carries the lines of the turns before it, unchanged.
    const second = server.requests[1]!.body.messages as Msg[];
    expect(second.filter((m) => m.role === "tool").map((m) => m.content)).toEqual(final.filter((m) => m.role === "tool").slice(0, 6).map((m) => m.content));
  });

  it("[INV-32] the budget line comes after the read-budget note and the turn-limit note, which stay as they were", async () => {
    const cap = await fake((request) => (isFinal(request) ? finalAnswer() : toolCalls([{ name: "search", args: { query: "zz-nothing" } }])));
    await run(cap);
    const last = cap.requests.at(-1)!.body.messages.at(-2) as Msg;
    expect(last.content).toMatch(/\n\[turn limit reached: exploration ends; the final answer is requested next\]\n\[read budget: \d+ of \d+ KiB left; 0 of 24 turns left\]$/);
    const used = await fake((request, i) => (isFinal(request) ? finalAnswer() : toolCalls([0, 1, 2, 3].map((n) => ({ name: "read_file", args: { path: `big${n}.txt`, start_line: 1 + i * 10 } })))));
    await run(used, { context: "16384" });
    const tools = (used.requests.at(-1)!.body.messages as Msg[]).filter((m) => m.role === "tool");
    expect(tools.some((m) => /\n\[read budget used up: exploration ends; the final answer is requested next\]\n\[read budget: 0 of \d+ KiB left; \d+ of 24 turns left\]$/.test(m.content!))).toBe(true);
    for (const m of tools) expect(m.content).toMatch(LINE);
  });

  for (const context of [16_384, 32_768, 131_072]) {
    it(`[INV-32] with the budget lines and the last reply's text, a job that uses its whole read budget stays within the limits (--context ${context})`, async () => {
      const notes = "N".repeat(LAST_TEXT_MAX_BYTES);
      const server = await fake((request, i) =>
        isFinal(request) ? finalAnswer() : toolCalls([0, 1, 2, 3, 4, 5, 6, 7].map((n) => ({ name: "read_file", args: { path: `big${(n + i) % 6}.txt`, start_line: 1 + i * 10 } })), { content: notes }),
      );
      const r = await run(server, { context: String(context) });
      expect(r.result.ok, JSON.stringify(r.result)).toBe(true);
      const final = server.requests.at(-1)!;
      expect(isFinal(final)).toBe(true);
      expect(estimate(final)).toBeLessThanOrEqual(context - finalReserve(context));
      for (const request of server.requests.slice(0, -1)) expect(estimate(request)).toBeLessThanOrEqual(context - R_EXPLORE);
      // The text of the reply that used up the budget is in the final request: it fits by construction.
      const assistants = (final.body.messages as Msg[]).filter((m) => m.role === "assistant");
      expect(assistants.at(-1)!.content).toBe(notes);
      for (const m of (final.body.messages as Msg[]).filter((m) => m.role === "tool")) expect(m.content).toMatch(LINE);
    });
  }

  it("[INV-32] the last reply's text without tool calls is sent back only in the final request, as its own assistant message; earlier replies stay tool calls only; reasoning never", async () => {
    for (const mode of ["schema", "plain"]) {
      const server = await fake((request, i) =>
        isFinal(request)
          ? finalAnswer()
          : i < 2
            ? toolCalls([{ name: "read_file", args: { path: "README.md" } }], { content: `EARLIER-TEXT-${i}`, reasoning: "SECRET-reasoning" })
            : text("<think>SECRET-think</think>\nNOTES: refunds are capped.", { reasoning: "SECRET-reasoning" }),
      );
      const r = await run(server, { finalAnswer: mode });
      expect(r.result.ok).toBe(true);
      expect(server.requests).toHaveLength(4);
      for (const request of server.requests.slice(0, -1)) expect(JSON.stringify(request.body)).not.toMatch(/EARLIER-TEXT|NOTES|SECRET/);
      const final = server.requests.at(-1)!.body.messages as Msg[];
      expect(roles(final)).toEqual(["system", "user", "assistant", "tool", "assistant", "tool", "assistant", "user"]);
      expect(final.at(-2)).toEqual({ role: "assistant", content: "NOTES: refunds are capped." });
      for (const m of final.slice(0, -2).filter((m) => m.role === "assistant")) expect(Object.keys(m).sort()).toEqual(["role", "tool_calls"]);
      expect(JSON.stringify(final)).not.toMatch(/EARLIER-TEXT|SECRET/);
      expect(final.at(-1)).toEqual({ role: "user", content: `${system.finalPrefix}\n${SCHEMA_TEXT}` });
    }
  });

  it("[INV-32] when exploration ends at the turn cap, the last reply's text becomes that reply's assistant content in the final request only", async () => {
    const server = await fake((request, i) => (isFinal(request) ? finalAnswer() : toolCalls([{ name: "search", args: { query: "zz-nothing" } }], { content: `notes ${i}`, reasoning: "SECRET-reasoning" })));
    const r = await run(server);
    expect(r.result.ok).toBe(true);
    for (const request of server.requests.slice(0, -1)) {
      for (const m of (request.body.messages as Msg[]).filter((m) => m.role === "assistant")) expect(Object.keys(m).sort()).toEqual(["role", "tool_calls"]);
    }
    const final = server.requests.at(-1)!.body.messages as Msg[];
    const assistants = final.filter((m) => m.role === "assistant");
    expect(assistants).toHaveLength(MAX_TURNS);
    expect(Object.keys(assistants.at(-1)!)).toEqual(["role", "content", "tool_calls"]);
    expect(assistants.at(-1)!.content).toBe(`notes ${MAX_TURNS - 1}`);
    expect(assistants.at(-1)!.tool_calls).toHaveLength(1);
    for (const m of assistants.slice(0, -1)) expect(Object.keys(m).sort()).toEqual(["role", "tool_calls"]);
    expect(roles(final).slice(-3)).toEqual(["assistant", "tool", "user"]);
    expect(JSON.stringify(final)).not.toMatch(/SECRET|notes (?!23")/);
  });

  it("[INV-32] an empty, whitespace-only, <think>-only, missing or non-text content, or text only in reasoning_content, is not sent back: the final request is as before", async () => {
    const contents: Array<{ content?: unknown; reasoning?: string }> = [
      { content: "" },
      { content: "  \n\t " },
      { content: "<think>SECRET-think</think>\n  " },
      {},
      { content: null },
      { content: 42 },
      { content: ["SECRET-array"] },
      { content: "", reasoning: "SECRET-reasoning notes" },
    ];
    const finals: string[] = [];
    for (const message of contents) {
      const server = await fake((request, i) =>
        isFinal(request)
          ? finalAnswer()
          : i === 0
            ? toolCalls([{ name: "read_file", args: { path: "README.md" } }])
            : { json: { choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", ...(message.content !== undefined ? { content: message.content } : {}), ...(message.reasoning ? { reasoning_content: message.reasoning } : {}) } }] } },
      );
      const r = await run(server);
      expect(r.result.ok, JSON.stringify(message)).toBe(true);
      const final = server.requests.at(-1)!.body.messages as Msg[];
      expect(roles(final), JSON.stringify(message)).toEqual(["system", "user", "assistant", "tool", "user"]);
      expect(JSON.stringify(final)).not.toMatch(/SECRET/);
      finals.push(JSON.stringify(final).replace(/call_\d+/g, "call"));
    }
    expect(new Set(finals).size).toBe(1);
  });

  it("[INV-32] a last reply's text over the cap is dropped whole, never cut; at the cap it is sent", async () => {
    expect(LAST_TEXT_MAX_BYTES).toBe(4_096);
    const cases: Array<[string, boolean]> = [
      ["a".repeat(4_096), true],
      ["a".repeat(4_097), false],
      ["é".repeat(2_048), true], // 4,096 bytes of UTF-8
      ["é".repeat(2_049), false],
      ['"'.repeat(2_048), true], // 4,096 bytes as sent (JSON-escaped)
      ['"'.repeat(2_049), false],
    ];
    for (const [notes, sent] of cases) {
      const server = await fake((request) => (isFinal(request) ? finalAnswer() : text(notes)));
      expect((await run(server)).result.ok).toBe(true);
      const final = server.requests.at(-1)!.body.messages as Msg[];
      if (sent) expect(final.at(-2)).toEqual({ role: "assistant", content: notes });
      else expect(roles(final)).toEqual(["system", "user", "user"]);
      expect(server.requests.some((r) => !isFinal(r) && JSON.stringify(r.body).includes(notes.slice(0, 50)))).toBe(false);
    }
  });

  it("[INV-32] a last reply's text that would push the final request over its limit is dropped, and the request is sent without it", async () => {
    // A read budget larger than the arithmetic allows (unit seam), so the room A leaves is used up and
    // only the final request without the text fits: F + B' ≤ 2.5 × (16384 − 8192) < F + B' + text.
    const planned = planJob({ prompt: PROMPT }, "candidates", system, 16_384);
    if (!planned.ok) throw new Error("plan");
    const limitBytes = 2.5 * (16_384 - finalReserve(16_384));
    const override = limitBytes - planned.plan.fixedBytes - 100;
    const notes = "M".repeat(3_000);
    const script = (request: Recorded, i: number) =>
      isFinal(request) ? finalAnswer() : toolCalls([0, 1, 2, 3].map((n) => ({ name: "read_file", args: { path: `big${n}.txt`, start_line: 1 + i * 50 } })), { content: notes });
    const tight = await fake(script);
    const r = await run(tight, { context: "16384", deps: { budgetOverride: override } });
    expect(r.result.ok, JSON.stringify(r.result)).toBe(true);
    const final = tight.requests.at(-1)!;
    expect(isFinal(final)).toBe(true);
    expect(estimate(final)).toBeLessThanOrEqual(16_384 - finalReserve(16_384));
    expect(JSON.stringify(final.body)).not.toContain(notes);
    for (const m of (final.body.messages as Msg[]).filter((m) => m.role === "assistant")) expect(Object.keys(m).sort()).toEqual(["role", "tool_calls"]);
    // With the derived budget the same job keeps the text.
    const derived = await fake(script);
    expect((await run(derived, { context: "16384" })).result.ok).toBe(true);
    expect((derived.requests.at(-1)!.body.messages as Msg[]).filter((m) => m.role === "assistant").at(-1)!.content).toBe(notes);
  });

  it("[INV-32] when the turn that used up the budget is dropped whole, its text is not sent either", async () => {
    // A budget smaller than one turn's framing (unit seam): the first turn is dropped, and with it its text.
    const server = await fake((request) => (isFinal(request) ? finalAnswer() : toolCalls([0, 1, 2, 3].map((n) => ({ name: "read_file", args: { path: `big${n}.txt` } })), { content: "DROPPED-notes" })));
    const r = await run(server, { deps: { budgetOverride: 300 } });
    expect(r.result.ok).toBe(true);
    const final = server.requests.at(-1)!.body.messages as Msg[];
    expect(roles(final)).toEqual(["system", "user", "user"]);
    expect(JSON.stringify(final)).not.toContain("DROPPED-notes");
  });

  it("[INV-32] a later turn with text and tool calls that does not fit even cut to nothing is dropped whole: no text of any reply is sent, the answer is used as usual", async () => {
    // Turn 1 reads one small file and fits; turn 2 asks for four files, and its framing alone exceeds
    // what is left of the read budget (unit seam), so `messages.splice(...)` drops turn 2 whole. The
    // text kept from turn 1 must be forgotten with it: otherwise the final request would carry turn 1's
    // text, and the request would no longer be the one without the dropped turn.
    const server = await fake((request, i) =>
      isFinal(request)
        ? finalAnswer()
        : i === 0
          ? toolCalls([{ name: "read_file", args: { path: "README.md" } }], { content: "EARLIER-notes" })
          : toolCalls([0, 1, 2, 3].map((n) => ({ name: "read_file", args: { path: `big${n}.txt` } })), { content: "DROPPED-notes" }),
    );
    const r = await run(server, { deps: { budgetOverride: 600 } });
    expect(r.result).toEqual({ ok: true, candidates: [CANDIDATE], warnings: [] });
    expect(server.requests).toHaveLength(3);
    const [, second, last] = server.requests;
    // Turn 2 was sent with turn 1 kept, and its reply is the one that is dropped.
    expect(isFinal(second!)).toBe(false);
    expect(isFinal(last!)).toBe(true);
    const final = last!.body.messages as Msg[];
    // Only turn 1's assistant and tool message remain; turn 2's assistant message is gone.
    expect(roles(final)).toEqual(["system", "user", "assistant", "tool", "user"]);
    expect(final[2]).toEqual(second!.body.messages[2]);
    expect(Object.keys(final[2]!).sort()).toEqual(["role", "tool_calls"]);
    expect(final[2]!.tool_calls).toHaveLength(1);
    expect(JSON.stringify(final)).not.toContain("DROPPED-notes");
    expect(JSON.stringify(final)).not.toContain("EARLIER-notes");
    expect(JSON.stringify(final)).not.toMatch(/big\d\.txt/);
  });

  it("[INV-32] the final message and the system message are the local-system-v3 texts; promptVersion names v3; v1 is no longer shipped", () => {
    expect(system.version).toMatch(/^local-system-v3\+[0-9a-f]{12}$/);
    expect(existsSync(new URL("../dist/prompts/local-system-v2.md", import.meta.url))).toBe(false);
    expect(existsSync(new URL("../prompts/local-system-v1.md", import.meta.url))).toBe(false);
    for (const sentence of [
      "Reading is limited: you have a read budget in KiB and a turn limit.",
      "Every tool result ends with one line that says how much of both is left, for example: [read budget: 18 of 51 KiB left; 9 of 24 turns left].",
      "Then a final request follows. In it, tools are NOT available",
    ]) expect(system.system).toContain(sentence);
    expect(system.finalPrefix).toBe(
      "Exploration is over. No tool is available any more: do not call a tool, do not mention a tool, and do not ask for more files. Answer only from what you have already read in this conversation. Cite as evidence only lines you have seen in a tool result. If you could not confirm something, leave it out.\n\nReturn the final answer now, as one JSON value that matches this JSON Schema:",
    );
  });
});
