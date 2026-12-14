import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { readReportFacts } from "../dist/report.js";
import { runIdentity, stamp, type StampFs } from "../dist/stamp.js";
import { quietRepo } from "./quiet-git.js";

// `invariantly stamp` (.ai/specs/2026-12-14-report-provenance.md, phase 1): INV-28 (what it writes,
// records, reads from the environment and loads) and INV-29 (exit codes; all or nothing). Command-level
// tests run the built CLI (`dist/index.js`) on throw-away git repositories (quiet git), some under the
// fs-trace and import-trace preloads; a failing write or rename is simulated through the `fs` seams of
// `stamp()` in-process. These tests also run in the Windows CI job.

const pkgDir = realpathSync(fileURLToPath(new URL("..", import.meta.url)));
const bin = join(pkgDir, "dist", "index.js");
const fsPreload = join(pkgDir, "test", "fixtures", "fs-trace.mjs");
const importPreload = join(pkgDir, "test", "fixtures", "import-trace.mjs");
const fixtures = join(pkgDir, "test", "fixtures", "reports");
const version = (JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")) as { version: string }).version;
/** Tests that start several CLI processes get an explicit budget. */
const SLOW = 30_000;

/** HEAD's committer time in every test repository. */
const COMMITTED = "2026-12-14T10:00:00Z";
const COMMITTED_MS = Date.parse(COMMITTED);
const vitestJson = (startTime: number) => JSON.stringify({
  startTime, testResults: [{ name: "/w/a.test.ts", assertionResults: [{ ancestorTitles: [], title: "[INV-01] holds", status: "passed" }] }],
});
const junit = (timestamps: string[]) => `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="t">
${timestamps.map((t, i) => `  <testsuite name="s${i}" timestamp="${t}" hostname="build-host-7">
    <testcase classname="tests.test_a" name="test_${i}"/>
  </testsuite>`).join("\n")}
</testsuites>
`;

/** A throw-away git work tree (quiet git) with one commit at COMMITTED, plus the given files. */
function repo(files: Record<string, string> = {}, options: { commit?: boolean } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "invariantly-stamp-")));
  const dir = join(root, "repo");
  mkdirSync(dir);
  const git = (...args: string[]) => {
    const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], {
      cwd: dir, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_DATE: COMMITTED, GIT_COMMITTER_DATE: COMMITTED },
    });
    expect(r.status, r.stderr).toBe(0);
    return r.stdout.trim();
  };
  git("init", "-q");
  quietRepo(git);
  if (options.commit !== false) git("commit", "-q", "--allow-empty", "-m", "first");
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  return { root, dir, head: options.commit === false ? "" : git("rev-parse", "HEAD") };
}

/** The environment without CI and GitHub run variables, plus `extra`. */
function environment(extra: Record<string, string> = {}): Record<string, string> {
  const { CI: _ci, GITHUB_ACTIONS: _a, GITHUB_RUN_ID: _r, GITHUB_RUN_ATTEMPT: _n, ...env } = process.env;
  return { ...(env as Record<string, string>), ...extra };
}

type TraceEntry = { kind: string; call: string; path: string; flags?: number | string; args?: string[] };
const WRITE_BITS = constants.O_WRONLY | constants.O_RDWR | constants.O_CREAT | constants.O_TRUNC | constants.O_APPEND;
const writeFlag = (flags: string | number | undefined) => (typeof flags === "number" ? (flags & WRITE_BITS) !== 0 : typeof flags === "string" && /[wa+]/.test(flags));

