import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  describePlan,
  isDocumentation,
  makePlan,
  MAX_PLAN_FILES,
  pack,
  parsePasses,
  planHash,
  prefixesOf,
  SKIP_CATEGORIES,
  type PlanFs,
  type PlanStats,
} from "../dist/local-plan.js";

// Unit tests of `plan-v1` (local-plan.ts; .ai/specs/2026-12-16-local-runner-directed-passes.md,
// *The plan*) over an in-memory file system behind the plan's one seam, which records every call.
// No model, no connection, no write.

type Node = string | Buffer | { link: string } | { dir: true };
const ROOT = "/r";

/** An in-memory tree; `order` decides the order `readdir` returns names in (to prove it does not matter). */
function memFs(files: Record<string, Node>, order: (names: string[]) => string[] = (n) => n) {
  const entries = new Map<string, Node>();
  entries.set(ROOT, { dir: true });
  for (const [path, node] of Object.entries(files)) {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) entries.set(`${ROOT}/${parts.slice(0, i).join("/")}`, { dir: true });
    entries.set(`${ROOT}/${path}`, node);
  }
  const ino = new Map([...entries.keys()].map((k, i) => [k, i + 1]));
  const calls: Array<{ call: string; path: string }> = [];
  const stats = (path: string): PlanStats => {
    const node = entries.get(path);
    if (node === undefined) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    const kind = typeof node === "string" || Buffer.isBuffer(node) ? "file" : "link" in node ? "link" : "dir";
    return {
      dev: 1,
      ino: ino.get(path)!,
      size: kind === "file" ? Buffer.byteLength(node as string | Buffer) : 0,
      isFile: () => kind === "file",
      isDirectory: () => kind === "dir",
      isSymbolicLink: () => kind === "link",
    };
  };
  const fs: PlanFs = {
    async lstat(path) {
      calls.push({ call: "lstat", path });
      return stats(path);
    },
    async readdir(path) {
      calls.push({ call: "readdir", path });
      const prefix = `${path}/`;
      return order([...entries.keys()].filter((k) => k.startsWith(prefix) && !k.slice(prefix.length).includes("/")).map((k) => k.slice(prefix.length)));
    },
    async open(path) {
      calls.push({ call: "open", path });
      const node = entries.get(path)!;
      const data = Buffer.isBuffer(node) ? node : Buffer.from(node as string, "utf8");
      return {
        stat: async () => stats(path),
        read: async (buffer: Buffer, offset: number, length: number, position: number) => ({ bytesRead: data.copy(buffer, offset, position, position + length) }),
        close: async () => {},
      };
    },
  };
  return { fs, calls };
}

const text = (bytes: number) => "x".repeat(bytes);
const reversed = (names: string[]) => [...names].sort().reverse();
const shuffled = (seed: number) => (names: string[]) => {
  const out = [...names];
  let s = seed;
  for (let i = out.length - 1; i > 0; i--) {
    s = (s * 9301 + 49297) % 233280;
    const j = Math.floor((s / 233280) * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
};

const TREE: Record<string, Node> = {
  "README.md": text(400),
  "docs/guide.md": text(300),
  "docs/api.rst": text(200),
  "CONTRIBUTING": text(50),
  "src/a/one.ts": text(900),
  "src/a/two.ts": text(800),
  "src/b/three.ts": text(1200),
  "src/c.ts": text(300),
  "lib/util.py": text(700),
  "lib/deep/x.py": text(500),
  "Makefile": text(100),
  "pnpm-lock.yaml": text(5000),
  "app.min.js": text(100),
  "app.js.map": text(100),
  "big.json": text(256 * 1024 + 1),
  "logo.png": Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]),
  "CHANGELOG.md": text(100),
  "history.txt": text(10),
  "link.ts": { link: "src/c.ts" },
  "node_modules/pkg/index.js": text(100),
  "dist/out.js": text(100),
  ".git/config": "SECRET",
  ".GIT/HEAD": "SECRET",
  ".github/workflows/ci.yml": text(150),
  ".venv/lib/site.py": text(150),
  "src/.cache/blob.ts": text(150),
  ".eslintrc.json": text(40),
};

