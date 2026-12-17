import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { openRepo } from "../dist/git.js";
import { realPlanFs } from "../dist/local-plan.js";
import { realToolFs, runTool } from "../dist/local-tools.js";
import { classifyDraft } from "../dist/merge.js";
import { bindDraft, DEFAULT_SCOPE_PROMPT_URL, loadScopePrompt, resolveScope, scopeNameProblem, shellArgument, withScopePrompt, type Scope } from "../dist/scope.js";

// Unit tests of the `--scope` resolver (.ai/specs/2026-12-17-directory-scope.md, *Resolve once*).
// No agent, no server: the resolver only reads. The commands are tested in scope-boundary.test.ts.

const schema = JSON.parse(readFileSync(new URL("../schema/invariants.v0.schema.json", import.meta.url), "utf8")) as object;

/** A work tree with packages a, ab (a prefix of neither), and b; a nested repository; links in and out. */
function tree() {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "invariantly-scope-")));
  const root = join(top, "repo");
  for (const dir of [".git/objects", "packages/a/src", "packages/ab", "packages/b", "packages/with space's", "vendor/nested/.git/objects", "vendor/broken"]) mkdirSync(join(root, dir), { recursive: true });
  mkdirSync(join(top, "repo-other", "x"), { recursive: true });
  writeFileSync(join(root, "packages", "a", "README.md"), "# a\n");
  writeFileSync(join(root, "packages", "b", "README.md"), "# b\n");
  writeFileSync(join(root, "vendor", "broken", ".git"), "not a gitdir file\n");
  symlinkSync(join(root, "packages", "a"), join(root, "packages", "link-a"));
  symlinkSync(join(top, "repo-other"), join(root, "out"));
  symlinkSync(root, join(top, "repo-link"));
  symlinkSync(join(root, "packages", "a"), join(top, "deep-link"));
  return { top, root };
}
const resolveIn = async (root: string, raw: string, cwd = root) => resolveScope(raw, await openRepo(root), cwd);
async function scopeOf(root: string, raw: string, cwd = root): Promise<Scope> {
  const resolved = await resolveIn(root, raw, cwd);
  if (!resolved.ok || resolved.scope === undefined) throw new Error(resolved.ok ? "root" : resolved.reason);
  return resolved.scope;
}

