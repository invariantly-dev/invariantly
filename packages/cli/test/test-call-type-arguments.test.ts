import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { indexJsTests, matchRunnerReports, scanOptionsFor, scanTests, TestIndex } from "../src/check.js";
import type { ReportEntry, ReportStatus, RunnerReport } from "../src/report.js";

// Issue #198 (rule A, docs/format.md): a type-argument list written directly after a test or suite function, or after a
// member that takes a table or a title (`it.each<Row>(rows)('title %s', fn)`, `it<Ctx>('x', fn)`), is read as type
// arguments, so the call is the same test declaration as without them. Before, the scan did not read the test at all and
// blocked every `.each` / `.for` template in the file.

type Entry = [titles: string[], status?: ReportStatus];
const FORMATS = ["json", "junit"] as const;
const TYPESCRIPT = ["a.test.ts", "a.test.tsx"] as const;

const scan = (source: string, file: string) => scanTests(source, scanOptionsFor(file));

function attribute(source: string, entries: Entry[], format: "json" | "junit", file: string) {
  const index = new TestIndex();
  const read = scan(source, file);
  indexJsTests(index, file, read.tests, read);
  const report: RunnerReport = {
    path: "report",
    format: format === "json" ? "vitest-json" : "junit",
    entries: [
      ...(format === "json" ? [{ kind: "json", file } as const] : []),
      ...entries.map(([titles, status = "passed"]): ReportEntry => format === "json"
        ? { kind: "json", file, title: titles.join(" > "), titles, status }
        : { kind: "junit", classname: file, title: titles.join(" > "), status }),
    ],
  };
  const result = matchRunnerReports([report], "/repo", [], index, [file], [], () => {});
  return {
    states: Object.fromEntries([...result.states].map(([test, status]) => [test.ref.slice(file.length + 2), status])),
    ambiguous: [...result.ambiguous].map((test) => test.ref.slice(file.length + 2)).sort(),
  };
}

const IMPORT = "import { describe, it, suite, test } from 'vitest'\n";
/** A suite with the call under test and an `.each` test after it, without semicolons. */
const file = (call: string, header = IMPORT) =>
  `${header}describe('s', () => {\n  ${call}\n  it.each(['x', 'y'])('pays %s', async (v) => {})\n})\n`;
const PAYS: Entry[] = [[["s", "pays x"]], [["s", "pays y"]]];
const PAID = { "s > pays %s": "passed" };

/** `«…»` marks the type-argument list: `typed` keeps it, `plain` drops it but keeps its line breaks. */
const typed = (marked: string) => marked.replace(/[«»]/g, "");
const plain = (marked: string) => marked.replace(/«[^»]*»/g, (list) => list.replace(/[^\n]/g, ""));

/** The scan of the call with its type arguments is the scan without them, and nothing blocks the file. */
const sameScan = (marked: string, header = IMPORT) => {
  for (const path of TYPESCRIPT) {
    const read = scan(file(typed(marked), header), path);
    expect(read.fault).toBeUndefined();
    expect(read.blocked).toBeUndefined();
    expect(read).toEqual(scan(file(plain(marked), header), path));
  }
};

