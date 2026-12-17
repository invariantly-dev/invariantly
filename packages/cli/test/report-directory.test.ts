import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { usableDirectory, withinDirectory } from "../dist/report.js";
import {
  bin, cli, PY_TEST, put, pytestReport, registry, repository, setDirectory, SLOW, TS_TEST, vitestReport, type Output, type Repository,
} from "./report-directory-fixture.js";

// A runner report belongs to a directory (.ai/specs/2026-12-17-report-directory-binding.md; INV-35), through the
// built CLI. Two packages, `a` and `b`, hold a test with the same relative path and name, and a registry whose only
// rule links it. A registry at the work-tree root is pinned in report-directory-golden.test.ts.

interface Runner { name: string; report: string; link: string; file: string; source: string; content: string; roots: string[] }
const PYTEST: Runner = {
  name: "pytest JUnit", report: "py.xml", link: "test_price.py::test_price", file: "test_price.py", source: PY_TEST, content: pytestReport(), roots: [],
};
/**
 * Vitest names files by absolute path. A shared prefix, as when a container mounts each package at one path, maps the
 * report of either package to both, so the sibling case fails on 0.0.19 and does not pass because nothing is mapped.
 */
const VITEST: Runner = {
  name: "Vitest JSON", report: "ts.json", link: "price.test.ts::price", file: "price.test.ts", source: TS_TEST, content: vitestReport("/w/price.test.ts"), roots: ["--report-root", "/w"],
};
const RUN = ["--run-id", "123"];
const STRICT = [...RUN, "--require-provenance", "--require-execution"];
const HINT = "its evidence still counts (use --require-provenance to refuse it)";
const posix = process.platform !== "win32";

/** A repository with the runner's test and a registry in each of `dirs`, and one report at the root, not stamped. */
function packages(runner: Runner, dirs: string[]): Repository {
  const r = repository(Object.fromEntries(dirs.flatMap((dir) => [[`${dir}/invariants.yaml`, registry(runner.link)], [`${dir}/${runner.file}`, runner.source]])));
  put(r.dir, { [runner.report]: runner.content });
  return r;
}

/** Stamps the report at the root for `directory`, without the output. */
function stamped(r: Repository, runner: Runner, directory: string): void {
  const run = cli(r.dir, "stamp", runner.report, ...RUN, "--scope", directory);
  expect(run.status, run.stderr).toBe(0);
}

const check = (r: Repository, runner: Runner, file: string, flags: string[]): Output => cli(r.dir, "check", file, "--report", runner.report, ...runner.roots, ...flags);

interface Doc {
  ok: boolean; schemaVersion: number;
  provenance: { directory?: string | null };
  reports: { provenance: { status: string; reasons: string[]; directory?: string | null } }[];
  warnings: { code: string; message: string }[];
}

/** Without the flag: the report counts (exit `0`, 1 of 1 executed), and its provenance and warnings are these. */
function advisory(r: Repository, runner: Runner, file: string): Pick<Doc, "provenance" | "warnings"> & Doc["reports"][number]["provenance"] {
  const human = check(r, runner, file, RUN);
  expect(human.status, human.stderr).toBe(0);
  expect(human.stdout).toContain("Executed: 1 of 1 linked rules");
  const json = check(r, runner, file, [...RUN, "--json"]);
  expect(json.status).toBe(0);
  const doc = JSON.parse(json.stdout) as Doc;
  expect(doc.schemaVersion).toBe(1);
  expect(doc.ok).toBe(true);
  expect(human.stderr).toBe(doc.warnings.map(({ message }) => `⚠ ${message}\n`).join(""));
  return { ...doc.reports[0]!.provenance, provenance: doc.provenance, warnings: doc.warnings };
}

/** With `--require-provenance`: exit `2`, nothing on stdout, also with `--json`, and the one refused report with its reason. */
function refused(r: Repository, runner: Runner, file: string, reason: string): void {
  for (const flags of [STRICT, [...STRICT, "--json"]]) {
    expect(check(r, runner, file, flags)).toEqual({
      status: 2, stdout: "", stderr: `✖ --require-provenance: 1 of 1 report refused; nothing was checked\n${runner.report}: ${reason}\n`,
    });
  }
}

function accepted(r: Repository, runner: Runner, file: string, directory: string): void {
  const strict = check(r, runner, file, STRICT);
  expect(strict.status, strict.stderr).toBe(0);
  expect(strict.stdout).toContain("Executed: 1 of 1 linked rules");
  expect(strict.stdout).toContain(`Provenance: required; 1 of 1 reports match this commit (${r.head.slice(0, 7)}), directory (${directory}) and run (123 attempt 1)\n`);
}

