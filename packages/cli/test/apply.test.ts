import { spawnSync } from "node:child_process";
import { constants, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { apply, isCi as applyIsCi, printable as applyPrintable, TEMP_NAME, WRITE_FLAGS, type ApplyFs } from "../dist/apply.js";
import { printable as analyzePrintable } from "../dist/analyze.js";
import { isCi as doctorIsCi } from "../dist/doctor.js";
import { changedLines, chooseFormat, normaliseStatement } from "../dist/merge.js";
import { normaliseStatement as proposeNormalise } from "../dist/propose.js";
import { quietRepo } from "./quiet-git.js";

// `invariantly apply` (.ai/specs/2026-12-13-init.md, "invariantly apply (PR 1)"): INV-24 (what it
// writes, deletes and loads) and INV-25 (exit codes and output). Command-level tests run the built
// CLI (`dist/index.js`) on throw-away git repositories, some under the fs-trace and import-trace
// preloads; the moments "between read and write" and "a failing rename" are simulated through the
// `fs` seams of `apply()` in-process, never with a sleep. No test starts an agent: apply has none.

const pkgDir = realpathSync(fileURLToPath(new URL("..", import.meta.url)));
const bin = join(pkgDir, "dist", "index.js");
const fsPreload = join(pkgDir, "test", "fixtures", "fs-trace.mjs");
const importPreload = join(pkgDir, "test", "fixtures", "import-trace.mjs");
const schema = JSON.parse(readFileSync(join(pkgDir, "schema", "invariants.v0.schema.json"), "utf8")) as object;
const BOM = String.fromCharCode(0xfeff);
const RULES = "invariants.proposed.yaml";
const LINKS = "invariants.links.proposed.yaml";
/** Tests that start several CLI processes get an explicit budget. */
const SLOW = 30_000;

const ORDERS_TEST = `import { describe, it } from "vitest";

describe("orders", () => {
  it("ships only paid orders", () => {});
  it("refuses an unpaid order", () => {});
  it("keeps the audit log", () => {});
  it("dup", () => {});
  it("dup", () => {});
  it.skip("refund is capped", () => {});
});
`;
const REFUNDS_PY = `def test_refund_is_capped():
    assert True


def test_refund_of_part():
    assert True
`;

/** Comments, a flow sequence, a folded scalar, quoted strings and contract_paths; round-trips byte for byte. */
const REGISTRY = `# Registry of this shop.
version: 0
rules:
  - id: INV-01 # the first promise
    statement: "An order is never shipped before it is paid."
    source: 'README (orders)'
    rationale: >
      Shipping an unpaid order loses money.
    status: approved
    components: [src/orders.ts, src/ship.ts]
    tests: ["test/orders.test.ts::orders > ships only paid orders"]

  # A comment above INV-02.
  - id: INV-02
    statement: A refund never exceeds what was paid.
    source: docs/refunds.md
    rationale: An overpaid refund loses money.
    status: proposed
contract_paths:
  - src/**
  - invariants.yaml
`;

const RULES_DRAFT = `# Draft registry written by \`invariantly propose\`, prompt candidates-v3+abc.
# This is a draft to complete.
version: 0
rules:
  # ── documented (status: proposed) · lens 2: lifecycle · 2 rule(s) ──
  # lens: 2
  # evidence: src/orders.ts:12
  - id: INV-03
    statement: The audit log cannot be changed.
    source: docs/audit.md
    rationale: A changed log hides fraud.
    status: to-confirm
  # lens: 2
  - id: INV-04
    statement: A cancelled order is never shipped.
    source: docs/orders.md
    rationale: Goods would leave for a cancelled order.
    status: approved
`;

const LINKS_DRAFT = `# Draft test links written by \`invariantly link\`, prompt link-v1+abc.
links:
  - id: INV-02
    tests:
      - test: "tests/test_refunds.py::test_refund_is_capped"
        reason: Asserts the refund is capped at the amount paid.
  - id: INV-01
    tests:
      - test: "test/orders.test.ts::orders > refuses an unpaid order"
        reason: It calls ship() on an unpaid order and expects a throw.
no_test_found: [INV-05]
`;

interface TraceEntry { kind: string; call: string; path: string; dest?: string; flags?: string | number }

const inside = (root: string, path: string) => {
  const rel = relative(root, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};
const WRITE_BITS = constants.O_WRONLY | constants.O_RDWR | constants.O_CREAT | constants.O_TRUNC | constants.O_APPEND;
const writeFlag = (flags: string | number | undefined) => (typeof flags === "number" ? (flags & WRITE_BITS) !== 0 : typeof flags === "string" && /[wa+]/.test(flags));

/** A throw-away git work tree (quiet git) with the two test files and the given files. */
function repo(files: Record<string, string | Buffer> = {}, options: { registry?: string | Buffer | false } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "invariantly-apply-")));
  const dir = join(root, "repo");
  mkdirSync(join(dir, "test"), { recursive: true });
  mkdirSync(join(dir, "tests"), { recursive: true });
  const git = (...args: string[]) => {
    const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
    return r.stdout;
  };
  git("init", "-q");
  quietRepo(git);
  writeFileSync(join(dir, "test", "orders.test.ts"), ORDERS_TEST);
  writeFileSync(join(dir, "tests", "test_refunds.py"), REFUNDS_PY);
  if (options.registry !== false) writeFileSync(join(dir, "invariants.yaml"), options.registry ?? REGISTRY);
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  return { root, dir, registry: join(dir, "invariants.yaml"), temp: join(dir, TEMP_NAME) };
}
type Repo = ReturnType<typeof repo>;

/** The environment without CI (a CI service sets it), plus `extra`. */
function environment(extra: Record<string, string> = {}): Record<string, string> {
  const { CI: _ci, ...env } = process.env;
  return { ...(env as Record<string, string>), ...extra };
}

