import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { analyze } from "../dist/analyze.js";
import {
  describeLocalFailure,
  describeProgress,
  loadPassPrompt,
  loadSystemPrompt,
  MAX_REFUSED,
  PASS_SCOPE_MAX_BYTES,
  passMessage,
  planJob,
  runLocalPasses,
  scopeList,
  type LocalPass,
  type LocalProgress,
} from "../dist/local-runner.js";
import { makePlan } from "../dist/local-plan.js";
import { makeScope, OUT_OF_SCOPE, realToolFs, runTool, type ToolFs } from "../dist/local-tools.js";
import { normaliseStatement } from "../dist/merge.js";
import { normaliseStatement as proposeNormalise } from "../dist/propose.js";
import { CANDIDATE, finalAnswer, isFinal, startFakeServer, text, toolCalls, type FakeServer, type Recorded, type Script } from "./local-fake-server.js";

// Directed passes (`analyze --runner local --passes <n>`; .ai/specs/2026-12-16-local-runner-directed-passes.md):
// scope enforcement in the tools, the passes loop of the local runner, and the command, against a
// fake OpenAI-compatible server in this process (loopback, random port) or a client seam. No model
// is ever contacted; no `claude` is ever started.

const servers: FakeServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
});
async function fake(script: Script): Promise<FakeServer> {
  const server = await startFakeServer(script);
  servers.push(server);
  return server;
}

const system = await loadSystemPrompt();
const passPrompt = await loadPassPrompt();
const PROMPT = "Find the promises of this repository.";
const pkgDir = realpathSync(fileURLToPath(new URL("..", import.meta.url)));

/** A work tree with a `.git/objects`, as `openRepo` needs it. */
function repo() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "invariantly-passes-")));
  for (const dir of [".git/objects", "docs", "src/a", "src/b", "lib"]) mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(join(root, ".git", "config"), "SECRET-git-config\n");
  writeFileSync(join(root, "README.md"), "# demo\nRefunds never exceed the charge.\n");
  writeFileSync(join(root, "docs", "guide.md"), "# guide\nEvery order is paid before it ships.\n");
  writeFileSync(join(root, "src", "a", "refund.ts"), `export const refund = (c: number, a: number) => Math.min(c, a);\n${"// a\n".repeat(400)}`);
  writeFileSync(join(root, "src", "b", "order.ts"), `export const ship = (paid: boolean) => paid;\n${"// b\n".repeat(400)}`);
  writeFileSync(join(root, "lib", "util.ts"), `export const id = <T>(x: T) => x;\n${"// c\n".repeat(400)}`);
  writeFileSync(join(root, "pnpm-lock.yaml"), "lockfileVersion: 9\n");
  writeFileSync(join(root, "logo.png"), Buffer.from([0x89, 0x50, 0x00, 0x01]));
  return root;
}

/** Records every call of the tools' seam, so a test can show what was looked up or opened. */
function recordingFs() {
  const real = realToolFs();
  const calls: Array<{ call: string; path: string }> = [];
  const fs: ToolFs = {
    lstat: (path) => (calls.push({ call: "lstat", path }), real.lstat(path)),
    open: (path, flags) => (calls.push({ call: "open", path }), real.open(path, flags)),
    readdir: (path) => (calls.push({ call: "readdir", path }), real.readdir(path)),
  };
  return { fs, calls };
}

const pass = (index: number, of: number, files: string[], kind: "documentation" | "source" = "source"): LocalPass => ({
  index,
  of,
  kind,
  files: files.length,
  message: passMessage(passPrompt, { index, of, kind }, files),
  scope: makeScope(files),
});
const jobsFor = (passes: string[][]) => passes.map((files, i) => ({ prompt: PROMPT, pass: pass(i + 1, passes.length, files, i === 0 ? "documentation" : "source") }));
const PASSES = [["README.md", "docs/guide.md"], ["src/a/refund.ts", "src/b/order.ts"], ["lib/util.ts"]];
/** The pass a request belongs to, from its second user message. */
const passOf = (request: Recorded) => Number(/^This conversation is pass (\d+) of/.exec(request.body.messages[2]?.content ?? "")?.[1]);
const candidate = (statement: string, source = "README.md") => ({ ...CANDIDATE, statement, source });

