import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import * as fsp from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { analyze } from "../dist/analyze.js";
import { apply } from "../dist/apply.js";
import { init } from "../dist/init.js";
import { propose } from "../dist/propose.js";
import { RUN_ARGS, RUN_ARGS_LINKS } from "../dist/runner.js";
import { CANDIDATE, finalAnswer, isFinal, startFakeServer, text, toolCalls, type FakeServer, type Script } from "./local-fake-server.js";

// `--scope <dir>` on the built CLI (.ai/specs/2026-12-17-directory-scope.md, Phase 2): the four agent
// commands and `apply` in a repository with a root registry and two packages that share rule ids.
// Only the fake `claude` (fixtures/fake-claude.mjs, PATH built from scratch) and a fake loopback
// server run; no model is contacted.

const pkgDir = realpathSync(fileURLToPath(new URL("..", import.meta.url)));
const harness = join(pkgDir, "test", "fixtures", "run-cli.mjs");
const fakeCli = join(pkgDir, "test", "fixtures", "fake-claude.mjs");
const netPreload = join(pkgDir, "test", "fixtures", "net-trace.mjs");
const schema = JSON.parse(readFileSync(join(pkgDir, "schema", "invariants.v0.schema.json"), "utf8")) as object;
const prompt = (name: string) => readFileSync(join(pkgDir, "prompts", `${name}.md`), "utf8");
const hex = (name: string) => `${name}+${createHash("sha256").update(prompt(name)).digest("hex").slice(0, 12)}`;

const RULES = "invariants.proposed.yaml";
const LINKS = "invariants.links.proposed.yaml";
const REGISTRY = "invariants.yaml";
const A = "packages/a";

const servers: FakeServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
});

const registry = (where: string) => `# Registry of ${where}.
version: 0
rules:
  - id: INV-01
    statement: ${where} ships an order only when it is paid.
    source: README.md
    rationale: Goods would leave unpaid.
    status: approved
  - id: INV-02
    statement: ${where} rejects a negative amount.
    source: README.md
    rationale: Totals would be wrong.
    status: proposed
contract_paths:
  - src/**
`;
const ORDERS_TEST = `import { describe, it } from "vitest";

describe("orders", () => {
  it("[INV-01] is paid", () => {});
  it("ships only paid orders", () => {});
  it("rejects a negative amount", () => {});
  it.skip("refunds are capped", () => {});
  it("dup", () => {});
  it("dup", () => {});
});
`;
const API_TEST = "class TestOrders:\n    def test_total(self):\n        assert True\n";
const rulesDraft = (id: string, statement: string, scope?: string, tests = "") => `# reviewed
${scope === undefined ? "" : `draftScope: "${scope}"\n`}version: 0
rules:
  - id: ${id}
    statement: ${statement}
    source: README.md
    rationale: Users rely on it.
    status: proposed
${tests}`;
const linksDraft = (id: string, test: string, scope?: string) => `${scope === undefined ? "" : `draftScope: ${scope}\n`}links:
  - id: ${id}
    tests:
      - test: "${test}"
        reason: It asserts the promise.
no_test_found: []
`;

interface Options { files?: Record<string, string | null>; scenario?: Record<string, unknown> }

/** A repository: root, packages/a and packages/b each with a registry and tests; `null` leaves a file out. */
function setup({ files = {}, scenario = {} }: Options = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "invariantly-scoped-")));
  const repo = join(root, "repo");
  const all: Record<string, string | null> = {
    "README.md": "# root\nSENTINEL-root\n",
    "AGENTS.md": "SENTINEL-agents\n",
    [REGISTRY]: registry("root"),
    "tests/root.test.ts": ORDERS_TEST.replace("[INV-01] is paid", "only at the root"),
  };
  for (const p of ["a", "b"]) {
    Object.assign(all, {
      [`packages/${p}/README.md`]: `# ${p}\n`,
      [`packages/${p}/src/${p}.ts`]: `export const ${p} = 1;\n`,
      [`packages/${p}/tests/orders.test.ts`]: ORDERS_TEST,
      [`packages/${p}/tests/test_api.py`]: API_TEST,
      [`packages/${p}/${REGISTRY}`]: registry(p),
    });
  }
  all["packages/b/tests/only-b.test.ts"] = 'import { it } from "vitest";\nit("only in b", () => {});\n';
  Object.assign(all, files);
  for (const dir of ["bin", "home", "fake", "repo/.git/objects"]) mkdirSync(join(root, dir), { recursive: true });
  for (const [name, content] of Object.entries(all)) {
    if (content === null) continue;
    mkdirSync(join(repo, name, ".."), { recursive: true });
    writeFileSync(join(repo, name), content);
  }
  writeFileSync(join(root, "fake", "scenario.json"), JSON.stringify(scenario));
  writeFileSync(join(root, "bin", "claude"), `#!/bin/sh\nexec "${process.execPath}" "${fakeCli}" "$@"\n`);
  chmodSync(join(root, "bin", "claude"), 0o755);
  return { root, repo, a: join(repo, "packages", "a"), b: join(repo, "packages", "b") };
}
type Setup = ReturnType<typeof setup>;

function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const path = join(d, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isSymbolicLink()) out[relative(dir, path)] = "link";
      else out[relative(dir, path)] = readFileSync(path, "utf8");
    }
  };
  walk(dir);
  return out;
}

