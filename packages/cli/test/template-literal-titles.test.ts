import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkFile, findTests, indexJsTests, matchRunnerReports, scanTests, TestIndex, type Warning } from "../src/check.js";
import { readReport, type ReportEntry, type ReportStatus, type RunnerReport } from "../src/report.js";

// Issue #182: a test whose title is a template literal with an interpolation (`it(`… ${x}`, …)`) was read as a test
// whose title the scan cannot read at all, so its pattern fitted every title in its scope and made the report
// entries of its literal-titled neighbours ambiguous (`unmatchable`). The scan now keeps the template literal's text:
// a neighbour's entry is ambiguous only when the template can render that exact title.

type Entry = [titles: string[], status?: ReportStatus];
const FILE = "a.test.ts";

function attribute(source: string, entries: Entry[], format: "json" | "junit" = "json") {
  const index = new TestIndex();
  const scan = scanTests(source);
  indexJsTests(index, FILE, scan.tests, scan);
  const warnings: Warning[] = [];
  const report: RunnerReport = {
    path: "report",
    format: format === "json" ? "vitest-json" : "junit",
    entries: [
      ...(format === "json" ? [{ kind: "json", file: FILE } as const] : []),
      ...entries.map(([titles, status = "passed"]): ReportEntry => format === "json"
        ? { kind: "json", file: FILE, title: titles.join(" > "), titles, status, record: 0 }
        : { kind: "junit", classname: FILE, title: titles.join(" > "), status, record: 0 }),
    ],
  };
  const result = matchRunnerReports([report], "/repo", [], index, [FILE], [], (warning) => warnings.push(warning));
  const states = Object.fromEntries([...result.states].map(([test, status]) => [test.ref.slice(FILE.length + 2), status]));
  const ambiguous = [...result.ambiguous].map((test) => test.ref.slice(FILE.length + 2)).sort();
  return { states, ambiguous, summary: result.summaries[0]!, warnings };
}

const FORMATS = ["json", "junit"] as const;

const MINIMAL = [
  'import { describe, it } from "vitest";',
  "",
  'describe("orders", () => {',
  '  it("[INV-01] refunds a paid order", () => {});',
  '  it("[INV-01] refunds a partly shipped order", () => {});',
  "  for (const size of [1, 2]) {",
  "    it(`[INV-02] stays within the limit (--context ${size})`, () => {});",
  "  }",
  "});",
].join("\n");