describe("local tools: scope of a pass", () => {
  it("[INV-33] read_file outside the pass's files is refused before any lookup or open, also for a binary or skipped file, and is not a refused call", async () => {
    const root = repo();
    const scope = makeScope(["src/a/refund.ts"]);
    for (const path of ["docs/guide.md", "logo.png", "pnpm-lock.yaml", "src/b/order.ts", "./src/b/../b/order.ts", "missing.ts"]) {
      const { fs, calls } = recordingFs();
      const outcome = await runTool(root, "read_file", JSON.stringify({ path }), fs, scope);
      expect(outcome).toEqual({ refused: false, outOfScope: true, text: OUT_OF_SCOPE });
      expect(OUT_OF_SCOPE).toBe("error: outside this pass's scope");
      const target = join(root, path);
      expect(calls.filter((c) => c.path === target || c.call === "open")).toEqual([]);
    }
    const inScope = await runTool(root, "read_file", JSON.stringify({ path: "./src/a/refund.ts" }), realToolFs(), scope);
    expect(inScope).toMatchObject({ refused: false, text: expect.stringMatching(/^1: export const refund/) });
    // INV-31's refusals stay what they were, and still count as refused calls.
    expect(await runTool(root, "read_file", JSON.stringify({ path: ".git/config" }), realToolFs(), scope)).toMatchObject({ refused: true, reason: "under .git" });
    expect(await runTool(root, "read_file", JSON.stringify({ path: "../x" }), realToolFs(), scope)).toMatchObject({ refused: true, reason: "outside the work tree" });
  });

  it("[INV-33] in passes mode a file under a dot-directory is in no pass, so the tools refuse it as out of scope; without passes they still read it (Q16)", async () => {
    const root = repo();
    mkdirSync(join(root, ".agents"));
    writeFileSync(join(root, ".agents", "notes.md"), "agent tooling notes\n");
    writeFileSync(join(root, ".env.example"), "PORT=8080\n");
    const made = await makePlan(root, 3);
    if (!made.ok) throw new Error(made.reason);
    const planned = made.plan.passes.flatMap((p) => p.files);
    expect(planned).toContain(".env.example");
    expect(planned.some((f) => f.startsWith(".agents/"))).toBe(false);
    expect(made.plan.notEntered).toContain(".agents");
    for (const p of made.plan.passes) {
      const scope = makeScope(p.files);
      expect(await runTool(root, "read_file", JSON.stringify({ path: ".agents/notes.md" }), realToolFs(), scope)).toEqual({ refused: false, outOfScope: true, text: OUT_OF_SCOPE });
      expect(await runTool(root, "list_files", JSON.stringify({ path: ".agents" }), realToolFs(), scope)).toEqual({ refused: false, outOfScope: true, text: OUT_OF_SCOPE });
    }
    expect(await runTool(root, "read_file", JSON.stringify({ path: ".agents/notes.md" }), realToolFs())).toEqual({ refused: false, text: "1: agent tooling notes" });
  });

  it("[INV-33] list_files and search without a path see only the pass's files and the directories leading to them; with a path, only such a directory", async () => {
    const root = repo();
    const scope = makeScope(["src/a/refund.ts", "README.md"]);
    const listed = await runTool(root, "list_files", JSON.stringify({ depth: 4 }), realToolFs(), scope);
    expect(listed.text.split("\n")).toEqual(["README.md", "src/", "src/a/", "src/a/refund.ts"]);
    const { fs, calls } = recordingFs();
    const found = await runTool(root, "search", JSON.stringify({ query: "export const" }), fs, scope);
    expect(found.text.split("\n")).toEqual(["src/a/refund.ts:1: export const refund = (c: number, a: number) => Math.min(c, a);"]);
    // Out-of-scope entries are never looked up or opened by the walk.
    for (const other of ["docs", "lib", "src/b", "logo.png", "pnpm-lock.yaml"]) expect(calls.some((c) => c.path === join(root, other))).toBe(false);
    expect(await runTool(root, "search", JSON.stringify({ query: "export", path: "src" }), realToolFs(), scope)).toMatchObject({ refused: false, text: expect.stringContaining("src/a/refund.ts:1") });
    for (const path of ["lib", "src/b", "docs", "src/a/refund.ts"]) {
      expect(await runTool(root, "list_files", JSON.stringify({ path }), realToolFs(), scope)).toEqual({ refused: false, outOfScope: true, text: OUT_OF_SCOPE });
      expect(await runTool(root, "search", JSON.stringify({ query: "export", path }), realToolFs(), scope)).toEqual({ refused: false, outOfScope: true, text: OUT_OF_SCOPE });
    }
    // Without a scope the tools are unchanged: the whole tree is listed.
    const whole = await runTool(root, "list_files", JSON.stringify({ depth: 4 }), realToolFs());
    expect(whole.text.split("\n")).toEqual(["README.md", "docs/", "docs/guide.md", "lib/", "lib/util.ts", "logo.png", "pnpm-lock.yaml", "src/", "src/a/", "src/a/refund.ts", "src/b/", "src/b/order.ts"]);
    expect("outOfScope" in whole).toBe(false);
  });
});