/** Runs `invariantly …` in the work tree, optionally traced. */
function cli(r: { root: string; dir: string }, args: string[], options: { env?: Record<string, string>; trace?: boolean } = {}) {
  const fsTrace = join(r.root, "fs.jsonl");
  const importTrace = join(r.root, "imports.jsonl");
  writeFileSync(fsTrace, "");
  writeFileSync(importTrace, "");
  // import-trace first, so fs-trace does not see import-trace open its own file. As file: URLs (Windows).
  const pre = options.trace ? ["--import", pathToFileURL(importPreload).href, "--import", pathToFileURL(fsPreload).href] : [];
  const env = environment({ ...(options.trace ? { INVARIANTLY_FS_TRACE: fsTrace, INVARIANTLY_IMPORT_TRACE: importTrace } : {}), ...options.env });
  const run = spawnSync(process.execPath, [...pre, bin, ...args], { cwd: r.dir, env, encoding: "utf8", timeout: 20_000 });
  const lines = (file: string) => readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  return {
    status: run.status, stdout: run.stdout, stderr: run.stderr,
    fs: lines(fsTrace) as TraceEntry[],
    // The fs-trace preload itself imports node:child_process to record spawns; only the CLI's own imports count.
    imports: (lines(importTrace) as { url: string; parent: string | null }[])
      .filter(({ url, parent }) => url !== pathToFileURL(fsPreload).href && parent !== pathToFileURL(fsPreload).href).map(({ url }) => url),
  };
}

const listing = (dir: string): string[] => readdirSync(dir, { recursive: true, encoding: "utf8" })
  .map((name) => name.replaceAll("\\", "/")).filter((name) => name !== ".git" && !name.startsWith(".git/")).sort();