describe.each([PYTEST, VITEST])("a registry below the work-tree root, $name", (runner) => {
  it("[INV-35] [INV-08] accepts the package's own report, with and without the flag", () => {
    const r = packages(runner, ["a", "b"]);
    // The default: stamped from inside the package.
    expect(cli(join(r.dir, "a"), "stamp", `../${runner.report}`, ...RUN).status).toBe(0);
    accepted(r, runner, "a/invariants.yaml", "a");
    const own = advisory(r, runner, "a/invariants.yaml");
    expect(own).toMatchObject({ status: "match", reasons: [], directory: "a", warnings: [] });
    expect(own.provenance).toEqual({ required: false, commit: r.head, run: { provider: "cli", id: "123", attempt: "1" }, directory: "a" });
    // Named from inside the package, the registry's directory is the same.
    const inside = cli(join(r.dir, "a"), "check", "--report", `../${runner.report}`, ...runner.roots, ...STRICT);
    expect(inside.status, inside.stderr).toBe(0);
    expect(inside.stdout).toContain("directory (a)");
  }, SLOW);

  it("[INV-35] [INV-08] refuses a sibling's report with identical test ids; without the flag it counts, with a warning", () => {
    const r = packages(runner, ["a", "b"]);
    expect(cli(join(r.dir, "b"), "stamp", `../${runner.report}`, ...RUN).status).toBe(0);
    refused(r, runner, "a/invariants.yaml", "provenance mismatch: directory b ≠ registry directory a");
    const sibling = advisory(r, runner, "a/invariants.yaml");
    expect(sibling).toMatchObject({ status: "mismatch", reasons: ["directory"], directory: "b", provenance: { directory: "a" } });
    expect(sibling.warnings).toEqual([{
      code: "report-provenance-mismatch", path: runner.report, message: `${runner.report}: provenance mismatch: directory b ≠ registry directory a; ${HINT}`,
    }]);
    // The same report is right for b.
    accepted(r, runner, "b/invariants.yaml", "b");
  }, SLOW);

  it("[INV-35] [INV-08] accepts a report stamped below the registry's directory", () => {
    const r = packages(runner, ["a"]);
    mkdirSync(join(r.dir, "a/backend/api"), { recursive: true });
    stamped(r, runner, "a/backend/api");
    accepted(r, runner, "a/invariants.yaml", "a");
    expect(advisory(r, runner, "a/invariants.yaml")).toMatchObject({ status: "match", directory: "a/backend/api", warnings: [] });
  }, SLOW);

  it("[INV-35] [INV-08] refuses a report stamped above the registry, at the root or in between, and names --scope", () => {
    const hint = "(stamp in the directory the tests belong to, or with --scope)";
    for (const [directory, shown] of [[".", "."], ["packages", "packages"]] as const) {
      const r = packages(runner, ["packages/a"]);
      stamped(r, runner, directory);
      refused(r, runner, "packages/a/invariants.yaml", `provenance mismatch: directory ${shown} ≠ registry directory packages/a ${hint}`);
      expect(advisory(r, runner, "packages/a/invariants.yaml")).toMatchObject({ status: "mismatch", reasons: ["directory"], directory: shown });
    }
  }, SLOW);

  it("[INV-35] [INV-08] refuses a manifest without a directory (0.0.13 to 0.0.19); without the flag it counts, with a warning", () => {
    const r = packages(runner, ["a"]);
    stamped(r, runner, "a");
    setDirectory(r.dir, runner.report, undefined);
    const reason = "provenance not checked: its manifest records no directory, and the registry is in a (run the tests again and stamp with @invariantly/cli 0.0.20 or later)";
    refused(r, runner, "a/invariants.yaml", reason);
    const old = advisory(r, runner, "a/invariants.yaml");
    expect(old).toMatchObject({ status: "unchecked", reasons: ["directory-not-recorded"], directory: null, provenance: { directory: "a" } });
    expect(old.warnings).toEqual([{ code: "report-provenance-unchecked", path: runner.report, message: `${runner.report}: ${reason}; ${HINT}` }]);
  }, SLOW);
});