describe("local runner: passes", () => {
  it("[INV-14] passes run strictly one after another, each a new conversation started once, with the pass message as a second user message", async () => {
    let open = 0;
    let most = 0;
    const server = await fake(async (request) => {
      open += 1;
      most = Math.max(most, open);
      await new Promise((resolve) => setTimeout(resolve, 5));
      open -= 1;
      if (isFinal(request)) return finalAnswer([candidate(`Promise of pass ${passOf(request)}.`)]);
      const firstOfPass = request.body.messages.length === 3;
      return firstOfPass ? toolCalls([{ name: "list_files", args: {} }]) : text("ready");
    });
    const root = repo();
    const events: LocalProgress[] = [];
    const facts: unknown[] = [];
    const r = await runLocalPasses(jobsFor(PASSES), { cwd: root, selection: { endpoint: server.url, model: "m" }, system }, { env: {}, onProgress: (e) => events.push(e), onReady: (f) => facts.push(f) });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(most).toBe(1);
    expect(server.requests).toHaveLength(9);
    expect(server.requests.map(passOf)).toEqual([1, 1, 1, 2, 2, 2, 3, 3, 3]);
    for (const [i, request] of server.requests.entries()) {
      const [sys, user, second] = request.body.messages;
      expect(sys).toEqual({ role: "system", content: system.system });
      expect(user).toEqual({ role: "user", content: PROMPT });
      expect(second).toEqual({ role: "user", content: jobsFor(PASSES)[passOf(request) - 1]!.pass.message });
      // A pass's first request is the start of a new conversation: nothing of an earlier pass is sent again.
      if (i % 3 === 0) expect(request.body.messages).toHaveLength(3);
    }
    expect(r.reports.map((p) => [p.index, p.status, p.candidates.length])).toEqual([[1, "ok", 1], [2, "ok", 1], [3, "ok", 1]]);
    expect(facts).toHaveLength(1);
    expect((facts[0] as { passBudgets: number[] }).passBudgets).toHaveLength(3);
    const lines = events.map(describeProgress);
    expect(lines[0]).toMatch(/^ {2}pass 1 of 3: started \(2 files in scope; read budget \d+ KiB\)$/);
    expect(lines[1]).toMatch(/^ {2}pass 1 of 3, turn 1: 1 tool call; \d+ of \d+ KiB read; \d+ s elapsed$/);
    expect(lines.filter((l) => /^ {2}pass [123] of 3: final answer requested; \d+ s elapsed$/.test(l))).toHaveLength(3);
    expect(lines.filter((l) => / started /.test(l))).toHaveLength(3);
    expect(lines.filter((l) => /: 1 candidate; \d+ of \d+ KiB read; \d+ s$/.test(l))).toHaveLength(3);
  });

  it("[INV-32] each pass has its own read budget, computed with its pass message in F, and its own correction", async () => {
    const jobs = jobsFor(PASSES);
    const plans = jobs.map((job) => planJob(job, "candidates", system, 32768));
    const single = planJob({ prompt: PROMPT }, "candidates", system, 32768);
    if (!single.ok || !plans.every((p) => p.ok)) throw new Error("plan");
    for (const [i, p] of plans.entries()) {
      if (!p.ok) continue;
      const passBytes = Buffer.byteLength(JSON.stringify({ role: "user", content: jobs[i]!.pass.message }), "utf8") + 1;
      expect(p.plan.fixedBytes).toBe(single.plan.fixedBytes + passBytes);
      expect(p.plan.budget).toBe(single.plan.budget - passBytes);
    }
    // One D38 correction per pass: passes 1 and 2 each refuse once, then answer.
    const server = await fake((request) => {
      if (!isFinal(request)) return text("ready");
      const corrected = request.body.messages[request.body.messages.length - 1].content.startsWith("Your reply could not be used");
      return corrected ? finalAnswer([candidate(`Pass ${passOf(request)} promise.`)]) : text("not json");
    });
    const r = await runLocalPasses(jobsFor(PASSES.slice(0, 2)), { cwd: repo(), selection: { endpoint: server.url, model: "m" }, system }, { env: {} });
    expect(r.ok && r.reports.map((p) => [p.status, p.correction])).toEqual([["ok", true], ["ok", true]]);
    expect(server.requests).toHaveLength(6);
  });

  it("[INV-16] a model-side failure ends only its pass, is reported as pass-failed, and the next pass starts", async () => {
    const server = await fake((request) => {
      if (!isFinal(request)) return text("ready");
      const p = passOf(request);
      return p === 2 ? text("still not json") : finalAnswer([candidate(`Pass ${p} promise.`)]);
    });
    const events: LocalProgress[] = [];
    const r = await runLocalPasses(jobsFor(PASSES), { cwd: repo(), selection: { endpoint: server.url, model: "m" }, system }, { env: {}, onProgress: (e) => events.push(e) });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.reports.map((p) => [p.status, p.candidates.length, p.correction])).toEqual([["ok", 1, false], ["invalid-output", 0, true], ["ok", 1, false]]);
    expect(r.warnings).toEqual(["pass-failed: pass 2 of 3: invalid-output (not valid JSON)"]);
    expect(events.map(describeProgress)).toContain("  pass 2 of 3: invalid-output (not valid JSON); continuing with pass 3");
    // Each pass's first request was sent once; no pass was repeated.
    expect(server.requests.filter((q) => q.body.messages.length === 3).map(passOf)).toEqual([1, 2, 3]);
  });

  it("[INV-16] a valid answer with no candidate, and 10 refused calls, end only their pass; scope refusals never count towards the 10", async () => {
    const server = await fake((request) => {
      const p = passOf(request);
      if (isFinal(request)) return p === 1 ? finalAnswer([]) : finalAnswer([candidate(`Pass ${p} promise.`)]);
      const turn = request.body.messages.filter((m: { role: string }) => m.role === "assistant").length;
      if (p === 2 && turn < 3) return toolCalls(Array.from({ length: 4 }, () => ({ name: "read_file", args: { path: ".git/config" } })));
      if (p === 3 && turn < 4) return toolCalls(Array.from({ length: 4 }, () => ({ name: "read_file", args: { path: "README.md" } })));
      return text("ready");
    });
    const r = await runLocalPasses(jobsFor(PASSES), { cwd: repo(), selection: { endpoint: server.url, model: "m" }, system }, { env: {} });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.reports.map((p) => [p.status, p.outOfScope])).toEqual([["empty", 0], ["denied-tool", 0], ["ok", 16]]);
    expect(MAX_REFUSED).toBe(10);
    expect(r.warnings).toEqual(["pass-failed: pass 1 of 3: empty (no candidate rules)", "pass-failed: pass 2 of 3: denied-tool (10 refused tool calls)"]);
  });

  it("[INV-16] a server failure in pass 2 stops the run: no further request, exit 2, and the message names the pass", async () => {
    const server = await fake((request) => (passOf(request) === 2 ? { status: 500, raw: "SECRET-server-text" } : isFinal(request) ? finalAnswer() : text("ready")));
    const r = await runLocalPasses(jobsFor(PASSES), { cwd: repo(), selection: { endpoint: server.url, model: "m" }, system }, { env: {} });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(server.requests.map(passOf)).toEqual([1, 1, 2]);
    expect(r.failure).toMatchObject({ kind: "server-error", status: 500, pass: { index: 2, of: 3 } });
    const lines = describeLocalFailure(r.failure);
    expect(lines.at(-1)).toBe("  The run stopped in pass 2 of 3; no later pass was started, and nothing from earlier passes was used.");
    expect(lines.join("\n")).not.toContain("SECRET");
  });

  it("[INV-32] a hung server stops the run after the pass's first request; a timeout after a reply ends only its pass; context-exhausted stops the run", async () => {
    // The client seam stands in for the clock: `aborted` is what a request gets at its timeout.
    const scripted = (abortAt: (pass: number, n: number) => boolean, finish?: string) => {
      const sent: number[] = [];
      let perPass = 0;
      let last = 0;
      const client = () => ({
        close: () => {},
        post: async (_route: string, body: unknown) => {
          const b = body as { messages: Array<{ content: string }>; tools?: unknown };
          const p = Number(/pass (\d+) of/.exec(b.messages[2]!.content)![1]);
          perPass = p === last ? perPass + 1 : 0;
          last = p;
          sent.push(p);
          if (abortAt(p, perPass)) return { kind: "aborted" as const };
          const reply = b.tools === undefined ? finalAnswer([candidate(`Pass ${p} promise.`)]) : text("ready", finish !== undefined && p === 2 ? { finish } : {});
          return { kind: "response" as const, status: 200, body: Buffer.from(JSON.stringify(reply.json)) };
        },
      });
      return { client, sent };
    };
    const hung = scripted((p) => p === 2);
    const a = await runLocalPasses(jobsFor(PASSES), { cwd: repo(), selection: { endpoint: "http://127.0.0.1:9/v1", model: "m" }, system }, { env: {}, client: hung.client });
    expect(a).toMatchObject({ ok: false, failure: { kind: "timeout", stage: "explore", turn: 1, pass: { index: 2, of: 3 } } });
    expect(hung.sent).toEqual([1, 1, 2]);
    // A model that was slow only for pass 2's final answer: that pass is recorded as timeout, pass 3 runs.
    const slow = scripted((p, n) => p === 2 && n === 1);
    const b = await runLocalPasses(jobsFor(PASSES), { cwd: repo(), selection: { endpoint: "http://127.0.0.1:9/v1", model: "m" }, system }, { env: {}, client: slow.client });
    expect(b.ok && b.reports.map((p) => p.status)).toEqual(["ok", "timeout", "ok"]);
    expect(b.ok && b.warnings).toEqual(["pass-failed: pass 2 of 3: timeout (no result within 60 min; stopped while waiting for the final answer)"]);
    expect(slow.sent).toEqual([1, 1, 2, 2, 3, 3]);
    // finish_reason length in exploration is context-exhausted: it would repeat in every pass, so the run stops.
    const full = scripted(() => false, "length");
    const c = await runLocalPasses(jobsFor(PASSES), { cwd: repo(), selection: { endpoint: "http://127.0.0.1:9/v1", model: "m" }, system }, { env: {}, client: full.client });
    expect(c).toMatchObject({ ok: false, failure: { kind: "context-exhausted", pass: { index: 2, of: 3 } } });
    expect(full.sent).toEqual([1, 1, 2]);
  });

  it("[INV-33] the pass message names the pass and its scope, cut at a whole line within 2 KiB", () => {
    const message = passMessage(passPrompt, { index: 2, of: 5, kind: "source" }, ["src/a/", "lib/util.ts"]);
    expect(message.startsWith("This conversation is pass 2 of 5.")).toBe(true);
    expect(message).toContain("\n- src/a/\n- lib/util.ts\n");
    expect(message).not.toContain("documented");
    expect(passMessage(passPrompt, { index: 1, of: 5, kind: "documentation" }, ["docs/"])).toMatch(/documentation files: a promise stated in them is `documented`\.$/);
    const many = Array.from({ length: 400 }, (_, i) => `src/module-${String(i).padStart(3, "0")}/`);
    const list = scopeList(many);
    expect(Buffer.byteLength(list, "utf8")).toBeLessThanOrEqual(PASS_SCOPE_MAX_BYTES);
    const lines = list.split("\n");
    expect(lines.at(-1)).toMatch(/^- … and \d+ more$/);
    expect(lines.length - 1 + Number(/and (\d+) more/.exec(lines.at(-1)!)![1])).toBe(400);
    expect(passPrompt.version).toMatch(/^local-pass-v1\+[0-9a-f]{12}$/);
  });
});