describe("a template-literal title next to literal titles (issue #182)", () => {
  it.each(FORMATS)("[INV-07] matches the literal neighbours of a looped template-literal test (minimal reproduction, %s)", (format) => {
    const { states, ambiguous, summary, warnings } = attribute(MINIMAL, [
      [["orders", "[INV-01] refunds a paid order"]],
      [["orders", "[INV-01] refunds a partly shipped order"]],
      [["orders", "[INV-02] stays within the limit (--context 1)"]],
      [["orders", "[INV-02] stays within the limit (--context 2)"]],
    ], format);
    expect(states).toEqual({
      "orders > [INV-01] refunds a paid order": "passed",
      "orders > [INV-01] refunds a partly shipped order": "passed",
    });
    expect(ambiguous).toEqual([]);
    expect(summary.ambiguous).toBe(0);
    expect(warnings.map(({ code }) => code)).not.toContain("report-entry-ambiguous");
  });

  it.each([
    ["a looped template", 'for (const n of [1, 2]) { it(`adds ${n}`, () => {}); }'],
    ["a template that is not in a loop", "it(`adds ${one}`, () => {});"],
    ["a template whose substitution may be empty", "it(`adds 1${suffix}`, () => {});"],
    ["a template with no substitution", "it(`adds 1`, () => {});"],
    ["a template with literal text after the substitution", "it(`a${x}s 1`, () => {});"],
    ["a template with several substitutions", "it(`${verb} ${n}`, () => {});"],
  ])("[INV-07] keeps an entry ambiguous when %s can render the literal test's exact title", (_label, other) => {
    const source = `it("adds 1", () => {});\n${other}`;
    for (const format of FORMATS) {
      const { states, ambiguous, warnings } = attribute(source, [[["adds 1"]]], format);
      expect(states).toEqual({});
      expect(ambiguous).toEqual(["adds 1"]);
      expect(warnings.map(({ code }) => code)).toEqual(["report-entry-ambiguous"]);
      expect(warnings[0]!.message).toContain(`(could be any of ${FILE}:1, ${FILE}:2)`);
    }
  });

  it("[INV-07] never credits a skipped literal test with the pass of a template entry that can render its title", () => {
    const source = 'it.skip("adds 1", () => {});\nfor (const n of [1, 2]) { it(`adds ${n}`, () => {}); }';
    for (const format of FORMATS) {
      // Two entries titled `adds 1`: the skipped literal's and the template's pass. Neither may be credited.
      const { states, ambiguous } = attribute(source, [[["adds 1"], "skipped"], [["adds 1"]], [["adds 2"]]], format);
      expect(states).toEqual({});
      expect(ambiguous).toEqual(["adds 1"]);
    }
  });

  it("[INV-07] gives a skipped literal test only its own skip when the neighbouring template cannot render its title", () => {
    const source = 'it("refunds a paid order", () => {});\nfor (const n of [1, 2]) { it(`adds ${n}`, () => {}); }';
    for (const format of FORMATS) {
      const { states, ambiguous } = attribute(source, [[["refunds a paid order"], "skipped"], [["adds 1"]], [["adds 2"]]], format);
      expect(states).toEqual({ "refunds a paid order": "skipped" });
      expect(ambiguous).toEqual([]);
    }
  });

  it("[INV-07] reads a substitution as any text, including ` > `, when only the joined title is known (JUnit)", () => {
    // `a ${x}` at the top level could render `a b > c`, the joined title of `c` under `a b`: JUnit gives only that
    // joined title, so the entry stays ambiguous there; the JSON report's separate titles tell the levels apart.
    const source = 'describe("a b", () => { it("c", () => {}); });\nit(`a ${x}`, () => {});';
    expect(attribute(source, [[["a b", "c"]]], "json").states).toEqual({ "a b > c": "passed" });
    const junit = attribute(source, [[["a b", "c"]]], "junit");
    expect(junit.states).toEqual({});
    expect(junit.ambiguous).toEqual(["a b > c"]);
  });

  it("[INV-07] keeps a template-literal suite title in its levels: its tests fit only titles the suite can render", () => {
    const source = 'describe(`orders ${region}`, () => { it("x", () => {}); });\nit("refunds", () => {});';
    for (const format of FORMATS) {
      expect(attribute(source, [[["refunds"]]], format).states).toEqual({ refunds: "passed" });
    }
    // `re${x}` > `funds` can render the joined title `rex > funds`, so a top-level `rex > funds` is ambiguous in JUnit.
    const nested = 'describe(`re${x}`, () => { it("funds", () => {}); });\nit("rex > funds", () => {});';
    expect(attribute(nested, [[["rex > funds"]]], "json").states).toEqual({ "rex > funds": "passed" });
    expect(attribute(nested, [[["rex > funds"]]], "junit").states).toEqual({});
  });

  it.each([
    ["an escape sequence", "it(`adds \\n${n}`, () => {});"],
    ["an escaped backtick", "it(`adds \\`${n}`, () => {});"],
    ["a line continuation", "it(`adds \\\n${n}`, () => {});"],
    ["a carriage return", "it(`adds\r\n${n}`, () => {});"],
    ["a template that is not the whole argument", "it(`ad${x}` + suffix, () => {});"],
    ["a tagged template", "it(String.raw`adds ${n}`, () => {});"],
  ])("[INV-07] still reads a template literal with %s as a title the scan cannot read", (_label, other) => {
    const source = `it("refunds", () => {});\n${other}`;
    for (const format of FORMATS) {
      const { states, warnings } = attribute(source, [[["refunds"]]], format);
      expect(states).toEqual({});
      expect(warnings.map(({ code }) => code)).toEqual(["report-entry-ambiguous"]);
    }
  });

  it("[INV-07] reads `.each` placeholders inside a template-literal title as any text too", () => {
    // `a %s ${x}` in `.each` can render `a 1 z`: `%s` is a placeholder as well as `${x}`.
    const source = 'describe("s", () => {\n  it("a 1 z", () => {});\n  it.each([1])(`a %s ${x}`, () => {});\n});';
    // Control: `b %s ${x}` cannot render `a 1 z`.
    const control = 'describe("s", () => {\n  it("a 1 z", () => {});\n  it.each([1])(`b %s ${x}`, () => {});\n});';
    for (const format of FORMATS) {
      const { states, ambiguous } = attribute(source, [[["s", "a 1 z"]]], format);
      expect(states).toEqual({});
      expect(ambiguous).toEqual(["s > a 1 z"]);
      expect(attribute(control, [[["s", "a 1 z"]]], format).states).toEqual({ "s > a 1 z": "passed" });
    }
  });

  it("[INV-07] compares a template-literal title NFC-normalized, like a literal one", () => {
    // The literal is precomposed (U+00E9), the template decomposed in the source (e + U+0301): both render `café 1`.
    const source = 'describe("s", () => {\n  it("café 1", () => {});\n  it(`café ${x}`, () => {});\n});';
    expect(source).toContain("café ${x}");
    for (const format of FORMATS) {
      const { states, ambiguous } = attribute(source, [[["s", "café 1"]]], format);
      expect(states).toEqual({});
      expect(ambiguous).toEqual(["s > café 1"]);
    }
  });

  it("[INV-07] attributes nothing to the template-literal test itself (its title is not literal)", () => {
    const { states, summary } = attribute("for (const n of [1]) { it(`adds ${n}`, () => {}); }", [[["adds 1"]]]);
    expect(states).toEqual({});
    expect(summary.matched).toBe(1);
  });

  it("[INV-07] yields no ambiguous or unmatchable link for this repository's own local-runner.test.ts", () => {
    // invariantly's own pattern: plain literal tests and looped template-literal tests in one describe block.
    const rel = "packages/cli/test/local-runner.test.ts";
    const source = readFileSync(new URL("./local-runner.test.ts", import.meta.url), "utf8");
    const tests = findTests(source);
    const index = new TestIndex();
    const scan = scanTests(source);
    indexJsTests(index, rel, scan.tests, scan);
    const entries: ReportEntry[] = [];
    let templates = 0;
    for (const t of tests) {
      if (t.kind !== "test" || !t.active) continue;
      if (t.titles) {
        entries.push({ kind: "json", file: rel, title: t.titles.join(" > "), titles: t.titles, status: "passed", record: 0 });
      } else if (t.name.includes("${…}")) {
        templates++;
        for (const context of [16_384, 32_768, 131_072]) {
          // Every level above the test is literal here; the test's own title is the template rendered for one case.
          const outer = tests.filter((s) => s.kind === "suite" && s.titles && t.levels.length > 1
            && s.titles.length === t.levels.length - 1 && s.titles.every((title, i) => t.levels[i]!.title === title))[0]!.titles!;
          const titles = [...outer, t.name.replace("${…}", String(context))];
          entries.push({ kind: "json", file: rel, title: titles.join(" > "), titles, status: "passed", record: 0 });
        }
      }
    }
    expect(templates).toBeGreaterThan(0);
    const warnings: Warning[] = [];
    const result = matchRunnerReports([{ path: "self.json", format: "vitest-json", entries }], "/repo", [], index, [rel], [], (w) => warnings.push(w));
    expect([...result.ambiguous].map((test) => test.ref)).toEqual([]);
    expect(warnings.filter(({ code }) => code === "report-entry-ambiguous")).toEqual([]);
    const literal = index.tests().filter((test) => test.file === rel && test.active && !test.parameterized);
    expect(literal.length).toBeGreaterThan(30);
    for (const test of literal) expect([test.ref, result.states.get(test)]).toEqual([test.ref, "passed"]);
  });
});