describe("the comparison", () => {
  it("[INV-35] [INV-08] is by path segments: a and ab are siblings, in both directions", () => {
    const r = packages(PYTEST, ["packages/a", "packages/ab"]);
    stamped(r, PYTEST, "packages/ab");
    refused(r, PYTEST, "packages/a/invariants.yaml", "provenance mismatch: directory packages/ab ≠ registry directory packages/a");
    accepted(r, PYTEST, "packages/ab/invariants.yaml", "packages/ab");
    rmSync(join(r.dir, "py.xml.provenance.json"));
    stamped(r, PYTEST, "packages/a");
    refused(r, PYTEST, "packages/ab/invariants.yaml", "provenance mismatch: directory packages/a ≠ registry directory packages/ab");
  }, SLOW);

  it("[INV-35] is case-sensitive, ignores Unicode normalization, and reads no path but clean relative ones", () => {
    expect(withinDirectory("packages/a", "packages/a")).toBe(true);
    expect(withinDirectory("packages/a/b", "packages/a")).toBe(true);
    expect(withinDirectory("packages/a/b", ".")).toBe(true);
    expect(withinDirectory(".", "packages/a")).toBe(false);
    expect(withinDirectory("packages", "packages/a")).toBe(false);
    expect(withinDirectory("Packages/a", "packages/a")).toBe(false);
    expect(withinDirectory("caf\u00e9/x", "cafe\u0301")).toBe(true);
    expect(withinDirectory("cafe\u0301", "caf\u00e9")).toBe(true);
    for (const value of [".", "a", "packages/a", "a b", "..a/b..", ".hidden", "C:", "a:b/c"]) expect(usableDirectory(value), value).toBe(true);
    for (const value of ["", "/", "/a", "a/", "a//b", "./a", "a/./b", "..", "a/../b", "C:\\work\\b", "C:/work/b", "\\\\host\\share", "a\nb", "a\u0085", "a\u202eb", "a\u2028", null, 7, ["a"], { a: 1 }]) {
      expect(usableDirectory(value), JSON.stringify(value)).toBe(false);
    }
  });

  it("[INV-35] [INV-08] an unusable directory is a malformed manifest, is never printed and is never opened", () => {
    const r = packages(PYTEST, ["a"]);
    const reason = "provenance mismatch: malformed manifest: py.xml.provenance.json directory is not a clean path relative to the work-tree root";
    stamped(r, PYTEST, "a");
    for (const value of [join(r.dir, "a"), "a/../a", "../repo/a", "a\u001b[31m", "", 7, null, { nested: "a" }]) {
      setDirectory(r.dir, "py.xml", value);
      refused(r, PYTEST, "a/invariants.yaml", reason);
    }
    expect(advisory(r, PYTEST, "a/invariants.yaml")).toMatchObject({ status: "mismatch", reasons: ["malformed manifest"], directory: null });

    put(r.dir, { "elsewhere/file.txt": "x" });
    setDirectory(r.dir, "py.xml", "elsewhere");
    const trace = join(dirname(r.dir), "fs.jsonl");
    const preload = fileURLToPath(new URL("./fixtures/fs-trace.mjs", import.meta.url));
    const traced = spawnSync(process.execPath, ["--import", preload, bin, "check", "a/invariants.yaml", "--report", "py.xml"], {
      cwd: r.dir, encoding: "utf8", env: { ...process.env, INVARIANTLY_FS_TRACE: trace },
    });
    expect(traced.stderr).toContain("directory elsewhere ≠ registry directory a");
    const entries = readFileSync(trace, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { kind: string; path: string });
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.filter(({ path }) => path.startsWith(join(r.dir, "elsewhere")))).toEqual([]);
    expect(entries.filter(({ kind }) => kind === "write" || kind === "spawn")).toEqual([]);
  }, SLOW);

  it("[INV-35] [INV-08] names every reason of one report, and only the refused one of several", () => {
    const r = packages(PYTEST, ["a", "b"]);
    put(r.dir, { "own.xml": `${PYTEST.content}\n` });
    stamped(r, PYTEST, "b");
    expect(cli(r.dir, "stamp", "own.xml", ...RUN, "--scope", "a").status).toBe(0);
    const both = cli(r.dir, "check", "a/invariants.yaml", "--report", "own.xml", "--report", "py.xml", ...STRICT);
    expect(both).toEqual({ status: 2, stdout: "", stderr: "✖ --require-provenance: 1 of 2 reports refused; nothing was checked\npy.xml: provenance mismatch: directory b ≠ registry directory a\n" });
    const other = ["--run-id", "124", "--require-provenance"];
    expect(check(r, PYTEST, "a/invariants.yaml", other).stderr).toContain("py.xml: provenance mismatch: run 123 ≠ 124; directory b ≠ registry directory a\n");
    // With another mismatch, a missing directory is named as well and the status is mismatch.
    setDirectory(r.dir, "py.xml", undefined);
    expect(check(r, PYTEST, "a/invariants.yaml", other).stderr).toContain("py.xml: provenance mismatch: run 123 ≠ 124; its manifest records no directory, and the registry is in a (");
    const doc = JSON.parse(check(r, PYTEST, "a/invariants.yaml", ["--run-id", "124", "--json"]).stdout) as Doc;
    expect(doc.reports[0]!.provenance).toMatchObject({ status: "mismatch", reasons: ["run", "directory-not-recorded"], directory: null });
  }, SLOW);

  it("[INV-35] [INV-08] without a HEAD commit the existing message stays; a wrong directory is still a mismatch", () => {
    const r = packages(PYTEST, ["a", "b"]);
    stamped(r, PYTEST, "a");
    r.git("checkout", "-q", "--orphan", "unborn");
    const noHead = "provenance not checked: no HEAD commit to compare with (HEAD is unborn: refs/heads/unborn has no commit yet)";
    refused(r, PYTEST, "a/invariants.yaml", noHead);
    refused(r, PYTEST, "b/invariants.yaml", "provenance mismatch: directory a ≠ registry directory b");
    setDirectory(r.dir, "py.xml", undefined);
    refused(r, PYTEST, "a/invariants.yaml", noHead);
  }, SLOW);

  it("[INV-35] [INV-08] compares without a run too, and the summary line names the directory", () => {
    const r = packages(PYTEST, ["a", "b"]);
    stamped(r, PYTEST, "a");
    const own = check(r, PYTEST, "a/invariants.yaml", ["--require-provenance"]);
    expect(own.status, own.stderr).toBe(0);
    expect(own.stdout).toContain(`Provenance: required; 1 of 1 reports match this commit (${r.head.slice(0, 7)}) and directory (a); run not compared\n`);
    expect(check(r, PYTEST, "b/invariants.yaml", ["--require-provenance"]).status).toBe(2);
    const sibling = check(r, PYTEST, "b/invariants.yaml", RUN);
    expect(sibling.stdout).toContain(`Provenance: 0 of 1 reports match this commit (${r.head.slice(0, 7)}), directory (b) and run (123 attempt 1); 1 mismatch\n`);
  }, SLOW);
});