describe("type arguments on a test call are read as the same call without them", () => {
  it.each([
    ["it.each", "it.each«<string>»(['a', 'b'])('row %s', (v) => {})"],
    ["test.each", "test.each«<string>»(['a', 'b'])('row %s', (v) => {})"],
    ["it.for", "it.for«<string>»(['a', 'b'])('row %s', (v) => {})"],
    ["it.only.each", "it.only.each«<string>»(['a', 'b'])('row %s', (v) => {})"],
    ["it.concurrent.each", "it.concurrent.each«<string>»(['a', 'b'])('row %s', (v) => {})"],
    ["it.sequential.for", "it.sequential.for«<string>»(['a', 'b'])('row %s', (v) => {})"],
    ["it.fails.each", "it.fails.each«<string>»(['a', 'b'])('row %s', (v) => {})"],
    ["it.failing.each", "it.failing.each«<string>»(['a', 'b'])('row %s', (v) => {})"],
    ["it.skipIf(…).each", "it.skipIf(env)\n    .each«<string>»(['a', 'b'])('row %s', (v) => {})"],
  ])("[INV-07] attributes the entries of %s<T>(…)(…) and of the template after it", (_label, marked) => {
    sameScan(marked);
    sameScan(marked, ""); // globals mode
    for (const path of TYPESCRIPT) for (const format of FORMATS) {
      const entries: Entry[] = [[["s", "row a"]], [["s", "row b"]], ...PAYS];
      expect(attribute(file(typed(marked)), entries, format, path).states).toEqual({ "s > row %s": "passed", ...PAID });
    }
  });

  it.each([
    ["describe.each", "describe.each«<string>»(['a', 'b'])"],
    ["describe.for", "describe.for«<string>»(['a', 'b'])"],
    ["describe.only.each", "describe.only.each«<string>»(['a', 'b'])"],
    ["suite.each", "suite.each«<string>»(['a', 'b'])"],
  ])("[INV-07] attributes the tests inside %s<T>(…)(…) under its suite title", (_label, chain) => {
    const marked = `${chain}('case %s', (v) => {\n    it('[INV-07] inner', () => {})\n  })`;
    sameScan(marked);
    for (const path of TYPESCRIPT) for (const format of FORMATS) {
      const entries: Entry[] = [[["s", "case a", "[INV-07] inner"]], [["s", "case b", "[INV-07] inner"]], ...PAYS];
      expect(attribute(file(typed(marked)), entries, format, path).states)
        .toEqual({ "s > case %s > [INV-07] inner": "passed", ...PAID });
    }
  });

  it.each([
    ["it", "it«<Ctx>»('one', (c) => {})"],
    ["test", "test«<Ctx>»('one', (c) => {})"],
    ["it.only", "it.only«<Ctx>»('one', (c) => {})"],
    ["it.concurrent", "it.concurrent«<Ctx>»('one', (c) => {})"],
    ["it.fails", "it.fails«<Ctx>»('one', (c) => {})"],
    ["it.failing", "it.failing«<Ctx>»('one', (c) => {})"],
    ["it.sequential", "it.sequential«<Ctx>»('one', (c) => {})"],
  ])("[INV-07] attributes the entry of a literal-titled %s<Ctx>(…)", (_label, marked) => {
    sameScan(marked);
    for (const path of TYPESCRIPT) for (const format of FORMATS) {
      expect(attribute(file(typed(marked)), [[["s", "one"]], ...PAYS], format, path).states).toEqual({ "s > one": "passed", ...PAID });
    }
  });

  it.each([
    ["describe", "describe«<Ctx>»('in', () => {\n    it('[INV-07] inner', () => {})\n  })"],
    ["suite", "suite«<Ctx>»('in', () => {\n    it('[INV-07] inner', () => {})\n  })"],
    ["describe.shuffle", "describe.shuffle«<Ctx>»('in', () => {\n    it('[INV-07] inner', () => {})\n  })"],
  ])("[INV-07] keeps the suite title of %s<Ctx>(…)", (_label, marked) => {
    sameScan(marked);
    expect(scan(file(typed(marked)), "a.test.ts").tests.find((t) => t.name === "[INV-07] inner")!.titles)
      .toEqual(["s", "in", "[INV-07] inner"]);
  });

  it.each([
    ["it.skip", "it.skip«<Ctx>»('[INV-07] off', (c) => {})"],
    ["it.skip.each", "it.skip.each«<string>»(['a'])('[INV-07] off %s', (v) => {})"],
    ["it.todo", "it.todo«<Ctx>»('[INV-07] off')"],
    ["xit", "xit«<Ctx>»('[INV-07] off', (c) => {})"],
    ["it.skipIf(true).each", "it.skipIf(true).each«<string>»(['a'])('[INV-07] off %s', (v) => {})"],
    ["describe.skip.each", "describe.skip.each«<string>»(['a'])('in %s', (v) => {\n    it('[INV-07] off', () => {})\n  })"],
  ])("[INV-07] reads %s<T>(…) as a skipped or todo test, so its marker is no coverage", (_label, marked) => {
    sameScan(marked);
    const off = scan(file(typed(marked)), "a.test.ts").tests.find((t) => t.name.startsWith("[INV-07] off"));
    expect(off).toMatchObject({ kind: "test", active: false, markers: ["INV-07"] });
  });

  it.each([
    ["a tuple", "<[string, number]>"],
    ["an object type", "<{ name: string; count?: number }>"],
    ["an array of an object type", "<{ name: string }[]>"],
    ["nested generics", "<Map<string, Array<Set<number>>>>"],
    ["several arguments", "<Row, Ctx>"],
    ["string literal types", "<'a' | \"b\" | null>"],
    ["an arrow type", "<() => void>"],
    ["an arrow type in a tuple", "<[string, (n: number) => Promise<void>]>"],
    ["an intersection and a qualified name", "<api.Row & { id: 1 }>"],
    ["keyof typeof", "<keyof typeof rows>"],
    ["a conditional type", "<T extends string ? 1 : 2>"],
    ["a trailing comma over lines", "<\n    [\n      string,\n      number,\n    ],\n  >"],
    ["an object type over lines without separators", "<{\n    name: string\n    run: (n: number) => void\n  }>"],
    ["a union over lines", "<\n    | 'a'\n    | 'b'\n  >"],
  ])("[INV-07] reads type arguments with %s", (_label, list) => {
    sameScan(`it.each«${list}»([\n    ['a'],\n    ['b'],\n  ])('row %s', (v) => {})`);
    sameScan(`it.each«${list}»([['a'], ['b']])('row %s', (v) => {});`);
    sameScan(`describe.each«${list}»([['a']])('in %s', () => {\n    it('inner', () => {})\n  })`);
    sameScan(`it«${list}»('one', () => {})`);
  });

  it("[INV-07] attributes the multi-line table form in both report formats", () => {
    const source = file("it.each<[string, number]>([\n    ['a', 1],\n    ['b', 2],\n  ])('row %s is %i', (name, n) => {})");
    for (const path of TYPESCRIPT) for (const format of FORMATS) {
      expect(attribute(source, [[["s", "row a is 1"]], [["s", "row b is 2"]], ...PAYS], format, path).states)
        .toEqual({ "s > row %s is %i": "passed", ...PAID });
    }
  });
});