/** Runs `invariantly apply …` in `cwd` (default: the work tree), optionally traced. */
function cli(r: Repo, args: string[], options: { env?: Record<string, string>; cwd?: string; trace?: boolean } = {}) {
  const fsTrace = join(r.root, "fs.jsonl");
  const importTrace = join(r.root, "imports.jsonl");
  writeFileSync(fsTrace, "");
  writeFileSync(importTrace, "");
  // import-trace first, so fs-trace (which wraps fs once loaded) does not see import-trace open its own file.
  // As file: URLs: a bare C:\… path is read as a URL scheme by --import on Windows.
  const pre = options.trace ? ["--import", pathToFileURL(importPreload).href, "--import", pathToFileURL(fsPreload).href] : [];
  const env = environment({ ...(options.trace ? { INVARIANTLY_FS_TRACE: fsTrace, INVARIANTLY_IMPORT_TRACE: importTrace } : {}), ...options.env });
  const run = spawnSync(process.execPath, [...pre, bin, "apply", ...args], { cwd: options.cwd ?? r.dir, env, encoding: "utf8", timeout: 20_000 });
  const lines = (file: string) => readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  return {
    status: run.status,
    stdout: run.stdout,
    stderr: run.stderr,
    entries: (options.trace ? lines(fsTrace) : []) as TraceEntry[],
    // Modules the fs-trace preload itself imports (node:child_process, to trace spawns) are not the CLI's.
    imports: (options.trace ? lines(importTrace).filter((e: { parent: string | null }) => !e.parent?.endsWith("/fs-trace.mjs")).map((e: { url: string }) => e.url) : []) as string[],
  };
}

/** Every file under the work tree except .git, with its bytes. */
function snapshot(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (d: string) => {
    for (const name of readdirSync(d, { withFileTypes: true })) {
      if (name.name === ".git") continue;
      const p = join(d, name.name);
      if (name.isDirectory()) walk(p);
      else out.set(relative(dir, p), readFileSync(p).toString("base64"));
    }
  };
  walk(dir);
  return out;
}

/** In-process `apply()` on a repository, with stderr collected and optional fs seams. */
async function inProcess(r: Repo, draft: string | undefined, fs: Partial<ApplyFs> = {}, env: Record<string, string> = {}) {
  const stderr: string[] = [];
  const result = await apply(draft, { schema }, { cwd: r.dir, env, stderr: (line) => stderr.push(line), fs });
  return { ...result, stderr };
}

/** The real fs calls `apply` uses, for seams that delegate. */
async function realFs(): Promise<ApplyFs> {
  const fsp = await import("node:fs/promises");
  return {
    lstat: (p) => fsp.lstat(p),
    stat: (p) => fsp.stat(p),
    readFile: (p) => fsp.readFile(p),
    open: (p, flags, mode) => fsp.open(p, flags, mode),
    rename: (a, b) => fsp.rename(a, b),
    unlink: (p) => fsp.unlink(p),
  };
}