/** Runs the built CLI in `cwd` (default: the repository root) and reports which files changed. */
function cli(t: Setup, args: string[], options: { cwd?: string; env?: Record<string, string>; node?: string[] } = {}) {
  const before = snapshot(t.repo);
  const run = spawnSync(process.execPath, [...(options.node ?? []), harness, ...args], {
    cwd: options.cwd ?? t.repo,
    env: { PATH: join(t.root, "bin"), HOME: join(t.root, "home"), INVARIANTLY_TEST_ROOT: t.root, ...options.env },
    encoding: "utf8",
    timeout: 60_000,
  });
  const after = snapshot(t.repo);
  const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((name) => before[name] !== after[name]).sort();
  return { status: run.status, stdout: run.stdout, stderr: run.stderr, changed };
}
interface Start { argv: string[]; cwd: string; stdin: string }
const starts = (t: Setup): Start[] => {
  const file = join(t.root, "fake", "record.jsonl");
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.argv?.[0] === "-p") : [];
};
const inRepo = (t: Setup, name: string) => readFileSync(join(t.repo, name), "utf8");
const noRegistryInA = { [`${A}/${REGISTRY}`]: null };

const CANDIDATES_TASK = `${prompt("candidates-v3")}\n${prompt("scope-v1")}`;
const LINK_TASK = `${prompt("link-v1")}\n${prompt("scope-v1")}`;