describe("nothing inside the type arguments is read as code", () => {
  it.each([
    ["a method named like a test function", "<{ it(kind: '[INV-99] a'): void }>"],
    ["a method with a string literal parameter", "<{ it('[INV-99] a'): void }>"],
    ["a string literal type with a marker", "<'[INV-99] a'>"],
    ["a comment with a marker", "<Row /* [INV-99] */>"],
  ])("[INV-07] takes no test, title or marker from %s", (_label, list) => {
    sameScan(`it.each«${list}»(['a'])('row %s', (v) => {})`);
    const { tests } = scan(file(`it.each${list}(['a'])('row %s', (v) => {})`), "a.test.ts");
    expect(tests.map((t) => [t.name, t.markers])).toEqual([["s", []], ["row %s", []], ["pays %s", []]]);
  });

  it("[INV-07] does not let an arrow type in the list make a later test floating, nor end an arrow that is open", () => {
    const comma = "it.each«<() => void>»([f])('row %s', (v) => {}), it.each([1])('next %i', (v) => {})";
    sameScan(comma);
    expect(scan(file(typed(comma)), "a.test.ts").tests.some((t) => t.floating)).toBe(false);
    // A test in an arrow's expression body stays floating, with and without the list.
    for (const list of ["<Row>", "<{\n  a: 1\n}>", "<\n  Row\n>"]) {
      const helper = `const add = (c) => it.each«${list}»([c])('row %s', (v) => {})`;
      sameScan(helper);
      expect(scan(file(typed(helper)), "a.test.ts").tests.find((t) => t.name === "row %s")!.floating).toBe(true);
    }
  });

  it("[INV-07] never credits a skipped literal test with the pass of a typed template", () => {
    const source = `${IMPORT}it.skipIf(env)('refund 1', () => {})\nit.each<number>([1, 2])('refund %i', () => {})\n`;
    for (const format of FORMATS) {
      const result = attribute(source, [[["refund 1"], "skipped"], [["refund 1"]], [["refund 2"]]], format, "a.test.ts");
      expect(result.states).toEqual({ "refund %i": "passed" });
      expect(result.ambiguous).toEqual(["refund %i", "refund 1"]);
    }
  });

  it("[INV-07] marks a typed test on a name the file does not import from the runner", () => {
    const { tests } = scan("import { vi } from 'vitest'\nit.each<string>(['a'])('row %s', (v) => {})\n", "a.test.ts");
    expect(tests).toMatchObject([{ name: "row %s", outsideRunner: true }]);
  });
});