describe("invariantly apply: what it takes and writes", () => {
  it("[INV-25] applies a links draft: appends each test, prints each link with its reason, deletes the draft, exits 0", () => {
    const r = repo({ [LINKS]: LINKS_DRAFT });
    const run = cli(r, []);
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(run.stdout).toBe([
      "✔ invariants.yaml: added 0 rules and 2 links",
      "  + INV-02  tests: tests/test_refunds.py::test_refund_is_capped",
      "            reason: Asserts the refund is capped at the amount paid.",
      "  + INV-01  tests: test/orders.test.ts::orders > refuses an unpaid order",
      "            reason: It calls ship() on an unpaid order and expects a throw.",
      `Deleted ${LINKS}`,
      "Next: npx @invariantly/cli check",
      "",
    ].join("\n"));
    const text = readFileSync(r.registry, "utf8");
    // No reason and no draft comment reaches invariants.yaml (AC-A3).
    expect(text).not.toContain("reason");
    expect(text).not.toContain("Asserts the refund");
    expect(text).not.toContain("Draft test links");
    expect(existsSync(join(r.dir, LINKS))).toBe(false);
    const rules = (parse(text) as { rules: Array<{ id: string; tests?: string[] }> }).rules;
    expect(rules[0]!.tests).toEqual(["test/orders.test.ts::orders > ships only paid orders", "test/orders.test.ts::orders > refuses an unpaid order"]);
    expect(rules[1]!.tests).toEqual(["tests/test_refunds.py::test_refund_is_capped"]);
    // The result passes `check`.
    const check = spawnSync(process.execPath, [bin, "check"], { cwd: r.dir, env: environment(), encoding: "utf8" });
    expect(check.status, check.stderr).toBe(0);
  }, SLOW);

  it("[INV-25] applies a rules draft: every rule as written, statuses kept (a typed approved too), no draft comment copied", () => {
    const r = repo({ [RULES]: RULES_DRAFT });
    const run = cli(r, []);
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(run.stdout).toBe([
      "✔ invariants.yaml: added 2 rules and 0 links",
      "  + INV-03  to-confirm  The audit log cannot be changed.",
      "  + INV-04  approved    A cancelled order is never shipped.",
      `Deleted ${RULES}`,
      "Next: npx @invariantly/cli check",
      "",
    ].join("\n"));
    const text = readFileSync(r.registry, "utf8");
    expect(text).not.toMatch(/lens|evidence|Draft registry|documented \(status/);
    const rules = (parse(text) as { rules: Array<Record<string, unknown>> }).rules;
    expect(rules.slice(2)).toEqual([
      { id: "INV-03", statement: "The audit log cannot be changed.", source: "docs/audit.md", rationale: "A changed log hides fraud.", status: "to-confirm" },
      { id: "INV-04", statement: "A cancelled order is never shipped.", source: "docs/orders.md", rationale: "Goods would leave for a cancelled order.", status: "approved" },
    ]);
    expect(existsSync(join(r.dir, RULES))).toBe(false);
  });

  it("[INV-24] keeps comments, quoting, flow sequences, folded scalars and rule order: the diff holds only the added lines", () => {
    const r = repo({ [RULES]: RULES_DRAFT, [LINKS]: LINKS_DRAFT });
    const run = cli(r, []);
    expect(run.status, run.stderr).toBe(0);
    expect(run.stderr).toBe("");
    const expected = REGISTRY
      .replace(
        `tests: ["test/orders.test.ts::orders > ships only paid orders"]`,
        `tests: ["test/orders.test.ts::orders > ships only paid orders", "test/orders.test.ts::orders > refuses an unpaid order"]`,
      )
      .replace(
        "    status: proposed\ncontract_paths:",
        `    status: proposed
    tests:
      - "tests/test_refunds.py::test_refund_is_capped"
  - id: INV-03
    statement: The audit log cannot be changed.
    source: docs/audit.md
    rationale: A changed log hides fraud.
    status: to-confirm
  - id: INV-04
    statement: A cancelled order is never shipped.
    source: docs/orders.md
    rationale: Goods would leave for a cancelled order.
    status: approved
contract_paths:`,
      );
    expect(readFileSync(r.registry, "utf8")).toBe(expected);
  });

  it("[INV-24] keeps a UTF-8 BOM and CRLF line endings", () => {
    const crlf = BOM + REGISTRY.replace(/\n/g, "\r\n");
    const r = repo({ [LINKS]: LINKS_DRAFT.replace(/\n/g, "\r\n") }, { registry: crlf });
    const run = cli(r, []);
    expect(run.status, run.stderr).toBe(0);
    expect(run.stderr).toBe("");
    const out = readFileSync(r.registry, "utf8");
    expect(out.startsWith(BOM)).toBe(true);
    expect(out.slice(1).startsWith("# Registry")).toBe(true);
    expect(out.split("\r\n").length - 1).toBe(out.split("\n").length - 1);
    expect(out).toContain(`\r\n    tests:\r\n      - "tests/test_refunds.py::test_refund_is_capped"\r\ncontract_paths:`);
    // Only the added lines differ from the original.
    expect(changedLines(crlf.slice(1).replace(/\r\n/g, "\n"), out.slice(1).replace(/\r\n/g, "\n"))).toEqual([11, 19]);
  });

  it("[INV-24] writes LF and says so when the registry's line endings are mixed", () => {
    const mixed = REGISTRY.replace("version: 0\n", "version: 0\r\n");
    const r = repo({ [LINKS]: LINKS_DRAFT }, { registry: mixed });
    const run = cli(r, []);
    expect(run.status, run.stderr).toBe(0);
    expect(run.stderr).toBe("⚠ invariants.yaml had mixed line endings; it now uses LF\n");
    expect(readFileSync(r.registry, "utf8")).not.toContain("\r");
  });

  it("[INV-24] normalises what the YAML library cannot keep, warns with line numbers, and keeps every value (Q9 B)", () => {
    const odd = REGISTRY.replace("  - id: INV-01 # the first promise", "  - id: INV-01    # the first promise").replace(
      "    rationale: >\n      Shipping an unpaid order loses money.\n",
      "    rationale: >\n      Shipping an unpaid order\n      loses money.\n",
    );
    const r = repo({ [LINKS]: LINKS_DRAFT }, { registry: odd });
    const run = cli(r, []);
    expect(run.status, run.stderr).toBe(0);
    expect(run.stderr).toBe("⚠ formatting of 3 line(s) changed: 4, 8, 9\n");
    const before = parse(odd) as { rules: Array<Record<string, unknown>>; contract_paths: string[] };
    const after = parse(readFileSync(r.registry, "utf8")) as typeof before;
    expect(after.contract_paths).toEqual(before.contract_paths);
    const { tests: t0, ...rest0 } = after.rules[0]!;
    const { tests: b0, ...base0 } = before.rules[0]!;
    expect(rest0).toEqual(base0);
    expect(t0).toEqual([...(b0 as string[]), "test/orders.test.ts::orders > refuses an unpaid order"]);
  });

  it("[INV-24] keeps a registry with unindented sequences, or with four-space indentation, as it is", () => {
    const link = "links:\n  - id: INV-01\n    tests:\n      - test: \"test/orders.test.ts::orders > refuses an unpaid order\"\n";
    const cases: Array<[string, string]> = [
      [
        "version: 0\nrules:\n- id: INV-01\n  statement: An order is never shipped before it is paid.\n  source: README\n  rationale: Money.\n",
        '  tests:\n  - "test/orders.test.ts::orders > refuses an unpaid order"\n',
      ],
      [
        "version: 0\nrules:\n    - id: INV-01\n      statement: An order is never shipped before it is paid.\n      source: README\n      rationale: Money.\n",
        '      tests:\n          - "test/orders.test.ts::orders > refuses an unpaid order"\n',
      ],
    ];
    for (const [registry, added] of cases) {
      expect(chooseFormat(registry).lines).toEqual([]);
      const r = repo({ [LINKS]: link }, { registry });
      const run = cli(r, []);
      expect(run.status, run.stderr).toBe(0);
      expect(run.stderr).toBe("");
      expect(readFileSync(r.registry, "utf8")).toBe(registry + added);
    }
  }, SLOW);

  it("[INV-24] a rules draft with no registry creates invariants.yaml with one exclusive create and no rename", () => {
    const r = repo({ [RULES]: RULES_DRAFT }, { registry: false });
    const run = cli(r, [], { trace: true });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout.split("\n")[0]).toBe("✔ invariants.yaml created: added 2 rules and 0 links");
    expect(readFileSync(r.registry, "utf8")).toBe(`version: 0
rules:
  - id: INV-03
    statement: The audit log cannot be changed.
    source: docs/audit.md
    rationale: A changed log hides fraud.
    status: to-confirm
  - id: INV-04
    statement: A cancelled order is never shipped.
    source: docs/orders.md
    rationale: Goods would leave for a cancelled order.
    status: approved
`);
    const writes = run.entries.filter((e) => (e.kind === "open" && writeFlag(e.flags)) || e.kind === "write");
    expect(writes).toEqual([
      { kind: "open", call: "open", path: r.registry, flags: WRITE_FLAGS },
      { kind: "write", call: "unlink", path: join(r.dir, RULES) },
    ]);
    const validate = spawnSync(process.execPath, [bin, "validate"], { cwd: r.dir, env: environment(), encoding: "utf8" });
    expect(validate.status, validate.stderr).toBe(0);
  }, SLOW);

  it("[INV-25] a links draft with no registry exits 2 and writes nothing", () => {
    const r = repo({ [LINKS]: LINKS_DRAFT }, { registry: false });
    const before = snapshot(r.dir);
    const run = cli(r, []);
    expect(run.status).toBe(2);
    expect(run.stdout).toBe("");
    expect(run.stderr).toBe("✖ apply: no invariants.yaml: run invariantly init, or apply a rules draft first (invariantly propose writes one). Nothing was written.\n");
    expect(snapshot(r.dir)).toEqual(before);
  });

  it("[INV-24] both drafts in one run: rules first, then links (also to a new rule), one write, both deleted (Q8)", () => {
    const links = `links:\n  - id: INV-03\n    tests:\n      - test: "test/orders.test.ts::orders > keeps the audit log"\n        reason: It edits the log and expects a refusal.\n`;
    const r = repo({ [RULES]: RULES_DRAFT, [LINKS]: links });
    const run = cli(r, [], { trace: true });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toBe([
      "✔ invariants.yaml: added 2 rules and 1 link",
      "  + INV-03  to-confirm  The audit log cannot be changed.",
      "  + INV-04  approved    A cancelled order is never shipped.",
      "  + INV-03  tests: test/orders.test.ts::orders > keeps the audit log",
      "            reason: It edits the log and expects a refusal.",
      `Deleted ${RULES}, ${LINKS}`,
      "Next: npx @invariantly/cli check",
      "",
    ].join("\n"));
    const writes = run.entries.filter((e) => (e.kind === "open" && writeFlag(e.flags)) || e.kind === "write");
    expect(writes).toEqual([
      { kind: "open", call: "open", path: r.temp, flags: WRITE_FLAGS },
      { kind: "write", call: "rename", path: r.temp },
      { kind: "write", call: "unlink", path: join(r.dir, RULES) },
      { kind: "write", call: "unlink", path: join(r.dir, LINKS) },
    ]);
    const rules = (parse(readFileSync(r.registry, "utf8")) as { rules: Array<{ id: string; tests?: string[] }> }).rules;
    expect(rules.find((x) => x.id === "INV-03")!.tests).toEqual(["test/orders.test.ts::orders > keeps the audit log"]);
  }, SLOW);

  it("[INV-25] recognises a draft by its content: renamed copies work, given as the argument", () => {
    const r = repo({ "review/my-rules.yaml": RULES_DRAFT, "links-reviewed.txt": LINKS_DRAFT });
    const first = cli(r, ["review/my-rules.yaml"]);
    expect(first.status, first.stderr).toBe(0);
    expect(first.stdout).toContain(`Deleted ${join("review", "my-rules.yaml")}\n`);
    // From a subdirectory: the draft is relative to the current directory, the registry is at the root.
    const second = cli(r, ["../links-reviewed.txt"], { cwd: join(r.dir, "review") });
    expect(second.status, second.stderr).toBe(0);
    expect(second.stdout.split("\n")[0]).toBe(`✔ ${join("..", "invariants.yaml")}: added 0 rules and 2 links`);
    expect(existsSync(join(r.dir, "links-reviewed.txt"))).toBe(false);
  }, SLOW);

  it("[INV-25] a file that is not a draft exits 1 and is kept, whatever its name", () => {
    const cases: Array<[string, string, string]> = [
      [RULES, "links_or_rules: []\n", `✖ apply: ${RULES} is not a draft written by invariantly propose or invariantly link\n`],
      ["notes.yaml", "version: 0\nrules: []\nextra: 1\n", "✖ apply: notes.yaml is not a draft written by invariantly propose or invariantly link\n"],
      ["list.yaml", "- a\n- b\n", "✖ apply: list.yaml is not a draft written by invariantly propose or invariantly link (its top level is not a mapping)\n"],
      ["two.yaml", "links: []\n---\nlinks: []\n", "✖ apply: two.yaml is not a draft written by invariantly propose or invariantly link (it holds 2 YAML documents, not one)\n"],
      ["broken.yaml", "links: [\n", "✖ apply: broken.yaml is not a draft written by invariantly propose or invariantly link (YAML: Flow sequence in block collection must be sufficiently indented and end with a ] at line 2, column 1)\n"],
    ];
    for (const [name, content, message] of cases) {
      const r = repo({ [name]: content });
      const before = snapshot(r.dir);
      const run = cli(r, [name]);
      expect(run.status, name).toBe(1);
      expect(run.stdout, name).toBe("");
      expect(run.stderr, name).toBe(message);
      expect(snapshot(r.dir), name).toEqual(before);
    }
  }, SLOW);

  it("[INV-25] the registry itself as the draft exits 2", () => {
    const r = repo();
    for (const args of [["invariants.yaml"], ["./invariants.yaml"]]) {
      const run = cli(r, args);
      expect(run.status).toBe(2);
      expect(run.stdout).toBe("");
      expect(run.stderr).toBe("✖ apply: invariants.yaml is the registry itself; name a draft written by invariantly propose or invariantly link\n");
    }
  }, SLOW);

  it("[INV-25] with no argument and no draft exits 2", () => {
    const r = repo();
    const run = cli(r, []);
    expect(run.status).toBe(2);
    expect(run.stdout).toBe("");
    expect(run.stderr).toBe("✖ apply: no draft found: run invariantly propose or invariantly link first\n");
  });
});

