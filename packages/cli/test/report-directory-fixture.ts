import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";
import { quietRepo } from "./quiet-git.js";

// Shared setup for the report-directory tests (.ai/specs/2026-12-17-report-directory-binding.md):
// throw-away git repositories and the built CLI. The reports are written by hand in the shape pytest
// and Vitest give them, so no test runner is started.

export const bin = fileURLToPath(new URL("../dist/index.js", import.meta.url));
/** Tests that start several CLI processes get an explicit budget. */
export const SLOW = 60_000;

const COMMITTED = "2026-12-17T10:00:00Z";
const { GITHUB_ACTIONS: _a, GITHUB_RUN_ID: _r, GITHUB_RUN_ATTEMPT: _n, ...localEnv } = process.env;

export interface Output { status: number | null; stdout: string; stderr: string }

/** Runs the built CLI without CI variables. */
export function cli(cwd: string, ...args: string[]): Output {
  const r = spawnSync(process.execPath, [bin, ...args], { cwd, encoding: "utf8", timeout: 20_000, env: localEnv });
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

export const registry = (...links: string[]) => `version: 0\nrules:\n${links.map((link, i) => `  - id: INV-0${i + 1}
    statement: A price is never negative.
    source: Example
    rationale: Customers would be paid to buy.
    status: approved
    tests:
      - ${JSON.stringify(link)}
`).join("")}`;

export const PY_TEST = "def test_price():\n    assert True\n";
export const TS_TEST = 'import { it } from "vitest";\nit("price", () => {});\n';

/** A pytest JUnit report of `<module>.py::test_price`, run in the directory that holds the module. */
export const pytestReport = (module = "test_price") => `<?xml version="1.0" encoding="utf-8"?>
<testsuites><testsuite name="pytest" tests="1" timestamp="2026-12-17T11:00:00.000000+00:00" hostname="h">
  <testcase classname="${module}" name="test_price" time="0.001"/>
</testsuite></testsuites>
`;

/** A Vitest JSON report of one test file, named by absolute path as Vitest writes it. */
export const vitestReport = (file: string) => JSON.stringify({
  startTime: Date.parse("2026-12-17T11:00:00Z"),
  testResults: [{ name: file, assertionResults: [{ ancestorTitles: [], title: "price", status: "passed" }] }],
});

export interface Repository { dir: string; head: string; git(...args: string[]): string }

/** A quiet git repository with `files` committed, at its real path. */
export function repository(files: Record<string, string>): Repository {
  const dir = join(realpathSync(mkdtempSync(join(tmpdir(), "invariantly-directory-"))), "repo");
  mkdirSync(dir);
  const git = (...args: string[]) => {
    const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], {
      cwd: dir, encoding: "utf8", env: { ...localEnv, GIT_AUTHOR_DATE: COMMITTED, GIT_COMMITTER_DATE: COMMITTED },
    });
    expect(r.status, r.stderr).toBe(0);
    return r.stdout.trim();
  };
  git("init", "-q");
  quietRepo(git);
  put(dir, files);
  git("add", "-A");
  git("commit", "-q", "-m", "first");
  return { dir, head: git("rev-parse", "HEAD"), git };
}

export function put(dir: string, files: Record<string, string>): void {
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
}

export const sidecar = (dir: string, report: string) => join(dir, `${report}.provenance.json`);
export const readManifest = (dir: string, report: string) => JSON.parse(readFileSync(sidecar(dir, report), "utf8")) as Record<string, unknown>;

/** Rewrites a manifest's `directory`: `undefined` removes the key, as in a manifest of 0.0.13 to 0.0.19. */
export function setDirectory(dir: string, report: string, value: unknown): void {
  const { directory: _old, ...manifest } = readManifest(dir, report);
  writeFileSync(sidecar(dir, report), `${JSON.stringify(value === undefined ? manifest : { ...manifest, directory: value }, null, 2)}\n`);
}
