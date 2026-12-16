import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { indexJsTests, matchRunnerReports, scanTests, TestIndex, type Warning } from "../src/check.js";
import type { ReportEntry, ReportStatus, RunnerReport } from "../src/report.js";

// Issue #190, left open by #187: in code without semicolons, a function type ending in `void` or in a `>` that closes
// type arguments (`let cb: (v: string) => void`, `type L = () => Promise<void>`) and an arrow function whose expression
// body is a JSX element (`() => <div>x</div>`) kept every later test at their level floating, so `.each` / `.for`
// templates after them were attributed no report entry.

type Entry = [titles: string[], status?: ReportStatus];
const FILE = "a.test.tsx";
const FORMATS = ["json", "junit"] as const;
const MODES = [false, true] as const;

function attribute(source: string, entries: Entry[], format: "json" | "junit", jsx: boolean) {
  const index = new TestIndex();
  const scan = scanTests(source, { jsx });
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
  return { states, ambiguous, warnings, fault: scan.fault };
}

const TEST = "it.each(['x', 'y'])('pays %s', async (v) => {})";
const EACH = `  ${TEST}`;
const PAYS: Entry[] = [[["s", "pays x"]], [["s", "pays y"]]];
const suite = (before: string, inner: string, test = EACH) => `${before}describe('s', () => {\n${inner}\n${test}\n})\n`;
const floatingOf = (source: string, name: string, jsx: boolean) =>
  scanTests(source, { jsx }).tests.find((t) => t.name === name)?.floating === true;

function expectAttributed(source: string, jsx: boolean): void {
  expect(floatingOf(source, "pays %s", jsx)).toBe(false);
  for (const format of FORMATS) {
    const { states, ambiguous, warnings, fault } = attribute(source, PAYS, format, jsx);
    expect(fault).toBeUndefined();
    expect(states).toEqual({ "s > pays %s": "passed" });
    expect(ambiguous).toEqual([]);
    expect(warnings).toEqual([]);
  }
}

function expectFloating(source: string, jsx: boolean): void {
  expect(floatingOf(source, "pays %s", jsx)).toBe(true);
  for (const format of FORMATS) expect(attribute(source, PAYS, format, jsx).states).toEqual({});
}