/** The file is blocked for `reason`, the call is not read as a test, and no template is attributed. */
const staysBlocked = (call: string, reason: string, names: string[] = [], path: string = "a.test.ts") => {
  for (const semi of ["", ";"]) {
    const read = scan(file(call + semi), path);
    expect(read.blocked).toEqual({ line: 3, reason });
    expect(read.tests.map((t) => t.name)).toEqual(["s", ...names, "pays %s"]);
    for (const format of FORMATS) expect(attribute(file(call + semi), PAYS, format, path).states).toEqual({});
  }
};

describe("what still blocks the file", () => {
  it.each([
    ["a space before <", "it.each <Row>(rows)('other %s', () => {})"],
    ["a space before the parenthesis", "it.each<Row> (rows)('other %s', () => {})"],
    ["a comment before the parenthesis", "it.each<Row>/* c */(rows)('other %s', () => {})"],
    ["an operator inside", "it.each<a + b>(rows)('other %s', () => {})"],
    ["a negation inside", "it.each<!a>(rows)('other %s', () => {})"],
    ["an assignment inside", "it.each<a = b>(rows)('other %s', () => {})"],
    ["a comparison in parentheses", "it.each<(a > b)>(rows)('other %s', () => {})"],
    ["a semicolon outside an object type", "it.each<a; b>(rows)('other %s', () => {})"],
    ["a template literal type", "it.each<`a${b}`>(rows)('other %s', () => {})"],
    ["no call after the list", "const t = it.each<Row>"],
    ["a member after the list", "it.each<Row>.name"],
    ["a tagged-template table", "it.each<Row>`a | b`('other %s', () => {})"],
    ["an optional call", "it.each?.<Row>(rows)('other %s', () => {})"],
  ])("[INV-07] blocks and reads no test with %s", (_label, call) => {
    staysBlocked(call, 'it used as a value before "."');
  });

  it("[INV-07] blocks brackets that do not pair up, and a list longer than the scan reads", () => {
    staysBlocked("f(it.each<a)>(rows)", 'it used as a value before "."');
    staysBlocked("[f(it.each<a), g<b>(rows)]", 'it used as a value before "."');
    staysBlocked("f(it.each<(a>b>(rows)))", 'it used as a value before "."');
    const long = Array.from({ length: 1100 }, (_, i) => `'v${i}'`);
    staysBlocked(`it.each<${long.join(" | ")}>(rows)('other %s', () => {})`, 'it used as a value before "."');
    sameScan(`it.each«<${long.slice(0, 400).join(" | ")}>»(rows)('other %s', () => {})`);
  });

  it.each([
    ["it <Ctx>(…)", "it <Ctx>('other', () => {})"],
    ["it<Ctx> (…)", "it<Ctx> ('other', () => {})"],
    ["it<a + b>(…)", "it<a + b>('other', () => {})"],
    ["it<Ctx>.each(…)", "it<Ctx>.each(rows)('other %s', () => {})"],
    ["const t = it<Ctx>", "const t = it<Ctx>"],
  ])("[INV-07] blocks %s", (_label, call) => {
    staysBlocked(call, 'it used as a value before "<"');
  });

  it.each([
    ["test.extend", "const my = test.extend<{ db: number }>({ db: 1 })", "test.extend"],
    ["test.scoped", "test.scoped<{ db: number }>({ db: 1 })", 'test used as a value before "."'],
    ["test.override", "test.override<{ db: number }>({ db: 1 })", 'test used as a value before "."'],
    ["it.skipIf", "it.skipIf<boolean>(env)('other', () => {})", 'it used as a value before "."'],
    ["it.runIf", "it.runIf<boolean>(env)('other', () => {})", 'it used as a value before "."'],
    ["a runner extension", "it.effect<Row>('other', () => {})", "it.effect"],
    ["it.call", "it.call<Row>(null, 'other', () => {})", "it.call"],
  ])("[INV-07] reads no type arguments on %s<T>(…), which takes no table and no title", (_label, call, reason) => {
    staysBlocked(call, reason);
    // The call is no unknown-titled test either, so a literal test next to it keeps its entry.
    for (const format of FORMATS) {
      expect(attribute(file(`${call}\n  it('plain', () => {})`), [[["s", "plain"]]], format, "a.test.ts").states)
        .toEqual({ "s > plain": "passed" });
    }
  });

  it("[INV-07] blocks a runner name used as a value inside the list, a spread table and another use in the file", () => {
    const row = "('other %s', () => {})";
    staysBlocked(`it.each<typeof test>(rows)${row}`, 'test used as a value before ">"', ["other %s"]);
    staysBlocked(`it.each<Row>(...rows)${row}`, "it(...spread)", ["other %s"]);
    staysBlocked(`it.each<Row>(rows)${row}, run(it)`, 'it used as a value before ")"', ["other %s"]);
  });

  it.each(["a.test.js", "a.test.jsx", "a.test.mjs", "a.test.cjs"])("[INV-07] reads no type arguments on a test call in %s, where < is a comparison", (path) => {
    staysBlocked("it.each<rows>(table)('other %s', () => {})", 'it used as a value before "."', [], path);
    staysBlocked("it<ctx>('other', () => {})", 'it used as a value before "<"', [], path);
  });
});