describe("resolving --scope", () => {
  it("[INV-34] resolves from the current directory, through siblings and absolute paths, whatever directory located the repository", async () => {
    const { top, root } = tree();
    const a = join(root, "packages", "a");
    for (const [raw, cwd] of [["packages/a", root], ["./packages//a/", root], [".", a], ["../a", join(root, "packages", "b")], ["src/..", a], [a, top], [join(top, "repo-link", "packages", "a"), top], ["repo/packages/a", top]] as const) {
      const scope = await scopeOf(root, raw, cwd);
      expect([scope.dir, scope.name, scope.root], raw).toEqual([a, "packages/a", root]);
    }
    // [dir] (the repository lookup) and --scope are independent.
    const located = await openRepo(join(root, "packages", "b"));
    expect(await resolveScope(".", located, a)).toMatchObject({ ok: true, scope: { name: "packages/a" } });
  });

  it("[INV-34] the work-tree root is no scope at all", async () => {
    const { top, root } = tree();
    for (const [raw, cwd] of [[".", root], ["../..", join(root, "packages", "a")], [root, top], [join(top, "repo-link"), top], ["packages/..", root]] as const) {
      expect(await resolveIn(root, raw, cwd), raw).toEqual({ ok: true, scope: undefined });
    }
  });

  it("[INV-34] refuses missing, file, outside, look-alike, git metadata, nested and linked selections, and never widens them", async () => {
    const { top, root } = tree();
    const cases: Array<[string, RegExp, string?]> = [
      ["", /empty/],
      ["packages/a\n", /control character/],
      ["packages/\u202ea", /control character/],
      ["packages/none", /does not exist/],
      ["packages/none/../a", /does not exist/],
      ["packages/a/README.md", /not a directory/],
      ["packages/a/README.md/..", /not a directory/],
      ["..", /outside the work tree/],
      ["../repo-other/x", /outside the work tree/],
      [join(top, "repo-other"), /outside the work tree/],
      ["/", /outside the work tree/],
      [".git", /git metadata/],
      [".GIT", /git metadata/],
      [".git/objects", /git metadata/],
      ["vendor/nested", /another git work tree/],
      ["vendor/nested/.git", /git metadata/],
      ["vendor/broken", /cannot be read/],
      ["packages/link-a", /symbolic link/],
      ["packages/link-a/src", /symbolic link/],
      ["packages/link-a/../b", /symbolic link/],
      ["out/x", /symbolic link/],
      [join(top, "deep-link"), /symbolic link/],
      [`${join(top, "repo-link")}/../repo/packages/a`, /symbolic link before/],
      ["../repo-link/packages/a", /symbolic link/],
    ];
    for (const [raw, reason] of cases) {
      const resolved = await resolveIn(root, raw);
      expect(resolved, raw).toMatchObject({ ok: false, reason: expect.stringMatching(reason) });
    }
  });

  it.skipIf(process.getuid?.() === 0)("[INV-34] refuses a directory that cannot be read", async () => {
    const { root } = tree();
    const locked = join(root, "packages", "ab");
    chmodSync(locked, 0o000);
    try {
      expect(await resolveIn(root, "packages/ab")).toMatchObject({ ok: false, reason: expect.stringMatching(/cannot be read/) });
    } finally {
      chmodSync(locked, 0o755);
    }
  });

  it("[INV-34] a directory or parent replaced after the check is noticed, and no guarded call goes through it", async () => {
    for (const replaced of ["packages/a", "packages"]) {
      const { root } = tree();
      const scope = await scopeOf(root, "packages/a");
      const calls: string[] = [];
      const fs = scope.guard({ open: async (p: string) => void calls.push(p), limit: 3 });
      await fs.open("before");
      expect([scope.intact(), calls, fs.limit]).toEqual([true, ["before"], 3]);
      renameSync(join(root, replaced), join(root, "moved"));
      symlinkSync(join(root, "moved"), join(root, replaced)); // the same directory again, but through a link
      expect(scope.intact()).toBe(false);
      await expect(fs.open("after")).rejects.toMatchObject({ code: "the selected directory was replaced" });
      await expect(scope.readRegular(join(scope.dir, "README.md"))).rejects.toBeDefined();
      expect(calls).toEqual(["before"]);
    }
  });

  it("[INV-34] reads only a regular file, never a link, and only the entry that was checked", async () => {
    const { root } = tree();
    const scope = await scopeOf(root, "packages/a");
    const file = join(scope.dir, "README.md");
    expect((await scope.readRegular(file)).toString()).toBe("# a\n");
    symlinkSync(join(root, "packages", "b", "README.md"), join(scope.dir, "linked.md"));
    await expect(scope.readRegular(join(scope.dir, "linked.md"))).rejects.toMatchObject({ code: "symbolic link" });
    await expect(scope.readRegular(join(scope.dir, "src"))).rejects.toMatchObject({ code: "not a regular file" });
    await expect(scope.readRegular(file, { dev: 1, ino: 1 })).rejects.toMatchObject({ code: "replaced while it was read" });
    await expect(scope.readRegular(join(scope.dir, "none"))).rejects.toMatchObject({ code: "ENOENT" });
  });
});