describe("the agent commands on a selected directory (installed runner)", () => {
  it("[INV-34] analyze runs in the directory --scope names from the current directory, not in [dir], and warns before the start", () => {
    const t = setup({ scenario: { default: "ok-sourced" } });
    const run = cli(t, ["analyze", "../b", "--scope", "."], { cwd: t.a });
    expect([run.status, run.changed]).toEqual([0, []]);
    expect(starts(t)).toMatchObject([{ cwd: t.a, argv: [...RUN_ARGS], stdin: CANDIDATES_TASK }]);
    const notice = run.stderr.indexOf("Selected directory: packages/a (--scope)");
    const warning = run.stderr.indexOf("invariantly cannot enforce that");
    expect(notice).toBeGreaterThan(run.stderr.indexOf("ℹ analyze: running the `claude` CLI"));
    expect(warning).toBeGreaterThan(notice);
    expect(run.stderr).toMatch(/may still load instructions from parent directories or read other files, and send their content to the model provider/);
    // Sources are checked against packages/a: a path that leaves it is dropped.
    expect(run.stderr).toContain('source "../outside.md" is outside the repository; dropped');
    expect(run.stdout).toContain(`prompt ${hex("candidates-v3")}+scope-v1`);
    expect(CANDIDATES_TASK).not.toMatch(/packages\/a|SENTINEL/);

    const whole = setup({ scenario: { default: "ok-sourced" } });
    expect(cli(whole, ["analyze", "../b"], { cwd: whole.a }).stderr).not.toContain("--scope");
    expect(starts(whole)).toMatchObject([{ cwd: whole.repo, stdin: prompt("candidates-v3") }]);
  });

  it("[INV-34] selecting the work-tree root is the same run as omitting the flag, byte for byte", () => {
    const runs = [[], ["--scope", "."], ["--scope", "packages/.."]].map((flag) => {
      const t = setup({ files: { [REGISTRY]: null }, scenario: { default: "ok-init", links: "ok-init-link" } });
      const run = cli(t, ["init", ...flag]);
      return JSON.stringify({ ...run, starts: starts(t).map(({ cwd, stdin, argv }) => ({ cwd, stdin, argv })), registry: inRepo(t, REGISTRY) }).split(t.root).join("<tmp>");
    });
    expect(runs[1]).toBe(runs[0]);
    expect(runs[2]).toBe(runs[0]);
  });

  it("[INV-34] an invalid selection exits 2 with an empty stdout before an agent, and nothing is written, for every command", () => {
    const t = setup({ files: { "vendor/n/.git/objects/x": "", [`${A}/${RULES}`]: rulesDraft("INV-03", "x") }, scenario: { default: "ok-init" } });
    symlinkSync(t.b, join(t.repo, "packages", "link"));
    mkdirSync(join(t.repo, "empty"));
    for (const command of ["analyze", "propose", "link", "init", "apply"]) {
      for (const scope of ["packages/none", "README.md", "..", "packages/link", ".git", "vendor/n", "/", ""]) {
        const run = cli(t, [command, `--scope=${scope}`]);
        expect([run.status, run.stdout, run.changed], `${command} ${scope}`).toEqual([2, "", []]);
        expect(run.stderr, `${command} ${scope}`).toContain("--scope");
      }
      const twice = cli(t, [command, "--scope", A, "--scope", A]);
      expect([twice.status, twice.stdout, twice.stderr]).toEqual([2, "", "--scope may be given only once\n"]);
      expect(cli(t, [command, "--scope"]).status).toBe(2);
      const empty = cli(t, [command, "--scope", "empty"]);
      expect([empty.status, empty.stdout], command).toEqual([2, ""]);
    }
    for (const args of [["validate"], ["check"], ["doctor"], ["stamp", "x.json"], []]) {
      const run = cli(t, [...args, "--scope", A]);
      expect([run.status, run.stdout, run.changed], args.join()).toEqual([2, "", []]);
    }
    expect(starts(t)).toEqual([]);
  }, 60_000);

  it("[INV-12] CI refuses before the selection is looked at", () => {
    const t = setup();
    for (const command of ["analyze", "propose", "link", "init", "apply"]) {
      const run = cli(t, [command, "--scope", "packages/none"], { env: { CI: "true" } });
      expect([run.status, run.stdout, run.changed]).toEqual([2, "", []]);
      expect(run.stderr).toContain("not available in CI");
      expect(run.stderr).not.toContain("--scope");
    }
    expect(starts(t)).toEqual([]);
  });

  it("[INV-19] propose reads and writes only the selected directory, and binds its draft to it", () => {
    const t = setup({ files: { [`${A}/${REGISTRY}`]: registry("a").replace("a ships an order only when it is paid.", "An order ships only when it is paid.") }, scenario: { default: "ok-init" } });
    const run = cli(t, ["propose", "--scope", A]);
    expect([run.status, run.changed]).toEqual([0, [`${A}/${RULES}`]]);
    expect(starts(t)).toMatchObject([{ cwd: t.a, stdin: `${prompt("candidates-v3")}\n${prompt("skip-registry-v1")}\n${prompt("scope-v1")}` }]);
    const draft = inRepo(t, `${A}/${RULES}`);
    const data = parse(draft);
    expect(data.draftScope).toBe(A);
    // Ids follow a's registry, and a's covered statement is dropped.
    expect(data.rules.map((r: { id: string }) => r.id)).toEqual(["INV-03", "INV-04", "INV-05"]);
    expect(run.stderr).toContain("same statement as INV-01 in invariants.yaml; dropped");
    expect(draft).toContain(`prompt ${hex("candidates-v3")}+${hex("skip-registry-v1")}+scope-v1.`);
    for (const text of [draft, run.stdout]) expect(text).toContain("keep the draftScope line, then run: invariantly apply --scope packages/a");

    const again = cli(t, ["propose", "--scope", "."], { cwd: t.a });
    expect([again.status, again.stdout, again.changed]).toEqual([2, "", []]);
    expect(again.stderr).toContain("invariantly apply --scope .");
  });

  it("[INV-21] link needs the directory's own registry and keeps only tests found below it", () => {
    const t = setup({ scenario: { links: "ok-init-link" } });
    const run = cli(t, ["link", "--scope", A, "--json"]);
    expect([run.status, run.changed]).toEqual([0, [`${A}/${LINKS}`]]);
    expect(starts(t)).toMatchObject([{ cwd: t.a, argv: [...RUN_ARGS_LINKS], stdin: `${LINK_TASK}Target rules: INV-02\n` }]);
    expect(JSON.parse(run.stdout)).toMatchObject({ promptVersion: `${hex("link-v1")}+scope-v1`, targets: ["INV-02"], links: [{ id: "INV-02", test: "tests/orders.test.ts::orders > rejects a negative amount" }] });
    expect(parse(inRepo(t, `${A}/${LINKS}`))).toMatchObject({ draftScope: A, links: [{ id: "INV-02" }] });

    const none = setup({ files: noRegistryInA });
    const missing = cli(none, ["link", "--scope", A]);
    expect([missing.status, missing.stdout, missing.changed, starts(none)]).toEqual([2, "", [], []]);
    expect(missing.stderr).toContain("no invariants.yaml in packages/a");
  });

  it("[INV-34] propose and link refuse a registry that is a link to a sibling, without reading it or starting an agent", () => {
    for (const command of ["propose", "link", "apply"]) {
      const t = setup({ files: { ...noRegistryInA, [`packages/b/${REGISTRY}`]: registry("SENTINEL-b"), [`${A}/${RULES}`]: command === "apply" ? rulesDraft("INV-09", "New.") : null } });
      symlinkSync(join(t.b, REGISTRY), join(t.a, REGISTRY));
      const run = cli(t, [command, "--scope", A]);
      expect([run.status, run.stdout, run.changed, starts(t)], command).toEqual([2, "", [], []]);
      expect(run.stderr).toMatch(/symbolic link/);
      expect(run.stderr).not.toContain("SENTINEL");
    }
  });

  it("[INV-26] init gives only the selected directory a registry, below a root that has one, and check accepts it by filename", () => {
    const t = setup({ files: noRegistryInA, scenario: { default: "ok-init", links: "ok-init-link" } });
    const run = cli(t, ["init", "--scope", A]);
    expect([run.status, run.changed]).toEqual([0, [`${A}/${REGISTRY}`]]);
    // Ids start above a's own marker [INV-01], whatever the root and b use.
    const data = parse(inRepo(t, `${A}/${REGISTRY}`));
    expect(data.rules.map((r: { id: string }) => r.id)).toEqual(["INV-02", "INV-03", "INV-04", "INV-05"]);
    expect(data).not.toHaveProperty("draftScope");
    expect(JSON.stringify(data)).not.toContain("approved");
    // The same scoped texts as the standalone commands.
    expect(starts(t).map(({ cwd, stdin }) => ({ cwd, stdin }))).toEqual([{ cwd: t.a, stdin: CANDIDATES_TASK }, { cwd: t.a, stdin: `${LINK_TASK}Target rules: INV-02, INV-03, INV-04, INV-05\n` }]);
    expect(run.stdout).toContain("Next: npx @invariantly/cli check packages/a/invariants.yaml");
    const check = cli(t, ["check", `${A}/${REGISTRY}`]);
    expect(check.stderr).not.toContain("linked test not found");
    expect(check.stderr).toContain("marker [INV-01] names no rule");

    const again = cli(t, ["init", "--scope", A]);
    expect([again.status, again.stdout, again.changed]).toEqual([2, "", []]);
    expect(again.stderr).toContain("invariantly propose --scope packages/a");
  });

  it("[INV-27] a scoped init whose link step fails keeps the rules, exits 0 and recommends the scoped commands", () => {
    const t = setup({ files: noRegistryInA, scenario: { default: "ok-init", links: "crash" } });
    const run = cli(t, ["init", "--scope", A]);
    expect([run.status, run.changed]).toEqual([0, [`${A}/${REGISTRY}`]]);
    expect(run.stderr).toContain("Next: invariantly link --scope packages/a, then, after you reviewed its draft, invariantly apply --scope packages/a");

    const leftover = setup({ files: { ...noRegistryInA, [`${A}/.invariants.yaml.init.tmp`]: "", ".invariants.yaml.init.tmp": "" } });
    expect([cli(leftover, ["init", "--scope", A]).status, starts(leftover)]).toEqual([2, []]);
  });

  it("[INV-34] a nested checkout below the selected directory follows ordinary discovery: no pruning", () => {
    const t = setup({ files: { [`${A}/vendor/dep/.git/objects/x`]: "", [`${A}/vendor/dep/tests/dep.test.ts`]: 'import { it } from "vitest";\nit("[INV-40] dep", () => {});\n' } });
    expect(cli(t, ["check", `${A}/${REGISTRY}`]).stderr).toContain("vendor/dep/tests/dep.test.ts:2  marker [INV-40]");
  });
});

