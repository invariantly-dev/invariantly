import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { indexJsTests, indexPytestTests, findTests, findPytestTests, matchRunnerReports, TestIndex } from "../src/check.js";
import { readReport, type RunnerReport } from "../src/report.js";

const fixtures = fileURLToPath(new URL("./fixtures/reports/", import.meta.url));

describe("mapping runner reports", () => {
  const relativePath = "tests/included-outcomes.test.js";
  const test = "arithmetic > addition > [INV-101] adds two numbers";
  const index = new TestIndex();
  indexJsTests(index, relativePath, findTests(readFileSync(join(fixtures, "vitest/project", relativePath + ".template"), "utf8")));
  indexPytestTests(index, "services/a/tests/test_outcomes.py", findPytestTests(readFileSync(join(fixtures, "pytest/project/tests/test_outcomes.py"), "utf8")), []);
  const map = (report: RunnerReport, roots: string[] = []) =>
    matchRunnerReports([report], "/repo/packages/a", roots, index, [relativePath], ["services/a/tests/test_outcomes.py"], () => {});

  it.each([
    ["vitest/full.json", "/tmp/invariantly-vitest-report-fixtures/primary"],
    ["vitest/alternate-root.json", "/tmp/invariantly-vitest-report-fixtures/alternate"],
    ["vitest/full.xml", undefined],
  ])("maps the actual runner report %s", async (file, root) => {
    const report = await readReport(join(fixtures, file));
    if (root) expect(() => map(report)).toThrow(/none maps.*--report-root/);
    const result = map(report, root ? [root] : []);
    expect(result.summaries[0]?.families).toEqual(["javascript"]);
    expect([...result.states].find(([scanned]) => scanned.ref === `${relativePath}::${test}`)?.[1]).toBe("passed");
  });

  it.each(["xunit1", "xunit2"])("uses scanned pytest keys for %s", async (family) => {
    const report = await readReport(join(fixtures, `pytest/${family}.xml`));
    expect(() => map(report)).toThrow(/none maps.*--report-root/);
    const result = map(report, ["services/a"]);
    expect(result.summaries[0]?.families).toEqual(["python"]);
    expect(result.states.size).toBe(8);
    expect([...result.states].find(([scanned]) => scanned.test.includes("TestNested"))?.[1]).toBe("passed");
  });

  it.each([
    ["C:\\build\\registry\\tests\\.\\included-outcomes.test.js", "C:\\build\\registry"],
    ["/__w/repo//repo/./tests/included-outcomes.test.js", "/__w/repo/repo"],
  ])("only maps %s with its declared prefix", (file, root) => {
    const report: RunnerReport = {
      path: "test.json",
      format: "vitest-json",
      entries: [{ kind: "json", file, title: test, status: "passed" }],
    };
    expect(() => map(report)).toThrow(/none maps.*--report-root/);
    expect(map(report, [root]).states.size).toBe(1);
  });

  it("attributes no evidence to sibling packages or files that merely share a suffix", async () => {
    expect(() => map({
      path: "sibling.json",
      format: "vitest-json",
      entries: [{ kind: "json", file: `/repo/packages/b/${relativePath}`, title: test, status: "passed" }],
    })).toThrow(/none maps.*--report-root/);
    const report = await readReport(join(fixtures, "pytest/xunit1.xml"));
    for (const entry of report.entries) {
      if (entry.kind === "junit") entry.file = `/repo/packages/a/services/b/${entry.file}`;
    }
    expect(() => map(report, ["services/a"])).toThrow(/none maps.*--report-root/);
  });
});