// ---------------------------------------------------------------------------
// End to end through `checkFile`, for every report form that reaches the JavaScript matcher.

const schema = JSON.parse(readFileSync(new URL("../schema/invariants.v0.schema.json", import.meta.url), "utf8")) as object;
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const SOURCE = [
  'import { describe, it } from "vitest";',
  "",
  'describe("orders", () => {',
  '  it("[INV-01] refunds a paid order", () => {});',
  '  it("[INV-01] refunds a partly shipped order", () => {});',
  "  for (const size of [1, 2]) {",
  "    it(`stays within the limit (--context ${size})`, () => {});",
  "  }",
  "});",
].join("\n");

const CASES: [title: string, status: string][] = [
  ["[INV-01] refunds a paid order", "passed"],
  ["[INV-01] refunds a partly shipped order", "passed"],
  ["stays within the limit (--context 1)", "passed"],
  ["stays within the limit (--context 2)", "passed"],
];

const REPORTS: Record<string, (root: string, cases: [string, string][]) => string> = {
  "vitest JSON": (_root, cases) => JSON.stringify({ testResults: [{ name: "test/orders.test.ts", assertionResults: cases.map(([title, status]) => ({
    ancestorTitles: ["orders"], fullName: `orders ${title}`, title, status,
  })) }] }),
  // Jest's --json: an absolute file name, extra fields, and `pending` for a skipped test.
  "Jest JSON": (root, cases) => JSON.stringify({
    numTotalTests: cases.length, success: true,
    testResults: [{ name: join(root, "test/orders.test.ts"), status: "passed", message: "", assertionResults: cases.map(([title, status]) => ({
      ancestorTitles: ["orders"], fullName: `orders ${title}`, title, status: status === "skipped" ? "pending" : status,
      duration: 1, failureMessages: [], location: null, numPassingAsserts: 0,
    })) }],
  }),
  "JUnit XML": (_root, cases) => `<?xml version="1.0" encoding="UTF-8"?><testsuites><testsuite name="test/orders.test.ts" tests="${cases.length}">${
    cases.map(([title, status]) => `<testcase classname="test/orders.test.ts" name="orders &gt; ${title.replace(/</g, "&lt;")}">${status === "skipped" ? "<skipped/>" : ""}</testcase>`).join("")
  }</testsuite></testsuites>`,
};