describe("invariantly stamp", () => {
  it("[INV-28] opens for writing only each <report>.provenance.json.tmp, renames it to the sidecar, and writes nothing else", { timeout: SLOW }, () => {
    const json = vitestJson(COMMITTED_MS + 5_000);
    const xml = junit(["2026-12-14T10:00:09.500Z", "2026-12-14T11:00:03.25+01:00"]);
    const r = repo({ "reports/vitest.json": json, "reports/sub/junit.xml": xml });
    const before = listing(r.dir);
    const run = cli(r, ["stamp", "reports/vitest.json", "reports/sub/junit.xml"], { trace: true });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stderr).toBe("");
    expect(run.stdout.trim().split("\n")).toEqual([
      `✔ reports/vitest.json.provenance.json: commit ${r.head.slice(0, 7)}, no CI run`,
      `✔ reports/sub/junit.xml.provenance.json: commit ${r.head.slice(0, 7)}, no CI run`,
    ]);

    const temps = [join(r.dir, "reports", "vitest.json.provenance.json.tmp"), join(r.dir, "reports", "sub", "junit.xml.provenance.json.tmp")];
    expect(run.fs.filter((e) => e.kind === "open" && writeFlag(e.flags)).map((e) => e.path)).toEqual(temps);
    expect(run.fs.filter((e) => e.kind === "write").map((e) => [e.call, e.path])).toEqual(temps.map((t) => ["rename", t]));
    expect(run.fs.filter((e) => e.kind === "copy" || e.kind === "spawn")).toEqual([]);
    expect(listing(r.dir)).toEqual([...before, "reports/sub/junit.xml.provenance.json", "reports/vitest.json.provenance.json"].sort());

    // No process, network or agent module is loaded.
    expect(run.imports.some((url) => url.endsWith("/dist/stamp.js"))).toBe(true);
    expect(run.imports.filter((url) => /^node:(child_process|net|http|https|http2|tls|dgram|dns|cluster|worker_threads|inspector)(\/|$)/.test(url))).toEqual([]);
    expect(run.imports.filter((url) => /\/dist\/(analyze|propose|link|runner|doctor|init|apply)\.js$/.test(url))).toEqual([]);

    // The manifest records exactly the hash, size and start time, the commit, the run and the tool; no host name.
    const sidecar = JSON.parse(readFileSync(join(r.dir, "reports", "vitest.json.provenance.json"), "utf8"));
    expect(Object.keys(sidecar)).toEqual(["invariantlyProvenance", "commit", "run", "report", "stampedAt", "tool"]);
    expect(sidecar).toEqual({
      invariantlyProvenance: 1,
      commit: r.head,
      run: null,
      report: { sha256: createHash("sha256").update(json).digest("hex"), bytes: Buffer.byteLength(json), startTime: new Date(COMMITTED_MS + 5_000).toISOString() },
      stampedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
      tool: `@invariantly/cli@${version}`,
    });
    const junitText = readFileSync(join(r.dir, "reports", "sub", "junit.xml.provenance.json"), "utf8");
    // The earliest suite timestamp, offsets applied: 11:00:03.25+01:00 is 10:00:03.250Z.
    expect(JSON.parse(junitText).report).toEqual({
      sha256: createHash("sha256").update(xml).digest("hex"), bytes: Buffer.byteLength(xml), startTime: "2026-12-14T10:00:03.250Z",
    });
    expect(junitText).not.toContain("build-host-7");
  });

  it("[INV-28] reads only GITHUB_ACTIONS, GITHUB_RUN_ID and GITHUB_RUN_ATTEMPT from the environment", async () => {
    const r = repo({ "r.json": vitestJson(COMMITTED_MS + 1_000) });
    const read = new Set<string>();
    const env = new Proxy({ GITHUB_ACTIONS: "true", GITHUB_RUN_ID: "102", GITHUB_RUN_ATTEMPT: "2", GITHUB_TOKEN: "ghs_secret", ANTHROPIC_API_KEY: "sk" } as Record<string, string>, {
      get: (target, key) => { read.add(String(key)); return target[String(key)]; },
      has: (target, key) => { read.add(String(key)); return String(key) in target; },
      ownKeys: () => { read.add("*ownKeys*"); return []; },
    });
    const result = await stamp(["r.json"], { env, cwd: r.dir, tool: "t" });
    expect(result.exitCode, result.stderr.join("\n")).toBe(0);
    expect([...read].sort()).toEqual(["GITHUB_ACTIONS", "GITHUB_RUN_ATTEMPT", "GITHUB_RUN_ID"]);
    const sidecar = readFileSync(join(r.dir, "r.json.provenance.json"), "utf8");
    expect(JSON.parse(sidecar).run).toEqual({ provider: "github", id: "102", attempt: "2" });
    expect(sidecar).not.toContain("ghs_secret");
  });

  it("[INV-28] takes the run from --run-id/--run-attempt over GitHub's variables, and records null outside CI", { timeout: SLOW }, () => {
    expect(runIdentity({ env: {} })).toBeNull();
    expect(runIdentity({ env: { GITHUB_ACTIONS: "false", GITHUB_RUN_ID: "9" } })).toBeNull();
    expect(runIdentity({ env: { GITHUB_ACTIONS: "true", GITHUB_RUN_ID: "9" } })).toEqual({ provider: "github", id: "9", attempt: "1" });
    expect(runIdentity({ env: { GITHUB_ACTIONS: "true", GITHUB_RUN_ID: "9", GITHUB_RUN_ATTEMPT: "3" }, runId: "p-77" }))
      .toEqual({ provider: "cli", id: "p-77", attempt: "1" });
    expect(runIdentity({ env: {}, runId: "p-77", runAttempt: "4" })).toEqual({ provider: "cli", id: "p-77", attempt: "4" });

    // One report per identity: stamp refuses to re-label a report it already stamped (INV-29).
    const r = repo({ "r1.json": vitestJson(COMMITTED_MS), "r2.json": vitestJson(COMMITTED_MS + 1), "r3.json": vitestJson(COMMITTED_MS + 2) });
    const github = cli(r, ["stamp", "r1.json"], { env: { GITHUB_ACTIONS: "true", GITHUB_RUN_ID: "102", GITHUB_RUN_ATTEMPT: "1" } });
    expect(github.status, github.stderr).toBe(0);
    expect(github.stdout).toContain("run 102 attempt 1 (github)");
    expect(JSON.parse(readFileSync(join(r.dir, "r1.json.provenance.json"), "utf8")).run).toEqual({ provider: "github", id: "102", attempt: "1" });
    const option = cli(r, ["stamp", "--run-id", "pipeline-5", "--run-attempt", "2", "r2.json"], { env: { GITHUB_ACTIONS: "true", GITHUB_RUN_ID: "102" } });
    expect(option.status, option.stderr).toBe(0);
    expect(JSON.parse(readFileSync(join(r.dir, "r2.json.provenance.json"), "utf8")).run).toEqual({ provider: "cli", id: "pipeline-5", attempt: "2" });
    const local = cli(r, ["stamp", "r3.json"]);
    expect(local.status, local.stderr).toBe(0);
    expect(JSON.parse(readFileSync(join(r.dir, "r3.json.provenance.json"), "utf8")).run).toBeNull();
  });

  it("[INV-28] records the report's own start time: vitest JSON startTime, the earliest zoned JUnit timestamp, else null", async () => {
    const pytest = await readReportFacts(join(fixtures, "pytest", "xunit2.xml"));
    expect(pytest.startTime).toBe("2026-12-12T19:19:38.225Z");
    expect((await readReportFacts(join(fixtures, "vitest", "full.xml"))).startTime).toBe("2026-12-12T19:17:45.672Z");
    expect((await readReportFacts(join(fixtures, "vitest", "full.json"))).startTime).toBe(new Date(1797103065374).toISOString());
    const r = repo({
      "unzoned.xml": junit(["2026-12-14T11:00:00Z", "2026-12-14T09:00:00"]),
      "none.xml": `<testsuite name="s"><testcase name="t"/></testsuite>`,
      "no-start.json": JSON.stringify({ testResults: [] }),
      "bad-start.json": JSON.stringify({ startTime: "yesterday", testResults: [] }),
    });
    for (const name of ["unzoned.xml", "none.xml", "no-start.json", "bad-start.json"]) {
      expect((await readReportFacts(join(r.dir, name))).startTime, name).toBeNull();
    }
    // A report without a start time is stamped with startTime null, even though it may be older than HEAD.
    const result = await stamp(["unzoned.xml", "no-start.json"], { env: {}, cwd: r.dir, tool: "t" });
    expect(result.exitCode, result.stderr.join("\n")).toBe(0);
    expect(JSON.parse(readFileSync(join(r.dir, "unzoned.xml.provenance.json"), "utf8")).report.startTime).toBeNull();
  });

  it("[INV-29] refuses a report that started before HEAD was committed, with exit 2, and writes no sidecar for any report", { timeout: SLOW }, () => {
    const r = repo({ "fresh.json": vitestJson(COMMITTED_MS), "stale.json": vitestJson(COMMITTED_MS - 1), "stale.xml": junit(["2026-12-14T10:59:59+01:00"]) });
    const before = listing(r.dir);
    const run = cli(r, ["stamp", "fresh.json", "stale.json", "stale.xml"], { trace: true });
    expect(run.status).toBe(2);
    expect(run.stdout).toBe("");
    expect(run.stderr.trim().split("\n")).toEqual([
      "stale.json: report started 2026-12-14T09:59:59.999Z before HEAD was committed 2026-12-14T10:00:00.000Z; run the tests again, then stamp",
      "stale.xml: report started 2026-12-14T09:59:59.000Z before HEAD was committed 2026-12-14T10:00:00.000Z; run the tests again, then stamp",
      "nothing written: 2 of 3 report(s) could not be stamped",
    ]);
    expect(listing(r.dir)).toEqual(before);
    expect(run.fs.filter((e) => e.kind === "write" || (e.kind === "open" && writeFlag(e.flags)))).toEqual([]);
  });

  it("[INV-29] exits 2 and writes nothing when any report is missing, malformed, not a regular file or over 64 MiB", { timeout: SLOW }, () => {
    const r = repo({ "good.json": vitestJson(COMMITTED_MS + 1), "bad.json": "{ not json", "odd.txt": "hello", "doctype.xml": "<!DOCTYPE x><testsuite/>" });
    mkdirSync(join(r.dir, "dir.json"));
    writeFileSync(join(r.dir, "huge.json"), "");
    truncateSync(join(r.dir, "huge.json"), 64 * 1024 * 1024 + 1);
    const fifo = process.platform !== "win32" && spawnSync("mkfifo", [join(r.dir, "pipe.json")]).status === 0;
    const before = listing(r.dir);
    const names = ["good.json", "bad.json", "odd.txt", "doctype.xml", "dir.json", "huge.json", "missing.json", ...(fifo ? ["pipe.json"] : [])];
    const run = cli(r, ["stamp", ...names]);
    expect(run.status).toBe(2);
    expect(run.stdout).toBe("");
    const lines = run.stderr.trim().split("\n");
    expect(lines.slice(0, 6)).toEqual([
      "bad.json: malformed JSON report",
      "odd.txt: unrecognised report format",
      "doctype.xml: XML document types are forbidden (DOCTYPE)",
      "dir.json: report is not a regular file",
      "huge.json: report exceeds 64 MiB",
      expect.stringMatching(/^missing\.json: ENOENT/),
    ]);
    if (fifo) expect(lines[6]).toBe("pipe.json: report is not a regular file");
    expect(lines.at(-1)).toBe(`nothing written: ${names.length - 1} of ${names.length} report(s) could not be stamped`);
    expect(listing(r.dir)).toEqual(before);
  });

  it("[INV-29] replaces an older sidecar, but refuses a sidecar that is not a regular file and a leftover temporary file", { timeout: SLOW }, () => {
    const r = repo({ "a.json": vitestJson(COMMITTED_MS + 1), "b.json": vitestJson(COMMITTED_MS + 2), "a.json.provenance.json": "old" });
    const first = cli(r, ["stamp", "a.json", "a.json"]);
    expect(first.status, first.stderr).toBe(0);
    // The same spelling named twice is stamped once.
    expect(first.stdout.trim().split("\n")).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(r.dir, "a.json.provenance.json"), "utf8")).invariantlyProvenance).toBe(1);

    // A path is opened as given, never normalised: `missing/../a.json` does not reach a.json
    // (POSIX only: Windows itself resolves `..` before the directory is looked up).
    if (process.platform !== "win32") {
      const lexical = cli(r, ["stamp", "missing/../a.json"]);
      expect(lexical.status).toBe(2);
      expect(lexical.stderr).toMatch(/^missing\/\.\.\/a\.json: ENOENT/);
    }

    const stamped = readFileSync(join(r.dir, "a.json.provenance.json"), "utf8");
    mkdirSync(join(r.dir, "b.json.provenance.json"));
    const directory = cli(r, ["stamp", "a.json", "b.json"]);
    expect(directory.status).toBe(2);
    expect(directory.stderr).toContain("b.json.provenance.json: exists and is not a regular file");
    expect(readFileSync(join(r.dir, "a.json.provenance.json"), "utf8")).toBe(stamped);

    writeFileSync(join(r.dir, "a.json.provenance.json.tmp"), "crash");
    const leftover = cli(r, ["stamp", "a.json"]);
    expect(leftover.status).toBe(2);
    expect(leftover.stderr).toContain("a.json.provenance.json.tmp: a leftover temporary file is in the way");
    expect(readFileSync(join(r.dir, "a.json.provenance.json.tmp"), "utf8")).toBe("crash");
    expect(readFileSync(join(r.dir, "a.json.provenance.json"), "utf8")).toBe(stamped);
  });

  describe("a report already stamped (the same bytes)", () => {
    const ci = (id: string, attempt = "1") => ({ GITHUB_ACTIONS: "true", GITHUB_RUN_ID: id, GITHUB_RUN_ATTEMPT: attempt });
    /** a.json and b.json stamped in run 101 attempt 1; c.json not stamped yet. */
    const stamped = () => {
      const r = repo({ "a.json": vitestJson(COMMITTED_MS + 1), "b.json": vitestJson(COMMITTED_MS + 2), "c.json": vitestJson(COMMITTED_MS + 3) });
      const first = cli(r, ["stamp", "a.json", "b.json"], { env: ci("101") });
      expect(first.status, first.stderr).toBe(0);
      return { ...r, a: readFileSync(join(r.dir, "a.json.provenance.json")), b: readFileSync(join(r.dir, "b.json.provenance.json")) };
    };
    /** stamp refused with exit 2: the expected lines, every sidecar byte for byte as before, and c.json not stamped. */
    const refused = (r: ReturnType<typeof stamped>, run: ReturnType<typeof cli>, lines: string[]) => {
      expect(run.status).toBe(2);
      expect(run.stdout).toBe("");
      expect(run.stderr.trim().split("\n")).toEqual(lines);
      expect(readFileSync(join(r.dir, "a.json.provenance.json"))).toEqual(r.a);
      expect(readFileSync(join(r.dir, "b.json.provenance.json"))).toEqual(r.b);
      expect(existsSync(join(r.dir, "c.json.provenance.json"))).toBe(false);
      expect(existsSync(join(r.dir, "c.json.provenance.json.tmp"))).toBe(false);
      expect(run.fs.filter((e) => e.kind === "write" || (e.kind === "open" && writeFlag(e.flags)))).toEqual([]);
    };
    const HINT = "(stamp a report once, in the job that produced it; delete a.json.provenance.json to stamp it again)";

    it("[INV-29] refuses to re-label it with another run id, with exit 2, and writes no sidecar for any report", { timeout: SLOW }, () => {
      const r = stamped();
      const run = cli(r, ["stamp", "c.json", "a.json"], { env: ci("102"), trace: true });
      refused(r, run, [
        `a.json: already stamped for commit ${r.head.slice(0, 7)}, run 101 attempt 1; refusing to re-label it as run 102 attempt 1 ${HINT}`,
        "nothing written: 1 of 2 report(s) could not be stamped",
      ]);
      // --run-id names another run too, and so does stamping outside CI.
      const option = cli(r, ["stamp", "c.json", "a.json", "--run-id", "101x"], { trace: true });
      refused(r, option, [
        `a.json: already stamped for commit ${r.head.slice(0, 7)}, run 101 attempt 1; refusing to re-label it as run 101x attempt 1 ${HINT}`,
        "nothing written: 1 of 2 report(s) could not be stamped",
      ]);
      const local = cli(r, ["stamp", "a.json", "c.json"], { trace: true });
      refused(r, local, [
        `a.json: already stamped for commit ${r.head.slice(0, 7)}, run 101 attempt 1; refusing to re-label it as no CI run ${HINT}`,
        "nothing written: 1 of 2 report(s) could not be stamped",
      ]);
    });

    it("[INV-29] refuses to re-label it with another run attempt, and names every refused report", { timeout: SLOW }, () => {
      const r = stamped();
      const run = cli(r, ["stamp", "a.json", "b.json", "c.json"], { env: ci("101", "2"), trace: true });
      refused(r, run, [
        `a.json: already stamped for commit ${r.head.slice(0, 7)}, run 101 attempt 1; refusing to re-label it as run 101 attempt 2 ${HINT}`,
        `b.json: already stamped for commit ${r.head.slice(0, 7)}, run 101 attempt 1; refusing to re-label it as run 101 attempt 2 ${HINT.replace("a.json.", "b.json.")}`,
        "nothing written: 2 of 3 report(s) could not be stamped",
      ]);
    });

    it("[INV-29] refuses to re-label it with another commit, naming both commits", { timeout: SLOW }, () => {
      const r = stamped();
      const git = (...args: string[]) => {
        const g = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], {
          cwd: r.dir, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_DATE: COMMITTED, GIT_COMMITTER_DATE: COMMITTED },
        });
        expect(g.status, g.stderr).toBe(0);
        return g.stdout.trim();
      };
      git("commit", "-q", "--allow-empty", "-m", "second");
      const next = git("rev-parse", "HEAD");
      expect(next).not.toBe(r.head);
      const run = cli(r, ["stamp", "c.json", "a.json"], { env: ci("101"), trace: true });
      refused(r, run, [
        `a.json: already stamped for commit ${r.head.slice(0, 7)}, run 101 attempt 1; refusing to re-label it as commit ${next.slice(0, 7)}, run 101 attempt 1 ${HINT}`,
        "nothing written: 1 of 2 report(s) could not be stamped",
      ]);
    });

    it("[INV-29] refuses to re-label a report stamped with no CI run as a run, with exit 2, the sidecar unchanged", { timeout: SLOW }, () => {
      const r = repo({ "a.json": vitestJson(COMMITTED_MS + 1) });
      const local = cli(r, ["stamp", "a.json"]);
      expect(local.status, local.stderr).toBe(0);
      const before = readFileSync(join(r.dir, "a.json.provenance.json"));
      expect(JSON.parse(before.toString("utf8")).run).toBeNull();
      const run = cli(r, ["stamp", "a.json", "--run-id", "pipeline-7", "--run-attempt", "2"], { trace: true });
      expect(run.status).toBe(2);
      expect(run.stdout).toBe("");
      expect(run.stderr.trim().split("\n")).toEqual([
        `a.json: already stamped for commit ${r.head.slice(0, 7)}, no CI run; refusing to re-label it as run pipeline-7 attempt 2 ${HINT}`,
        "nothing written: 1 of 1 report(s) could not be stamped",
      ]);
      expect(readFileSync(join(r.dir, "a.json.provenance.json"))).toEqual(before);
      expect(existsSync(join(r.dir, "a.json.provenance.json.tmp"))).toBe(false);
      expect(run.fs.filter((e) => e.kind === "write" || (e.kind === "open" && writeFlag(e.flags)))).toEqual([]);
    });

    it("[INV-29] stamps it again for the same commit, run id and attempt, and re-stamps a regenerated report or an unusable sidecar", { timeout: SLOW }, () => {
      const r = stamped();
      const same = cli(r, ["stamp", "a.json", "c.json"], { env: ci("101") });
      expect(same.status, same.stderr).toBe(0);
      expect(JSON.parse(readFileSync(join(r.dir, "a.json.provenance.json"), "utf8")).run).toEqual({ provider: "github", id: "101", attempt: "1" });
      expect(existsSync(join(r.dir, "c.json.provenance.json"))).toBe(true);

      // The report was regenerated (other bytes): the sidecar is replaced with the new run.
      const regenerated = vitestJson(COMMITTED_MS + 9);
      writeFileSync(join(r.dir, "a.json"), regenerated);
      const again = cli(r, ["stamp", "a.json"], { env: ci("102", "2") });
      expect(again.status, again.stderr).toBe(0);
      const manifest = JSON.parse(readFileSync(join(r.dir, "a.json.provenance.json"), "utf8"));
      expect(manifest.run).toEqual({ provider: "github", id: "102", attempt: "2" });
      expect(manifest.report.sha256).toBe(createHash("sha256").update(regenerated).digest("hex"));

      // A sidecar that is not a usable version-1 manifest is replaced, even if it names these bytes.
      const sha256 = createHash("sha256").update(readFileSync(join(r.dir, "b.json"))).digest("hex");
      const old = JSON.parse(r.b.toString("utf8"));
      writeFileSync(join(r.dir, "b.json.provenance.json"), JSON.stringify({ ...old, invariantlyProvenance: 2 }));
      expect(old.report.sha256).toBe(sha256);
      const unusable = cli(r, ["stamp", "b.json"], { env: ci("103") });
      expect(unusable.status, unusable.stderr).toBe(0);
      expect(JSON.parse(readFileSync(join(r.dir, "b.json.provenance.json"), "utf8")).run).toEqual({ provider: "github", id: "103", attempt: "1" });
    });
  });

  it("[INV-29] removes its own temporary files and replaces no sidecar when a write or the first rename fails", async () => {
    const r = repo({ "a.json": vitestJson(COMMITTED_MS + 1), "b.json": vitestJson(COMMITTED_MS + 2), "a.json.provenance.json": "old" });
    const { lstat, open, rename, unlink } = await import("node:fs/promises");
    const real: StampFs = { lstat, open, rename, unlink };
    const failOpen: StampFs = { ...real, open: async (path, flags, mode) => {
      if (path.endsWith("b.json.provenance.json.tmp")) throw Object.assign(new Error("no space"), { code: "ENOSPC" });
      return real.open(path, flags, mode);
    } };
    const opened = await stamp(["a.json", "b.json"], { env: {}, cwd: r.dir, tool: "t" }, failOpen);
    expect(opened).toEqual({ exitCode: 2, stdout: [], stderr: ["b.json.provenance.json.tmp: cannot create (ENOSPC)", "nothing written"] });
    expect(listing(r.dir)).toEqual(["a.json", "a.json.provenance.json", "b.json"]);
    expect(readFileSync(join(r.dir, "a.json.provenance.json"), "utf8")).toBe("old");

    const failRename: StampFs = { ...real, rename: async () => { throw Object.assign(new Error("busy"), { code: "EBUSY" }); } };
    const renamed = await stamp(["a.json", "b.json"], { env: {}, cwd: r.dir, tool: "t" }, failRename);
    expect(renamed).toEqual({ exitCode: 2, stdout: [], stderr: ["a.json.provenance.json: cannot replace (EBUSY)", "nothing written"] });
    expect(listing(r.dir)).toEqual(["a.json", "a.json.provenance.json", "b.json"]);
    expect(readFileSync(join(r.dir, "a.json.provenance.json"), "utf8")).toBe("old");
  });

  it("[INV-29] exits 2 for a usage error or when HEAD cannot be read, printing nothing to stdout", { timeout: SLOW }, () => {
    const r = repo({ "r.json": vitestJson(COMMITTED_MS) });
    const cases: [string[], Record<string, string>, RegExp][] = [
      [["stamp"], {}, /^stamp needs at least one report path$/],
      [["stamp", "r.json", "--run-attempt", "2"], {}, /^--run-attempt requires --run-id$/],
      [["stamp", "r.json", "--run-id", "a b"], {}, /run id must be/],
      [["stamp", "r.json", "--run-id", "7", "--run-attempt", "0"], {}, /run attempt must be a positive whole number/],
      [["stamp", "r.json"], { GITHUB_ACTIONS: "true" }, /GITHUB_RUN_ID is not set; pass --run-id/],
      [["stamp", "r.json", "--json"], {}, /^stamp takes report paths, --run-id and --run-attempt only$/],
      [["stamp", "r.json", "--help"], {}, /^stamp takes report paths, --run-id and --run-attempt only$/],
      [["stamp", "r.json", "--version"], {}, /^stamp takes report paths, --run-id and --run-attempt only$/],
      [["stamp", "r.json", "--report", "x"], {}, /^stamp takes report paths, --run-id and --run-attempt only$/],
      [["stamp", ...Array.from({ length: 33 }, () => "r.json")], {}, /^stamp takes at most 32 reports$/],
    ];
    for (const [args, env, message] of cases) {
      const run = cli(r, args, { env });
      expect(run.status, args.join(" ")).toBe(2);
      expect(run.stdout, args.join(" ")).toBe("");
      expect(run.stderr.trim(), args.join(" ")).toMatch(message);
    }
    expect(existsSync(join(r.dir, "r.json.provenance.json"))).toBe(false);

    const unborn = repo({ "r.json": vitestJson(COMMITTED_MS) }, { commit: false });
    const run = cli(unborn, ["stamp", "r.json"]);
    expect(run.status).toBe(2);
    expect(run.stdout).toBe("");
    expect(run.stderr).toMatch(/^cannot read HEAD: HEAD is unborn/);
    expect(existsSync(join(unborn.dir, "r.json.provenance.json"))).toBe(false);
  });

  it("[INV-04] leaves every other command's usage errors unchanged and lists stamp in --help only", { timeout: SLOW }, () => {
    const r = repo();
    // Phase 3 gave `check` its own --run-id (with --report); every other command still rejects it as before.
    const unknown = cli(r, ["validate", "--run-id", "1"]);
    expect(unknown.status).toBe(2);
    expect(unknown.stderr).toMatch(/^Unknown option '--run-id'/);
    expect(unknown.stderr).not.toContain("stamp");
    const check = cli(r, ["check", "--run-id", "1"]);
    expect(check.status).toBe(2);
    expect(check.stderr).toBe("--run-id requires --report\n");
    const extra = cli(r, ["validate", "a", "b"]);
    expect(extra.status).toBe(2);
    expect(extra.stderr).not.toContain("stamp");
    const help = cli(r, ["--help"]);
    expect(help.status).toBe(0);
    expect(help.stdout).toContain("invariantly stamp <report>... [--run-id <id>] [--run-attempt <n>]");
    expect(help.stdout).toMatch(/^  stamp     0 every report stamped, 2 /m);
    const stampLines = help.stdout.slice(help.stdout.indexOf("  invariantly stamp"), help.stdout.indexOf("  invariantly --version"))
      + help.stdout.slice(help.stdout.indexOf("  stamp     0"), help.stdout.indexOf("--json documents carry"));
    expect(stampLines).toContain("provenance.json");
    expect(stampLines).not.toMatch(/verif|attest|tamper/i);
  });
});