describe("the commands a scoped failure recommends", () => {
  it("[INV-34] init without a usable candidate names the scoped commands and registry", () => {
    const t = setup({ files: noRegistryInA, scenario: { default: "ok" } });
    const run = cli(t, ["init", "--scope", A]);
    expect([run.status, run.changed], run.stderr).toEqual([1, []]);
    expect(run.stderr).toContain("Write a first rule by hand in packages/a/invariants.yaml (see docs/format.md), then use invariantly link --scope packages/a and invariantly apply --scope packages/a.");
  });

  it("[INV-34] a path with two spaces is quoted as it is, so each command can be pasted", () => {
    const dir = "packages/with  two";
    const t = setup({ files: { [`${dir}/${REGISTRY}`]: "version: 0\nrules: []\n", [`${dir}/d.yaml`]: rulesDraft("INV-01", "New.") } });
    for (const args of [["propose"], ["link"], ["apply", `${dir}/d.yaml`]]) {
      const run = cli(t, [...args, "--scope", dir]);
      expect([run.status, run.changed]).toEqual([2, []]);
      expect(run.stderr, args[0]).toContain(`invariantly validate '${dir}/${REGISTRY}'`);
      if (args[0] === "apply") expect(run.stderr).toContain(`invariantly apply '${dir}/d.yaml' --scope '${dir}'`);
    }
  });
});

describe("a directory replaced while a command runs", () => {
  const swapAfter = (t: Setup) => {
    renameSync(t.a, join(t.repo, "packages", "moved"));
    symlinkSync(t.b, t.a);
  };
  const fakeRunner = (t: Setup, onStart: (n: number) => void) => {
    let n = 0;
    return {
      env: { PATH: join(t.root, "bin"), HOME: join(t.root, "home"), INVARIANTLY_TEST_ROOT: t.root } as Record<string, string>,
      probe: { platform: process.platform, statExecutable: async (p: string) => existsSync(p), runVersion: async () => ({ ok: true as const, stdout: "2.0.0 (Claude Code)\n" }) },
      onStart: () => onStart(++n),
    };
  };

  it("[INV-19] propose writes nothing and cleans up nothing through the replaced path", async () => {
    const t = setup({ files: { [`packages/b/${REGISTRY}`]: null } });
    const before = snapshot(t.b);
    const stderr: string[] = [];
    const seams = fakeRunner(t, () => swapAfter(t));
    writeFileSync(join(t.root, "fake", "scenario.json"), JSON.stringify({ default: "ok-init" }));
    const result = await propose(t.repo, { json: false, schema, scope: t.a }, {
      env: seams.env, probe: seams.probe, stderr: (l) => stderr.push(l),
      spawner: ((path, args, options) => { const child = spawn(path, args as string[], options); child.on("exit", seams.onStart); return child; }) as typeof spawn as never,
    });
    expect(result).toEqual({ exitCode: 2, stdout: [] });
    expect(stderr.join("\n")).toContain("the selected directory was replaced");
    expect(snapshot(t.b)).toEqual(before);
    expect(existsSync(join(t.repo, "packages", "moved", RULES))).toBe(false);
  });

  it("[INV-26] init writes nothing before its first write, and afterwards keeps the rules with a warning", async () => {
    for (const swapOn of [1, 2]) {
      const t = setup({ files: { ...noRegistryInA, [`packages/b/${REGISTRY}`]: null }, scenario: { default: "ok-init", links: "ok-init-link" } });
      const before = snapshot(t.b);
      const stderr: string[] = [];
      const seams = fakeRunner(t, (n) => { if (n === swapOn) swapAfter(t); });
      const result = await init(t.repo, { schema, scope: t.a }, {
        env: seams.env, probe: seams.probe, stderr: (l) => stderr.push(l),
        spawner: ((path, args, options) => { const child = spawn(path, args as string[], options); child.on("exit", seams.onStart); return child; }) as typeof spawn as never,
      });
      expect(result.exitCode, stderr.join("\n")).toBe(swapOn === 1 ? 2 : 0);
      expect(stderr.join("\n")).toContain("the selected directory was replaced");
      expect(snapshot(t.b)).toEqual(before);
      const moved = join(t.repo, "packages", "moved", REGISTRY);
      expect(existsSync(moved)).toBe(swapOn === 2);
      if (swapOn === 2) expect(readFileSync(moved, "utf8")).not.toContain("tests:");
    }
  });

  it("[INV-24] apply replaces nothing, keeps the draft, and leaves its temporary file rather than clean up elsewhere", async () => {
    const t = setup({ files: { [`${A}/${RULES}`]: rulesDraft("INV-03", "New.", A) } });
    const before = snapshot(t.b);
    const stderr: string[] = [];
    let swapped = false;
    const result = await apply(undefined, { schema, scope: t.a }, {
      env: {}, cwd: t.repo, stderr: (l) => stderr.push(l),
      fs: { open: async (p, flags, mode) => { const handle = await fsp.open(p, flags, mode); return { write: (b, o, n) => handle.write(b, o, n), chmod: (m) => handle.chmod(m), sync: async () => { await handle.sync(); swapAfter(t); swapped = true; }, stat: () => handle.stat(), close: () => handle.close() }; } },
    });
    expect([result, swapped]).toEqual([{ exitCode: 2, stdout: [] }, true]);
    expect(snapshot(t.b)).toEqual(before);
    const moved = snapshot(join(t.repo, "packages", "moved"));
    expect(moved[REGISTRY]).toBe(registry("a"));
    expect(moved[RULES]).toBe(rulesDraft("INV-03", "New.", A));
    const said = stderr.join("\n");
    expect(said).toContain("✖ apply: packages/a was replaced while apply ran; nothing was written");
    expect(moved).toHaveProperty([".invariants.yaml.apply.tmp"]);
    expect(said).toContain(".invariants.yaml.apply.tmp was left behind in the directory that was replaced");
    expect(said).not.toContain("invariants.yaml changed");
  });

  it("[INV-34] analyze exits 2 without candidates when the directory was replaced while the agent ran", async () => {
    const t = setup({ scenario: { default: "ok-sourced" } });
    const stderr: string[] = [];
    const seams = fakeRunner(t, () => swapAfter(t));
    const result = await analyze(t.repo, { json: false, scope: t.a }, {
      env: seams.env, probe: seams.probe, stderr: (l) => stderr.push(l),
      spawner: ((path, args, options) => { const child = spawn(path, args as string[], options); child.on("exit", seams.onStart); return child; }) as typeof spawn as never,
    });
    expect(result).toEqual({ exitCode: 2, stdout: [] });
    expect(stderr.join("\n")).toContain("packages/a was replaced while analyze ran");
  });
});