describe.runIf(posix)("a registry reached through a symbolic link, or with an odd name", () => {
  it("[INV-35] [INV-08] counts at its real path inside the work tree", () => {
    const r = packages(PYTEST, ["packages/a", "b/sub"]);
    symlinkSync("packages/a", join(r.dir, "link"));
    stamped(r, PYTEST, "packages/a");
    accepted(r, PYTEST, "link/invariants.yaml", "packages/a");
    // `sub/../invariants.yaml` is the file the OS opens, in b, not the one the text names, at the root.
    symlinkSync("b/sub", join(r.dir, "sub"));
    put(r.dir, { "b/invariants.yaml": registry(PYTEST.link) });
    refused(r, PYTEST, "sub/../invariants.yaml", "provenance mismatch: directory packages/a ≠ registry directory b");
  }, SLOW);

  it("[INV-35] [INV-08] is the same when the whole repository is reached through a link", () => {
    const r = packages(PYTEST, ["a", "b"]);
    const checkout = join(dirname(r.dir), "checkout");
    symlinkSync(r.dir, checkout);
    stamped(r, PYTEST, "a");
    accepted(r, PYTEST, join(checkout, "a/invariants.yaml"), "a");
    refused(r, PYTEST, join(checkout, "b/invariants.yaml"), "provenance mismatch: directory a ≠ registry directory b");
  }, SLOW);

  it("[INV-35] [INV-08] a registry directory is printed without control characters and shortened", () => {
    const r = packages(PYTEST, ["a", "e\u001b[31mvil"]);
    stamped(r, PYTEST, "a");
    refused(r, PYTEST, "e\u001b[31mvil/invariants.yaml", "provenance mismatch: directory a ≠ registry directory e[31mvil");
    expect(check(r, PYTEST, "e\u001b[31mvil/invariants.yaml", RUN).stdout).toContain("directory (e[31mvil)");
    setDirectory(r.dir, "py.xml", "x".repeat(2000));
    refused(r, PYTEST, "a/invariants.yaml", `provenance mismatch: directory ${"x".repeat(499)}… ≠ registry directory a`);
  }, SLOW);

  it("[INV-35] [INV-08] outside the work tree: not checked, and refused in strict mode", () => {
    const r = packages(PYTEST, ["a"]);
    const outside = join(dirname(r.dir), "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "invariants.yaml"), registry(PYTEST.link));
    writeFileSync(join(outside, PYTEST.file), PYTEST.source);
    symlinkSync(outside, join(r.dir, "link"));
    stamped(r, PYTEST, "a");
    const reason = "provenance not checked: the registry's directory is outside the work tree";
    refused(r, PYTEST, "link/invariants.yaml", reason);
    const away = advisory(r, PYTEST, "link/invariants.yaml");
    expect(away).toMatchObject({ status: "unchecked", reasons: [], directory: "a", provenance: { directory: null } });
    expect(away.warnings.map(({ message }) => message)).toEqual([`py.xml: ${reason}; ${HINT}`]);
  }, SLOW);
});
