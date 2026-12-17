import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { analyze } from "../dist/analyze.js";
import { finalAnswer, isFinal, startFakeServer, text, toolCalls, type FakeServer, type Script } from "./local-fake-server.js";

// Characterization of the four agent commands and `apply` WITHOUT `--scope`
// (.ai/specs/2026-12-17-directory-scope.md, Phase 1 step 1). The golden file was recorded on the build
// before the flag existed: a nested [dir] (or current directory) still selects the work-tree root, and
// prompts (SHA-256), the agent's cwd, notices, stdout, written files, plan hashes, exit codes and
// failures stay byte for byte. Only the fake `claude` and a fake loopback server run; no model is contacted.
// Re-record only on purpose: INVARIANTLY_WRITE_GOLDEN=1 (and say why in the PR).

const GOLDEN = new URL("./fixtures/unscoped-golden.json", import.meta.url);
const pkgDir = realpathSync(fileURLToPath(new URL("..", import.meta.url)));
const harness = join(pkgDir, "test", "fixtures", "run-cli.mjs");
const fakeCli = join(pkgDir, "test", "fixtures", "fake-claude.mjs");

const servers: FakeServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
});

const REGISTRY = `version: 0
rules:
  - id: INV-01
    statement: Every order is paid before it ships.
    source: docs/guide.md
    rationale: Goods would leave unpaid.
    status: approved
  - id: INV-02
    statement: A negative amount is rejected.
    source: docs/guide.md
    rationale: Totals would be wrong.
    status: proposed
`;
const RULES_DRAFT = `# Draft registry written by \`invariantly propose\`, prompt candidates-v3+abc.
version: 0
rules:
  - id: INV-03
    statement: Refunds never exceed the amount paid.
    source: docs/guide.md
    rationale: Money would leak.
    status: to-confirm
`;
const LINKS_DRAFT = `links:
  - id: INV-02
    tests:
      - test: "tests/orders.test.ts::orders > rejects a negative amount"
        reason: It asserts the throw.
no_test_found: []
`;
const ORDERS_TEST = `import { describe, it } from "vitest";

describe("orders", () => {
  it("[INV-01] ships only paid orders", () => {});
  it("ships only paid orders", () => {});
  it("rejects a negative amount", () => {});
  it.skip("refunds are capped", () => {});
});
`;

const sha = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

function setup(files: Record<string, string>, scenario: Record<string, unknown> = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "invariantly-unscoped-")));
  const repo = join(root, "repo");
  const all: Record<string, string> = {
    "README.md": "# demo\nRefunds never exceed the charge.\n",
    "docs/guide.md": "# guide\n",
    "tests/orders.test.ts": ORDERS_TEST,
    "tests/test_api.py": "class TestOrders:\n    def test_total(self):\n        assert True\n",
    "packages/a/README.md": "# a\n",
    "packages/a/src/a.ts": "export const a = 1;\n",
    "packages/b/src/b.ts": "export const b = 1;\n",
    ...files,
  };
  for (const dir of ["bin", "home", "fake", "repo/.git/objects"]) mkdirSync(join(root, dir), { recursive: true });
  for (const [name, content] of Object.entries(all)) {
    mkdirSync(join(repo, name, ".."), { recursive: true });
    writeFileSync(join(repo, name), content);
  }
  writeFileSync(join(root, "fake", "scenario.json"), JSON.stringify(scenario));
  writeFileSync(join(root, "bin", "claude"), `#!/bin/sh\nexec "${process.execPath}" "${fakeCli}" "$@"\n`);
  chmodSync(join(root, "bin", "claude"), 0o755);
  return { root, repo };
}

function files(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const path = join(d, entry.name);
      if (entry.isDirectory()) walk(path);
      else out[relative(dir, path)] = readFileSync(path, "utf8");
    }
  };
  walk(dir);
  return out;
}

/** One command run from `cwd`: its output, the agent starts, and every file it added, changed or removed. */
function command(args: string[], options: { files?: Record<string, string>; scenario?: Record<string, unknown>; cwd?: string; env?: Record<string, string>; noGit?: boolean } = {}) {
  const t = setup(options.files ?? {}, options.scenario);
  const before = files(t.repo);
  const run = spawnSync(process.execPath, [harness, ...args], {
    cwd: join(t.repo, options.cwd ?? "."),
    env: { PATH: join(t.root, "bin"), HOME: join(t.root, "home"), INVARIANTLY_TEST_ROOT: t.root, ...options.env },
    encoding: "utf8",
    timeout: 60_000,
  });
  const scrub = (value: string) => value.split(t.root).join("<tmp>");
  const after = files(t.repo);
  const changed: Record<string, string | null> = {};
  for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) if (before[name] !== after[name]) changed[name] = after[name] ?? null;
  const record = join(t.root, "fake", "record.jsonl");
  const starts = !existsSync(record) ? [] : readFileSync(record, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line))
    .filter((entry) => "argv" in entry && entry.argv[0] === "-p")
    .map((entry) => ({ cwd: scrub(entry.cwd), argv: sha(JSON.stringify(entry.argv)), stdin: sha(entry.stdin) }));
  return { exitCode: run.status, stdout: scrub(run.stdout), stderr: scrub(run.stderr), changed, starts };
}

