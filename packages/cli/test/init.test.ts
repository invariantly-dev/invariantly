import type { ChildProcess, SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import type { Candidate } from "../src/candidates.js";
import type { Probe } from "../src/doctor.js";
import { checkRegistry, init, INIT_FLAGS, INIT_TEMP_NAME, leadingComment, MESSAGES, withHeader, type InitDeps, type InitFs, type InitHandle } from "../src/init.js";
import { buildDraft, MESSAGES as PROPOSE, type DraftData } from "../src/propose.js";

// Unit tests of `init` with a fake probe, an in-memory spawner and file-system seams: no process
// is ever started. Every run sets all three runner seams, so a test can never fall back to the real
// probe or `spawn`. The spawner answers a candidates job and a links job differently (by the
// `--json-schema` argument). These tests cover the failures after the first write that the
// boundary tests cannot cause through the real CLI: a failed temporary write, a failed rename and a
// merged registry that fails validation (Q4), and a failed first write.

const SCHEMA = JSON.parse(readFileSync(new URL("../../../schema/invariants.v0.schema.json", import.meta.url), "utf8")) as object;
const CLAUDE = "/fake/bin/claude";
const PROMPTS = { candidates: new URL("../prompts/candidates-v3.md", import.meta.url), link: new URL("../prompts/link-v1.md", import.meta.url) };
const ORDERS_TEST = `import { describe, it } from "vitest";\n\ndescribe("orders", () => {\n  it("ships only paid orders", () => {});\n  it("rejects a negative amount", () => {});\n});\n`;

const candidate = (statement: string, sourceKind: Candidate["sourceKind"] = "documented"): Candidate => ({
  statement,
  source: "README.md",
  sourceKind,
  evidence: ["README.md:1 quoted"],
  rationale: "Users rely on it.",
  lens: "7",
});
const CANDIDATES = [candidate("An order ships only when it is paid."), candidate("A negative amount is rejected.", "code-only")];
const LINKS = [
  { id: "INV-01", test: "tests/orders.test.ts::orders > ships only paid orders", reason: "It asserts the promise." },
  { id: "INV-02", test: "tests/orders.test.ts::orders > rejects a negative amount", reason: "It asserts the promise." },
];

const probe: Probe = {
  platform: "linux",
  statExecutable: async (path) => path === CLAUDE,
  runVersion: async () => ({ ok: true, stdout: "2.1.211 (Claude Code)\n" }),
};

class FakeChild extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  kill() {
    return true;
  }
}

/** Answers a candidates job with `candidates`, a links job with `links` (or a non-JSON output when `links` is "garbage"). */
function spawner(candidates: Candidate[], links: object[] | "garbage") {
  const jobs: string[] = [];
  const spawn = (_path: string, args: readonly string[], _options: SpawnOptions) => {
    const child = new FakeChild();
    const isLinks = String(args[args.indexOf("--json-schema") + 1]).includes('"links"');
    jobs.push(isLinks ? "links" : "candidates");
    child.stdin.on("finish", () =>
      setImmediate(() => {
        const out = isLinks && links === "garbage" ? "hello" : JSON.stringify({ type: "result", is_error: false, result: "done", permission_denials: [], structured_output: isLinks ? { links } : { candidates } });
        child.stdout.end(out);
        child.stderr.end("");
        setImmediate(() => child.emit("exit", 0, null));
      }),
    );
    return child as unknown as ChildProcess;
  };
  return { spawn, jobs };
}

function repo() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "invariantly-init-unit-")));
  mkdirSync(join(root, ".git", "objects"), { recursive: true });
  mkdirSync(join(root, "tests"));
  writeFileSync(join(root, "README.md"), "# demo\n");
  writeFileSync(join(root, "tests", "orders.test.ts"), ORDERS_TEST);
  return root;
}

async function run(root: string, deps: Partial<InitDeps> = {}, links: object[] | "garbage" = LINKS) {
  const stderr: string[] = [];
  const s = spawner(CANDIDATES, links);
  const result = await init(root, { schema: SCHEMA }, { env: { PATH: "/fake/bin" }, probe, spawner: s.spawn, stderr: (l) => stderr.push(l), onInterrupt: () => () => {}, promptUrls: PROMPTS, ...deps });
  return { ...result, stderr, jobs: s.jobs };
}

