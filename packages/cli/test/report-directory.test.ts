import { describe, expect, it } from "vitest";
import { cli, PY_TEST, put, pytestReport, registry, repository, SLOW, TS_TEST, vitestReport } from "./report-directory-fixture.js";

// A runner report belongs to a directory (.ai/specs/2026-12-17-report-directory-binding.md), through the built CLI.
// Two packages, `a` and `b`, hold a test with the same relative path and name, and a registry whose only rule links it.

const PYTEST = {
  name: "pytest JUnit", report: "py.xml", link: "test_price.py::test_price", files: { "test_price.py": PY_TEST },
  content: pytestReport(), roots: [] as string[],
};
/** Vitest names files by absolute path; a shared prefix, as when a container mounts each package at one path, maps both packages. */
const VITEST = {
  name: "Vitest JSON", report: "ts.json", link: "price.test.ts::price", files: { "price.test.ts": TS_TEST },
  content: vitestReport("/w/price.test.ts"), roots: ["--report-root", "/w"],
};
const STRICT = ["--require-provenance", "--require-execution"];

/** A repository with the runner's test and a registry in each of `dirs`, and one report, not stamped. */
function packages(runner: typeof PYTEST, dirs: string[]) {
  const r = repository(Object.fromEntries(dirs.flatMap((dir) => Object.entries({ "invariants.yaml": registry(runner.link), ...runner.files })
    .map(([name, content]) => [`${dir}/${name}`, content]))));
  put(r.dir, { [runner.report]: runner.content });
  return r;
}

describe.each([PYTEST, VITEST])("$name", (runner) => {
  it("characterization: the check of a accepts b's report (the false green of 0.0.19)", () => {
    const r = packages(runner, ["a", "b"]);
    expect(cli(`${r.dir}/b`, "stamp", `../${runner.report}`, "--run-id", "123").status).toBe(0);
    const checked = cli(r.dir, "check", "a/invariants.yaml", "--report", runner.report, ...runner.roots, "--run-id", "123", ...STRICT);
    expect(checked.status, checked.stderr).toBe(0);
    expect(checked.stdout).toContain("Executed: 1 of 1 linked rules");
    expect(checked.stdout).toContain("Provenance: required; 1 of 1 reports match");
  }, SLOW);
});
