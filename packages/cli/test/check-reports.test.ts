import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { checkFile, indexJsTests, indexPytestTests, findTests, findPytestTests, matchRunnerReports, TestIndex } from "../src/check.js";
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

const schema = JSON.parse(readFileSync(new URL("../schema/invariants.v0.schema.json", import.meta.url), "utf8")) as object;
const directories: string[] = [];
const primaryRoot = "/tmp/invariantly-vitest-report-fixtures/primary";

function project(ids: string[], files: Record<string, string>): { file: string; root: string } {
  const root = mkdtempSync(join(tmpdir(), "invariantly-report-project-"));
  directories.push(root);
  const file = join(root, "invariants.yaml");
  writeFileSync(file, "version: 0\nrules:\n" + ids.map((id) =>
    `  - id: ${id}\n    statement: An order is paid before shipment.\n    source: Example\n    rationale: Prevents unpaid shipments.\n`).join(""));
  for (const [pathname, content] of Object.entries(files)) {
    const target = join(root, pathname);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  return { file, root };
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const vitestFiles = Object.fromEntries(
  ["included-outcomes", "included-parameters", "excluded"].map((name) => {
    const file = `tests/${name}.test.js`;
    return [file, readFileSync(join(fixtures, "vitest/project", file + ".template"), "utf8")];
  }),
);
const vitestIds = Array.from({ length: 8 }, (_, index) => `INV-${101 + index}`);
const pytestFixtures = join(fixtures, "pytest/project");
const pytestSource = readFileSync(join(pytestFixtures, "tests/test_outcomes.py"), "utf8");

async function examine(file: string, inputs: string[], roots: string[] = [primaryRoot]) {
  const reports = await Promise.all(inputs.map((input) => readReport(join(fixtures, input))));
  return checkFile(file, schema, { runnerReports: { reports, roots } });
}

describe("runner execution facts", () => {
  it("[INV-07] reports runtime skips and absent files, counts failed tests, and leaves expanded titles unknown", async () => {
    const { file } = project(vitestIds, vitestFiles);
    const result = await examine(file, ["vitest/full.json"]);
    expect(result.ruleFacts?.map((rule) => rule.executed)).toEqual(["yes", "yes", null, null, "no", "no", "unknown", "no"]);
    expect(result.notExecuted?.map(({ id }) => id)).toEqual(["INV-105", "INV-106", "INV-108"]);
    expect(result.links.find((link) => link.id === "INV-106")?.execution).toBe("skipped");
    expect(result.links.find((link) => link.id === "INV-108")?.execution).toBe("absent");
    expect(result.warnings.map(({ code }) => code)).toContain("report-test-failed");
  });

  it("[INV-07] unions shards and keeps Python out of scope", async () => {
    const { file } = project([...vitestIds, "INV-109"], {
      ...vitestFiles,
      "tests/test_other.py": '@pytest.mark.invariant("INV-109")\ndef test_other(): pass\n',
    });
    const full = await examine(file, ["vitest/full.json"]);
    const union = await examine(file, ["vitest/shard-1-of-2.json", "vitest/shard-2-of-2.json"]);
    expect(union.ruleFacts).toEqual(full.ruleFacts);
    expect(union.ruleFacts?.at(-1)?.executed).toBe("unknown");
  });

  it("[INV-07] ignores setup errors, counts a successful pytest parameter, and keeps JavaScript out of scope", async () => {
    const { file, root } = project(["INV-110", "INV-111", "INV-112", "INV-113"], {
      "other.test.js": 'test("[INV-110] JavaScript", () => {});',
      "tests/test_outcomes.py": pytestSource
        .replace("def test_parameter(", '@pytest.mark.invariant("INV-111")\ndef test_parameter(')
        .replace("def test_setup_error(", '@pytest.mark.invariant("INV-112")\ndef test_setup_error(')
        .replace("def test_integration(", '@pytest.mark.invariant("INV-113")\ndef test_integration('),
    });
    cpSync(join(pytestFixtures, "pytest.ini"), join(root, "pytest.ini"));
    const result = await examine(file, ["pytest/xunit2.xml", "pytest/integration.xml"]);
    expect(result.ruleFacts?.map((rule) => rule.executed)).toEqual(["unknown", "yes", "no", null]);
    expect(result.notExecuted?.map(({ id }) => id)).toEqual(["INV-112"]);
  });
});
