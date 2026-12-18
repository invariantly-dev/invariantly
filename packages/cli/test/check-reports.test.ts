import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { checkFile, reportText, indexJsTests, indexPytestTests, findTests, findPytestTests, matchRunnerReports, TestIndex } from "../src/check.js";
import { readReport, type RunnerReport } from "../src/report.js";
import { quietRepo } from "./quiet-git.js";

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
    expect(human.stdout).toMatch(/^Executed: 1 of 2 linked rules; 0 not executed; 1 not covered by a report .*\n2 linked tests could not be matched to a report entry\nProvenance: not checked for 1 reports \(no manifest; see invariantly stamp\)\nℹ 2 of 2 rules are not approved yet \(proposed 2, to-confirm 0\)\n$/m);
    const plain = project(["INV-101"], { "a.test.ts": 'it("[INV-101] counts", () => {});' });
    writeFileSync(join(plain.root, "run.json"), JSON.stringify({ testResults: [{ name: "a.test.ts", assertionResults: [
      { ancestorTitles: [], title: "[INV-101] counts", status: "passed" },
    ] }] }));
    const clean = cli(plain.root, "--report", "run.json");
    expect(clean.status).toBe(0);
    expect(clean.stdout).not.toContain("could not be matched");
    expect(cli(plain.root).stdout).not.toContain("could not be matched");
  });

  it("[INV-08] with --report, the not-approved count is one ℹ line on stdout and never a ⚠ warning on stderr", () => {
    const { root } = project(["INV-101"], { "a.test.ts": 'it("[INV-101] counts", () => {});' });
    writeFileSync(join(root, "run.json"), JSON.stringify({ testResults: [{ name: "a.test.ts", assertionResults: [
      { ancestorTitles: [], title: "[INV-101] counts", status: "passed" },
    ] }] }));
    const human = cli(root, "--report", "run.json");
    expect(human.status, human.stderr).toBe(0);
    const line = "ℹ 1 of 1 rules are not approved yet (proposed 1, to-confirm 0)";
    expect(human.stdout.split("\n").filter((l) => l === line)).toHaveLength(1);
    expect(human.stdout.match(/not approved/g)).toHaveLength(1);
    expect(human.stderr.split("\n").filter((l) => l.startsWith("⚠") && l.includes("not approved"))).toEqual([]);
    expect(human.stderr).not.toContain("not approved");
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
      ruleFacts: [{ executed: "unknown" }], warnings: [{ code: "report-empty" }, { code: "rules-not-approved" }],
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
    { code: "rules-not-approved" },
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
  // Provenance (phase 2): the sidecar next to the report path as given, and the search for the registry's `.git`
  // (here none exists, so every directory from the registry's up to the root is probed once).
  const gitProbes = [];
  for (let dir = root; ; dir = dirname(dir)) {
    gitProbes.push(join(dir, ".git"));
    if (dirname(dir) === dir) break;
  }
  // Probe states (.ai/specs/2026-12-18-recorded-violation-probe.md, phase 1c): the probe file beside the registry is
  // looked up with `lstat` only; it does not exist here, so nothing else about probes is opened.
  const probeFile = join(root, "invariants.probes.yaml");
  expect(trace.filter(({ path }) => path === probeFile).map((entry) => (entry as { call?: string }).call)).toEqual(["lstat"]);
  expect(new Set(trace.filter(({ path }) => path !== importTrace && !expectedModules.has(path)).map(({ path }) => path))).toEqual(new Set([
    root, file, join(root, "a.test.ts"), join(root, "pytest.ini"), report, `${report}.provenance.json`, ...gitProbes, probeFile,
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

// ---------------------------------------------------------------------------
// External review of 0.0.10: a test registered by an imported helper shares a literal test's title. The reports in
// `fixtures/reports/vitest/surplus/` are verbatim vitest 5.1.2 output (see its GENERATED.md).

const surplusFixtures = join(fixtures, "vitest/surplus/project");
const surplusRoot = "/tmp/invariantly-vitest-surplus-fixtures/project";
const surplusFiles = Object.fromEntries(
  ["helpers.js", "orders.test.js", "control.test.js", "twins.test.js", "same.test.js", "retry.test.js", "repeats.test.js", "projects.test.js",
    ...["orders", "control", "same", "skipped", "mixed", "retry", "repeats", "projects"].map((name) => `each/${name}.test.js`)]
    .map((name) => [`tests/${name}`, readFileSync(join(surplusFixtures, "tests", name + ".template"), "utf8")]),
);

/** A project holding every surplus template, with one rule per link (`INV-01`, `INV-02`, …). */
function surplusProject(links: string[]): { file: string; root: string } {
  const root = mkdtempSync(join(tmpdir(), "invariantly-surplus-"));
  directories.push(root);
  const file = join(root, "invariants.yaml");
  writeFileSync(file, "version: 0\nrules:\n" + links.map((link, i) =>
    `  - id: INV-${String(i + 1).padStart(2, "0")}\n    statement: An order is refunded once.\n    source: Example\n    rationale: Prevents double refunds.\n`
    + `    tests:\n      - ${JSON.stringify(link)}\n`).join(""));
  for (const [pathname, content] of Object.entries(surplusFiles)) {
    mkdirSync(dirname(join(root, pathname)), { recursive: true });
    writeFileSync(join(root, pathname), content);
  }
  return { file, root };
}

async function examineSurplus(links: string[], input: string) {
  const { file } = surplusProject(links);
  const report = await readReport(join(fixtures, "vitest/surplus", input));
  return checkFile(file, schema, { runnerReports: { reports: [report], roots: [surplusRoot] } });
}

const reportFile = (input: string, name: string): string => (input.endsWith(".json") ? `${surplusRoot}/${name}` : name);

describe("surplus report entries (external review of 0.0.10)", () => {
  it.each(["files.json", "files.xml"])("[INV-07] [INV-08] the reproduction: a skipped literal test and a helper's passing twin leave the link unmatchable, exit 0 (%s)", (input) => {
    const { root } = surplusProject(["tests/orders.test.js::refund 1"]);
    const report = join(fixtures, "vitest/surplus", input);
    const run = cli(root, "--report", report, "--report-root", surplusRoot, "--json");
    expect(run.status, run.stderr).toBe(0);
    const result = JSON.parse(run.stdout);
    expect(result.ok).toBe(true);
    expect(result.links).toMatchObject([{ id: "INV-01", file: "tests/orders.test.js", line: 5, test: "refund 1", via: "registry", execution: "unmatchable" }]);
    expect(result.ruleFacts).toEqual([{ id: "INV-01", path: "/rules/0", linked: true, executed: "unknown" }]);
    expect(result.notExecuted).toEqual([]);
    const surplus = (warning: { code: string; message: string }) => warning.code === "report-entry-ambiguous" && warning.message.includes("orders.test.js");
    expect(result.warnings.filter(surplus).map((warning: { message: string }) => warning.message)).toEqual([
      `${report}: ambiguous report entry "${reportFile(input, "tests/orders.test.js")}" :: "refund 1" (more report entries than scanned tests for this title: `
      + "2 entries, 1 declaration at tests/orders.test.js:5; a test registered outside the file, for example by an imported helper, may share the title)",
    ]);
    expect(result.warnings).toContainEqual(expect.objectContaining({
      code: "report-test-unmatchable", message: "INV-01: linked test cannot be matched to report entries: tests/orders.test.js::refund 1",
    }));
    // The human output names the collision once.
    const human = cli(root, "--report", report, "--report-root", surplusRoot);
    expect(human.status, human.stderr).toBe(0);
    expect(human.stderr.split("\n").filter((line) => line.includes("orders.test.js") && line.includes("ambiguous report entry"))).toHaveLength(1);
  });

  it.each(["files.json", "files.xml"])("[INV-07] [INV-08] control: with it(\"smoke\") instead of the helper, the link is skipped, the rule not executed, exit 1 (%s)", (input) => {
    const { root } = surplusProject(["tests/control.test.js::refund 1"]);
    const run = cli(root, "--report", join(fixtures, "vitest/surplus", input), "--report-root", surplusRoot, "--json");
    expect(run.status, run.stderr).toBe(1);
    const result = JSON.parse(run.stdout);
    expect(result.links).toMatchObject([{ execution: "skipped" }]);
    expect(result.ruleFacts).toEqual([{ id: "INV-01", path: "/rules/0", linked: true, executed: "no" }]);
    expect(result.notExecuted).toEqual([{ id: "INV-01", path: "/rules/0" }]);
    expect(result.warnings.filter((warning: { message: string }) => warning.message.includes("control.test.js"))).toEqual([]);
  });

  it.each(["files.json", "files.xml"])("[INV-07] keeps the evidence of a surplus group whose entries all passed (%s)", async (input) => {
    const result = await examineSurplus(["tests/twins.test.js::refund 1"], input);
    expect(result.links).toMatchObject([{ execution: "passed" }]);
    expect(result.ruleFacts).toMatchObject([{ executed: "yes" }]);
    expect(result.warnings.filter(({ message }) => message.includes("twins.test.js"))).toEqual([]);
  });

  it.each(["files.json", "files.xml"])("[INV-07] leaves two scanned declarations with the same title ambiguous as before, with one warning (%s)", async (input) => {
    const result = await examineSurplus(["tests/twins.test.js::refund 1"], input);
    const report = join(fixtures, "vitest/surplus", input);
    expect(result.warnings.filter(({ message }) => message.includes("same.test.js"))).toEqual([{
      code: "report-entry-ambiguous", path: report,
      message: `${report}: ambiguous report entry "${reportFile(input, "tests/same.test.js")}" :: "refund 1" (2 entries)`,
    }]);
  });

  it.each(["files.json", "files.xml"])("[INV-07] retry and repeats give one entry per test, never a surplus group (%s)", async (input) => {
    const result = await examineSurplus(["tests/retry.test.js::passes on the second attempt", "tests/repeats.test.js::runs three times"], input);
    expect(result.links.map((link) => link.execution)).toEqual(["passed", "passed"]);
    expect(result.ruleFacts?.map((rule) => rule.executed)).toEqual(["yes", "yes"]);
    expect(result.warnings.filter(({ message }) => /retry|repeats/.test(message))).toEqual([]);
  });

  it.each(["projects.json", "projects.xml"])("[INV-07] the same file run in two projects is two file records: a test skipped in one and run in the other passes (%s)", async (input) => {
    const result = await examineSurplus(["tests/projects.test.js::runs in one project", "tests/projects.test.js::runs in both projects"], input);
    expect(result.reports).toMatchObject([{ ambiguous: 0 }]);
    expect(result.links.map((link) => link.execution)).toEqual(["passed", "passed"]);
    expect(result.ruleFacts?.map((rule) => rule.executed)).toEqual(["yes", "yes"]);
    expect(result.warnings.filter(({ code }) => code === "report-entry-ambiguous")).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// External review of 0.0.11: a helper's test shares a rendered title of an `.each` / `.for` template. The reports
// `fixtures/reports/vitest/surplus/each*.{json,xml}` are verbatim vitest 5.1.2 output (see its GENERATED.md).

describe("surplus report entries of a template (external review of 0.0.11)", () => {
  const each = (input: string): string => join(fixtures, "vitest/surplus", input);

  it.each(["each.json", "each.xml"])("[INV-07] [INV-08] the reproduction: a skipped template and a helper's passing twin of one case leave the link unmatchable, exit 0 (%s)", (input) => {
    const { root } = surplusProject(["tests/each/orders.test.js::refund %i"]);
    const report = each(input);
    const run = cli(root, "--report", report, "--report-root", surplusRoot, "--json");
    expect(run.status, run.stderr).toBe(0);
    const result = JSON.parse(run.stdout);
    expect(result.ok).toBe(true);
    expect(result.links).toMatchObject([{ id: "INV-01", file: "tests/each/orders.test.js", line: 5, test: "refund %i", via: "registry", execution: "unmatchable" }]);
    expect(result.ruleFacts).toEqual([{ id: "INV-01", path: "/rules/0", linked: true, executed: "unknown" }]);
    expect(result.notExecuted).toEqual([]);
    const mine = (warning: { message: string }) => warning.message.includes("each/orders.test.js");
    expect(result.warnings.filter(mine)).toEqual([
      {
        code: "report-entry-ambiguous", path: report,
        message: `${report}: ambiguous report entry "${reportFile(input, "tests/each/orders.test.js")}" :: "refund 1" (the same rendered title was both run and not run `
          + "for the .each/.for template at tests/each/orders.test.js:5: 2 entries; a test registered outside the file, for example by an imported helper, may share the title)",
      },
      expect.objectContaining({
        code: "report-test-unmatchable", message: "INV-01: linked test cannot be matched to report entries: tests/each/orders.test.js::refund %i",
      }),
    ]);
    // `refund 1` (skipped, and the helper's pass) is dropped; `refund 2` (skipped) keeps its evidence.
    const human = cli(root, "--report", report, "--report-root", surplusRoot);
    expect(human.status, human.stderr).toBe(0);
    expect(human.stderr.split("\n").filter((line) => line.includes("each/orders.test.js") && line.includes("ambiguous report entry"))).toHaveLength(1);
  });

  it.each(["each.json", "each.xml"])("[INV-07] [INV-08] control: with it(\"smoke\") instead of the helper, the template is skipped, the rule not executed, exit 1 (%s)", (input) => {
    const { root } = surplusProject(["tests/each/control.test.js::refund %i"]);
    const run = cli(root, "--report", each(input), "--report-root", surplusRoot, "--json");
    expect(run.status, run.stderr).toBe(1);
    const result = JSON.parse(run.stdout);
    expect(result.links).toMatchObject([{ execution: "skipped" }]);
    expect(result.ruleFacts).toEqual([{ id: "INV-01", path: "/rules/0", linked: true, executed: "no" }]);
    expect(result.notExecuted).toEqual([{ id: "INV-01", path: "/rules/0" }]);
    expect(result.warnings.filter((warning: { message: string }) => warning.message.includes("each/control.test.js"))).toEqual([]);
  });

  it.each(["each.json", "each.xml"])("[INV-07] keeps it.each([1, 1]) passed, both skipped skipped, and one case passed with another skipped passed (%s)", async (input) => {
    const result = await examineSurplus(["tests/each/same.test.js::refund %i", "tests/each/skipped.test.js::refund %i", "tests/each/mixed.test.js::refund %i"], input);
    expect(result.links.map((link) => link.execution)).toEqual(["passed", "skipped", "passed"]);
    expect(result.ruleFacts?.map((rule) => rule.executed)).toEqual(["yes", "no", "yes"]);
    expect(result.warnings.filter(({ message }) => /each\/(same|skipped|mixed)/.test(message))).toEqual([]);
  });

  it.each(["each.json", "each.xml"])("[INV-07] retry and repeats give one entry per case, never an ambiguous rendered title (%s)", async (input) => {
    const result = await examineSurplus(["tests/each/retry.test.js::retried %i", "tests/each/repeats.test.js::repeated %i"], input);
    expect(result.links.map((link) => link.execution)).toEqual(["passed", "passed"]);
    expect(result.ruleFacts?.map((rule) => rule.executed)).toEqual(["yes", "yes"]);
    expect(result.warnings.filter(({ message }) => /each\/(retry|repeats)/.test(message))).toEqual([]);
  });

  it.each(["each-projects.json", "each-projects.xml"])("[INV-07] a template skipped in one project and run in the other passes: two file records (%s)", async (input) => {
    const result = await examineSurplus(["tests/each/projects.test.js::case %i in one project"], input);
    expect(result.reports).toMatchObject([{ ambiguous: 0 }]);
    expect(result.links.map((link) => link.execution)).toEqual(["passed"]);
    expect(result.ruleFacts?.map((rule) => rule.executed)).toEqual(["yes"]);
    expect(result.warnings.filter(({ code }) => code === "report-entry-ambiguous")).toEqual([]);
  });
});

describe("report text in warnings (external review of 0.0.11)", () => {
  const prefix = "a".repeat(165);
  const file = "tests/long.test.ts";
  const source = `import { it } from "vitest";\nit.each([1, 2])("${prefix} %i", () => {});\nit.each([1, 2])("${prefix} %s", () => {});\n`;

  it("[INV-07] groups report-entry-ambiguous by the full title, not by its cut display text", () => {
    const index = new TestIndex();
    indexJsTests(index, file, findTests(source));
    const warnings: { code: string; message: string }[] = [];
    const entries = [1, 2, 1, 2].map((n) => ({ kind: "json" as const, file, title: `${prefix} ${n}`, titles: [`${prefix} ${n}`], status: "passed" as const, record: 0 }));
    const result = matchRunnerReports([{ path: "r.json", format: "vitest-json", entries }], "/repo", [], index, [file], [], (w) => warnings.push(w));
    expect(result.summaries[0]).toMatchObject({ entries: 4, ambiguous: 4 });
    const shown = (n: number) => `"${"a".repeat(120)}…${"a".repeat(38)} ${n}"`;
    expect(warnings).toEqual([
      { code: "report-entry-ambiguous", path: "r.json", message: `r.json: ambiguous report entry "${file}" :: ${shown(1)} (2 entries)` },
      { code: "report-entry-ambiguous", path: "r.json", message: `r.json: ambiguous report entry "${file}" :: ${shown(2)} (2 entries)` },
    ]);
  });

  it("[INV-07] keeps the head and the last 40 code points of a cut text, in report-entries-unmatched too", () => {
    expect(reportText("x".repeat(160))).toBe(JSON.stringify("x".repeat(160)));
    const long = "h".repeat(150) + "😀".repeat(30) + " [case 7]";
    expect(reportText(long)).toBe(JSON.stringify("h".repeat(120) + "…" + "h" + "😀".repeat(30) + " [case 7]"));
    const index = new TestIndex();
    indexJsTests(index, file, findTests(source));
    const warnings: { code: string; message: string }[] = [];
    const title = "unknown ".repeat(30) + "case 42";
    matchRunnerReports([{ path: "r.json", format: "vitest-json", entries: [
      { kind: "json", file, title: `${prefix} 1`, status: "passed" },
      { kind: "json", file, title, status: "passed" },
    ] }], "/repo", [], index, [file], [], (w) => warnings.push(w));
    expect(warnings.filter(({ code }) => code === "report-entries-unmatched")).toEqual([{
      code: "report-entries-unmatched", path: "r.json",
      message: `r.json: 1 unmatched report entries: "${file}" :: ${JSON.stringify(title.slice(0, 120) + "…" + title.slice(-40))}`,
    }]);
  });
});

// ---------------------------------------------------------------------------------------------
// `check --report --require-execution` (.ai/specs/2026-12-15-check-report-require-execution.md).

/** The environment without the three variables `check` and `stamp` may read, so a run inside GitHub Actions gives the same output. */
const { GITHUB_ACTIONS: _ga, GITHUB_RUN_ID: _gr, GITHUB_RUN_ATTEMPT: _gn, ...localEnv } = process.env;

/** A committed git project: `INV-01` linked to a vitest test, `INV-02` and `INV-03` to pytest tests; one vitest report, stamped. */
function partialProject(): string {
  const root = mkdtempSync(join(tmpdir(), "invariantly-require-execution-"));
  directories.push(root);
  const git = (...args: string[]) => {
    const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], {
      cwd: root, encoding: "utf8", env: { ...localEnv, GIT_AUTHOR_DATE: "2026-12-15T09:00:00Z", GIT_COMMITTER_DATE: "2026-12-15T09:00:00Z" },
    });
    expect(r.status, r.stderr).toBe(0);
  };
  git("init", "-q");
  quietRepo(git);
  writeFileSync(join(root, "invariants.yaml"), "version: 0\nrules:\n" + ["INV-01", "INV-02", "INV-03"].map((id) =>
    `  - id: ${id}\n    statement: A price is never negative.\n    source: Example\n    rationale: Prevents refunds by mistake.\n`).join(""));
  mkdirSync(join(root, "test"));
  mkdirSync(join(root, "tests"));
  writeFileSync(join(root, "test/price.test.ts"), 'import { it } from "vitest";\nit("[INV-01] adds the tax", () => {});\n');
  writeFileSync(join(root, "tests/test_price.py"), [
    "import pytest", "",
    '@pytest.mark.invariant("INV-02")', "def test_discount_limit():", "    pass", "",
    '@pytest.mark.invariant("INV-03")', "def test_total_non_negative():", "    pass", "",
  ].join("\n"));
  git("add", "-A");
  git("commit", "-q", "-m", "initial");
  writeFileSync(join(root, "vitest.json"), JSON.stringify({ testResults: [{ name: "test/price.test.ts", assertionResults: [
    { ancestorTitles: [], title: "[INV-01] adds the tax", status: "passed" },
  ] }] }));
  const stamped = spawnSync(process.execPath, [bin, "stamp", "vitest.json"], { cwd: root, encoding: "utf8", timeout: 10_000, env: localEnv });
  expect(stamped.status, stamped.stderr).toBe(0);
  return root;
}

function checkIn(root: string, ...args: string[]) {
  return spawnSync(process.execPath, [bin, "check", ...args], { cwd: root, encoding: "utf8", timeout: 10_000, env: localEnv });
}

describe("check --report with a partial report set", () => {
  it("[INV-08] a partial report set leaves not-covered rules at exit 0, also with --require-provenance", () => {
    const root = partialProject();
    for (const strict of [[], ["--require-provenance"]]) {
      const human = checkIn(root, "--report", "vitest.json", ...strict);
      expect(human.status, human.stderr).toBe(0);
      expect(human.stdout).toMatch(/^Executed: 1 of 3 linked rules; 0 not executed; 2 not covered by a report \(1 reports, /m);
      expect(human.stderr).toBe("");
      expect(human.stdout).not.toContain("Execution:");
      const json = checkIn(root, "--report", "vitest.json", "--json", ...strict);
      expect(json.status).toBe(0);
      const doc = JSON.parse(json.stdout);
      expect(doc.ok).toBe(true);
      expect(doc.ruleFacts.map((rule: { executed: string }) => rule.executed)).toEqual(["yes", "unknown", "unknown"]);
      expect(doc.provenance.required).toBe(strict.length > 0);
    }
  }, 60_000);
});

/** A vitest JSON report of `entries` (file, title, status), relative to the project. */
const vitestReport = (entries: [string, string, string][]) => JSON.stringify({ testResults: [...new Set(entries.map(([file]) => file))].map((name) => ({
  name, assertionResults: entries.filter(([file]) => file === name).map(([, title, status]) => ({ ancestorTitles: [], title, status })),
})) });
const junitReport = (cases: [string, string][]) => `<?xml version="1.0" encoding="utf-8"?><testsuites><testsuite name="pytest" tests="${cases.length}">${
  cases.map(([classname, name]) => `<testcase classname="${classname}" name="${name}" time="0.01"/>`).join("")}</testsuite></testsuites>`;

describe("check --report --require-execution", () => {
  it("[INV-08] fails with exit 1 for each linked rule of a family no supplied report covers (the scratch reproduction, A10)", () => {
    const root = partialProject();
    const human = checkIn(root, "--report", "vitest.json", "--require-execution");
    expect(human.status, human.stderr).toBe(1);
    expect(human.stdout).toBe("ℹ 3 of 3 rules are not approved yet (proposed 3, to-confirm 0)\n");
    const lines = human.stderr.split("\n");
    expect(lines.slice(0, 3)).toEqual([
      "✖ invariants.yaml: 2 problem(s) (2 test file(s))",
      "✖ INV-02: linked but not covered by a report: no supplied report has python tests: tests/test_price.py::test_discount_limit",
      "✖ INV-03: linked but not covered by a report: no supplied report has python tests: tests/test_price.py::test_total_non_negative",
    ]);
    expect(lines[3]).toMatch(/^Executed: 1 of 3 linked rules; 0 not executed; 2 not covered by a report \(1 reports, /);
    expect(lines.slice(4)).toEqual([
      "Execution: required; 2 linked rules not covered by a report",
      expect.stringMatching(/^Provenance: 1 of 1 reports match this commit \([0-9a-f]{7}\); run not compared$/),
      "",
    ]);
    // A3: with --require-provenance too, on stamped reports: exit 1 and the document names every rule.
    const json = checkIn(root, "--report", "vitest.json", "--require-provenance", "--require-execution", "--json");
    expect(json.status).toBe(1);
    expect(JSON.parse(json.stdout)).toMatchObject({
      ok: false, executionRequired: true, provenance: { required: true }, notExecuted: [],
      notCovered: [
        { id: "INV-02", path: "/rules/1", reasons: ["no-report-for-family"] },
        { id: "INV-03", path: "/rules/2", reasons: ["no-report-for-family"] },
      ],
    });
  }, 60_000);

  it("[INV-08] a provenance refusal comes first: exit 2, nothing on stdout, no coverage judged (A4)", () => {
    const root = partialProject();
    rmSync(join(root, "vitest.json.provenance.json"));
    for (const json of [[], ["--json"]]) {
      const run = checkIn(root, "--report", "vitest.json", "--require-provenance", "--require-execution", ...json);
      expect(run.status).toBe(2);
      expect(run.stdout).toBe("");
      expect(run.stderr).toMatch(/^✖ --require-provenance: 1 of 1 report refused; nothing was checked\n/);
      expect(run.stderr).not.toMatch(/Executed:|Execution:|not covered|✔/);
    }
  }, 60_000);

  it("[INV-08] passes when every linked rule ran in a supplied report (A5), and adds only notCovered and executionRequired to --json", () => {
    const root = partialProject();
    writeFileSync(join(root, "pytest.xml"), junitReport([["tests.test_price", "test_discount_limit"], ["tests.test_price", "test_total_non_negative"]]));
    const human = checkIn(root, "--report", "vitest.json", "--report", "pytest.xml", "--require-execution");
    expect(human.status, human.stderr).toBe(0);
    expect(human.stdout).toMatch(/^Executed: 3 of 3 linked rules; 0 not executed; 0 not covered by a report .*\nExecution: required; every linked rule covered by a report\nProvenance: /m);
    const json = JSON.parse(checkIn(root, "--report", "vitest.json", "--report", "pytest.xml", "--require-execution", "--json").stdout);
    expect(json).toMatchObject({ ok: true, notCovered: [], executionRequired: true });
    // Without the flag: the same exit code and human output as before, and the fields say the flag was off.
    const off = JSON.parse(checkIn(root, "--report", "vitest.json", "--json").stdout);
    expect(off).toMatchObject({ ok: true, executionRequired: false, notCovered: [{ id: "INV-02" }, { id: "INV-03" }] });
    expect(checkIn(root, "--report", "vitest.json").stdout).not.toContain("Execution:");
    // Without --report the document has neither field.
    const plain = JSON.parse(checkIn(root, "--json").stdout);
    expect(plain).not.toHaveProperty("notCovered");
    expect(plain).not.toHaveProperty("executionRequired");
  }, 60_000);

  it("[INV-08] judges every row of the spec's table: out-of-scope, absent plus out-of-scope, unmatchable, templates, every status", () => {
    const { root, file } = project(["INV-101", "INV-102", "INV-103", "INV-104", "INV-105", "INV-106"], {
      "a.test.ts": [
        'it("[INV-101] runs", () => {});',
        'it("[INV-102] is absent", () => {});', // absent in a reported family, plus a pytest test below: mixed
        'it.each([1, 2])("[INV-103] adds %i", () => {});', // only an unmatchable template in a reported family
        'it("[INV-104] is skipped", () => {});', // not executed: unchanged, exit 1 with or without the flag
      ].join("\n"),
      "tests/test_more.py": [
        "import pytest", "",
        '@pytest.mark.invariant("INV-102")', "def test_mixed():", "    pass", "",
        '@pytest.mark.invariant("INV-105")', "def test_only_python():", "    pass", "",
        '@pytest.mark.invariant("INV-106")', '@pytest.mark.parametrize("n", [1, 2])', "def test_template(n):", "    pass", "",
      ].join("\n"),
    });
    // INV-105 is `to-confirm` (Q3: every status counts).
    writeFileSync(file, readFileSync(file, "utf8").replace(/(  - id: INV-105\n(?:    .*\n)*?    rationale: .*\n)/, "$1    status: to-confirm\n"));
    writeFileSync(join(root, "run.json"), vitestReport([["a.test.ts", "[INV-101] runs", "passed"], ["a.test.ts", "[INV-104] is skipped", "skipped"]]));
    const off = cli(root, "--report", "run.json", "--json");
    expect(off.status, off.stderr).toBe(1); // INV-104 is not executed, as before
    const on = cli(root, "--report", "run.json", "--require-execution", "--json");
    expect(on.status).toBe(1);
    const doc = JSON.parse(on.stdout);
    expect(doc.notExecuted).toEqual([{ id: "INV-104", path: "/rules/3" }]);
    expect(doc.notCovered).toEqual([
      { id: "INV-102", path: "/rules/1", reasons: ["no-report-for-family"] },
      { id: "INV-103", path: "/rules/2", reasons: ["unmatchable"] },
      { id: "INV-105", path: "/rules/4", reasons: ["no-report-for-family"] },
      { id: "INV-106", path: "/rules/5", reasons: ["no-report-for-family"] },
    ]);
    expect(JSON.parse(off.stdout).notCovered).toEqual(doc.notCovered);
    const human = cli(root, "--report", "run.json", "--require-execution");
    expect(human.stderr).toContain("✖ invariants.yaml: 5 problem(s) (2 test file(s))\n");
    expect(human.stderr).toContain("✖ INV-102: linked but not covered by a report: no supplied report has python tests: tests/test_more.py::test_mixed\n");
    expect(human.stderr).toContain("✖ INV-103: linked but not covered by a report: no report entry can be matched to its tests: a.test.ts::[INV-103] adds %i\n");
    expect(human.stderr).toContain("Execution: required; 4 linked rules not covered by a report\n");
    // The order of the lines: not executed, then not covered, then the summary.
    expect(human.stderr.indexOf("INV-104: linked but not executed")).toBeLessThan(human.stderr.indexOf("INV-102: linked but not covered"));
  });

  it("[INV-08] a non-literal title leaves its file's entries ambiguous: the rule is not covered, reason unmatchable", () => {
    const { root } = project(["INV-101", "INV-102"], {
      "a.test.ts": 'it("[INV-101] runs", () => {});',
      "b.test.ts": 'it("[INV-102] counts", () => {});\nit("x " + "dynamic", () => {});',
    });
    writeFileSync(join(root, "run.json"), vitestReport([["a.test.ts", "[INV-101] runs", "passed"], ["b.test.ts", "[INV-102] counts", "passed"]]));
    const off = cli(root, "--report", "run.json", "--json");
    expect(off.status).toBe(0);
    expect(JSON.parse(off.stdout).warnings.map(({ code }: { code: string }) => code)).toContain("report-entry-ambiguous");
    const on = cli(root, "--report", "run.json", "--require-execution", "--json");
    expect(on.status).toBe(1);
    expect(JSON.parse(on.stdout).notCovered).toEqual([{ id: "INV-102", path: "/rules/1", reasons: ["unmatchable"] }]);
  });

  it("[INV-08] a rule with tests in an unreported and an unmatchable state gets both reasons on one line", () => {
    const { root } = project(["INV-101", "INV-102"], {
      "a.test.ts": 'it("[INV-101] runs", () => {});\nit.each([1])("[INV-102] adds %i", () => {});',
      "tests/test_x.py": 'import pytest\n\n@pytest.mark.invariant("INV-102")\ndef test_x():\n    pass\n',
    });
    writeFileSync(join(root, "run.json"), vitestReport([["a.test.ts", "[INV-101] runs", "passed"]]));
    const human = cli(root, "--report", "run.json", "--require-execution");
    expect(human.status).toBe(1);
    expect(human.stderr).toContain("✖ INV-102: linked but not covered by a report: no supplied report has python tests: tests/test_x.py::test_x; no report entry can be matched to its tests: a.test.ts::[INV-102] adds %i\n");
    expect(JSON.parse(cli(root, "--report", "run.json", "--require-execution", "--json").stdout).notCovered)
      .toEqual([{ id: "INV-102", path: "/rules/1", reasons: ["no-report-for-family", "unmatchable"] }]);
  });

  it("[INV-08] a family whose only report has no entries is not covered, with the report-empty warning (A7)", () => {
    const { root } = project(["INV-101", "INV-102"], {
      "a.test.ts": 'it("[INV-101] runs", () => {});',
      "tests/test_x.py": 'import pytest\n\n@pytest.mark.invariant("INV-102")\ndef test_x():\n    pass\n',
    });
    writeFileSync(join(root, "run.json"), vitestReport([["a.test.ts", "[INV-101] runs", "passed"]]));
    writeFileSync(join(root, "empty.xml"), junitReport([]));
    const off = cli(root, "--report", "run.json", "--report", "empty.xml");
    expect(off.status).toBe(0);
    const on = cli(root, "--report", "run.json", "--report", "empty.xml", "--require-execution");
    expect(on.status).toBe(1);
    expect(on.stderr).toContain("⚠ empty.xml: report has no entries\n");
    expect(on.stderr).toContain("✖ INV-102: linked but not covered by a report: no supplied report has python tests: tests/test_x.py::test_x\n");
  });

  it("[INV-08] --require-execution without --report is a usage error, and other commands do not know it (A8)", () => {
    const { root } = project(["INV-101"], { "a.test.ts": 'it("[INV-101] runs", () => {});' });
    for (const args of [["--require-execution"], ["--require-execution", "--json"], ["--json", "--require-execution", "--base", "main"]]) {
      const run = cli(root, ...args);
      expect(run.status).toBe(2);
      expect(run.stdout).toBe("");
      expect(run.stderr).toBe("--require-execution works only with --report\n");
    }
    const validate = spawnSync(process.execPath, [bin, "validate", "--require-execution"], { cwd: root, encoding: "utf8", timeout: 10_000 });
    expect(validate.status).toBe(2);
    expect(validate.stderr).toMatch(/^Unknown option '--require-execution'/);
  });

  it("[INV-08] an invalid registry is reported as before and judges no coverage", () => {
    const { root, file } = project(["INV-101"], {});
    writeFileSync(file, "invalid");
    writeFileSync(join(root, "empty.json"), '{"testResults":[]}');
    const run = cli(root, "--report", "empty.json", "--require-execution", "--json");
    expect(run.status).toBe(1);
    expect(JSON.parse(run.stdout)).toMatchObject({ notCovered: [], executionRequired: true, ruleFacts: [] });
  });
});