describe("invariantly apply: every check, every problem in one run", () => {
  it("[INV-25] reports every failing item in one run, writes nothing, keeps the drafts, exits 1 (AC-A4)", () => {
    const rules = `version: 0
rules:
  - id: INV-02
    statement: Taken id.
    source: s
    rationale: r
  - id: INV-05
    statement: An order is never shipped before it is paid
    source: s
    rationale: r
  - id: INV-06
    statement: "A refund never exceeds what was paid"
    source: s
    rationale: r
  - id: INV-07
    statement: New rule.
    source: s
    rationale: r
  - id: INV-08
    statement: New rule
    source: s
    rationale: r
    tests: ["test/orders.test.ts::orders > dup"]
`;
    const links = `links:
  - id: INV-01
    tests:
      - test: "test/orders.test.ts::orders > is gone"
      - test: "test/orders.test.ts::orders > dup"
      - test: "test/orders.test.ts::orders > refund is capped"
      - test: "test/orders.test.ts::orders > ships only paid orders"
      - test: "test/orders.test.ts::orders > refuses an unpaid order"
      - test: "test/orders.test.ts::orders > refuses an unpaid order"
      - test: "/etc/passwd::root"
      - test: "src/orders.ts::not a test file"
      - test: "test/orders.test.ts::orders"
  - id: INV-99
    tests:
      - test: "test/orders.test.ts::orders > keeps the audit log"
  - id: INV-02
    tests:
      - test: 7
        extra: field
`;
    const r = repo({ [RULES]: rules, [LINKS]: links });
    const before = snapshot(r.dir);
    const run = cli(r, [], { trace: true });
    expect(run.status).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toBe([
      `✖ ${RULES}, ${LINKS}: 16 problem(s), nothing written`,
      '  /links/2/tests/0/extra  INV-02  unknown field "extra"',
      "  /links/2/tests/0/test   INV-02  must be a non-empty string",
      "  /rules/0                INV-02  id already in invariants.yaml",
      "  /rules/1/statement      INV-05  same statement as INV-01 in invariants.yaml",
      "  /rules/2/statement      INV-06  same statement as INV-02 in invariants.yaml",
      `  /rules/4/statement      INV-08  same statement as ${RULES}/rules/3`,
      "  /rules/4/tests/0        INV-08  linked test is ambiguous (matches 2 tests): test/orders.test.ts::orders > dup",
      "  /links/0/tests/0        INV-01  linked test not found: test/orders.test.ts::orders > is gone",
      "  /links/0/tests/1        INV-01  linked test is ambiguous (matches 2 tests): test/orders.test.ts::orders > dup",
      "  /links/0/tests/2        INV-01  linked test is skipped, todo, expected to fail, or deselected by the project's default test configuration: test/orders.test.ts::orders > refund is capped",
      "  /links/0/tests/3        INV-01  already in the rule's tests: test/orders.test.ts::orders > ships only paid orders",
      "  /links/0/tests/5        INV-01  same rule and test as /links/0/tests/4: test/orders.test.ts::orders > refuses an unpaid order",
      "  /links/0/tests/6        INV-01  not a valid test identifier: /etc/passwd::root",
      "  /links/0/tests/7        INV-01  linked test is outside the test set (not a test file, or excluded by discovery or the pytest configuration): src/orders.ts::not a test file",
      "  /links/0/tests/8        INV-01  linked test names a suite, not a test: test/orders.test.ts::orders",
      "  /links/1/tests/0        INV-99  INV-99 is not a rule in invariants.yaml or in this run's rules draft",
      "Fix or delete these items in the draft, then run apply again.",
      "",
    ].join("\n"));
    expect(snapshot(r.dir)).toEqual(before);
    // Nothing opened for writing, nothing written, moved or deleted; no path named in a draft touched.
    expect(run.entries.filter((e) => (e.kind === "open" && writeFlag(e.flags)) || e.kind === "write")).toEqual([]);
    for (const named of ["/etc/passwd", join(r.dir, "src"), join(r.dir, "src", "orders.ts")]) {
      expect(run.entries.filter((e) => e.path === named || e.path.startsWith(named + "/"))).toEqual([]);
    }
  }, SLOW);

  it("[INV-25] refuses contract_paths in a rules draft, and an empty links draft, with exit 1", () => {
    const withPaths = repo({ [RULES]: `${RULES_DRAFT}contract_paths:\n  - src/**\n` });
    const a = cli(withPaths, []);
    expect(a.status).toBe(1);
    expect(a.stderr).toContain("  /contract_paths  apply adds rules and links only; change contract_paths by hand\n");
    expect(existsSync(join(withPaths.dir, RULES))).toBe(true);
    const empty = repo({ [LINKS]: "links: []\nno_test_found: [INV-01]\n" });
    const b = cli(empty, []);
    expect(b.status).toBe(1);
    expect(b.stderr).toContain("  (file)  the draft holds no rule and no link to apply\n");
    expect(readFileSync(empty.registry, "utf8")).toBe(REGISTRY);
  }, SLOW);

  it("[INV-25] a rules draft that is not a valid registry reports every schema problem at once", () => {
    const r = repo({ [RULES]: "version: 0\nrules:\n  - id: INV-1\n    statement: x\n  - id: INV-07\n    statement: y\n    status: done\n" });
    const run = cli(r, []);
    expect(run.status).toBe(1);
    expect(run.stderr).toBe([
      `✖ ${RULES}: 6 problem(s), nothing written`,
      '  /rules/0         INV-1   missing required field "source"',
      '  /rules/0         INV-1   missing required field "rationale"',
      "  /rules/0/id      INV-1   must look like INV-01",
      '  /rules/1         INV-07  missing required field "source"',
      '  /rules/1         INV-07  missing required field "rationale"',
      "  /rules/1/status  INV-07  must be one of: approved, proposed, to-confirm",
      "Fix or delete these items in the draft, then run apply again.",
      "",
    ].join("\n"));
    expect(readFileSync(r.registry, "utf8")).toBe(REGISTRY);
  });
});

