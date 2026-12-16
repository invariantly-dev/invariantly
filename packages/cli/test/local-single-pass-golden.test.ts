import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { analyze } from "../dist/analyze.js";
import { finalAnswer, isFinal, startFakeServer, text, toolCalls, type FakeServer, type Script } from "./local-fake-server.js";

// Characterization of `analyze --runner local` WITHOUT `--passes` (.ai/specs/2026-12-16-local-runner-directed-passes.md,
// Implementation Plan step 1; scenario *Default unchanged*). The golden file was recorded from the
// build before directed passes existed: every request body the fake server received (as SHA-256 of
// its raw bytes), the notice and progress lines on stderr, stdout and the `--json` document, and the
// exit code. With `--passes` absent, all of them must stay byte for byte. No model is contacted.
// Re-record only on purpose: INVARIANTLY_WRITE_GOLDEN=1 (and say why in the PR).

const GOLDEN = new URL("./fixtures/local-single-pass-golden.json", import.meta.url);

const servers: FakeServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
});

function repo() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "invariantly-golden-")));
  mkdirSync(join(root, ".git", "objects"), { recursive: true });
  mkdirSync(join(root, "docs"));
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "README.md"), "# demo\nRefunds never exceed the charge.\n");
  writeFileSync(join(root, "docs", "guide.md"), "# guide\nEvery order is paid before it ships.\n");
  writeFileSync(join(root, "src", "refund.ts"), "export const refund = (charge: number, amount: number) => Math.min(charge, amount);\n");
  return root;
}

const sha = (raw: string) => createHash("sha256").update(raw).digest("hex");

async function record(script: Script, flags: { json?: boolean; finalAnswer?: string; key?: string }) {
  const server = await startFakeServer(script);
  servers.push(server);
  const root = repo();
  const stderr: string[] = [];
  const result = await analyze(
    root,
    { json: flags.json === true, local: { endpoint: server.url, model: "test-model", ...(flags.finalAnswer !== undefined ? { finalAnswer: flags.finalAnswer } : {}) } },
    { env: flags.key === undefined ? {} : { INVARIANTLY_LOCAL_API_KEY: flags.key }, now: () => 0, stderr: (line) => stderr.push(line) },
  );
  const scrub = (line: string) => line.split(root).join("<root>").split(server.url).join("<endpoint>");
  return {
    exitCode: result.exitCode,
    stdout: result.stdout.map(scrub),
    stderr: stderr.map(scrub),
    requests: server.requests.map((r) => ({ method: r.method, url: r.url, body: sha(r.raw) })),
  };
}

const explore: Script = (request, i) =>
  isFinal(request)
    ? finalAnswer()
    : i === 0
      ? toolCalls([
          { name: "read_file", args: { path: "docs/guide.md" }, id: "call_a" },
          { name: "list_files", args: {}, id: "call_b" },
          { name: "read_file", args: { path: ".git/config" }, id: "call_c" },
        ], { promptTokens: 4000 })
      : i === 1
        ? toolCalls([{ name: "search", args: { query: "refund" }, id: "call_d" }])
        : text("ready to answer");

const corrected: Script = (request) => {
  if (!isFinal(request)) return text("nothing to read");
  const last = request.body.messages[request.body.messages.length - 1];
  return last.content.startsWith("Your reply could not be used") ? finalAnswer() : text("not json at all");
};

describe("analyze --runner local without --passes: byte for byte as before directed passes", () => {
  it("[INV-33] without --passes, the requests, notice, progress lines, stdout, --json and promptVersion are those recorded before the change", async () => {
    const actual = {
      human: await record(explore, {}),
      json: await record(explore, { json: true }),
      plainWithCorrection: await record(corrected, { json: true, finalAnswer: "plain", key: "sentinel-golden-key" }),
    };
    if (process.env.INVARIANTLY_WRITE_GOLDEN === "1" || !existsSync(GOLDEN)) {
      if (process.env.INVARIANTLY_WRITE_GOLDEN !== "1") throw new Error("golden file missing; record it with INVARIANTLY_WRITE_GOLDEN=1");
      writeFileSync(GOLDEN, `${JSON.stringify(actual, null, 2)}\n`);
    }
    const golden = JSON.parse(readFileSync(GOLDEN, "utf8"));
    expect(actual).toEqual(golden);
    // Sanity: the recorded runs did what they were meant to.
    expect(actual.human.exitCode).toBe(0);
    expect(actual.human.requests).toHaveLength(4);
    expect(actual.plainWithCorrection.requests).toHaveLength(3);
    expect(Object.keys(JSON.parse(actual.json.stdout.join("\n")))).toEqual(["schemaVersion", "promptVersion", "candidates", "warnings"]);
  });
});