/** Runs `analyze` in this process against a real temporary work tree. */
async function runAnalyze(server: { url: string } | undefined, flags: { passes?: unknown; json?: boolean; planOnly?: boolean; env?: Record<string, string> }, root = repo()) {
  const stderr: string[] = [];
  const local = server === undefined ? {} : { endpoint: server.url, model: "m" };
  const r = await analyze(
    root,
    { json: flags.json === true, local: local as never, ...(flags.passes !== undefined ? { passes: flags.passes } : {}), ...(flags.planOnly ? { planOnly: true } : {}) },
    { env: flags.env ?? {}, now: () => 0, stderr: (line) => stderr.push(line) },
  );
  return { ...r, stderr, root };
}

describe("analyze --runner local --passes", () => {
  it("[INV-18] merges the passes' candidates in pass order, drops exact duplicates with statement-repeated, keeps near-duplicates, and adds passes[] to --json", async () => {
    const server = await fake((request) => {
      if (!isFinal(request)) return text("ready");
      const p = passOf(request);
      if (p === 1) return finalAnswer([candidate("Refunds never exceed the charge."), candidate("Every order is paid before it ships.", "docs/guide.md")]);
      if (p === 2) return text("not json");
      return finalAnswer([candidate("  Refunds never exceed the charge  ", "lib/util.ts"), candidate("Refunds never exceed the original charge.", "lib/util.ts")]);
    });
    const r = await runAnalyze(server, { passes: "3", json: true });
    expect(r.exitCode, r.stderr.join("\n")).toBe(0);
    const doc = JSON.parse(r.stdout.join("\n"));
    expect(Object.keys(doc)).toEqual(["schemaVersion", "promptVersion", "candidates", "warnings", "passes"]);
    expect(doc.schemaVersion).toBe(1);
    expect(doc.promptVersion).toMatch(/^candidates-v3\+[0-9a-f]{12}\+local-system-v3\+[0-9a-f]{12}\+local-pass-v1\+[0-9a-f]{12}\+plan-v1\+[0-9a-f]{12}$/);
    expect(doc.candidates.map((c: { statement: string }) => c.statement)).toEqual(["Refunds never exceed the charge.", "Every order is paid before it ships.", "Refunds never exceed the original charge."]);
    expect(Object.keys(doc.candidates[0])).toEqual(["statement", "source", "sourceKind", "evidence", "rationale", "lens"]);
    expect(doc.warnings).toEqual(["pass-failed: pass 2 of 3: invalid-output (not valid JSON)", "statement-repeated: candidate 3: same statement as candidate 1; dropped"]);
    expect(doc.passes).toEqual([
      { index: 1, kind: "documentation", scope: ["README.md", "docs/"], files: 2, status: "ok", candidates: 2, bytesRead: 0, turns: 1, outOfScope: 0, correction: false },
      { index: 2, kind: "source", scope: expect.any(Array), files: expect.any(Number), status: "invalid-output", candidates: 0, bytesRead: 0, turns: 1, outOfScope: 0, correction: true },
      { index: 3, kind: "source", scope: expect.any(Array), files: expect.any(Number), status: "ok", candidates: 1, bytesRead: 0, turns: 1, outOfScope: 0, correction: false },
    ]);
    expect(doc.passes[1].files + doc.passes[2].files).toBe(3);
    // The notice of passes mode, and progress lines naming each pass; never a path or model text.
    expect(r.stderr.slice(0, 9)).toEqual([
      `ℹ analyze: sending content of ${r.root} to the model server you named: ${server.url}, model m`,
      "  invariantly's own read-only tools read files in this repository; what they read goes to that server and nowhere else.",
      "  API key: none (INVARIANTLY_LOCAL_API_KEY not set)",
      expect.stringMatching(/^ {2}Context: 32768 tokens \(--context; set it to the context your server loaded\); about \d+(–\d+)? KiB of the repository can be read in each pass\.$/),
      expect.stringMatching(/^ {2}Passes: 3, one after another \(plan-v1\+[0-9a-f]{12}\); at most \d+ KiB of repository text in this run\.$/),
      "  Skipped: 1 lockfile, 1 binary (see --plan-only).",
      "  Experimental: no model has passed invariantly's measurement yet (see docs/agent-runner.md).",
      "  One pass at a time, no retries, each pass stopped after 60 min (at most 3 h in total). Nothing is written.",
      expect.stringMatching(/^ {2}pass 1 of 3: started \(2 files in scope; read budget \d+ KiB\)$/),
    ]);
    expect(r.stderr.join("\n")).not.toMatch(/not json|SECRET|refund\.ts/);
    // The duplicate key is propose's: merge.ts's pure copy, pinned to propose's on the same inputs.
    for (const s of ["  Refunds never exceed the charge  ", "Refunds never exceed the charge.", "Café‮ opens.", "a\r\nb."]) expect(normaliseStatement(s)).toBe(proposeNormalise(s));
  });

  it("[INV-18] no kept candidate: exit 1 with stdout empty; exit 2 when a pass timed out; a server failure exits 2 and uses nothing", async () => {
    const bad = await fake((request) => (isFinal(request) ? (passOf(request) === 1 ? finalAnswer([]) : text("nope")) : text("ready")));
    const r = await runAnalyze(bad, { passes: 2, json: true });
    expect(r.exitCode).toBe(1);
    expect(r.stdout).toEqual([]);
    expect(r.stderr.slice(-3)).toEqual([
      "⚠ pass-failed: pass 1 of 2: empty (no candidate rules)",
      "⚠ pass-failed: pass 2 of 2: invalid-output (not valid JSON)",
      "✖ analyze: no pass produced a usable candidate (2 of 2 passes failed); nothing was used",
    ]);
    const down = await fake((request) => (passOf(request) === 2 ? { status: 503 } : isFinal(request) ? finalAnswer() : text("ready")));
    const d = await runAnalyze(down, { passes: 2 });
    expect(d.exitCode).toBe(2);
    expect(d.stdout).toEqual([]);
    expect(d.stderr.at(-1)).toBe("  The run stopped in pass 2 of 2; no later pass was started, and nothing from earlier passes was used.");
  });

  it("[INV-18] with every pass failed and one of them a timeout after a reply, the exit is 2", async () => {
    let n = 0;
    const client = () => ({
      close: () => {},
      post: async (_route: string, body: unknown) => {
        const b = body as { messages: Array<{ content: string }>; tools?: unknown };
        const p = Number(/pass (\d+) of/.exec(b.messages[2]!.content)![1]);
        n += 1;
        if (b.tools === undefined && p === 1) return { kind: "aborted" as const };
        const reply = b.tools === undefined ? text("nope") : text("ready");
        return { kind: "response" as const, status: 200, body: Buffer.from(JSON.stringify(reply.json)) };
      },
    });
    const stderr: string[] = [];
    const r = await analyze(repo(), { json: false, local: { endpoint: "http://127.0.0.1:9/v1", model: "m" }, passes: "2" }, { env: {}, localClient: client, stderr: (l) => stderr.push(l) });
    expect(n).toBeGreaterThan(2);
    expect(r).toEqual({ exitCode: 2, stdout: [] });
    expect(stderr.at(-1)).toBe("✖ analyze: no pass produced a usable candidate (2 of 2 passes failed); nothing was used");
  });

  it("[INV-33] --plan-only prints the plan, exits 0 and opens no connection; it needs no endpoint or model", async () => {
    const server = await fake(() => text("never"));
    const r = await runAnalyze(server, { passes: "3", planOnly: true });
    expect(r.exitCode).toBe(0);
    expect(r.stderr).toEqual([]);
    expect(r.stdout[0]).toMatch(/^plan-v1\+[0-9a-f]{12}: 3 passes for 5 files \(\d[\d,.]* (KiB|bytes)\); --passes 3$/);
    expect(r.stdout[1]).toMatch(/^ {2}pass 1 \(documentation\): 2 files, \d+ bytes — README\.md, docs\/$/);
    expect(r.stdout).toContain("  skipped: 1 lockfile, 1 binary");
    expect(server.connections()).toBe(0);
    const none = await runAnalyze(undefined, { passes: "3", planOnly: true }, r.root);
    expect(none.exitCode).toBe(0);
    expect(none.stdout).toEqual(r.stdout);
    // The printed hash is the one a run with the same tree and n records in promptVersion.
    const run = await fake((request) => (isFinal(request) ? finalAnswer() : text("ready")));
    const j = await runAnalyze(run, { passes: "3", json: true }, r.root);
    expect(JSON.parse(j.stdout.join("\n")).promptVersion.endsWith(`+${r.stdout[0]!.split(":")[0]}`)).toBe(true);
  });

  it("[INV-33] --plan-only with --json, in CI, or with a bad --passes: exit 2 before anything is read, nothing on stdout", async () => {
    for (const flags of [
      { passes: "3", planOnly: true, json: true },
      { passes: "3", planOnly: true, env: { CI: "true" } },
      { passes: "1", planOnly: true },
      { passes: "13" },
      { passes: "x" },
    ]) {
      const server = await fake(() => text("never"));
      const r = await runAnalyze(server, flags);
      expect(r.exitCode).toBe(2);
      expect(r.stdout).toEqual([]);
      expect(server.connections()).toBe(0);
    }
  });
});

