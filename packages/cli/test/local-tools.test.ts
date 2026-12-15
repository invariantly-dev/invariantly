import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import {
  LIST_MAX_ENTRIES,
  READ_MAX_BYTES,
  realToolFs,
  runTool,
  SEARCH_MAX_MATCHES,
  TOOL_DEFINITIONS,
  type ToolFs,
} from "../dist/local-tools.js";

// Unit tests of the local runner's three read-only tools (local-tools.ts) on a real temporary tree,
// through the one file-system seam, which records every call so a test can show what was opened.

const inside = (root: string, path: string) => {
  const rel = relative(root, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

function tree() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "invariantly-tools-")));
  const root = join(base, "repo");
  const outside = join(base, "outside");
  for (const dir of [root, outside, join(root, "src"), join(root, "sub", ".git"), join(root, ".git"), join(root, "node_modules", "pkg"), join(root, "docs", "deep", "deeper")]) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(join(base, "outside.txt"), "SECRET-outside\n");
  writeFileSync(join(outside, "secret.txt"), "SECRET-outside-dir\n");
  writeFileSync(join(root, "README.md"), "# demo\nRefunds never exceed the charge.\n");
  writeFileSync(join(root, "src", "refund.ts"), "export function refund(amount: number) {\n  // refund rule\n  return amount;\n}\n");
  writeFileSync(join(root, ".git", "config"), "[remote]\n url = https://SECRET-token@example.invalid/repo\n");
  writeFileSync(join(root, "sub", ".git", "config"), "SECRET-sub-git\n");
  writeFileSync(join(root, "node_modules", "pkg", "index.js"), "refund in node_modules\n");
  writeFileSync(join(root, "docs", "deep", "deeper", "note.md"), "deep refund note\n");
  writeFileSync(join(root, "binary.dat"), Buffer.from([0x50, 0x4b, 0x00, 0x01, 0x72, 0x65, 0x66, 0x75, 0x6e, 0x64]));
  writeFileSync(join(root, "latin1.txt"), Buffer.from([0x72, 0x65, 0x66, 0x75, 0x6e, 0x64, 0xe9, 0xe8, 0x0a]));
  symlinkSync(join(root, "README.md"), join(root, "link-inside.md"));
  symlinkSync(outside, join(root, "link-outside"));
  return { base, root, outside };
}

/** The real seam, recording every path it is asked to lstat, open or list. */
function recordingFs(hooks: { beforeOpen?: (path: string) => void } = {}) {
  const real = realToolFs();
  const calls: Array<{ call: string; path: string }> = [];
  const fs: ToolFs = {
    lstat: (path) => {
      calls.push({ call: "lstat", path });
      return real.lstat(path);
    },
    open: (path, flags) => {
      calls.push({ call: "open", path });
      hooks.beforeOpen?.(path);
      return real.open(path, flags);
    },
    readdir: (path) => {
      calls.push({ call: "readdir", path });
      return real.readdir(path);
    },
  };
  return { fs, calls, opened: () => calls.filter((c) => c.call !== "lstat").map((c) => c.path) };
}

const call = (root: string, fs: ToolFs, name: string, args: unknown) => runTool(root, name, typeof args === "string" ? args : JSON.stringify(args), fs);

