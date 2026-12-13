import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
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
  it("[INV-07] reports runtime skips and absent files, counts failed tests, and matches expanded .each titles (phase 4)", async () => {
    const { file } = project(vitestIds, vitestFiles);
    const result = await examine(file, ["vitest/full.json"]);
    expect(result.ruleFacts?.map((rule) => rule.executed)).toEqual(["yes", "yes", null, null, "no", "no", "yes", "no"]);
    // The real vitest report names `[INV-107] doubles 1` and `… doubles 2`; the scan knows `[INV-107] doubles %i`.
    expect(result.links.find((link) => link.id === "INV-107")?.execution).toBe("passed");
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

describe("conflicting results across reports (amendment A1)", () => {
  const source = 'it("[INV-101] counts", () => {});';
  const json = (status: string) => JSON.stringify({
    testResults: [{ name: "a.test.ts", assertionResults: [{ ancestorTitles: [], title: "[INV-101] counts", status }] }],
  });
  const junit = (child: string) =>
    `<?xml version="1.0"?><testsuites><testsuite name="a"><testcase classname="a.test.ts" name="[INV-101] counts">${child}</testcase></testsuite></testsuites>`;
  const forms = {
    json: { pass: ["pass.json", json("passed")], fail: ["fail.json", json("failed")] },
    "junit failure": { pass: ["pass.xml", junit("")], fail: ["fail.xml", junit('<failure message="boom"/>')] },
    "junit error": { pass: ["pass.xml", junit("")], fail: ["error.xml", junit('<error message="setup"/>')] },
  } as const;
  const cases = Object.entries(forms).flatMap(([form, { pass, fail }]) => [
    { form, order: "passed first", reports: [pass, fail] },
    { form, order: "failed first", reports: [fail, pass] },
  ]);

  it.each(cases)("[INV-07] [INV-08] keeps the link passed and warns report-test-conflict ($form, $order)", async ({ reports }) => {
    const { file, root } = project(["INV-101"], { "a.test.ts": source });
    for (const [name, content] of reports) writeFileSync(join(root, name), content);
    const read = await Promise.all(reports.map(([name]) => readReport(join(root, name))));
    const result = await checkFile(file, schema, { runnerReports: { reports: read, roots: [] } });
    expect(result.ok).toBe(true);
    expect(result.links[0]?.execution).toBe("passed");
    expect(result.ruleFacts).toEqual([{ id: "INV-101", path: "/rules/0", linked: true, executed: "yes" }]);
    const conflicts = result.warnings.filter(({ code }) => code === "report-test-conflict");
    expect(conflicts).toHaveLength(1);
    const [passed, failed] = [reports.find(([n]) => n.startsWith("pass"))![0], reports.find(([n]) => !n.startsWith("pass"))![0]];
    expect(conflicts[0]).toMatchObject({ path: "a.test.ts", line: 1 });
    expect(conflicts[0]?.message).toBe(
      `INV-101: linked test passed in ${join(root, passed)} but failed in ${join(root, failed)}: a.test.ts::[INV-101] counts`,
    );
    expect(result.warnings.map(({ code }) => code)).not.toContain("report-test-failed");
  });

  it("[INV-07] gives no conflict for agreeing reports or a skipped entry", async () => {
    const { file, root } = project(["INV-101"], { "a.test.ts": source });
    writeFileSync(join(root, "one.json"), json("passed"));
    writeFileSync(join(root, "two.json"), json("passed"));
    writeFileSync(join(root, "skip.json"), json("skipped"));
    const read = await Promise.all(["one.json", "two.json", "skip.json"].map((name) => readReport(join(root, name))));
    const result = await checkFile(file, schema, { runnerReports: { reports: read, roots: [] } });
    expect(result.warnings.map(({ code }) => code)).not.toContain("report-test-conflict");
  });

  it("[INV-08] keeps exit 0 and prints the conflict warning on the built CLI", () => {
    const { root } = project(["INV-101"], { "a.test.ts": source });
    writeFileSync(join(root, "fail.json"), json("failed"));
    writeFileSync(join(root, "pass.xml"), junit(""));
    const run = spawnSync(process.execPath, [fileURLToPath(new URL("../dist/index.js", import.meta.url)), "check", "--report", "fail.json", "--report", "pass.xml"], {
      cwd: root, encoding: "utf8", timeout: 10_000,
    });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stderr).toContain("⚠ INV-101: linked test passed in pass.xml but failed in fail.json: a.test.ts::[INV-101] counts");
  });
});

const bin = fileURLToPath(new URL("../dist/index.js", import.meta.url));
function cli(root: string, ...args: string[]) {
  return spawnSync(process.execPath, [bin, "check", ...args], { cwd: root, encoding: "utf8", timeout: 10_000 });
}

describe("check --report on the built CLI", () => {
  it("[INV-08] reports an executed failure as a warning and deduplicates report paths", () => {
    const { root } = project(["INV-102"], {
      "tests/included-outcomes.test.js": vitestFiles["tests/included-outcomes.test.js"]!
        .replace(/\[INV-(?!102)\d+\] /g, ""),
    });
    const report = join(fixtures, "vitest/full.json");
    const run = cli(root, "--report", report, "--report", report, "--report-root", primaryRoot, "--json");
    expect(run.status, run.stderr).toBe(0);
    const result = JSON.parse(run.stdout);
    expect(result.reports).toHaveLength(1);
    expect(result.ruleFacts).toEqual([{ id: "INV-102", path: "/rules/0", linked: true, executed: "yes" }]);
    expect(result.warnings.map((warning: { code: string }) => warning.code)).toContain("report-test-failed");
  });

  it("[INV-08] fails for linked tests that did not execute and counts them in the human summary", () => {
    const { root } = project(vitestIds, vitestFiles);
    const flags = ["--report-root", primaryRoot, "--report", join(fixtures, "vitest/full.json")];
    const human = cli(root, ...flags);
    expect(human.status).toBe(1);
    expect(human.stderr).toContain("5 problem(s)");
    expect(human.stderr).toMatch(/INV-108: linked but not executed: .*absent from reports/);
    // Amendment A2: since phase 4 the INV-107 `.each` test matches its expanded titles, so no unmatchable line.
    expect(human.stderr).toMatch(/^Executed: 3 of 6 linked rules; 3 not executed; 0 not covered by a report/m);
    expect(human.stderr).not.toMatch(/could not be matched/);
    const json = cli(root, ...flags, "--json");
    expect(json.status).toBe(1);
    expect(JSON.parse(json.stdout)).toMatchObject({ ok: false, notExecuted: [
      { id: "INV-105", path: "/rules/4" }, { id: "INV-106", path: "/rules/5" }, { id: "INV-108", path: "/rules/7" },
    ] });
  });

  it("[INV-08] counts unmatchable links next to the executed line and prints nothing when there are none", () => {
    const { root } = project(["INV-101", "INV-102"], {
      "a.test.ts": 'it("[INV-101] counts", () => {});\nit.each([1, 2])("[INV-102] adds %i", () => {});\nit.each([3])("[INV-102] subtracts %i", () => {});',
    });
    writeFileSync(join(root, "run.json"), JSON.stringify({ testResults: [{ name: "a.test.ts", assertionResults: [
      { ancestorTitles: [], title: "[INV-101] counts", status: "passed" },
    ] }] }));
    const human = cli(root, "--report", "run.json");
    expect(human.status, human.stderr).toBe(0);
    expect(human.stdout).toMatch(/^Executed: 1 of 2 linked rules; 0 not executed; 1 not covered by a report .*\n2 linked tests could not be matched to a report entry\n$/m);
    const plain = project(["INV-101"], { "a.test.ts": 'it("[INV-101] counts", () => {});' });
    writeFileSync(join(plain.root, "run.json"), JSON.stringify({ testResults: [{ name: "a.test.ts", assertionResults: [
      { ancestorTitles: [], title: "[INV-101] counts", status: "passed" },
    ] }] }));
    const clean = cli(plain.root, "--report", "run.json");
    expect(clean.status).toBe(0);
    expect(clean.stdout).not.toContain("could not be matched");
    expect(cli(plain.root).stdout).not.toContain("could not be matched");
  });

  it("[INV-08] [INV-23] preserves coverage for an empty report and adds fields only with reports", () => {
    const { root } = project(["INV-101"], { "a.test.ts": 'it("[INV-101] counts", () => {});' });
    writeFileSync(join(root, "empty.json"), '{"testResults":[]}');
    const without = cli(root, "--json");
    const withReport = cli(root, "--report", "empty.json", "--json");
    expect(without.status).toBe(0);
    expect(JSON.parse(without.stdout)).not.toHaveProperty("reports");
    expect(withReport.status).toBe(0);
    expect(JSON.parse(withReport.stdout)).toMatchObject({
      ok: true, reports: [{ path: "empty.json", entries: 0 }],
      ruleFacts: [{ executed: "unknown" }], warnings: [{ code: "report-empty" }],
    });
  });

  it("[INV-08] [INV-23] returns exit 2 without JSON for usage, unreadable, malformed and unmapped reports", () => {
    const { root } = project(["INV-101"], { "a.test.ts": 'it("[INV-101] counts", () => {});' });
    writeFileSync(join(root, "bad.xml"), "<!DOCTYPE testsuite><testsuite/>");
    const cases = [
      { args: ["--report-root", "."], message: "requires --report" },
      { args: Array.from({ length: 33 }, () => ["--report", "bad.xml"]).flat(), message: "at most 32" },
      { args: ["--report", "nonexistent.json"], message: "nonexistent.json" },
      { args: ["--report", "bad.xml"], message: "DOCTYPE" },
      { args: ["--report", join(fixtures, "vitest/full.json")], message: "10 entries, none maps to a scanned test file; check --report-root" },
    ];
    for (const { args, message } of cases) {
      const result = cli(root, "--json", ...args);
      expect(result.status).toBe(2);
      expect(result.stderr).toContain(message);
      expect(result.stdout).toBe("");
    }
  });

  it("[INV-08] reads the registry before reports and parses reports before validating the registry", () => {
    const { root, file } = project(["INV-101"], {});
    writeFileSync(file, "invalid");
    writeFileSync(join(root, "empty.json"), '{"testResults":[]}');
    const missing = cli(root, "missing.yaml", "--report", "missing.json", "--json");
    expect(missing.status).toBe(2);
    expect(missing.stderr).toContain("File not found: missing.yaml");
    expect(cli(root, "--report", "missing.json", "--json").status).toBe(2);
    const invalid = cli(root, "--report", "empty.json", "--json");
    expect(invalid.status).toBe(1);
    expect(JSON.parse(invalid.stdout)).toMatchObject({ reports: [{ path: "empty.json" }], notExecuted: [], ruleFacts: [] });
  });
});

it("[INV-05] [INV-06] [INV-23] reads only the named report, registry, test files and configuration", () => {
  const parent = mkdtempSync(join(tmpdir(), "invariantly-report-boundary-"));
  directories.push(parent);
  const { root, file } = project(["INV-101"], {
    "a.test.ts": 'it("[INV-101] counts", () => { throw new Error("never execute"); });',
    "pytest.ini": "[pytest]\n",
  });
  const external = join(parent, "outside.test.ts");
  writeFileSync(external, 'it("[INV-101] counts", () => {});');
  const report = join(parent, "runner.json");
  writeFileSync(report, JSON.stringify({
    testResults: [external, `../${root.split(/[\\/]/).at(-1)}/a.test.ts`, file, "a.test.ts"].map((name) => ({
      name, assertionResults: [{ ancestorTitles: [], title: "[INV-101] counts", status: "passed" }],
    })),
  }));
  const fsTrace = join(parent, "fs.jsonl");
  const importTrace = join(parent, "imports.jsonl");
  const fsPreload = fileURLToPath(new URL("./fixtures/fs-trace.mjs", import.meta.url));
  const importPreload = fileURLToPath(new URL("./fixtures/import-trace.mjs", import.meta.url));
  const run = spawnSync(process.execPath, [
    "--import", fsPreload, "--import", importPreload, bin, "check", "--json", "--report", report,
  ], {
    cwd: root, encoding: "utf8", timeout: 10_000,
    env: { ...process.env, PATH: "", INVARIANTLY_FS_TRACE: fsTrace, INVARIANTLY_IMPORT_TRACE: importTrace },
  });
  expect(run.status, run.stderr).toBe(0);
  expect(JSON.parse(run.stdout).warnings).toMatchObject([
    { code: "report-entries-unmatched", message: expect.stringContaining("6 unmatched") },
  ]);
  const trace = readFileSync(fsTrace, "utf8").trim().split("\n").map((line) => JSON.parse(line) as {
    kind: string; path: string; flags?: number;
  });
  const imports = readFileSync(importTrace, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { url: string });
  const expectedModules = new Set([importPreload]);
  const distPrefix = dirname(bin) + "/";
  const dependencyPrefix = fileURLToPath(new URL("../../../node_modules/", import.meta.url));
  for (const { url } of imports) {
    if (!url.startsWith("file:")) continue;
    const module = fileURLToPath(url);
    expect(module.startsWith(distPrefix) || module.startsWith(dependencyPrefix)).toBe(true);
    expectedModules.add(module);
  }
  expect(new Set(trace.filter(({ path }) => path !== importTrace && !expectedModules.has(path)).map(({ path }) => path))).toEqual(new Set([
    root, file, join(root, "a.test.ts"), join(root, "pytest.ini"), report,
    resolve(dirname(bin), "../package.json"), resolve(dirname(bin), "../schema/invariants.v0.schema.json"),
  ]));
  expect(trace.every((entry) => ["read", "open", "stat"].includes(entry.kind))).toBe(true);
  for (const { flags, path } of trace.filter((entry) => entry.kind === "open" && entry.path !== importTrace)) {
    expect(flags! & 3, path).toBe(0);
  }
  expect(imports.some(({ url }) => url.endsWith("/dist/report.js"))).toBe(true);
  expect(imports.every(({ url }) => !/^node:(net|http|https|http2|tls|dgram|dns)(\/|$)/.test(url))).toBe(true);
});

it.skipIf(process.platform === "win32")("[INV-07] never attributes a report title to a different file through a delimiter collision", () => {
  const { root } = project(["INV-101"], {
    "a.test.js": 'it("unrelated", () => {});',
    "a.test.js::b.test.js": 'it("[INV-101] counts", () => {});',
  });
  writeFileSync(join(root, "report.json"), JSON.stringify({
    testResults: [{ name: "a.test.js", assertionResults: [
      { ancestorTitles: [], title: "b.test.js::[INV-101] counts", status: "passed" },
    ] }],
  }));
  const run = cli(root, "--report", "report.json", "--json");
  expect(run.status, run.stderr).toBe(1);
  expect(JSON.parse(run.stdout).ruleFacts).toMatchObject([{ id: "INV-101", executed: "no" }]);
});

it.skipIf(process.platform === "win32")("[INV-23] validates a distinct report reached through a symlink and parent traversal", () => {
  const { root } = project(["INV-101"], { "a.test.js": 'it("[INV-101] counts", () => {});' });
  mkdirSync(join(root, "other/nested"), { recursive: true });
  symlinkSync(join(root, "other/nested"), join(root, "alias"), "dir");
  writeFileSync(join(root, "report.xml"), "<testsuite/>");
  writeFileSync(join(root, "other/report.xml"), "<!DOCTYPE testsuite><testsuite/>");
  const run = cli(root, "--report", "report.xml", "--report", "alias/../report.xml", "--json");
  expect(run.status).toBe(2);
  expect(run.stderr).toContain("alias/../report.xml");
  expect(run.stderr).toContain("DOCTYPE");
  expect(run.stdout).toBe("");
});

describe.each(["Vitest JSON", "pytest JUnit"] as const)("%s source-skip evidence", (format) => {
  it.each([
    { active: "absent", executed: "no", exit: 1 },
    { active: "passed", executed: "yes", exit: 0 },
  ])("[INV-07] keeps a reported source skip inactive when the active test is $active", ({ active, executed, exit }) => {
    const javascript = format === "Vitest JSON";
    const sourceFile = javascript ? "guard.test.js" : "test_guard.py";
    const skipped = javascript ? "[INV-101] source-skipped" : "test_source_skipped";
    const guarding = javascript ? "[INV-101] active" : "test_active";
    const source = javascript
      ? `it.skip("${skipped}", () => {});\nit("${guarding}", () => {});\n`
      : `import pytest\n@pytest.mark.skip\n@pytest.mark.invariant("INV-101")\ndef ${skipped}(): pass\n\n@pytest.mark.invariant("INV-101")\ndef ${guarding}(): pass\n`;
    const { root } = project(["INV-101"], { [sourceFile]: source });
    const passed = active === "passed" ? [skipped, guarding] : [skipped];
    const report = javascript
      ? JSON.stringify({ testResults: [{ name: sourceFile, assertionResults:
          passed.map((title) => ({ ancestorTitles: [], title, status: "passed" })) }] })
      : `<testsuite>${passed.map((name) => `<testcase classname="test_guard" name="${name}"/>`).join("")}</testsuite>`;
    // Deliberately stale evidence: a real run of this source would report the skipped test as skipped.
    writeFileSync(join(root, "stale-report"), report);
    const run = cli(root, "--report", "stale-report", "--json");
    expect(run.stderr).toBe("");
    const result = JSON.parse(run.stdout);
    expect(result.ruleFacts).toEqual([{ id: "INV-101", path: "/rules/0", linked: true, executed }]);
    expect(run.status).toBe(exit);
    expect(result.notExecuted).toEqual(exit ? [{ id: "INV-101", path: "/rules/0" }] : []);
    expect(result.links.find((link: { test: string }) => link.test === skipped)).toMatchObject({ active: false });
    expect(result.links.find((link: { test: string }) => link.test === skipped)).not.toHaveProperty("execution");
    expect(result.links.find((link: { test: string }) => link.test === guarding)).toMatchObject({ execution: active });
    expect(result.warnings.filter(({ code }: { code: string }) => code === "report-contradicts-source")).toEqual([
      expect.objectContaining({ path: sourceFile, message: expect.stringContaining(skipped) }),
    ]);
  });
});

it("[INV-07] attributes the entries of a Vitest .each title without placeholders (phase 4: same title for every case)", () => {
  const title = "[INV-101] same title for every case";
  const name = "guard.test.js";
  const { root } = project(["INV-101"], { [name]: `it.each([1, 2])("${title}", () => {});\n` });
  writeFileSync(join(root, "report.json"), JSON.stringify({
    testResults: [{ name, assertionResults: [1, 2].map(() => ({ ancestorTitles: [], title, status: "passed" })) }],
  }));
  const run = cli(root, "--report", "report.json", "--json");
  expect(run.status, run.stderr).toBe(0);
  const result = JSON.parse(run.stdout);
  expect(result.links).toMatchObject([{ active: true, execution: "passed" }]);
  expect(result.ruleFacts).toMatchObject([{ linked: true, executed: "yes" }]);
  expect(result.notExecuted).toEqual([]);
});