describe("local tools and plan under a scope", () => {
  it("[INV-31] every tool refuses what is outside the selected directory, and reads nothing once it was replaced", async () => {
    const { root } = tree();
    writeFileSync(join(root, "packages", "b", "secret.txt"), "SENTINEL-sibling\n");
    writeFileSync(join(root, "secret.txt"), "SENTINEL-root\n");
    symlinkSync(join(root, "packages", "b"), join(root, "packages", "a", "to-b"));
    const scope = await scopeOf(root, "packages/a");
    const fs = scope.confine(realToolFs());
    const run = async (name: string, args: object) => JSON.stringify(await runTool(scope.dir, name, JSON.stringify(args), fs));
    expect(await run("read_file", { path: "README.md" })).toContain("# a");
    for (const path of ["../b/secret.txt", "../../secret.txt", join(root, "secret.txt"), "to-b/secret.txt"]) expect(await run("read_file", { path }), path).toContain("refused");
    expect(await run("search", { query: "SENTINEL" })).toContain("(no matches)");
    expect(await run("search", { query: "SENTINEL", path: ".." })).toContain("refused");
    const listed = await run("list_files", { depth: 4 });
    expect(listed).toContain("README.md");
    expect(listed).not.toMatch(/secret|packages/);

    renameSync(join(root, "packages", "a"), join(root, "packages", "old"));
    symlinkSync(join(root, "packages", "b"), join(root, "packages", "a"));
    for (const [name, args] of [["read_file", { path: "secret.txt" }], ["search", { query: "SENTINEL" }], ["list_files", {}]] as const) expect(await run(name, args)).not.toMatch(/SENTINEL|secret/);
  });

  it("[INV-31] git metadata is refused under any name, and the seam answers for no path outside", async () => {
    const { root } = tree();
    const scope = await scopeOf(root, "packages/a");
    const plan = scope.confine(realPlanFs());
    for (const path of [root, join(root, "packages", "ab"), join(root, "packages", "b", "README.md"), join(root, ".git")]) await expect(plan.lstat(path), path).rejects.toBeDefined();
    // A git directory kept inside the selected directory, as `git init --separate-git-dir` allows.
    const top = realpathSync(mkdtempSync(join(tmpdir(), "invariantly-scope-git-")));
    mkdirSync(join(top, "pkg", "meta", "objects"), { recursive: true });
    writeFileSync(join(top, ".git"), "gitdir: pkg/meta\n");
    const inner = await scopeOf(top, "pkg");
    await expect(inner.confine(realPlanFs()).lstat(join(top, "pkg", "meta"))).rejects.toBeDefined();
    expect(await resolveIn(top, "pkg/meta")).toMatchObject({ ok: false, reason: expect.stringMatching(/git metadata/) });
  });
});

describe("scope-v1, hints and the draft binding", () => {
  it("[INV-34] the fixed instruction is pinned, holds no placeholder, and marks the version", async () => {
    const text = await loadScopePrompt();
    expect(createHash("sha256").update(readFileSync(DEFAULT_SCOPE_PROMPT_URL)).digest("hex").slice(0, 12)).toBe("9a6b74707a57");
    expect(text).not.toMatch(/\{\{|\$\{/);
    expect(text.endsWith("\n")).toBe(true);
    expect(withScopePrompt({ text: "TASK\n", version: "task-v1+abc" }, text)).toEqual({ text: `TASK\n\n${text}`, version: "task-v1+abc+scope-v1" });
  });

  it("[INV-34] quotes the directory in a command only when the shell needs it", async () => {
    expect(["packages/a", "-x", "a b", "it's", "$(x)", "~a"].map((v) => shellArgument(v, "linux"))).toEqual(["packages/a", "./-x", "'a b'", "'it'\\''s'", "'$(x)'", "'~a'"]);
    expect(shellArgument("a b", "win32")).toBe('"a b"');
    const { root } = tree();
    expect((await scopeOf(root, "packages/with space's")).command("apply")).toBe("invariantly apply --scope 'packages/with space'\\''s'");
    expect((await scopeOf(root, "../a", join(root, "packages", "b"))).command("link")).toBe("invariantly link --scope ../a");
    expect((await scopeOf(root, ".", join(root, "packages", "a"))).command("link")).toBe("invariantly link --scope .");
  });

  it("[INV-25] a bound draft carries its directory as data, and the ordinary recognition (older versions) refuses it", () => {
    for (const [text, keys] of [["# header\nversion: 0\nrules: []\n", ["draftScope", "version", "rules"]], ["# header\nlinks: []\nno_test_found: []\n", ["draftScope", "links", "no_test_found"]]] as const) {
      const bound = bindDraft(text, 'packages/a "b": #c')!;
      expect(Object.keys(parse(bound))).toEqual(keys);
      expect(parse(bound).draftScope).toBe('packages/a "b": #c');
      expect(bound.startsWith("# header\ndraftScope: ")).toBe(true);
      expect(classifyDraft(bound, "d", schema)).toEqual({ kind: "not-draft" });
    }
    expect(["packages/a", "a  b", "a\\b", "C:x"].map(scopeNameProblem)).toEqual([undefined, undefined, undefined, undefined]);
    for (const name of ["", ".", "/", "/a", "../a", "a/../b", "a/", "a//b", "./a", ".git/x", "a/.GIT", "a\nb"]) expect(scopeNameProblem(name), name).toBeDefined();
  });
});