describe("invariantly apply: shared YAML nodes and bytes it cannot keep", () => {
  it("[INV-24] refuses a link whose target tests list is a YAML anchor or alias, so no other rule changes", () => {
    const registry = `version: 0
rules:
  - id: INV-01
    statement: One.
    source: s
    rationale: r
    tests: &shared ["test/orders.test.ts::orders > ships only paid orders"]
  - id: INV-02
    statement: Two.
    source: s
    rationale: r
    tests: *shared
`;
    for (const id of ["INV-01", "INV-02"]) {
      const r = repo({ [LINKS]: `links:\n  - id: ${id}\n    tests:\n      - test: "test/orders.test.ts::orders > refuses an unpaid order"\n` }, { registry });
      const run = cli(r, []);
      expect(run.status, id).toBe(1);
      expect(run.stdout).toBe("");
      expect(run.stderr).toContain(`${id} or its tests list is a YAML anchor or alias in invariants.yaml; add this link by hand`);
      expect(readFileSync(r.registry, "utf8")).toBe(registry);
    }
  }, SLOW);

  it("[INV-25] an id used by two rules drafts in one run is reported at the draft path", () => {
    const rule = (statement: string) => `version: 0\nrules:\n  - id: INV-09\n    statement: ${statement}\n    source: s\n    rationale: r\n`;
    const r = repo({ [RULES]: rule("First."), [LINKS]: rule("Second.") });
    const run = cli(r, []);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(`  /rules/0  INV-09  id already used in ${RULES}\n`);
    expect(readFileSync(r.registry, "utf8")).toBe(REGISTRY);
  });

  it("[INV-25] a registry that is not UTF-8 text exits 2 and is not rewritten", () => {
    const bytes = Buffer.concat([Buffer.from("# caf"), Buffer.from([0xe9]), Buffer.from(`\n${REGISTRY}`)]);
    const r = repo({ [LINKS]: LINKS_DRAFT }, { registry: bytes });
    const run = cli(r, []);
    expect(run.status).toBe(2);
    expect(run.stderr).toBe("✖ apply: invariants.yaml is not UTF-8 text; nothing was written\n");
    expect(readFileSync(r.registry).equals(bytes)).toBe(true);
  });

  it("[INV-25] two tests of a new rule equal only after Unicode normalisation are one repeated link", () => {
    const nfd = "e" + String.fromCharCode(0x301);
    const rules = `version: 0\nrules:\n  - id: INV-03\n    statement: New.\n    source: s\n    rationale: r\n    tests: ["test/orders.test.ts::orders > caf${String.fromCharCode(0xe9)}", "test/orders.test.ts::orders > caf${nfd}"]\n`;
    const r = repo({ [RULES]: rules, "test/cafe.test.ts": `import { describe, it } from "vitest";\ndescribe("orders", () => { it("caf${String.fromCharCode(0xe9)}", () => {}); });\n` });
    const run = cli(r, []);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("/rules/0/tests/1  INV-03  repeated in the rule's own tests (after Unicode normalisation)");
  });
});