describe("the local runner on a selected directory", () => {
  const script: Script = (request, i) => {
    if (isFinal(request)) return finalAnswer([CANDIDATE, { ...CANDIDATE, statement: "Outside.", source: "../b/README.md" }]);
    return i === 0
      ? toolCalls([
          { name: "read_file", args: { path: "README.md" }, id: "c1" },
          { name: "read_file", args: { path: "../b/README.md" }, id: "c2" },
          { name: "search", args: { query: "SENTINEL" }, id: "c3" },
          { name: "list_files", args: { depth: 4 }, id: "c4" },
        ])
      : i === 1 ? toolCalls([{ name: "list_files", args: { path: "../.." }, id: "c5" }])
      : text("ready");
  };
  async function run(t: Setup, options: { passes?: string; planOnly?: boolean; json?: boolean; scope?: string; context?: string }) {
    const server = await startFakeServer(script);
    servers.push(server);
    const stderr: string[] = [];
    const { passes, planOnly, scope = t.a, context } = options;
    const result = await analyze(t.repo, { json: options.json === true, scope, local: { endpoint: server.url, model: "test-model", ...(context ? { context } : {}) }, ...(passes ? { passes } : {}), ...(planOnly ? { planOnly } : {}) }, { env: { INVARIANTLY_LOCAL_API_KEY: "sentinel-scope-key" }, now: () => 0, stderr: (l) => stderr.push(l) });
    return { ...result, stderr: stderr.join("\n"), server };
  }

  it("[INV-31] its tools see the directory only, the instruction follows the base prompt, and the versions keep their order", async () => {
    const t = setup();
    const r = await run(t, { json: true });
    expect(r.exitCode, r.stderr).toBe(0);
    const first = r.server.requests[0]!.body.messages;
    expect(first[1]).toEqual({ role: "user", content: CANDIDATES_TASK });
    const sent = r.server.requests.map((q) => q.raw).join("\n");
    expect(sent).not.toMatch(/SENTINEL-|only-b|packages\/|sentinel-scope-key/);
    const results = r.server.requests[1]!.body.messages.filter((m: { role: string }) => m.role === "tool").map((m: { content: string }) => m.content);
    expect(results[0]).toContain("1: # a");
    expect(results[1]).toContain("refused (outside the work tree)");
    expect(results[2]).toContain("(no matches)");
    expect(results[3]).toContain("tests/orders.test.ts");
    const second = r.server.requests[2]!.body.messages.filter((m: { role: string }) => m.role === "tool").map((m: { content: string }) => m.content);
    expect(second.at(-1)).toContain("refused (outside the work tree)");
    const doc = JSON.parse(r.stdout.join("\n"));
    expect(doc.promptVersion).toBe(`${hex("candidates-v3")}+scope-v1+${hex("local-system-v3")}`);
    expect(doc.candidates).toHaveLength(1);
    expect(doc.warnings.join("\n")).toContain("source-outside");
    expect(r.stderr).toContain("Selected directory: packages/a (--scope)");
    expect(r.stderr).toContain("own tools refuse every path outside it");
    expect(r.stderr).not.toContain("installed CLI");
  });

  it("[INV-33] the plan depends on the directory alone: sibling changes keep paths, skips and hash, and every pass stays inside", async () => {
    const t = setup({ files: { [`${A}/pnpm-lock.yaml`]: "x\n", [`${A}/.cache/x.ts`]: "x\n" } });
    const plan = async () => {
      const r = await run(t, { passes: "3", planOnly: true });
      expect([r.exitCode, r.server.connections()], r.stderr).toEqual([0, 0]);
      return r.stdout;
    };
    const first = await plan();
    expect(first[0]).toMatch(/^plan-v1\+[0-9a-f]{12}: 3 passes for 5 files/);
    expect(first.join("\n")).toContain("skipped: 1 lockfile; directories not entered: .cache");
    expect(first.join("\n")).not.toMatch(/packages|only-b/);
    writeFileSync(join(t.b, "new.md"), "x".repeat(5000));
    writeFileSync(join(t.repo, "package-lock.json"), "{}");
    expect(await plan()).toEqual(first);
    writeFileSync(join(t.a, "new.md"), "# new\n");
    expect((await plan())[0]).not.toBe(first[0]);

    const r = await run(t, { passes: "3", json: true });
    expect(r.exitCode, r.stderr).toBe(0);
    const doc = JSON.parse(r.stdout.join("\n"));
    expect(doc.promptVersion).toMatch(new RegExp(`^${`${hex("candidates-v3")}+scope-v1+${hex("local-system-v3")}+${hex("local-pass-v1")}`.replace(/\+/g, "\\+")}\\+plan-v1\\+[0-9a-f]{12}$`));
    expect(doc.warnings.join("\n")).toContain("source-outside");
    expect(r.server.requests.map((q) => q.raw).join("\n")).not.toMatch(/SENTINEL-|only-b|packages\//);
  });

  it("[INV-33] --plan-only with a scope needs no endpoint and opens no connection from the built CLI; --json stays refused", () => {
    const t = setup();
    const trace = join(t.root, "net.jsonl");
    writeFileSync(trace, "");
    const run = cli(t, ["analyze", "--scope", A, "--runner", "local", "--passes", "2", "--plan-only"], { node: ["--import", netPreload], env: { INVARIANTLY_NET_TRACE: trace } });
    expect([run.status, run.changed, readFileSync(trace, "utf8"), starts(t)]).toEqual([0, [], "", []]);
    expect(run.stdout).toMatch(/^plan-v1\+/);
    expect(cli(t, ["analyze", "--scope", A, "--runner", "local", "--passes", "2", "--plan-only", "--json"]).status).toBe(2);
  });

  it("[INV-34] the instruction counts in the read budget", async () => {
    const t = setup();
    const budget = async (scope: string) => Number(/about (\d+) KiB/.exec((await run(t, { scope })).stderr)![1]) * 1024;
    const { planJob, loadSystemPrompt } = await import("../dist/local-runner.js");
    const system = await loadSystemPrompt();
    const planned = (p: string) => { const r = planJob({ prompt: p }, "candidates", system, 32768); if (!r.ok) throw new Error(); return r.plan.budget; };
    expect(planned(CANDIDATES_TASK)).toBeLessThan(planned(prompt("candidates-v3")));
    expect(await budget(t.a)).toBe(Math.floor(planned(CANDIDATES_TASK) / 1024) * 1024);
    expect(await budget(t.repo)).toBe(Math.floor(planned(prompt("candidates-v3")) / 1024) * 1024);
  });
});

describe("apply on a selected directory", () => {
  const NEW_TEST = "tests/orders.test.ts::orders > ships only paid orders";

  it("[INV-24] merges both reviewed drafts, rules first, in one write, and leaves the root and the same-id sibling byte-identical", () => {
    for (const [args, at] of [[["apply", "--scope", A], "."], [["apply", "--scope", "."], A], [["apply", "--scope", "../a"], "packages/b"]] as const) {
      const t = setup({ files: { [`${A}/${RULES}`]: rulesDraft("INV-03", "A refund is capped.", A), [`${A}/${LINKS}`]: linksDraft("INV-03", NEW_TEST, A) } });
      const run = cli(t, [...args], { cwd: join(t.repo, at) });
      expect(run.status, run.stderr).toBe(0);
      expect(run.changed).toEqual([`${A}/${LINKS}`, `${A}/${RULES}`, `${A}/${REGISTRY}`].sort());
      const merged = inRepo(t, `${A}/${REGISTRY}`);
      expect(parse(merged).rules[2]).toMatchObject({ id: "INV-03", status: "proposed", tests: [NEW_TEST] });
      expect(merged).not.toContain("draftScope");
      expect(merged.startsWith("# Registry of a.\n")).toBe(true);
      expect(existsSync(join(t.a, RULES)) || existsSync(join(t.a, LINKS)) || existsSync(join(t.a, ".invariants.yaml.apply.tmp"))).toBe(false);
    }
  });

  it("[INV-24] each draft alone, a named descendant, a hand-written draft without a binding, and a first registry", () => {
    const cases: Array<[Record<string, string | null>, string[], string[]]> = [
      [{ [`${A}/${RULES}`]: rulesDraft("INV-03", "New.", A) }, [], [RULES, REGISTRY]],
      [{ [`${A}/${LINKS}`]: linksDraft("INV-02", NEW_TEST, A) }, [], [LINKS, REGISTRY]],
      [{ [`${A}/drafts/mine.yaml`]: rulesDraft("INV-03", "New.", A) }, [`${A}/drafts/mine.yaml`], ["drafts/mine.yaml", REGISTRY]],
      [{ [`${A}/${RULES}`]: rulesDraft("INV-03", "New.") }, [], [RULES, REGISTRY]],
      [{ ...noRegistryInA, [`${A}/${RULES}`]: rulesDraft("INV-01", "New.", A) }, [], [RULES, REGISTRY]],
    ];
    for (const [files, named, changed] of cases) {
      const t = setup({ files });
      const run = cli(t, ["apply", ...named, "--scope", A]);
      expect(run.status, run.stderr).toBe(0);
      expect(run.changed).toEqual(changed.map((f) => `${A}/${f}`).sort());
      expect(inRepo(t, `${A}/${REGISTRY}`)).not.toContain("draftScope");
      expect(run.stdout).toContain("Next: npx @invariantly/cli check packages/a/invariants.yaml");
    }
  });

  it("[INV-25] the drafts propose and link generate are refused for any other target, also renamed, copied to the root, or without comments", () => {
    const t = setup({ scenario: { default: "ok-init", links: "ok-init-link" } });
    expect(cli(t, ["propose", "--scope", A]).status).toBe(0);
    expect(cli(t, ["link", "--scope", A]).status).toBe(0);
    for (const name of [RULES, LINKS]) {
      const bytes = inRepo(t, `${A}/${name}`);
      const bare = bytes.split("\n").filter((l) => !l.trimStart().startsWith("#")).join("\n");
      for (const text of [bytes, bare]) {
        const copies = setup({ files: { [name]: text, "renamed.yaml": text, [`packages/b/${name}`]: text, [`${A}/${name}`]: text } });
        const runs: Array<[string[], string]> = [
          [["apply"], "the work-tree root"],
          [["apply", "renamed.yaml"], "the work-tree root"],
          [["apply", "--scope", "."], "the work-tree root"],
          [["apply", `${A}/${name}`], "the work-tree root"],
          [["apply", "--scope", "packages/b"], "packages/b"],
          [["apply", `packages/b/${name}`, "--scope", "packages/b"], "packages/b"],
        ];
        for (const [args, target] of runs) {
          const run = cli(copies, args);
          expect([run.status, run.stdout, run.changed], args.join(" ")).toEqual([1, "", []]);
          expect(run.stderr).toContain(`was generated for packages/a, not for ${target}; nothing was written`);
          expect(run.stderr).toContain("invariantly apply --scope packages/a");
          expect(run.stderr).not.toContain("--scope packages/b");
        }
        // A named draft outside the selection is refused earlier, as a usage error.
        expect(cli(copies, ["apply", "renamed.yaml", "--scope", A])).toMatchObject({ status: 2, stdout: "", changed: [] });
      }
    }
    // And the pair merges where it belongs.
    const run = cli(t, ["apply", "--scope", A]);
    expect([run.status, run.changed], run.stderr).toEqual([0, [`${A}/${LINKS}`, `${A}/${RULES}`, `${A}/${REGISTRY}`].sort()]);
  }, 60_000);

  it("[INV-25] a malformed, repeated or root-targeted binding is a draft error, with or without --scope, and refuses the whole batch", () => {
    const body = rulesDraft("INV-03", "New.").replace("# reviewed\n", "");
    for (const line of ["draftScope: 3", "draftScope: [packages/a]", "draftScope:", "draftScope: .", 'draftScope: ""', "draftScope: /packages/a", "draftScope: packages/../packages/a", "draftScope: .git", "draftScope: packages/a\ndraftScope: packages/a", "draftScope: packages/a\n---\na: 1\n---"]) {
      const t = setup({ files: { [`${A}/${RULES}`]: `${line}\n${body}`, [`${A}/${LINKS}`]: linksDraft("INV-02", NEW_TEST, A), [RULES]: `${line}\n${body}` } });
      for (const args of [["apply", "--scope", A], ["apply"]]) {
        const run = cli(t, args);
        expect([run.status, run.stdout, run.changed], `${line} ${args.join(" ")}`).toEqual([1, "", []]);
        expect(run.stderr, line).toContain("unusable draftScope line");
      }
    }
    // Any other spelling of the key fails closed as an unknown key.
    const t = setup({ files: { [`${A}/${RULES}`]: `"draft\\x53cope": packages/b\n${body}` } });
    expect(cli(t, ["apply", "--scope", A])).toMatchObject({ status: 1, stdout: "", changed: [] });
  }, 60_000);

  it("[INV-24] refuses outside, linked and non-regular drafts and a leftover temporary file before any write", () => {
    const t = setup({ files: { "draft.yaml": rulesDraft("INV-03", "New."), "packages/ab/d.yaml": rulesDraft("INV-03", "New."), [`${A}/sub/d.yaml`]: rulesDraft("INV-03", "New.") } });
    symlinkSync(join(t.repo, "draft.yaml"), join(t.a, RULES));
    symlinkSync(join(t.a, "sub"), join(t.a, "link"));
    const refuse = (args: string[], reason: RegExp) => {
      const run = cli(t, ["apply", ...args, "--scope", A]);
      expect([run.status, run.stdout, run.changed], args.join()).toEqual([2, "", []]);
      expect(run.stderr, args.join()).toMatch(reason);
    };
    refuse([], /symbolic link/);
    refuse(["draft.yaml"], /outside packages\/a/);
    refuse(["packages/ab/d.yaml"], /outside packages\/a/);
    refuse([`${A}/link/d.yaml`], /symbolic link/);
    refuse([`${A}/link/../sub/d.yaml`], /symbolic link/);
    refuse([`${A}/sub`], /not a regular file/);
    refuse([`${A}/none.yaml`], /does not exist/);
    refuse([`${A}/${REGISTRY}`], /registry itself/);
    writeFileSync(join(t.a, ".invariants.yaml.apply.tmp"), "");
    refuse([`${A}/sub/d.yaml`], /left by an interrupted apply[\s\S]*To try again: invariantly apply packages\/a\/sub\/d\.yaml --scope packages\/a/);
    // Never the parent's drafts.
    const parent = setup({ files: { [RULES]: rulesDraft("INV-03", "New.") } });
    const run = cli(parent, ["apply", "--scope", A]);
    expect([run.status, run.changed]).toEqual([2, []]);
    expect(run.stderr).toContain("no draft found in packages/a");
  });

  it("[INV-24] a link that matches only a sibling or the root, or an invalid second draft, commits neither draft", () => {
    for (const second of [linksDraft("INV-03", "tests/only-b.test.ts::only in b", A), linksDraft("INV-03", "tests/root.test.ts::orders > only at the root", A), linksDraft("INV-03", "packages/a/tests/orders.test.ts::orders > ships only paid orders", A), linksDraft("INV-77", NEW_TEST, A), linksDraft("INV-02", NEW_TEST, "packages/b")]) {
      const t = setup({ files: { [`${A}/${RULES}`]: rulesDraft("INV-03", "New.", A), [`${A}/${LINKS}`]: second } });
      const run = cli(t, ["apply", "--scope", A]);
      expect([run.status, run.stdout, run.changed], second).toEqual([1, "", []]);
    }
  });

  it("[INV-24] a registry or draft replaced while apply runs is not used, and nothing is deleted", async () => {
    for (const name of [REGISTRY, RULES]) {
      const t = setup({ files: { [`${A}/${RULES}`]: rulesDraft("INV-03", "New.", A) } });
      const target = join(t.a, name);
      const stderr: string[] = [];
      const result = await apply(undefined, { schema, scope: A }, { env: {}, cwd: t.repo, stderr: (l) => stderr.push(l), fs: { open: async (p, flags, mode) => {
        // The same bytes behind a link: identity, not only content, decides.
        renameSync(target, `${target}.real`);
        symlinkSync(`${target}.real`, target);
        return fsp.open(p, flags, mode);
      } } });
      expect(result, name).toEqual({ exitCode: 2, stdout: [] });
      expect(stderr.join("\n")).toMatch(/changed while apply ran/);
      expect(readFileSync(join(t.a, REGISTRY), "utf8")).toBe(registry("a"));
      expect(existsSync(join(t.a, ".invariants.yaml.apply.tmp"))).toBe(false);
      expect(existsSync(join(t.a, RULES))).toBe(true);
    }
  });
});

describe("several registries with the ordinary commands", () => {
  it("[INV-34] one check per package is independent; a parent's check still sees a child's markers", () => {
    const t = setup({ files: { "packages/b/tests/orders.test.ts": ORDERS_TEST.replace("[INV-01]", "[INV-07]") } });
    const a = cli(t, ["check", `${A}/${REGISTRY}`, "--json"]);
    expect(JSON.parse(a.stdout)).toMatchObject({ untested: [{ id: "INV-02" }], unknownMarkers: [] });
    expect(JSON.parse(cli(t, ["check", `packages/b/${REGISTRY}`, "--json"]).stdout)).toMatchObject({ unknownMarkers: [{ id: "INV-07", file: "tests/orders.test.ts" }] });
    // The root has no [INV-01] test of its own; a's marker covers it, as the docs warn.
    const root = JSON.parse(cli(t, ["check", "--json"]).stdout);
    expect(root.untested).toMatchObject([{ id: "INV-02", skipped: 0 }]);
    expect(root.unknownMarkers).toMatchObject([{ id: "INV-07", file: "packages/b/tests/orders.test.ts" }]);
  });

  const git = (repo: string, ...args: string[]) => {
    const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "-c", "gc.auto=0", "-c", "maintenance.auto=false", ...args], { cwd: repo, encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
  };

  it("[INV-34] check --base, reports with a package root, and stamp work per package by filename", () => {
    const t = setup({ files: { [`${A}/${REGISTRY}`]: registry("a").replace(/ {2}- id: INV-02[\s\S]*status: proposed\n/, "") } });
    // A real git repository: --base and stamp read commits.
    renameSync(join(t.repo, ".git"), join(t.root, "old-git"));
    git(t.repo, "init", "-q", "-b", "main");
    git(t.repo, "add", "-A");
    git(t.repo, "commit", "-qm", "base");
    git(t.repo, "checkout", "-qb", "work");
    writeFileSync(join(t.a, "src", "a.ts"), "export const a = 2;\n");
    git(t.repo, "commit", "-qam", "change a");
    const base = (p: string) => JSON.parse(cli(t, ["check", `packages/${p}/${REGISTRY}`, "--base", "main", "--json"]).stdout).contractChange;
    expect(base("a")).toMatchObject({ changed: true, reasons: [{ kind: "contract-path" }] });
    expect(base("b")).toMatchObject({ changed: false });

    const report = (file: string) => JSON.stringify({ startTime: Date.now() + 5_000, testResults: [{ name: file, assertionResults: [{ ancestorTitles: ["orders"], title: "[INV-01] is paid", fullName: "orders [INV-01] is paid", status: "passed" }] }] });
    writeFileSync(join(t.repo, "a.json"), report("/ci/tree/packages/a/tests/orders.test.ts"));
    const check = (...args: string[]) => cli(t, ["check", `${A}/${REGISTRY}`, ...args]);
    const mapped = check("--report", "a.json", "--report-root", "/ci/tree/packages/a", "--require-execution");
    expect(mapped.status, mapped.stderr).toBe(0);
    const stamped = cli(t, ["stamp", "a.json"]);
    expect([stamped.status, stamped.changed], stamped.stderr).toEqual([0, ["a.json.provenance.json"]]);
    for (const [count, status] of [[32, 0], [33, 2]] as const) {
      const run = check(...Array.from({ length: count }, () => ["--report", "a.json"]).flat(), "--report-root", "/ci/tree/packages/a");
      expect(run.status, run.stderr).toBe(status);
    }
  });
});