describe("invariantly analyze --passes (built CLI)", () => {
  const harness = join(pkgDir, "test", "fixtures", "run-cli.mjs");
  const netPreload = join(pkgDir, "test", "fixtures", "net-trace.mjs");
  const fsPreload = join(pkgDir, "test", "fixtures", "fs-trace.mjs");
  async function cli(args: string[], extra: Record<string, string> = {}) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "invariantly-passes-cli-")));
    const bin = join(root, "bin");
    mkdirSync(bin);
    const work = repo();
    const netTrace = join(root, "net.jsonl");
    const fsTrace = join(root, "fs.jsonl");
    writeFileSync(netTrace, "");
    writeFileSync(fsTrace, "");
    const child = spawn(process.execPath, ["--import", netPreload, "--import", fsPreload, harness, ...args], {
      cwd: work,
      env: { PATH: bin, HOME: root, INVARIANTLY_TEST_ROOT: root, INVARIANTLY_NET_TRACE: netTrace, INVARIANTLY_FS_TRACE: fsTrace, ...extra },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c: Buffer) => (stdout += c.toString("utf8")));
    child.stderr.on("data", (c: Buffer) => (stderr += c.toString("utf8")));
    const status = await new Promise<number | null>((resolve) => child.on("close", resolve));
    const lines = (file: string) => readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { kind: string });
    return { status, stdout, stderr, net: lines(netTrace), fs: lines(fsTrace) };
  }

  it("[INV-33] --plan-only creates no socket, makes no lookup and writes nothing", async () => {
    const r = await cli(["analyze", ".", "--runner", "local", "--passes", "6", "--plan-only"]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^plan-v1\+[0-9a-f]{12}: 4 passes \(fewer than --passes 6: the tree is small\) for 5 files/);
    expect(r.net).toEqual([]);
    expect(r.fs.filter((e) => e.kind === "write" || e.kind === "copy" || e.kind === "spawn")).toEqual([]);
  });

  it("[INV-30] --passes or --plan-only without --runner local, a bad value, --plan-only without --passes or with --json, or --passes on another command: exit 2, nothing contacted", async () => {
    for (const args of [
      ["analyze", ".", "--passes", "3"],
      ["analyze", ".", "--runner", "claude", "--passes", "3"],
      ["analyze", ".", "--runner", "local", "--plan-only"],
      ["analyze", ".", "--runner", "local", "--passes", "3", "--plan-only", "--json"],
      ["analyze", ".", "--runner", "local", "--endpoint", "http://127.0.0.1:9/v1", "--model", "m", "--passes", "1"],
      ["analyze", ".", "--runner", "local", "--endpoint", "http://127.0.0.1:9/v1", "--model", "m", "--passes", "two"],
      ["propose", ".", "--passes", "3"],
      ["link", ".", "--passes", "3"],
    ]) {
      const r = await cli(args);
      expect(r.status, args.join(" ")).toBe(2);
      expect(r.stdout).toBe("");
      expect(r.net).toEqual([]);
    }
    const ci = await cli(["analyze", ".", "--runner", "local", "--passes", "3", "--plan-only"], { CI: "true" });
    expect(ci.status).toBe(2);
    expect(ci.stdout).toBe("");
  }, 60_000);
});