describe("local tools: confinement", () => {
  it("[INV-31] refuses ../, absolute paths, .git in any case and at any depth, a symlink inside or outside the tree, and a binary file, opening none of them", async () => {
    const t = tree();
    const cases: Array<[unknown, string]> = [
      [{ path: "../outside.txt" }, "outside the work tree"],
      [{ path: "src/../../outside.txt" }, "outside the work tree"],
      [{ path: "/etc/hosts" }, "outside the work tree"],
      [{ path: "C:/Windows/win.ini" }, "outside the work tree"],
      [{ path: "src\\refund.ts" }, "outside the work tree"],
      [{ path: "src/\u0000refund.ts" }, "outside the work tree"],
      [{ path: ".git/config" }, "under .git"],
      [{ path: ".GIT/config" }, "under .git"],
      [{ path: "sub/.git/config" }, "under .git"],
      [{ path: "sub/.Git" }, "under .git"],
      [{ path: "link-inside.md" }, "symbolic link"],
      [{ path: "link-outside/secret.txt" }, "symbolic link"],
      [{ path: "binary.dat" }, "binary file"],
      [{ path: "latin1.txt" }, "binary file"],
    ];
    for (const [args, reason] of cases) {
      const rec = recordingFs();
      const result = await call(t.root, rec.fs, "read_file", args);
      expect(result, JSON.stringify(args)).toMatchObject({ refused: true, reason });
      expect(result.text).not.toContain("SECRET");
      // Nothing outside the tree, under .git or behind a link was opened or listed.
      for (const path of rec.opened()) {
        expect(inside(t.root, path), path).toBe(true);
        expect(path.split("/").some((s) => s.toLowerCase() === ".git"), path).toBe(false);
        expect(path).not.toContain("link-");
      }
      // binary.dat and latin1.txt are opened to read their first bytes; nothing else is.
      if (reason !== "binary file") expect(rec.opened()).toEqual([]);
    }
  });

  it("[INV-31] search and list_files refuse a path through a symbolic link or under .git, and never descend into either", async () => {
    const t = tree();
    for (const name of ["search", "list_files"]) {
      for (const path of ["link-outside", ".git", "sub/.GIT", "../outside"]) {
        const rec = recordingFs();
        const result = await call(t.root, rec.fs, name, name === "search" ? { query: "SECRET", path } : { path });
        expect(result.refused, `${name} ${path}`).toBe(true);
        expect(rec.opened()).toEqual([]);
      }
    }
    const rec = recordingFs();
    const search = await call(t.root, rec.fs, "search", { query: "SECRET" });
    expect(search).toEqual({ refused: false, text: "(no matches)" });
    const list = await call(t.root, rec.fs, "list_files", { depth: 4 });
    expect(list.text).not.toMatch(/\.git|secret/i);
    expect(list.text).toContain("link-outside (symbolic link, not followed)");
    expect(list.text).not.toContain("node_modules");
    for (const path of rec.opened()) {
      expect(inside(t.root, path), path).toBe(true);
      expect(path.split("/").some((s) => s.toLowerCase() === ".git" || s === "node_modules" || s.startsWith("link-")), path).toBe(false);
    }
  });

  it("[INV-31] a directory swapped for a symbolic link to outside the tree between lstat and open is refused, for each tool", async () => {
    for (const [name, args] of [
      ["read_file", { path: "src/refund.ts" }],
      ["search", { query: "SECRET", path: "src" }],
      ["list_files", { path: "src" }],
    ] as const) {
      const t = tree();
      writeFileSync(join(t.outside, "refund.ts"), "SECRET-swapped\n");
      let swapped = false;
      const rec = recordingFs({
        beforeOpen: () => {
          if (swapped) return;
          swapped = true;
          renameSync(join(t.root, "src"), join(t.base, "src-moved"));
          symlinkSync(t.outside, join(t.root, "src"));
        },
      });
      const result = await call(t.root, rec.fs, name, args);
      expect(swapped, name).toBe(true);
      expect(result, name).toMatchObject({ refused: true, reason: "symbolic link" });
      expect(result.text).not.toContain("SECRET");
    }
  });

  it("[INV-31] a parent directory swapped for a symbolic link after its own check is refused, for each tool", async () => {
    // O_NOFOLLOW guards only the last segment; the directories on the way are checked again after the open.
    for (const [name, args] of [
      ["read_file", { path: "docs/deep/deeper/note.md" }],
      ["search", { query: "SECRET", path: "docs/deep" }],
      ["list_files", { path: "docs/deep", depth: 2 }],
    ] as const) {
      const t = tree();
      // Outside the tree, a copy of docs/ made of real directories, so every later segment passes its lstat.
      const copy = join(t.base, "outside-docs");
      mkdirSync(join(copy, "deep", "deeper"), { recursive: true });
      writeFileSync(join(copy, "deep", "deeper", "note.md"), "SECRET-parent-swap\n");
      writeFileSync(join(copy, "deep", "SECRET-name.md"), "SECRET-parent-swap\n");
      const real = realToolFs();
      let swapped = false;
      const fs: ToolFs = {
        lstat: async (path) => {
          const stats = await real.lstat(path);
          if (!swapped && path === join(t.root, "docs")) {
            swapped = true;
            renameSync(join(t.root, "docs"), join(t.base, "docs-moved"));
            symlinkSync(copy, join(t.root, "docs"));
          }
          return stats;
        },
        open: (path, flags) => real.open(path, flags),
        readdir: (path) => real.readdir(path),
      };
      const result = await call(t.root, fs, name, args);
      expect(swapped, name).toBe(true);
      expect(result.text, name).not.toContain("SECRET");
      expect(result.refused || result.text.startsWith("error:"), `${name}: ${result.text}`).toBe(true);
    }
  });

  it("[INV-31] a handle whose inode differs from what lstat saw (a file or directory swapped for another regular one) is refused, for each tool", async () => {
    for (const [name, args, target] of [
      ["read_file", { path: "src/refund.ts" }, "src/refund.ts"],
      ["search", { query: "SECRET", path: "src" }, "src"],
      ["list_files", { path: "src" }, "src"],
    ] as const) {
      const t = tree();
      // Decoys inside the tree (no link anywhere): a regular file and a directory holding a secret.
      writeFileSync(join(t.root, "decoy.txt"), "SECRET-decoy\n");
      mkdirSync(join(t.root, "decoy-dir"));
      writeFileSync(join(t.root, "decoy-dir", "SECRET-name.txt"), "SECRET-decoy\n");
      const real = realToolFs();
      const fs: ToolFs = {
        lstat: (path) => real.lstat(path),
        open: (path, flags) => real.open(path === join(t.root, target) ? join(t.root, target === "src" ? "decoy-dir" : "decoy.txt") : path, flags),
        readdir: (path) => real.readdir(path),
      };
      const result = await call(t.root, fs, name, args);
      expect(result, name).toMatchObject({ refused: true, reason: "symbolic link" });
      expect(result.text).not.toContain("SECRET");
    }
    // search: a file inside the searched directory swapped for another regular file is skipped, never read.
    const t = tree();
    writeFileSync(join(t.root, "decoy.txt"), "refund SECRET-decoy\n");
    const real = realToolFs();
    const fs: ToolFs = { ...real, open: (path, flags) => real.open(path === join(t.root, "src", "refund.ts") ? join(t.root, "decoy.txt") : path, flags) };
    const search = await call(t.root, fs, "search", { query: "refund", path: "src" });
    expect(search.text).not.toContain("SECRET");
  });

  it("[INV-31] .git reached under another name (same device and inode) is refused in a path and never visited by search or list_files", async () => {
    // Simulates a case-folding or normalising file system, or an NTFS short name: `GITALIAS` resolves to `.git`.
    const t = tree();
    const real = realToolFs();
    const alias = (path: string) => path.replace(join(t.root, "GITALIAS"), join(t.root, ".git"));
    const fs: ToolFs = {
      lstat: (path) => real.lstat(alias(path)),
      open: (path, flags) => real.open(alias(path), flags),
      readdir: async (path) => {
        const names = await real.readdir(alias(path));
        return path === t.root ? [...names, "GITALIAS"] : names;
      },
    };
    expect(await call(t.root, fs, "read_file", { path: "GITALIAS/config" })).toMatchObject({ refused: true, reason: "under .git" });
    expect(await call(t.root, fs, "list_files", { path: "GITALIAS" })).toMatchObject({ refused: true, reason: "under .git" });
    expect(await call(t.root, fs, "search", { query: "SECRET", path: "GITALIAS" })).toMatchObject({ refused: true, reason: "under .git" });
    const search = await call(t.root, fs, "search", { query: "SECRET" });
    expect(search).toEqual({ refused: false, text: "(no matches)" });
    const list = await call(t.root, fs, "list_files", { depth: 3 });
    expect(list.text).not.toMatch(/GITALIAS|config/);
    // A normal file is still read through the same seam.
    expect((await call(t.root, fs, "read_file", { path: "README.md" })).text).toContain("1: # demo");
  });

  it("[INV-31] an unknown tool or arguments that are not a JSON object are refused", async () => {
    const t = tree();
    const fs = recordingFs().fs;
    expect(await runTool(t.root, "write_file", "{}", fs)).toMatchObject({ refused: true, reason: "unknown tool" });
    expect(await runTool(t.root, "read_file", "not json", fs)).toMatchObject({ refused: true, reason: "invalid arguments" });
    expect(await runTool(t.root, "read_file", "[1]", fs)).toMatchObject({ refused: true, reason: "invalid arguments" });
    expect(await call(t.root, fs, "read_file", { path: "README.md", max_lines: 401 })).toMatchObject({ refused: true, reason: "invalid arguments" });
    expect(await call(t.root, fs, "search", { query: "x" })).toMatchObject({ refused: true, reason: "invalid arguments" });
    expect(await call(t.root, fs, "list_files", { depth: 5 })).toMatchObject({ refused: true, reason: "invalid arguments" });
    // A missing file is an error result, not a refused call.
    expect(await call(t.root, fs, "read_file", { path: "nope.md" })).toEqual({ refused: false, text: "error: not found: nope.md" });
  });

  it("[INV-13] the tools write nothing: the seam has no write call and the tree is unchanged", async () => {
    const t = tree();
    const before = readFileSync(join(t.root, "README.md"));
    const rec = recordingFs();
    await call(t.root, rec.fs, "read_file", { path: "README.md" });
    await call(t.root, rec.fs, "search", { query: "refund" });
    await call(t.root, rec.fs, "list_files", { depth: 4 });
    expect(new Set(rec.calls.map((c) => c.call))).toEqual(new Set(["lstat", "open", "readdir"]));
    expect(readFileSync(join(t.root, "README.md"))).toEqual(before);
    expect(TOOL_DEFINITIONS.map((d) => d.function.name)).toEqual(["read_file", "search", "list_files"]);
    expect(Buffer.byteLength(JSON.stringify(TOOL_DEFINITIONS))).toBeLessThanOrEqual(2048);
  });
});

