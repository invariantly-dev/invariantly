import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  cli, PY_TEST, put, pytestReport, registry, repository, setDirectory, SLOW, TS_TEST, vitestReport, type Output, type Repository,
} from "./report-directory-fixture.js";

// Characterization of `stamp` and `check --report` for a registry at the work-tree root
// (.ai/specs/2026-12-17-report-directory-binding.md, Implementation Plan step 1). The snapshot was recorded
// on the build before `stamp` wrote a directory: stdout, stderr and exit codes must stay byte for byte, also
// when the manifest names no directory, another one or an unusable one. Never update this file or its
// snapshot for the directory binding.

const ROOT_FILES = {
  "invariants.yaml": registry("test_price.py::test_price", "price.test.ts::price"),
  "test_price.py": PY_TEST,
  "price.test.ts": TS_TEST,
};
const BACKEND_FILES = {
  "invariants.yaml": registry("backend/test/test_price.py::test_price", "backend/test/price.test.ts::price"),
  "backend/test/test_price.py": PY_TEST,
  "backend/test/price.test.ts": TS_TEST,
};

const RUN = ["--run-id", "123", "--run-attempt", "1"];

/** Both CLI streams and the exit code, with the temporary directory and the commit id replaced. */
const normalized = (r: Repository, output: Output) => {
  const clean = (text: string) => text.replaceAll(r.dir, "<repo>").replaceAll(r.head, "<commit>").replaceAll(r.head.slice(0, 7), "<commit7>");
  return { status: output.status, stdout: clean(output.stdout), stderr: clean(output.stderr) };
};

/** `check` in advisory and strict mode, text and `--json`, with and without the run, and for another run. */
function checks(r: Repository, args: string[]) {
  const modes: Record<string, string[]> = {
    advisory: RUN,
    "advisory, no run": [],
    "advisory, another run": ["--run-id", "124"],
    strict: [...RUN, "--require-provenance", "--require-execution"],
    "strict, no run": ["--require-provenance"],
    "strict, another run": ["--run-id", "124", "--require-provenance"],
  };
  return Object.fromEntries(Object.entries(modes).flatMap(([name, flags]) => [[], ["--json"]].map((json) =>
    [`${name}${json.length ? ", --json" : ""}`, normalized(r, cli(r.dir, "check", ...args, ...flags, ...json))])));
}

/** The manifest's `directory` as a later writer, an earlier one, a sibling or a broken one could leave it. */
const DIRECTORIES: [string, unknown][] = [
  ["no directory (0.0.13 to 0.0.19)", undefined],
  ["the root", "."],
  ["a subdirectory", "packages/b"],
  ["an absolute path", "/etc"],
  ["a path with ..", "../elsewhere"],
  ["a control character", "a\u001b[31mb"],
  ["not a string", { nested: true }],
];

describe("characterization: a registry at the work-tree root", () => {
  it("[INV-08] [INV-28] [INV-29] stamp at the root: success, again, another run and a report that cannot be stamped", () => {
    const r = repository(ROOT_FILES);
    put(r.dir, { "reports/py.xml": pytestReport(), "reports/ts.json": vitestReport("/w/price.test.ts"), "reports/bad.json": "{" });
    expect([
      ["stamp", "reports/py.xml", "reports/ts.json", ...RUN],
      ["stamp", "reports/py.xml", ...RUN],
      ["stamp", "reports/py.xml", "--run-id", "124"],
      ["stamp", "reports/py.xml"],
      ["stamp", "reports/py.xml", "reports/bad.json", ...RUN],
    ].map((args) => [args.join(" "), normalized(r, cli(r.dir, ...args))])).toMatchSnapshot();
    // A manifest of an earlier version may be stamped again at the root.
    setDirectory(r.dir, "reports/py.xml", undefined);
    expect(normalized(r, cli(r.dir, "stamp", "reports/py.xml", ...RUN))).toMatchSnapshot();
  }, SLOW);

  it.each([
    { name: "pytest JUnit", report: "reports/py.xml", content: pytestReport(), roots: [] as string[] },
    { name: "Vitest JSON", report: "reports/ts.json", content: vitestReport("/w/price.test.ts"), roots: ["--report-root", "/w"] },
  ])("[INV-08] check with a $name report stamped at the root, whatever directory the manifest names", ({ report, content, roots }) => {
    const r = repository(ROOT_FILES);
    put(r.dir, { [report]: content });
    expect(cli(r.dir, "stamp", report, ...RUN).status).toBe(0);
    const args = ["--report", report, ...roots];
    const golden = checks(r, args);
    expect(golden).toMatchSnapshot();
    for (const [name, value] of DIRECTORIES) {
      setDirectory(r.dir, report, value);
      expect(checks(r, args), name).toEqual(golden);
    }
  }, SLOW);

  // Only `check` is pinned here: the success line of `stamp` names the directory in a subdirectory.
  it.each([
    { name: "pytest JUnit", report: "reports/py.xml", content: pytestReport("test.test_price"), roots: ["--report-root", "backend"] },
    { name: "Vitest JSON", report: "reports/ts.json", content: vitestReport("/w/backend/test/price.test.ts"), roots: ["--report-root", "/w"] },
  ])("[INV-08] check with a $name report run and stamped in backend/", ({ report, content, roots }) => {
    const r = repository(BACKEND_FILES);
    put(r.dir, { [report]: content });
    expect(cli(join(r.dir, "backend"), "stamp", `../${report}`, ...RUN).status).toBe(0);
    const args = ["--report", report, ...roots];
    const golden = checks(r, args);
    expect(golden).toMatchSnapshot();
    setDirectory(r.dir, report, undefined);
    expect(checks(r, args)).toEqual(golden);
  }, SLOW);

  it("[INV-08] check at the root: a stale hash, another commit, a missing manifest and no HEAD commit", () => {
    const r = repository(ROOT_FILES);
    put(r.dir, { "reports/py.xml": pytestReport() });
    expect(cli(r.dir, "stamp", "reports/py.xml", ...RUN).status).toBe(0);
    const args = ["--report", "reports/py.xml"];
    writeFileSync(join(r.dir, "reports/py.xml"), `${pytestReport()}\n`);
    expect(checks(r, args)).toMatchSnapshot("hash");
    put(r.dir, { "reports/py.xml": pytestReport() });
    r.git("commit", "-q", "--allow-empty", "-m", "second");
    const second = { ...r, head: r.git("rev-parse", "HEAD") };
    const first = (text: string) => text.replaceAll(r.head, "<first>").replaceAll(r.head.slice(0, 7), "<first7>");
    const both = (output: Output) => normalized(second, { ...output, stdout: first(output.stdout), stderr: first(output.stderr) });
    expect([[], ["--json"], ["--require-provenance"]].map((flags) => both(cli(r.dir, "check", ...args, ...RUN, ...flags)))).toMatchSnapshot("commit");
    rmSync(join(r.dir, "reports/py.xml.provenance.json"));
    expect(checks(second, args)).toMatchSnapshot("missing");
    expect(cli(r.dir, "stamp", "reports/py.xml", ...RUN).status).toBe(0);
    r.git("checkout", "-q", "--orphan", "unborn");
    expect(checks(second, args)).toMatchSnapshot("no HEAD commit");
  }, SLOW);
});