async function run(form: string, cases: [string, string][], requireExecution: boolean) {
  const root = mkdtempSync(join(tmpdir(), "invariantly-template-literal-"));
  directories.push(root);
  const file = join(root, "invariants.yaml");
  writeFileSync(file, "version: 0\nrules:\n  - id: INV-01\n    statement: Orders are refunded in full.\n    source: Example\n    rationale: Example.\n");
  mkdirSync(dirname(join(root, "test/orders.test.ts")), { recursive: true });
  writeFileSync(join(root, "test/orders.test.ts"), SOURCE);
  const reportPath = join(root, form === "JUnit XML" ? "report.xml" : "report.json");
  writeFileSync(reportPath, REPORTS[form]!(root, cases));
  const report = await readReport(reportPath);
  return checkFile(file, schema, { runnerReports: { reports: [report], roots: [root], requireExecution } });
}

describe("check --report with a template-literal neighbour (issue #182)", () => {
  it.each(Object.keys(REPORTS))("[INV-07] [INV-08] counts the literal neighbours' passes as execution with --require-execution (%s)", async (form) => {
    const result = await run(form, CASES, true);
    expect(result.links.map(({ test, execution }) => [test, execution])).toEqual([
      ["[INV-01] refunds a paid order", "passed"],
      ["[INV-01] refunds a partly shipped order", "passed"],
    ]);
    expect(result.ruleFacts?.map(({ id, executed }) => [id, executed])).toEqual([["INV-01", "yes"]]);
    expect(result.notCovered ?? []).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.warnings.map(({ code }) => code)).not.toContain("report-entry-ambiguous");
  });

  it.each(Object.keys(REPORTS))("[INV-07] [INV-08] still reports a skipped literal neighbour as not executed (%s)", async (form) => {
    const cases: [string, string][] = CASES.map(([title, status]) => [title, title.startsWith("[INV-01]") ? "skipped" : status]);
    const result = await run(form, cases, false);
    expect(result.links.map(({ execution }) => execution)).toEqual(["skipped", "skipped"]);
    expect(result.notExecuted?.map(({ id }) => id)).toEqual(["INV-01"]);
    expect(result.ok).toBe(false);
  });
});
