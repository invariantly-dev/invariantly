import { describe, expect, it } from "vitest";
import { indexJsTests, matchRunnerReports, scanTests, TestIndex, type Warning } from "../src/check.js";
import type { ReportEntry, ReportStatus, RunnerReport } from "../src/report.js";

// Issue #186: an arrow function's body ends where the arrow ends, not only at `;`. In code written without semicolons,
// an arrow before a test made every later test at its level floating, so `.each` / `.for` links ended `unmatchable`.

type Entry = [titles: string[], status?: ReportStatus];
const FILE = "a.test.ts";
const FORMATS = ["json", "junit"] as const;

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
        ? { kind: "json", file: FILE, title: titles.join(" > "), titles, status }
        : { kind: "junit", classname: FILE, title: titles.join(" > "), status }),
    ],
  };
  const result = matchRunnerReports([report], "/repo", [], index, [FILE], [], (warning) => warnings.push(warning));
  const states = Object.fromEntries([...result.states].map(([test, status]) => [test.ref.slice(FILE.length + 2), status]));
  const ambiguous = [...result.ambiguous].map((test) => test.ref.slice(FILE.length + 2)).sort();
  return { states, ambiguous, warnings };
}

const EACH = "  it.each(['x', 'y'])('pays %s', async (v) => {})";
const PAYS: Entry[] = [[["s", "pays x"]], [["s", "pays y"]]];
const suite = (before: string, inner: string, test = EACH) => `${before}describe('s', () => {\n${inner}\n${test}\n})\n`;
const floatingOf = (source: string, name: string) => scanTests(source).tests.find((t) => t.name === name)?.floating === true;