describe("function types in code without semicolons (issue #190)", () => {
  it.each([
    ["a variable annotated with a function type returning void", "", "  let cb: (v: string) => void"],
    ["a type alias for a function returning void", "", "  type H = (e: Event) => void"],
    ["a type alias for a function returning a generic type", "", "  type L = () => Promise<void>"],
    ["a variable annotated with a generic type holding a function type", "", "  let m: Map<string, () => number>"],
    ["an annotated variable with an initializer", "", "  const m: Map<string, () => number> = new Map()"],
    ["a var annotated with a function type", "", "  var cb: () => void"],
    ["a const annotated with a function type returning a generic type", "", "  const cb: (v: string) => Promise<void> = f"],
    ["a generic type alias", "", "  type H<T> = (e: T) => void"],
    ["a generic type alias with a constraint", "", "  type H<T extends Event> = (e: T) => Array<T>"],
    ["a generic type alias with a default", "", "  type H<T = Event> = (e: T) => void"],
    ["a function type with a type parameter default", "", "  type H = <T = string>() => void"],
    ["a type alias on the next line after =", "", "  type H =\n    (e: Event) => void"],
    ["an annotation on the next line after :", "", "  let cb:\n    (v: string) => void"],
    ["a return type on the next line after =>", "", "  type H = (e: Event) =>\n    void"],
    ["type arguments over lines", "", "  let m: Map<string,\n    () => void>"],
    ["a conditional type over lines", "", "  type F<T> = T extends string\n    ? (a: T) => void\n    : () => void"],
    ["a union over lines", "", "  type U =\n    | (() => void)\n    | ((e: Event) => void)"],
    ["a type alias at file level", "type H = (e: Event) => void\n", ""],
    ["an annotated variable at file level", "let cb: () => Promise<void>\n", ""],
    ["several function types in a row", "", "  type H = () => void\n  let cb: H\n  let p: () => Promise<void>"],
    ["a function type after an arrow function", "", "  const r = () => 1\n  type H = () => void"],
  ])("[INV-07] attributes an .each test after %s", (_label, before, inner) => {
    const source = suite(before, inner);
    for (const jsx of MODES) expectAttributed(source, jsx);
  });

  it("[INV-07] attributes a .for test after a function type", () => {
    const source = suite("", "  type H = (e: Event) => void", "  it.for(['x', 'y'])('pays %s', (v) => {})");
    for (const jsx of MODES) for (const format of FORMATS) {
      expect(attribute(source, PAYS, format, jsx).states).toEqual({ "s > pays %s": "passed" });
    }
  });

  it.each([
    // `void` and `>` are operators in an expression: the test is the operand.
    ["a unary void at the end of the line", `  const make = (c) => void\n    ${TEST}`],
    ["a comparison followed by a continuation", `  const make = (a) => a > b\n    && ${TEST}`],
    ["a comparison at the end of the line", `  const make = (a) => a >\n    ${TEST}`],
    ["a generic call or comparison at the end of the line", `  const make = (a) => f<void>\n    (${TEST})`],
    // Guard: an annotation ends at the initializer's `=`; what follows is an expression.
    ["an arrow function in an annotated variable's initializer", `  let cb: Fn = (c) => void\n    ${TEST}`],
    ["an arrow function in an initializer after type arguments", `  let cb: Map<string, () => void> = (c) => void\n    ${TEST}`],
    // Guard: `type` and the alias name on one line; `type\nX = …` is `type; X = …` in JavaScript.
    ["an assignment after a name type on its own line", `  type\n  X = (c) => void\n    ${TEST}`],
    // Guard: an alias name is followed by `=` or `<`; `type in o` is an expression.
    ["an arrow function in a conditional after type in", `  type in o ? (c) => void\n    ${TEST}\n    : 0`],
    // Guard: only `let`, `const` or `var` before the name starts an annotation; `typeof x :` is a conditional.
    ["an arrow function in a conditional after typeof x :", `  c ? typeof x : (d) => void\n    ${TEST}`],
    // Guard: `let` and the variable name on one line; `as const\nfoo: …` is a label, not an annotation.
    ["a labelled arrow function after as const", `  const a = [] as const\n  foo: (c) => void\n    ${TEST}`],
    // Guard: `;` ends the annotation.
    ["a labelled arrow function after an annotation and ;", `  let x: T; foo: (c) => void\n    ${TEST}`],
    // Guard: a line break after a complete type ends the annotation or alias.
    ["a labelled arrow function on the line after an annotation", `  let x: T\n  foo: (c) => void\n    ${TEST}`],
    ["a labelled arrow function on the line after a function type", `  type H = () => void\n  foo: (c) => void\n    ${TEST}`],
    ["a labelled arrow function on the line after closing type arguments", `  type L = () => Promise<void>\n  foo: (c) => void\n    ${TEST}`],
    ["an arrow function on the line after a function type", `  type H = () => void\n  const make = (c) => void\n    ${TEST}`],
    // Guard: a next line starting with punctuation other than | & ? : starts a new statement.
    ["a comma expression on the line after a function type", `  type H = () => void\n  -1, (c) => void\n    ${TEST}`],
    ["a labelled arrow function on the line after a parenthesised type", `  let x: (A)\n  foo: (c) => void\n    ${TEST}`],
    // Guard: a substitution or a JSX expression container holds expressions: no type starts there, and a `=>` there is
    // an arrow function whatever is read around it.
    ["an arrow function in a template literal substitution of an annotation", `  let t: \`\${(c) => void\n    ${TEST}}\``],
    ["an arrow function after an annotation read in a template literal substitution", `  \`\${let x: T}\`, (c) => void\n    ${TEST}`],
  ])("[INV-07] keeps a test floating: %s", (_label, inner) => {
    const source = suite("", inner, "");
    for (const jsx of MODES) expectFloating(source, jsx);
  });
});

describe("arrow functions with a JSX body in code without semicolons (issue #190)", () => {
  it.each([
    ["a JSX element", "  const Wrapper = () => <div>x</div>"],
    ["a self-closing JSX element", "  const I = () => <Icon />"],
    ["a JSX fragment", "  const F = () => <>x</>"],
    ["a JSX element with an expression container", "  const W = ({ n }) => <b>{n}</b>"],
    ["a JSX element with an attribute", "  const W = ({ n }) => <b title={n} id=\"w\">x</b>"],
    ["a nested JSX element", "  const W = () => <div><span>{1}</span><Icon /></div>"],
    ["a JSX element over several lines", "  const W = () => <div>\n    x\n  </div>"],
    ["a JSX element with a container over several lines", "  const W = ({ n }) => <A>{n}\n  </A>"],
    ["a parenthesised JSX element", "  const W = ({ children }) => (\n    <Provider>{children}</Provider>\n  )"],
    ["a JSX element in a conditional", "  const W = (ok) => ok ? <A /> : <B />"],
    ["several JSX bodies in a row", "  const A = () => <a />\n  const B = () => <b>x</b>"],
  ])("[INV-07] attributes an .each test after an arrow function returning %s", (_label, inner) => {
    expectAttributed(suite("", inner), true);
  });

  it("[INV-07] attributes an .each test after a JSX body at file level", () => {
    expectAttributed(suite("const W = () => <div>x</div>\n", ""), true);
  });

  it("[INV-07] attributes a .for test after an arrow function returning a JSX element", () => {
    const source = suite("", "  const W = () => <div>x</div>", "  it.for(['x', 'y'])('pays %s', (v) => {})");
    for (const format of FORMATS) expect(attribute(source, PAYS, format, true).states).toEqual({ "s > pays %s": "passed" });
  });

  it.each([
    ["a member on the next line", `  const make = () => <p />\n    .x && ${TEST}`],
    ["a call on the next line", `  const make = () => <p />\n  (0) && ${TEST}`],
    ["an operator on the next line", `  const make = () => <p />\n    || ${TEST}`],
    ["instanceof on the next line", `  const make = () => <p />\n    instanceof C && ${TEST}`],
    ["a conditional on the next line", `  const make = (ok) => ok ? <p />\n    : ${TEST}`],
    ["a JSX expression container", `  const make = () => <A>{${TEST}}</A>`],
    ["a JSX expression container on its own line", `  const make = () => <A>\n    {${TEST}}\n  </A>`],
    ["a JSX attribute container", `  const make = () => <A b={${TEST}} />`],
    ["a JSX element in a container", `  const make = () => <A>{<B />}\n{${TEST}}</A>`],
  ])("[INV-07] keeps a test in an arrow function's JSX body floating: %s", (_label, inner) => {
    expectFloating(suite("", inner, ""), true);
  });

  it("[INV-07] reads a JSX body as before outside JSX mode: the test stays floating", () => {
    expectFloating(suite("", "  const Wrapper = () => <div>x</div>"), false);
  });
});