const rules = (root: string) => (parse(readFileSync(join(root, "invariants.yaml"), "utf8")) as { rules: Array<Record<string, unknown>> }).rules;
const files = (root: string) => readdirSync(root).filter((n) => n !== ".git").sort();

describe("init (unit)", () => {
  it("[INV-26] writes the rules, then the verified links through the shared merge; statuses from the source kind, none approved", async () => {
    const root = repo();
    const r = await run(root);
    expect(r.exitCode, r.stderr.join("\n")).toBe(0);
    expect(r.jobs).toEqual(["candidates", "links"]);
    expect(rules(root).map((x) => [x.id, x.status, x.tests])).toEqual([
      ["INV-01", "proposed", ["tests/orders.test.ts::orders > ships only paid orders"]],
      ["INV-02", "to-confirm", ["tests/orders.test.ts::orders > rejects a negative amount"]],
    ]);
    expect(files(root)).toEqual(["README.md", "invariants.yaml", "tests"]);
  });

  it("[INV-26] a failed temporary write deletes only the temporary file and leaves the rules-only registry: exit 0 with the warning (Q4)", async () => {
    const root = repo();
    const fs: Partial<InitFs> = {
      open: async (path, flags, mode) => {
        const handle = (await open(path, flags, mode)) as unknown as InitHandle;
        if (!path.endsWith(INIT_TEMP_NAME)) return handle;
        return { ...handle, write: async () => Promise.reject(Object.assign(new Error("disk full"), { code: "ENOSPC" })), stat: () => handle.stat(), close: () => handle.close(), sync: () => handle.sync() };
      },
    };
    const r = await run(root, { fs });
    expect(r.exitCode).toBe(0);
    expect(r.stderr).toContain(`⚠ link step failed (writing ${INIT_TEMP_NAME} failed: ENOSPC): no test is linked`);
    expect(rules(root).every((x) => x.tests === undefined)).toBe(true);
    expect(files(root)).toEqual(["README.md", "invariants.yaml", "tests"]);
    expect(r.stdout).toContain("✔ invariants.yaml written: 2 rules (INV-01 to INV-02): 1 proposed, 1 to-confirm, none approved");
  });

  it("[INV-26] a failed rename (EPERM) leaves the rules-only registry byte-identical and removes the temporary file: exit 0 with the warning", async () => {
    const root = repo();
    let rulesOnly: Buffer | undefined;
    const r = await run(root, {
      fs: {
        rename: async () => {
          rulesOnly = readFileSync(join(root, "invariants.yaml"));
          throw Object.assign(new Error("busy"), { code: "EPERM" });
        },
      },
    });
    expect(r.exitCode).toBe(0);
    expect(r.stderr).toContain("⚠ link step failed (replacing invariants.yaml failed: EPERM): no test is linked");
    expect(readFileSync(join(root, "invariants.yaml")).equals(rulesOnly!)).toBe(true);
    expect(existsSync(join(root, INIT_TEMP_NAME))).toBe(false);
  });

  it("[INV-27] a merged registry that fails validation leaves the rules-only registry: exit 0 with the warning; no temporary file is created", async () => {
    const root = repo();
    const opened: string[] = [];
    const r = await run(root, {
      merge: () => ({ ok: false, problems: [{ path: "", code: "result-invalid", message: "forced" }] }),
      fs: { open: async (path, flags, mode) => (opened.push(path), (await open(path, flags, mode)) as unknown as InitHandle) },
    });
    expect(r.exitCode).toBe(0);
    expect(r.stderr).toContain("⚠ link step failed (the merged registry did not pass validation): no test is linked");
    expect(opened).toEqual([join(root, "invariants.yaml")]);
    expect(rules(root).every((x) => x.tests === undefined)).toBe(true);
  });

  it("[INV-27] a link agent with invalid output leaves the rules-only registry: exit 0 with the runner's reason", async () => {
    const root = repo();
    const r = await run(root, {}, "garbage");
    expect(r.exitCode).toBe(0);
    expect(r.stderr).toContain("⚠ link step failed (the agent's output could not be used (not valid JSON)): no test is linked");
  });

  it("[INV-27] a failed first write deletes only the file it created and exits 2 with stdout empty; no link agent starts", async () => {
    const root = repo();
    const r = await run(root, {
      fs: {
        open: async (path, flags, mode) => {
          const handle = (await open(path, flags, mode)) as unknown as InitHandle;
          return { ...handle, write: async () => Promise.reject(Object.assign(new Error("io"), { code: "EIO" })), stat: () => handle.stat(), close: () => handle.close(), sync: () => handle.sync() };
        },
      },
    });
    expect(r.exitCode).toBe(2);
    expect(r.stdout).toEqual([]);
    expect(r.stderr).toEqual(expect.arrayContaining(MESSAGES.writeFailed(join(root, "invariants.yaml"), "EIO", "removed")));
    expect(files(root)).toEqual(["README.md", "tests"]);
    expect(r.jobs).toEqual(["candidates"]);
  });

  it("[INV-26] opens files for writing only with exclusive-create flags and never follows a link", async () => {
    const root = repo();
    const flags: number[] = [];
    await run(root, { fs: { open: async (path, f, mode) => (flags.push(f), (await open(path, f, mode)) as unknown as InitHandle), lstat: (p) => lstat(p) } });
    expect(flags).toEqual([INIT_FLAGS, INIT_FLAGS]);
  });

  it("[INV-26] withHeader replaces a multi-line header: no line of the old header survives anywhere, and the data is unchanged", () => {
    // The text propose's own builder writes: its five-line draft header, then lens / evidence comments above each rule.
    const built = buildDraft(CANDIDATES, { ids: [], statements: new Map() }, "candidates-v3+529e7e6776cd");
    const old = PROPOSE.draftHeader("candidates-v3+529e7e6776cd");
    expect(leadingComment(built.text)).toEqual(old);
    const rulesOnly = MESSAGES.header("candidates-v3+529e7e6776cd");
    const linked = MESSAGES.header("candidates-v3+529e7e6776cd", "link-v1+d3ec421eddca");
    const first = withHeader(built.text, rulesOnly)!;
    const second = withHeader(first, linked)!;
    for (const [out, header, gone] of [[first, rulesOnly, old], [second, linked, [...old, ...rulesOnly.filter((l) => !linked.includes(l))]]] as const) {
      expect(leadingComment(out)).toEqual(header);
      for (const line of gone) expect(out, line).not.toContain(line);
      expect(parse(out)).toEqual(parse(built.text));
      // The per-rule comments stay as they were.
      expect(out).toContain("# lens: 7");
      expect(out).toContain("# evidence: README.md:1 quoted");
    }
    expect(second).not.toContain("No test is linked yet");
    expect(second).not.toContain("Draft registry written by");
  });

  it("[INV-26] the in-memory check refuses a rule marked approved, in the rules built and in the text to write (AC-I4)", () => {
    // Real input cannot reach this: buildDraft assigns only proposed and to-confirm. The check is called directly.
    const built = buildDraft(CANDIDATES, { ids: [], statements: new Map() }, "candidates-v3+529e7e6776cd");
    expect(checkRegistry(built.text, built.data, SCHEMA)).toEqual([]);
    const data = JSON.parse(JSON.stringify(built.data)) as DraftData;
    (data.rules[1] as { status: string }).status = "approved";
    const text = built.text.replace("\n    status: to-confirm\n", "\n    status: approved\n");
    expect(parse(text)).toEqual(data);
    const approved = checkRegistry(text, data, SCHEMA).filter((p) => p.message.includes("approved"));
    expect(approved).toEqual([
      { path: "/rules/1/status", message: "init never writes a rule as approved (in the rules built)" },
      { path: "/rules/1/status", message: "init never writes a rule as approved (in the text to write)" },
    ]);
  });
});