describe("invariantly apply: environment and usage", () => {
  it("[INV-25] CI set exits 2 before any file of the repository is read; CI empty, false or 0 does not count (AC-A9)", () => {
    const r = repo({ [LINKS]: LINKS_DRAFT });
    const before = snapshot(r.dir);
    for (const value of ["true", "1", "yes"]) {
      const run = cli(r, [], { env: { CI: value }, trace: true });
      expect(run.status).toBe(2);
      expect(run.stdout).toBe("");
      expect(run.stderr).toBe(`✖ apply: not available in CI (CI=${value})\n  apply merges a draft a person has just reviewed, on that person's machine. In CI, use \`invariantly check\`.\n`);
      expect(run.entries.filter((e) => inside(r.dir, e.path))).toEqual([]);
    }
    expect(snapshot(r.dir)).toEqual(before);
    for (const value of ["", "false", "0", "FALSE"]) expect(applyIsCi(value)).toBe(false);
    for (const value of [undefined, "", "false", "0", "False", "true", "1", "yes", "anything"]) expect(applyIsCi(value)).toBe(doctorIsCi(value));
  }, SLOW);

  it("[INV-25] usage errors exit 2 with nothing on stdout: a second argument, --json, --base, an unknown flag, --report", () => {
    const r = repo({ [LINKS]: LINKS_DRAFT });
    for (const args of [[LINKS, "extra"], ["--json"], ["--base", "main"], ["--nope"], ["--report", "r.json"]]) {
      const run = cli(r, args);
      expect(run.status, args.join(" ")).toBe(2);
      expect(run.stdout, args.join(" ")).toBe("");
    }
    expect(readFileSync(r.registry, "utf8")).toBe(REGISTRY);
    expect(existsSync(join(r.dir, LINKS))).toBe(true);
  }, SLOW);

  it("[INV-25] exits 2 outside a git work tree, for an invalid registry, a missing, oversized or binary draft", () => {
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "invariantly-apply-nogit-")));
    writeFileSync(join(outside, LINKS), LINKS_DRAFT);
    const noGit = spawnSync(process.execPath, [bin, "apply"], { cwd: outside, env: environment({ GIT_CEILING_DIRECTORIES: outside }), encoding: "utf8" });
    expect(noGit.status).toBe(2);
    expect(noGit.stdout).toBe("");
    expect(existsSync(join(outside, LINKS))).toBe(true);

    const invalid = repo({ [LINKS]: LINKS_DRAFT }, { registry: "version: 0\nrules:\n  - id: INV-01\n" });
    const a = cli(invalid, []);
    expect(a.status).toBe(2);
    expect(a.stderr).toBe("✖ apply: invariants.yaml is not a valid registry (3 problem(s)); nothing was written\n  Run `invariantly validate invariants.yaml` to see the problems, fix them, then run apply again.\n");

    const r = repo({ "big.yaml": `links: []\n#${"x".repeat(4 * 1024 * 1024)}\n`, "bin.yaml": Buffer.from([0x6c, 0x69, 0x6e, 0x6b, 0x73, 0x3a, 0xff, 0xfe, 0x0a]) });
    const missing = cli(r, ["nope.yaml"]);
    expect(missing.status).toBe(2);
    expect(missing.stderr).toBe("✖ apply: nope.yaml does not exist\n");
    const big = cli(r, ["big.yaml"]);
    expect(big.status).toBe(2);
    expect(big.stderr).toBe("✖ apply: big.yaml is larger than 4 MiB; nothing was written\n");
    const binary = cli(r, ["bin.yaml"]);
    expect(binary.status).toBe(2);
    expect(binary.stderr).toBe("✖ apply: bin.yaml is not UTF-8 text; nothing was written\n");
    expect(readFileSync(r.registry, "utf8")).toBe(REGISTRY);
  }, SLOW);

  it("[INV-24] a leftover temporary file makes the run exit 2 and is left alone", () => {
    const r = repo({ [LINKS]: LINKS_DRAFT, [TEMP_NAME]: "half-written\n" });
    const run = cli(r, [], { trace: true });
    expect(run.status).toBe(2);
    expect(run.stdout).toBe("");
    expect(run.stderr).toBe(`✖ apply: ${TEMP_NAME} exists, left by an interrupted apply; delete it, then run apply again. Nothing was written.\n`);
    expect(readFileSync(r.temp, "utf8")).toBe("half-written\n");
    expect(readFileSync(r.registry, "utf8")).toBe(REGISTRY);
    expect(existsSync(join(r.dir, LINKS))).toBe(true);
    expect(run.entries.filter((e) => (e.kind === "open" && writeFlag(e.flags)) || e.kind === "write")).toEqual([]);
  });
});