const bin = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("check --report on the built CLI with type arguments on a test call", () => {
  it.each([
    ["a.test.ts", "it.each<string>(['x', 'y'])", 0],
    ["a.test.tsx", "it.each<\n  string\n>([\n  'x',\n  'y',\n])", 0],
    ["a.test.ts", "it.each <string>(['x', 'y'])", 1],
    ["a.test.js", "it.each<string>(['x', 'y'])", 1],
  ])("[INV-08] %s with %j exits %i for a rule guarded only by that test", (path, chain, status) => {
    const root = mkdtempSync(join(tmpdir(), "invariantly-test-type-arguments-"));
    directories.push(root);
    writeFileSync(join(root, "invariants.yaml"), "version: 0\nrules:\n  - id: INV-101\n    statement: An order is paid before shipment.\n    source: Example\n    rationale: Prevents unpaid shipments.\n");
    writeFileSync(join(root, path), `import { describe, it } from 'vitest'\ndescribe('s', () => {\n${chain}('[INV-101] pays %s', (v) => {})\n})\n`);
    writeFileSync(join(root, "run.json"), JSON.stringify({ testResults: [{ name: path, assertionResults: [
      { ancestorTitles: ["s"], title: "[INV-101] pays x", status: "passed" },
      { ancestorTitles: ["s"], title: "[INV-101] pays y", status: "passed" },
    ] }] }));
    writeFileSync(join(root, "run.xml"), `<testsuites><testsuite name="${path}">`
      + `<testcase classname="${path}" name="s &gt; [INV-101] pays x"/><testcase classname="${path}" name="s &gt; [INV-101] pays y"/>`
      + "</testsuite></testsuites>");
    for (const report of ["run.json", "run.xml"]) {
      const run = spawnSync(process.execPath, [bin, "check", "--report", report, "--require-execution"], { cwd: root, encoding: "utf8", timeout: 10_000 });
      expect(run.status, run.stderr).toBe(status);
      if (status === 0) expect(run.stdout).toMatch(/^Executed: 1 of 1 linked rules; 0 not executed; 0 not covered by a report/m);
      else expect(run.stderr + run.stdout).toContain("no active test");
    }
  });
});