describe("known limits (issue #190)", () => {
  it.each([
    // `=` ends an annotation: `<T = U>` is read as an initializer, so the `=>` after it counts as an arrow function.
    ["an annotation with a type parameter default", "  let f: <T = string>() => void"],
    // Any line break after a complete-looking token ends the type, also one inside type arguments.
    ["a type over lines after keyof", "  type K<T> = keyof\n    T extends string ? () => void : () => void"],
    // Only a variable's annotation and a type alias are read as types; a function type elsewhere counts as an arrow.
    ["a return type annotation without a body", "  declare function f(): () => void"],
  ])("[INV-07] keeps a test floating after %s", (_label, inner) => {
    for (const jsx of MODES) expectFloating(suite("", inner), jsx);
  });
});

describe("code with semicolons (issue #190)", () => {
  it("[INV-07] reads function types and JSX bodies with semicolons exactly as before", () => {
    const corpus = [
      'let cb: (v: string) => void;',
      'it("after an annotation", () => {});',
      'type L = () => Promise<void>;',
      'it("after a type alias", () => {});',
      'const make = (c) => void it("in a void body", () => {});',
      'let f: Fn = (c) => it("in an initializer body", () => {});',
      'describe("s", () => {',
      '  type H = (e: Event) => void;',
      '  it.each([1, 2])("pays %i", (v) => {});',
      '  const W = () => <div>x</div>;',
      '  it("after a JSX body", () => {});',
      '  const V = () => <A>{it("in a container", () => {})}</A>;',
      '});',
    ].join("\n");
    // Recorded on main at 79c0e90, before the fix.
    const before = [
      [2, "after an annotation", false], [4, "after a type alias", false], [5, "in a void body", true],
      [6, "in an initializer body", true], [7, "s", false], [9, "pays %i", false], [11, "after a JSX body", false],
      [12, "in a container", true],
    ];
    for (const jsx of MODES) {
      expect(scanTests(corpus, { jsx }).tests.map((t) => [t.line, t.name, t.floating === true])).toEqual(before);
    }
  });
});

const bin = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("check --report on the built CLI (issue #190)", () => {
  it.each([
    ["ts", "  let cb: (v: string) => void"],
    ["ts", "  type H = (e: Event) => void"],
    ["ts", "  type L = () => Promise<void>"],
    ["ts", "  let m: Map<string, () => number>"],
    ["tsx", "  const Wrapper = () => <div>x</div>"],
  ])("[INV-08] executes a rule guarded only by an .each test in a .%s file after %s", (ext, line) => {
    const root = mkdtempSync(join(tmpdir(), "invariantly-type-arrow-jsx-"));
    directories.push(root);
    const file = `a.test.${ext}`;
    writeFileSync(join(root, "invariants.yaml"), "version: 0\nrules:\n  - id: INV-101\n    statement: An order is paid before shipment.\n    source: Example\n    rationale: Prevents unpaid shipments.\n");
    writeFileSync(join(root, file), `describe('s', () => {\n${line}\n  it.each(['x', 'y'])('[INV-101] pays %s', async (v) => {})\n})\n`);
    writeFileSync(join(root, "run.json"), JSON.stringify({ testResults: [{ name: file, assertionResults: [
      { ancestorTitles: ["s"], title: "[INV-101] pays x", status: "passed" },
      { ancestorTitles: ["s"], title: "[INV-101] pays y", status: "passed" },
    ] }] }));
    writeFileSync(join(root, "run.xml"), `<testsuites><testsuite name="${file}">`
      + `<testcase classname="${file}" name="s &gt; [INV-101] pays x"/><testcase classname="${file}" name="s &gt; [INV-101] pays y"/>`
      + "</testsuite></testsuites>");
    for (const report of ["run.json", "run.xml"]) {
      const run = spawnSync(process.execPath, [bin, "check", "--report", report, "--require-execution"], { cwd: root, encoding: "utf8", timeout: 10_000 });
      expect(run.status, run.stderr).toBe(0);
      expect(run.stdout).toMatch(/^Executed: 1 of 1 linked rules; 0 not executed; 0 not covered by a report/m);
    }
  });
});