describe("invariantly apply: the write (trace tests)", () => {
  it("[INV-24] exactly one write-flag open (the temporary file), one rename after the last check, then unlink of the draft only; runner.ts never loaded (AC-A6)", () => {
    const r = repo({ [LINKS]: LINKS_DRAFT });
    const run = cli(r, [], { trace: true });
    expect(run.status, run.stderr).toBe(0);
    const writes = run.entries.map((e, i) => ({ ...e, i })).filter((e) => (e.kind === "open" && writeFlag(e.flags)) || e.kind === "write" || e.kind === "copy");
    expect(writes.map(({ i: _i, ...e }) => e)).toEqual([
      { kind: "open", call: "open", path: r.temp, flags: WRITE_FLAGS },
      { kind: "write", call: "rename", path: r.temp },
      { kind: "write", call: "unlink", path: join(r.dir, LINKS) },
    ]);
    const renameAt = writes[1]!.i;
    // The last checks (check 6: invariants.yaml and the draft re-read) come before the rename.
    const lastRegistryRead = run.entries.map((e, i) => ({ ...e, i })).filter((e) => e.path === r.registry && e.kind === "read").at(-1)!.i;
    const lastDraftRead = run.entries.map((e, i) => ({ ...e, i })).filter((e) => e.path === join(r.dir, LINKS) && e.kind === "read" && e.i < renameAt).at(-1)!.i;
    expect(lastRegistryRead).toBeLessThan(renameAt);
    expect(lastDraftRead).toBeLessThan(renameAt);
    expect(run.entries.filter((e) => e.kind === "spawn")).toEqual([]);
    // No agent code and no process or network module is loaded.
    const forbidden = /^node:(child_process|net|http|https|http2|tls|dgram|dns|cluster|worker_threads|inspector)(\/|$)/;
    expect(run.imports.length).toBeGreaterThan(0);
    expect(run.imports.filter((url) => forbidden.test(url) || /\/dist\/(runner|doctor|analyze|propose|link|candidates)\.js$/.test(url))).toEqual([]);
    expect(run.imports.some((url) => url.endsWith("/dist/apply.js"))).toBe(true);
    // The paths named in the draft were only compared, never opened.
    expect(run.entries.filter((e) => e.path.includes("test_refunds.py") && e.kind !== "read")).toEqual([]);
  }, SLOW);

  it("[INV-24] the registry changed between read and write: no rename, the draft kept, only the temporary file deleted, exit 2 (AC-A7)", async () => {
    const real = await realFs();
    for (const how of ["content", "replaced"] as const) {
      const r = repo({ [LINKS]: LINKS_DRAFT });
      const calls: string[] = [];
      const edited = REGISTRY.replace("A refund never", "A refund never ever");
      const fs: Partial<ApplyFs> = {
        open: async (p, flags, mode) => {
          // The user saves invariants.yaml after apply read it, just before the temporary file is written.
          if (how === "content") writeFileSync(r.registry, edited);
          else {
            // Replaced by a new file with the same bytes. The old file is moved aside, not deleted, so the
            // file system cannot hand its inode straight back to the new one (ext4 does).
            renameSync(r.registry, join(r.dir, "invariants.yaml.old"));
            writeFileSync(r.registry, REGISTRY);
          }
          calls.push(`open ${relative(r.dir, p)}`);
          return real.open(p, flags, mode);
        },
        rename: async (a, b) => {
          calls.push(`rename ${relative(r.dir, a)}`);
          return real.rename(a, b);
        },
        unlink: async (p) => {
          calls.push(`unlink ${relative(r.dir, p)}`);
          return real.unlink(p);
        },
      };
      const result = await inProcess(r, undefined, fs);
      expect(result.exitCode, how).toBe(2);
      expect(result.stdout, how).toEqual([]);
      expect(result.stderr, how).toEqual(["✖ apply: invariants.yaml changed while apply ran; nothing written"]);
      expect(calls, how).toEqual([`open ${TEMP_NAME}`, `unlink ${TEMP_NAME}`]);
      expect(readFileSync(r.registry, "utf8"), how).toBe(how === "content" ? edited : REGISTRY);
      expect(existsSync(r.temp), how).toBe(false);
      expect(readFileSync(join(r.dir, LINKS), "utf8"), how).toBe(LINKS_DRAFT);
    }
  });

  it("[INV-24] a draft changed between read and write: no rename, no unlink of the draft, exit 2 (AC-A7)", async () => {
    const real = await realFs();
    for (const created of [false, true]) {
      const r = created ? repo({ [RULES]: RULES_DRAFT }, { registry: false }) : repo({ [LINKS]: LINKS_DRAFT });
      const draft = join(r.dir, created ? RULES : LINKS);
      const changedText = `${readFileSync(draft, "utf8")}# reviewed again\n`;
      const calls: string[] = [];
      let stats = 0;
      const result = await inProcess(r, undefined, {
        // The first stat of the draft is its read; the second is check 6, just before the write: the user saved it in between.
        stat: async (p) => {
          if (p === draft && ++stats === 2) writeFileSync(draft, changedText);
          return real.stat(p);
        },
        open: async (p, flags, mode) => {
          calls.push(`open ${relative(r.dir, p)}`);
          return real.open(p, flags, mode);
        },
        rename: async (a, b) => {
          calls.push(`rename ${relative(r.dir, a)}`);
          return real.rename(a, b);
        },
        unlink: async (p) => {
          calls.push(`unlink ${relative(r.dir, p)}`);
          return real.unlink(p);
        },
      });
      expect(result.exitCode, String(created)).toBe(2);
      expect(result.stdout).toEqual([]);
      expect(result.stderr).toEqual([`✖ apply: ${relative(r.dir, draft)} changed while apply ran; nothing written. Review it, then run apply again.`]);
      expect(calls.filter((c) => c.startsWith("rename") || c.startsWith("unlink"))).toEqual(created ? [] : [`unlink ${TEMP_NAME}`]);
      expect(readFileSync(draft, "utf8")).toBe(changedText);
      expect(existsSync(r.temp)).toBe(false);
      if (created) expect(existsSync(r.registry)).toBe(false);
      else expect(readFileSync(r.registry, "utf8")).toBe(REGISTRY);
    }
  });

  it("[INV-24] a failed rename (EPERM) leaves the registry byte-identical, deletes only the temporary file, keeps the draft, exits 2 (AC-A8)", async () => {
    const real = await realFs();
    const r = repo({ [LINKS]: LINKS_DRAFT });
    const unlinked: string[] = [];
    const result = await inProcess(r, undefined, {
      rename: async () => {
        throw Object.assign(new Error("operation not permitted"), { code: "EPERM" });
      },
      unlink: async (p) => {
        unlinked.push(p);
        return real.unlink(p);
      },
    });
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toEqual([]);
    expect(result.stderr).toEqual([
      "✖ apply: replacing invariants.yaml failed (EPERM); it is unchanged and the draft is kept",
      "  An editor or a virus scanner holding the file can cause this; close it, then run apply again.",
      "  The temporary file was removed. Nothing else in the repository was changed.",
    ]);
    expect(unlinked).toEqual([r.temp]);
    expect(readFileSync(r.registry, "utf8")).toBe(REGISTRY);
    expect(readFileSync(join(r.dir, LINKS), "utf8")).toBe(LINKS_DRAFT);
    expect(existsSync(r.temp)).toBe(false);
  });

  it("[INV-24] a failed write of the temporary file deletes only that file and changes nothing else", async () => {
    const real = await realFs();
    const r = repo({ [LINKS]: LINKS_DRAFT });
    const before = snapshot(r.dir);
    const result = await inProcess(r, undefined, {
      open: async (p, flags, mode) => {
        const handle = await real.open(p, flags, mode);
        return {
          stat: () => handle.stat(),
          chmod: (m: number) => handle.chmod(m),
          sync: () => handle.sync(),
          close: () => handle.close(),
          write: async () => {
            throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
          },
        };
      },
    });
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toEqual([]);
    expect(result.stderr).toEqual([
      `✖ apply: writing ${TEMP_NAME} failed (ENOSPC); invariants.yaml is unchanged and the draft is kept`,
      "  The temporary file was removed. Nothing else in the repository was changed.",
    ]);
    expect(snapshot(r.dir)).toEqual(before);
  });

  it("[INV-24] a draft changed before its deletion is kept with a warning; the write stands, exit 0 (Q7)", async () => {
    const real = await realFs();
    const r = repo({ [LINKS]: LINKS_DRAFT });
    const draft = join(r.dir, LINKS);
    const unlinked: string[] = [];
    const result = await inProcess(r, undefined, {
      rename: async (a, b) => {
        await real.rename(a, b);
        writeFileSync(draft, `${LINKS_DRAFT}# a note added after apply read it\n`);
      },
      unlink: async (p) => {
        unlinked.push(p);
        return real.unlink(p);
      },
    });
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toEqual([`⚠ kept ${LINKS}: it changed after apply read it; review it and delete it yourself`]);
    expect(result.stdout[0]).toBe("✔ invariants.yaml: added 0 rules and 2 links");
    expect(result.stdout).not.toContain(`Deleted ${LINKS}`);
    expect(unlinked).toEqual([]);
    expect(existsSync(draft)).toBe(true);
    expect(readFileSync(r.registry, "utf8")).toContain("test_refund_is_capped");
  });

  it("[INV-24] a draft that cannot be deleted is kept with a warning; exit 0", async () => {
    const r = repo({ [LINKS]: LINKS_DRAFT });
    const result = await inProcess(r, undefined, {
      unlink: async () => {
        throw Object.assign(new Error("busy"), { code: "EBUSY" });
      },
    });
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toEqual([`⚠ kept ${LINKS}: deleting it failed (EBUSY); delete it yourself`]);
    expect(readFileSync(r.registry, "utf8")).toContain("test_refund_is_capped");
  });
});