const explore: Script = (request, i) => (isFinal(request) ? finalAnswer() : i === 0 ? toolCalls([{ name: "list_files", args: {}, id: "call_a" }, { name: "read_file", args: { path: "packages/b/src/b.ts" }, id: "call_b" }]) : text("ready"));

async function local(options: { passes?: string; planOnly?: boolean; json?: boolean }) {
  const t = setup({});
  const server = await startFakeServer(explore);
  servers.push(server);
  const stderr: string[] = [];
  const result = await analyze(join(t.repo, "packages", "a"), { json: options.json === true, local: { endpoint: server.url, model: "test-model" }, ...(options.passes !== undefined ? { passes: options.passes } : {}), ...(options.planOnly ? { planOnly: true } : {}) }, { env: {}, now: () => 0, stderr: (line) => stderr.push(line) });
  const scrub = (line: string) => line.split(t.root).join("<tmp>").split(server.url).join("<endpoint>");
  return { exitCode: result.exitCode, stdout: result.stdout.map(scrub), stderr: stderr.map(scrub), requests: server.requests.map((r) => sha(r.raw)) };
}

describe("without --scope: byte for byte as before the flag", () => {
  it("[INV-34] a nested [dir] or current directory still selects the work-tree root, with the prompts, notices, files, plan hashes and failures recorded before the change", async () => {
    const init = { default: "ok-init", links: "ok-init-link" };
    const actual = {
      analyze: command(["analyze", "packages/a"], { scenario: { default: "ok-sourced" } }),
      analyzeJsonFromInside: command(["analyze", "--json"], { scenario: { default: "ok-sourced" }, cwd: "packages/a" }),
      analyzeCi: command(["analyze", "packages/a"], { env: { CI: "true" } }),
      analyzeMissingDir: command(["analyze", "packages/none"]),
      analyzeDenied: command(["analyze", "packages/a"], { scenario: { default: "denied" } }),
      propose: command(["propose", "packages/a"], { scenario: { default: "ok-init" } }),
      proposeWithRegistry: command(["propose", "packages/a", "--json"], { files: { "invariants.yaml": REGISTRY }, scenario: { default: "ok-init" } }),
      proposeDraftExists: command(["propose", "packages/a"], { files: { "invariants.proposed.yaml": RULES_DRAFT } }),
      link: command(["link", "packages/a"], { files: { "invariants.yaml": REGISTRY }, scenario: { links: "ok-init-link" } }),
      linkNoRegistry: command(["link", "packages/a"], { files: { "packages/a/invariants.yaml": REGISTRY } }),
      init: command(["init", "packages/a"], { scenario: init }),
      initLinkFailed: command(["init"], { scenario: { default: "ok-init", links: "crash" }, cwd: "packages/a" }),
      initExists: command(["init", "packages/a"], { files: { "invariants.yaml": REGISTRY } }),
      applyBothDefaults: command(["apply"], { files: { "invariants.yaml": REGISTRY, "invariants.proposed.yaml": RULES_DRAFT, "invariants.links.proposed.yaml": LINKS_DRAFT }, cwd: "packages/a" }),
      applyNamedLegacyOutsideRoot: command(["apply", "../../drafts/mine.yaml"], { files: { "invariants.yaml": REGISTRY, "drafts/mine.yaml": RULES_DRAFT }, cwd: "packages/a" }),
      applyNoDraftAtRoot: command(["apply"], { files: { "invariants.yaml": REGISTRY, "packages/a/invariants.proposed.yaml": RULES_DRAFT }, cwd: "packages/a" }),
      applyNotDraft: command(["apply", "README.md"], { files: { "invariants.yaml": REGISTRY } }),
      localSingle: await local({}),
      localPasses: await local({ passes: "2", json: true }),
      localPlan: await local({ passes: "3", planOnly: true }),
    };
    if (process.env.INVARIANTLY_WRITE_GOLDEN === "1") writeFileSync(GOLDEN, `${JSON.stringify(actual, null, 2)}\n`);
    if (!existsSync(GOLDEN)) throw new Error("golden file missing; record it with INVARIANTLY_WRITE_GOLDEN=1");
    expect(JSON.parse(JSON.stringify(actual))).toEqual(JSON.parse(readFileSync(GOLDEN, "utf8")));
    // Sanity: the recorded runs did what they were meant to.
    expect(Object.fromEntries(Object.entries(actual).map(([name, run]) => [name, run.exitCode]))).toEqual({
      analyze: 0, analyzeJsonFromInside: 0, analyzeCi: 2, analyzeMissingDir: 2, analyzeDenied: 1, propose: 0, proposeWithRegistry: 0, proposeDraftExists: 2, link: 0, linkNoRegistry: 2,
      init: 0, initLinkFailed: 0, initExists: 2, applyBothDefaults: 0, applyNamedLegacyOutsideRoot: 0, applyNoDraftAtRoot: 2, applyNotDraft: 1, localSingle: 0, localPasses: 0, localPlan: 0,
    });
    for (const run of [actual.analyze, actual.analyzeJsonFromInside, actual.propose, actual.link, actual.init]) expect(run.starts[0]!.cwd).toBe("<tmp>/repo");
    expect(Object.keys(actual.applyBothDefaults.changed).sort()).toEqual(["invariants.links.proposed.yaml", "invariants.proposed.yaml", "invariants.yaml"]);
  }, 120_000);
});