describe("arrow function bodies in code without semicolons (issue #186)", () => {
  it.each([
    ["an expression body", "", "  const r = () => 1"],
    ["a block body", "", "  const r = () => { return 1 }"],
    ["a block body over several lines", "", "  const r = () => {\n    return 1\n  }"],
    ["an expression body on the next line", "", "  const r = () =>\n    1"],
    ["an arrow at file level", "const r = () => 1\n", ""],
    ["a block-body arrow at file level", "const r = () => { return 1 }\n", ""],
    ["typed parameters", "", "  const r = (v: number): number => v * 2"],
    ["a generic arrow", "", "  const id = <T,>(x: T) => x"],
    ["an arrow in type arguments", "", "  const m = jest.fn<() => number>()"],
    ["an async arrow", "", "  const r = async () => 1"],
    ["an arrow returning a call", "", "  const r = () => make(1)"],
    ["an arrow returning a string", "", "  const r = () => 'x'"],
    ["an arrow returning a template literal", "", "  const r = (n) => `n=${n}`"],
    ["an arrow returning a template literal over two lines", "", "  const r = (n) => `n=${n}\n`"],
    ["an arrow with a member continuation", "", "  const r = () => f\n    .g"],
    ["an arrow ending in a non-null assertion", "", "  const r = () => el!"],
    ["an arrow ending in a non-null assertion after a call", "", "  const r = () => f()!"],
    ["an arrow ending in a non-null assertion after an index", "", "  const r = () => a[0]!"],
    ["an arrow ending in as const", "", "  const r = () => [1] as const"],
    ["several arrows in a row", "", "  const a = () => 1\n  const b = (x) => x\n  const c = () => { return 2 }"],
  ])("[INV-07] attributes an .each test after %s without a semicolon", (_label, before, inner) => {
    const source = suite(before, inner);
    expect(floatingOf(source, "pays %s")).toBe(false);
    for (const format of FORMATS) {
      const { states, ambiguous, warnings } = attribute(source, PAYS, format);
      expect(states).toEqual({ "s > pays %s": "passed" });
      expect(ambiguous).toEqual([]);
      expect(warnings).toEqual([]);
    }
  });

  it("[INV-07] attributes a .for test after an arrow without a semicolon", () => {
    const source = suite("", "  const r = () => 1", "  it.for(['x', 'y'])('pays %s', (v) => {})");
    for (const format of FORMATS) expect(attribute(source, PAYS, format).states).toEqual({ "s > pays %s": "passed" });
  });

  it("[INV-07] still does not float a test after a function declaration or an object holding an arrow", () => {
    for (const inner of ["  function r() { return 1 }", "  const o = { fork: () => m }"]) {
      const source = suite("", inner);
      expect(floatingOf(source, "pays %s")).toBe(false);
      for (const format of FORMATS) expect(attribute(source, PAYS, format).states).toEqual({ "s > pays %s": "passed" });
    }
  });

  it.each([
    ["an expression body calling it", "  const make = (c) => it.each(['x', 'y'])('pays %s', async (v) => {})"],
    ["an expression body on the next line", "  const make = () =>\n    it.each(['x', 'y'])('pays %s', async (v) => {})"],
    ["a map callback", "  ;[1, 2].map((n) => it.each(['x', 'y'])('pays %s', async (v) => {}))"],
    ["a ternary across lines (operator first)", "  const make = (ok) => ok\n    ? it.each(['x', 'y'])('pays %s', async (v) => {})\n    : null"],
    ["a ternary across lines (operator last)", "  const make = (ok) => ok ?\n    it.each(['x', 'y'])('pays %s', async (v) => {}) : null"],
    ["a continuation line starting with (", "  const make = () => f\n  (0) && it.each(['x', 'y'])('pays %s', async (v) => {})"],
    ["a continuation line starting with .", "  const make = () => f\n    .g && it.each(['x', 'y'])('pays %s', async (v) => {})"],
    ["a continuation line starting with ?.", "  const make = () => f\n    ?.g && it.each(['x', 'y'])('pays %s', async (v) => {})"],
    ["a continuation line starting with [", "  const make = () => f\n  [0] || it.each(['x', 'y'])('pays %s', async (v) => {})"],
    ["a continuation line starting with a template literal", "  const make = () => f\n  `t` && it.each(['x', 'y'])('pays %s', async (v) => {})"],
    ["a continuation line starting with an operator", "  const make = () => f\n    || it.each(['x', 'y'])('pays %s', async (v) => {})"],
    ["a line ending in an operator", "  const make = () => f ||\n    it.each(['x', 'y'])('pays %s', async (v) => {})"],
    ["a line ending in a keyword that needs an operand", "  const make = async () => await\n    it.each(['x', 'y'])('pays %s', async (v) => {})"],
    ["a block-body arrow nested in an expression body", "  const make = (ok) => ok ? () => {} : it.each(['x', 'y'])('pays %s', async (v) => {})"],
    ["a block-body arrow nested in an expression body over lines", "  const make = (ok) => ok ? () => {\n  } : it.each(['x', 'y'])('pays %s', async (v) => {})"],
    ["a template literal substitution on the next line", "  const make = (n) => `${n}\n${it.each(['x', 'y'])('pays %s', async (v) => {})}`"],
    // Review of #187: one case per guard of startsStatement.
    ["a continuation line starting with in", "  const make = (o) => f\n    in o && it.each(['x', 'y'])('pays %s', async (v) => {})"],
    ["a continuation line starting with instanceof", "  const make = (o) => f\n    instanceof C && it.each(['x', 'y'])('pays %s', async (v) => {})"],
    ["a line ending in a prefix !", "  const make = (ok) => !\n    it.each(['x', 'y'])('pays %s', async (v) => {})"],
    ["a line ending in ! after a keyword", "  const make = async () => await !\n    it.each(['x', 'y'])('pays %s', async (v) => {})"],
    // `of / 2 / it…` divides by the test call; the scanner reads `/ 2 /` as a regular expression, which it does not trust.
    ["a division the scanner reads as a regular expression", "  const make = () => of / 2 /\n    it.each(['x', 'y'])('pays %s', async (v) => {})"],
    // JSX text in a .ts file is read as code: two names on one line, a template literal and a name on one line.
    ["a name after a name on the same line", "  const view = () => <p>see it.each(['x', 'y'])('pays %s', async (v) => {})</p>"],
    ["a name after a template literal on the same line", "  const view = () => <p>`see` it.each(['x', 'y'])('pays %s', async (v) => {})</p>"],
    ["a name on the closing line of a template literal", "  const view = () => <p>`see\nthis` it.each(['x', 'y'])('pays %s', async (v) => {})</p>"],
  ])("[INV-07] keeps a test in an arrow function's expression body floating without a semicolon: %s", (_label, inner) => {
    const source = suite("", inner, "");
    expect(floatingOf(source, "pays %s")).toBe(true);
    for (const format of FORMATS) expect(attribute(source, PAYS, format).states).toEqual({});
  });

  it("[INV-07] ends a block body at its own brace: a test after it on the same line is not in the arrow", () => {
    // Review of #187: counting `=> {` as an expression body would keep this test floating until the next line.
    const source = suite("", "  a = () => {}, it.each(['x', 'y'])('pays %s', async (v) => {})", "");
    expect(floatingOf(source, "pays %s")).toBe(false);
    for (const format of FORMATS) expect(attribute(source, PAYS, format).states).toEqual({ "s > pays %s": "passed" });
  });

  it("[INV-07] keeps a test in a JSX expression container of an arrow body floating", () => {
    const source = "describe('s', () => {\n  const make = (n) => <A>{n}\n{it.each(['x', 'y'])('pays %s', async (v) => {})}</A>\n})\n";
    expect(scanTests(source, { jsx: true }).tests.find((t) => t.name === "pays %s")?.floating).toBe(true);
    const flat = "describe('s', () => {\n  const make = (n) => <A>{n}\n  {it.each(['x', 'y'])('pays %s', async (v) => {})}\n  </A>\n})\n";
    expect(scanTests(flat, { jsx: true }).tests.find((t) => t.name === "pays %s")?.floating).toBe(true);
  });

  it("[INV-07] still makes a literal entry ambiguous when a test in an arrow's expression body could have produced it", () => {
    const source = "describe('s', () => {\n  const make = () =>\n    it('pays x', () => {})\n  it.skip('pays x', () => {})\n})\n";
    for (const format of FORMATS) {
      const { states, ambiguous } = attribute(source, [[["s", "pays x"], "skipped"], [["s", "pays x"]]], format);
      expect(states).toEqual({});
      expect(ambiguous).toEqual(["s > pays x", "s > pays x"]);
    }
  });

  it("[INV-07] keeps matching a literal-titled test after an arrow without a semicolon", () => {
    const source = suite("", "  const r = () => 1", "  it('pays x', () => {})");
    expect(floatingOf(source, "pays x")).toBe(false);
    for (const format of FORMATS) expect(attribute(source, [[["s", "pays x"]]], format).states).toEqual({ "s > pays x": "passed" });
  });

  it("[INV-07] never credits a skipped literal test after an arrow with the pass of an .each case with the same title", () => {
    const source = suite("", "  const r = () => 1\n  it.skip('pays x', () => {})");
    for (const format of FORMATS) {
      const { states, ambiguous, warnings } = attribute(source, [[["s", "pays x"], "skipped"], [["s", "pays x"]], [["s", "pays y"]]], format);
      expect(states).toEqual({ "s > pays %s": "passed" });
      expect(states).not.toHaveProperty("s > pays x");
      expect(ambiguous).toEqual(["s > pays %s", "s > pays x"]);
      expect(warnings.map(({ code }) => code)).toEqual(["report-entry-ambiguous"]);
    }
  });

  it("[INV-07] reads code with semicolons exactly as before", () => {
    const corpus = [
      'const r = () => 1;',
      'it("after a terminated arrow", () => {});',
      'const b = () => { return 1; };',
      'it("after a terminated block body", () => {});',
      'const m = vi.fn<() => number>();',
      'it("after type arguments", () => {});',
      'const shared = (c) => it("in an expression body", () => {});',
      'const cond = (ok) => ok ? it("in a conditional body", () => {}) : null;',
      'const multi = () =>',
      '  it("on the next line of a body", () => {});',
      '[1, 2].map((n) => it("in a map callback", () => {}));',
      'const nested = (ok) => ok ? () => {} : it("after a nested block body", () => {});',
      'describe("s", () => {',
      '  const inner = () => 1;',
      '  it("in a suite after an arrow", () => {});',
      '  const helper = (t) => it("in a suite helper", () => {});',
      '  it.each([1, 2])("pays %i", (v) => {});',
      '  const fork = { run: () => 1 };',
      '  it("after an object with an arrow", () => {});',
      '  function plain() { return 1; }',
      '  it("after a function", () => {});',
      '});',
    ].join("\n");
    // Recorded with 0.0.17, before the fix.
    const before = [
      [2, "after a terminated arrow", false], [4, "after a terminated block body", false], [6, "after type arguments", false],
      [7, "in an expression body", true], [8, "in a conditional body", true], [10, "on the next line of a body", true],
      [11, "in a map callback", true], [12, "after a nested block body", true], [13, "s", false],
      [15, "in a suite after an arrow", false], [16, "in a suite helper", true], [17, "pays %i", false],
      [19, "after an object with an arrow", false], [21, "after a function", false],
    ];
    for (const jsx of [false, true]) {
      expect(scanTests(corpus, { jsx }).tests.map((t) => [t.line, t.name, t.floating === true])).toEqual(before);
    }
  });
});