describe("invariantly apply: help", () => {
  it("[INV-25] --help lists apply and its exit codes; usage errors of other commands keep the old help text", () => {
    const help = spawnSync(process.execPath, [bin, "--help"], { encoding: "utf8", env: environment() });
    expect(help.status).toBe(0);
    expect(help.stdout).toContain("  invariantly apply [draft]              Merge a draft you reviewed (from propose or link) into\n");
    expect(help.stdout).toMatch(/^  apply     0 invariants\.yaml written, 1 not a draft or an item failed a check \(nothing$/m);
    const usage = spawnSync(process.execPath, [bin, "doctor", "extra"], { encoding: "utf8", env: environment() });
    expect(usage.status).toBe(2);
    expect(usage.stderr).not.toContain("invariantly apply");
  });
});

describe("invariantly apply: shared helpers match the agent commands' own", () => {
  const samples = [
    "A refund never exceeds what was paid.",
    "A refund never exceeds what was paid",
    "  spaced  inner  text..  ",
    "line\r\nbreak\ttab",
    "\x1b[31mred\x1b[0m and \x1b]0;title\x07 osc",
    `bidi ${String.fromCharCode(0x202e)}x${String.fromCharCode(0x2066)} and ${String.fromCharCode(0x2028)} separators ${BOM}`,
    "e" + String.fromCharCode(0x301) + " NFC",
    "x".repeat(250),
  ];
  it("[INV-25] apply prints through the same printable() as the agent commands", () => {
    for (const s of samples) for (const max of [40, 100, 2000]) expect(applyPrintable(s, max)).toBe(analyzePrintable(s, max));
  });
  it("[INV-24] the merge compares statements with propose's normalisation", () => {
    for (const s of samples) expect(normaliseStatement(s)).toBe(proposeNormalise(s));
  });
});