describe("plan-v1: deterministic, disjoint and complete", () => {
  it("[INV-33] the same tree and n give the same plan and hash whatever order directory entries come in", async () => {
    const plans = [];
    for (const order of [(n: string[]) => n, reversed, shuffled(1), shuffled(7)]) {
      const r = await makePlan(ROOT, 4, memFs(TREE, order).fs);
      if (!r.ok) throw new Error(r.reason);
      plans.push(r.plan);
    }
    for (const plan of plans.slice(1)) expect(plan).toEqual(plans[0]);
    expect(plans[0]!.hash).toMatch(/^plan-v1\+[0-9a-f]{12}$/);
    expect(plans[0]!.hash).toBe(planHash(4, plans[0]!.passes));
    // The hash is over the canonical JSON of n and the files of each pass, nothing else.
    const other = await makePlan(ROOT, 5, memFs(TREE).fs);
    expect(other.ok && other.plan.hash).not.toBe(plans[0]!.hash);
  });

  it("[INV-33] every walked regular file is in exactly one pass or counted in exactly one skip category; .git is never entered, in any case", async () => {
    const { fs, calls } = memFs(TREE);
    const r = await makePlan(ROOT, 4, fs);
    if (!r.ok) throw new Error(r.reason);
    const planned = r.plan.passes.flatMap((p) => p.files);
    expect(new Set(planned).size).toBe(planned.length);
    expect([...planned].sort()).toEqual(
      ["README.md", "docs/guide.md", "docs/api.rst", "CONTRIBUTING", "src/a/one.ts", "src/a/two.ts", "src/b/three.ts", "src/c.ts", "lib/util.py", "lib/deep/x.py", "Makefile", ".eslintrc.json"].sort(),
    );
    expect(r.plan.skipped).toEqual({ lockfiles: 1, generated: 2, large: 1, binary: 1, history: 2, "symbolic links": 1, unreadable: 0 });
    expect(r.plan.notEntered).toEqual([".cache", ".github", ".venv", "dist", "node_modules"]);
    const notEntered = /(^|\/)(\.[^/]*|node_modules|dist)\//;
    const walkedFiles = Object.entries(TREE).filter(([p, n]) => !notEntered.test(p) && !(typeof n === "object" && !Buffer.isBuffer(n) && "dir" in n));
    expect(planned.length + SKIP_CATEGORIES.reduce((sum, c) => sum + r.plan.skipped[c], 0)).toBe(walkedFiles.length);
    expect(r.plan.files).toBe(planned.length);
    // Nothing under .git or a skipped directory is looked at; name-based skips and large files are never opened.
    expect(calls.some((c) => /\/\.git(\/|$)|\/\.GIT(\/|$)|node_modules\/|dist\/|\.github|\.venv|\.cache/.test(c.path) && c.call !== "lstat")).toBe(false);
    expect(calls.filter((c) => /\/\.(github|venv|cache)\//.test(c.path))).toEqual([]);
    expect(calls.filter((c) => /\.git\/|\.GIT\//.test(c.path))).toEqual([]);
    const opened = calls.filter((c) => c.call === "open").map((c) => c.path.slice(ROOT.length + 1));
    for (const name of ["pnpm-lock.yaml", "app.min.js", "app.js.map", "big.json", "CHANGELOG.md", "history.txt", "link.ts"]) expect(opened).not.toContain(name);
    expect(opened).toContain("logo.png");
    expect(calls.every((c) => ["lstat", "readdir", "open"].includes(c.call))).toBe(true);
  });

  it("[INV-33] documentation passes come first and hold exactly the documentation files; no documentation, no documentation pass", async () => {
    const r = await makePlan(ROOT, 4, memFs(TREE).fs);
    if (!r.ok) throw new Error(r.reason);
    const docs = r.plan.passes.filter((p) => p.kind === "documentation");
    expect(docs.length).toBeGreaterThanOrEqual(1);
    expect(r.plan.passes.slice(0, docs.length).every((p) => p.kind === "documentation")).toBe(true);
    expect(docs.flatMap((p) => p.files).sort()).toEqual(["CONTRIBUTING", "README.md", "docs/api.rst", "docs/guide.md"].sort());
    expect(r.plan.passes.filter((p) => p.kind === "source").flatMap((p) => p.files).every((f) => !isDocumentation(f))).toBe(true);
    const noDocs = await makePlan(ROOT, 3, memFs({ "src/a.ts": text(10), "src/b.ts": text(10), "lib/c.ts": text(10) }).fs);
    expect(noDocs.ok && noDocs.plan.passes.map((p) => p.kind)).toEqual(["source", "source", "source"]);
    // Documentation is a share of n by bytes (Q15 (b)), at least 1, never all n when source exists.
    const mostlyDocs = await makePlan(ROOT, 4, memFs({ "a.md": text(3000), "b/c.md": text(3000), "d/e.md": text(3000), "src/x.ts": text(100) }).fs);
    expect(mostlyDocs.ok && mostlyDocs.plan.passes.map((p) => p.kind)).toEqual(["documentation", "documentation", "documentation", "source"]);
    const onlyDocs = await makePlan(ROOT, 2, memFs({ "a.md": text(10), "b.md": text(10) }).fs);
    expect(onlyDocs.ok && onlyDocs.plan.passes.map((p) => p.kind)).toEqual(["documentation", "documentation"]);
    for (const name of ["README", "readme.txt", "Security.md", "LICENSE-MIT", "notes.MDX", "x.adoc"]) expect(isDocumentation(name)).toBe(true);
    for (const name of ["requirements.txt", "src/readme_parser.ts.bak", "doc.txt"]) expect(isDocumentation(name)).toBe(name === "src/readme_parser.ts.bak");
  });

  it("[INV-33] no directory whose name starts with a dot is entered, at the root or nested; each is listed once, cleaned for printing; dot-files are still planned (Q16)", async () => {
    const base: Record<string, Node> = { "README.md": text(100), "src/app.ts": text(300), ".env.example": text(20) };
    const withDots: Record<string, Node> = {
      ...base,
      ".agents/skills/notes.md": text(9000),
      ".tooling/guide.md": text(9000),
      ".venv/lib/python/site.py": text(500),
      "src/.cache/x.ts": text(50),
      "src/nested/.hidden/y.md": text(50),
      ".bidi\u202edir/z.md": text(50),
    };
    const { fs, calls } = memFs(withDots);
    const r = await makePlan(ROOT, 3, fs);
    if (!r.ok) throw new Error(r.reason);
    expect(r.plan.passes.flatMap((p) => p.files).sort()).toEqual([".env.example", "README.md", "src/app.ts"]);
    expect(r.plan.notEntered).toEqual([".agents", ".bidi\u202edir", ".cache", ".hidden", ".tooling", ".venv"]);
    expect(calls.some((c) => c.call !== "lstat" && /\/\.(agents|tooling|venv|cache|hidden|bidi)/.test(c.path))).toBe(false);
    const printed = describePlan(r.plan, [50_000], 32768).join("\n");
    expect(printed).toContain("directories not entered: .agents, .bididir, .cache, .hidden, .tooling, .venv");
    expect(printed).not.toContain("\u202e");
    // The dot-directories change nothing in the plan or its hash; a dot-file does.
    const without = await makePlan(ROOT, 3, memFs(base).fs);
    expect(without.ok && without.plan.hash).toBe(r.plan.hash);
    const noDotFile = await makePlan(ROOT, 3, memFs({ "README.md": text(100), "src/app.ts": text(300) }).fs);
    expect(noDotFile.ok && noDotFile.plan.hash).not.toBe(r.plan.hash);
  });

  it("[INV-33] a name the tools would refuse (a control character or a backslash) is never planned: a file or a whole directory is counted once as unreadable", async () => {
    const r = await makePlan(ROOT, 2, memFs({ "ok.ts": text(10), "bad\nname.ts": text(10), "odd\\dir/inner.ts": text(10), "README.md": text(10) }).fs);
    if (!r.ok) throw new Error(r.reason);
    expect(r.plan.passes.flatMap((p) => p.files).sort()).toEqual(["README.md", "ok.ts"]);
    expect(r.plan.skipped.unreadable).toBe(2);
  });

  it("[INV-33] more than 20,000 files, or nothing to plan, is refused before anything else", async () => {
    const many: Record<string, Node> = {};
    for (let i = 0; i <= MAX_PLAN_FILES; i++) many[`d${i % 50}/f${i}.ts`] = "";
    const r = await makePlan(ROOT, 2, memFs(many).fs);
    expect(r).toEqual({ ok: false, reason: "the tree has more than 20,000 files; --passes is not available for it" });
    const empty = await makePlan(ROOT, 2, memFs({ "pnpm-lock.yaml": "x", "logo.png": Buffer.from([0]) }).fs);
    expect(empty).toEqual({ ok: false, reason: "nothing to analyse with --passes" });
  });

  it("[INV-33] packing keeps byte order, splits large directories into their children, and minimises the largest of at most k passes", () => {
    const f = (path: string, size: number) => ({ path, size });
    // One directory that fits T stays one unit; a larger one is split into its children.
    expect(pack([f("a/1", 10), f("a/2", 10), f("b/1", 10), f("b/2", 10)], 2)).toEqual([["a/1", "a/2"], ["b/1", "b/2"]]);
    expect(pack([f("a/1", 30), f("a/2", 30), f("b/1", 10), f("c/1", 10)], 2)).toEqual([["a/1"], ["a/2", "b/1", "c/1"]]);
    // Hand-checked minimum: sizes 5,1,1,1,5 into 3 groups → largest 5 (5 | 1,1,1 | 5).
    expect(pack([f("a", 5), f("b", 1), f("c", 1), f("d", 1), f("e", 5)], 3)).toEqual([["a"], ["b", "c", "d"], ["e"]]);
    // Sizes 4,4,4,4 into 3 → largest 8 (greedy at 8: 4,4 | 4,4 = 2 groups ≤ 3).
    expect(pack([f("a", 4), f("b", 4), f("c", 4), f("d", 4)], 3)).toEqual([["a", "b"], ["c", "d"]]);
    // A tree with fewer units than k gives fewer passes; a directory over T = ⌈S ÷ k⌉ is split even when small.
    expect(pack([f("only/a", 1), f("only/b", 1)], 5)).toEqual([["only/a"], ["only/b"]]);
    expect(pack([f("only/a", 1), f("only/b", 1)], 1)).toEqual([["only/a", "only/b"]]);
    // Units are ordered by full paths in byte order: "a-b" < "a.txt" < "a/…".
    expect(pack([f("a-b", 1), f("a.txt", 1), f("a/x", 1)], 3)).toEqual([["a-b"], ["a.txt"], ["a/x"]]);
    expect(pack([], 3)).toEqual([]);
  });

  it("[INV-33] a small tree gives fewer passes than --passes, and the printed plan says so; skipped files are counted, never named", async () => {
    const r = await makePlan(ROOT, 6, memFs({ "README.md": text(10), "src/a.ts": text(10), "yarn.lock": "x", "secret-name.map": "x" }).fs);
    if (!r.ok) throw new Error(r.reason);
    expect(r.plan.passes).toHaveLength(2);
    const lines = describePlan(r.plan, [50_000, 51_000], 32768);
    expect(lines[0]).toBe(`${r.plan.hash}: 2 passes (fewer than --passes 6: the tree is small) for 2 files (20 bytes); --passes 6`);
    expect(lines.slice(1)).toEqual([
      "  pass 1 (documentation): 1 file, 10 bytes — README.md",
      "  pass 2: 1 file, 10 bytes — src/",
      "  skipped: 1 lockfile, 1 generated",
      "  each pass can read 48–49 KiB at --context 32768 (the budget depends on the pass message)",
    ]);
    expect(lines.join("\n")).not.toMatch(/yarn|secret-name/);
  });

  it("[INV-33] the prefixes of a pass are the smallest directories whose planned files are exactly the pass's", () => {
    const all = ["docs/a.md", "src/a/1.ts", "src/a/2.ts", "src/b/1.ts", "src/README.md"];
    expect(prefixesOf(["src/a/1.ts", "src/a/2.ts", "src/b/1.ts"], all)).toEqual(["src/a/", "src/b/"]);
    expect(prefixesOf(["docs/a.md", "src/README.md"], all)).toEqual(["docs/", "src/README.md"]);
    expect(prefixesOf(all, all)).toEqual(["./"]);
  });

  it("[INV-33] n is part of the plan hash: the same tree with two --passes values that give the same passes gets two different hashes", async () => {
    // A tree so small that --passes 2 and --passes 3 both plan one source pass holding its one file.
    const tree = { "src/only.ts": text(64) };
    const two = await makePlan(ROOT, 2, memFs(tree).fs);
    const three = await makePlan(ROOT, 3, memFs(tree).fs);
    if (!two.ok || !three.ok) throw new Error("plan");
    expect(two.plan.passes).toEqual(three.plan.passes);
    expect(two.plan.passes.map((p) => [p.kind, p.files])).toEqual([["source", ["src/only.ts"]]]);
    expect(two.plan.hash).not.toBe(three.plan.hash);
    // Each hash is SHA-256 over the canonical JSON with its own n, nothing else.
    const expected = (n: number) => `plan-v1+${createHash("sha256").update(JSON.stringify({ plan: "plan-v1", n, passes: [["src/only.ts"]] }), "utf8").digest("hex").slice(0, 12)}`;
    expect(two.plan.hash).toBe(expected(2));
    expect(three.plan.hash).toBe(expected(3));
  });

  it("[INV-33] --passes takes a whole number from 2 to 12 only", () => {
    for (const ok of ["2", "12", 7]) expect(parsePasses(ok)).toBe(Number(ok));
    for (const bad of ["1", "13", "0", "-2", "2.5", "abc", "", " 3", "03x", 1, 13, undefined, true]) expect(parsePasses(bad)).toBeUndefined();
  });
});