describe("local tools: results and caps", () => {
  it("[INV-31] read_file returns numbered lines, at most max_lines and 16 KiB, and says where the file continues", async () => {
    const t = tree();
    const fs = realToolFs();
    expect((await call(t.root, fs, "read_file", { path: "src/refund.ts" })).text).toBe("1: export function refund(amount: number) {\n2:   // refund rule\n3:   return amount;\n4: }");
    expect((await call(t.root, fs, "read_file", { path: "src/refund.ts", start_line: 2, max_lines: 1 })).text).toBe("2:   // refund rule\n[the file continues; next start_line: 3]");
    writeFileSync(join(t.root, "big.txt"), `${"x".repeat(100)}\n`.repeat(2_000));
    const big = (await call(t.root, fs, "read_file", { path: "big.txt" })).text;
    expect(Buffer.byteLength(big)).toBeLessThanOrEqual(READ_MAX_BYTES + 100);
    expect(big).toMatch(/\[the file continues; next start_line: \d+\]$/);
    writeFileSync(join(t.root, "long-line.txt"), "y".repeat(50_000));
    expect(Buffer.byteLength((await call(t.root, fs, "read_file", { path: "long-line.txt" })).text)).toBeLessThanOrEqual(READ_MAX_BYTES + 100);
  });

  it("[INV-31] search is literal, case-insensitive by default, skips node_modules, and returns at most 50 matches", async () => {
    const t = tree();
    const fs = realToolFs();
    const found = (await call(t.root, fs, "search", { query: "REFUND RULE" })).text;
    expect(found).toBe("src/refund.ts:2:   // refund rule");
    expect((await call(t.root, fs, "search", { query: "REFUND RULE", case_sensitive: true })).text).toBe("(no matches)");
    expect((await call(t.root, fs, "search", { query: "ref.nd" })).text).toBe("(no matches)");
    writeFileSync(join(t.root, "many.txt"), "needle\n".repeat(80));
    const many = (await call(t.root, fs, "search", { query: "needle" })).text.split("\n");
    expect(many.filter((l) => l.startsWith("many.txt:"))).toHaveLength(SEARCH_MAX_MATCHES);
    expect(many.at(-1)).toMatch(/more than 50 matches/);
  });

  it("[INV-31] list_files honours depth, marks directories and symbolic links, and stops at 300 entries", async () => {
    const t = tree();
    const fs = realToolFs();
    const shallow = (await call(t.root, fs, "list_files", { depth: 1 })).text.split("\n");
    expect(shallow).toContain("docs/");
    expect(shallow).not.toContain("docs/deep/");
    expect((await call(t.root, fs, "list_files", { depth: 3 })).text.split("\n")).toContain("docs/deep/deeper/");
    mkdirSync(join(t.root, "lots"));
    for (let i = 0; i < 320; i++) writeFileSync(join(t.root, "lots", `f${String(i).padStart(3, "0")}.txt`), "");
    const lots = (await call(t.root, fs, "list_files", { path: "lots" })).text.split("\n");
    expect(lots).toHaveLength(LIST_MAX_ENTRIES + 1);
    expect(lots.at(-1)).toMatch(/listing stopped at 300 entries/);
  });
});
