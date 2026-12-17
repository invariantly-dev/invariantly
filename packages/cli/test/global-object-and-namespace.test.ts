import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { indexJsTests, matchRunnerReports, scanOptionsFor, scanTests, TestIndex } from "../src/check.js";
import type { ReportEntry, RunnerReport } from "../src/report.js";

// Issue #201 (rules A and B, docs/format.md): uses of the global object, and of `jest` / `vi` in a type, that cannot reach
// a test function no longer block the `.each` / `.for` templates of their file. Every other use still blocks.

const FORMATS = ["json", "junit"] as const;
const TYPESCRIPT = ["a.test.ts", "a.test.tsx"];
const JAVASCRIPT = ["a.test.js", "a.test.jsx", "a.test.mjs", "a.test.cjs"];
const scan = (source: string, file: string) => scanTests(source, scanOptionsFor(file));

/** The evidence the report entries `pays x` and `pays y` give, by test. */
function states(source: string, format: "json" | "junit", file: string) {
  const index = new TestIndex();
  const read = scan(source, file);
  indexJsTests(index, file, read.tests, read);
  const report: RunnerReport = {
    path: "report",
    format: format === "json" ? "vitest-json" : "junit",
    entries: ["pays x", "pays y"].map((title): ReportEntry => format === "json"
      ? { kind: "json", file, title, titles: [title], status: "passed" }
      : { kind: "junit", classname: file, title, status: "passed" }),
  };
  const result = matchRunnerReports([report], "/repo", [], index, [file], [], () => {});
  return Object.fromEntries([...result.states].map(([test, status]) => [test.ref.slice(file.length + 2), status]));
}

const HEADERS = {
  jest: "import { describe, it, jest } from '@jest/globals'\n",
  vi: "import { describe, it, vi } from 'vitest'\n",
  globals: "",
};
const ALL = Object.values(HEADERS);
const EACH = "\nit.each(['x', 'y'])('pays %s', (v) => {})\n";

/** Nothing blocks the file, and its template is credited with both entries. */
function allowed(use: string, headers: readonly string[] = ALL, files: readonly string[] = TYPESCRIPT) {
  for (const file of files) for (const header of headers) {
    const source = header + use + EACH;
    const read = scan(source, file);
    expect(read.fault, use).toBeUndefined();
    expect(read.blocked, use).toBeUndefined();
    for (const format of FORMATS) expect(states(source, format, file), use).toEqual({ "pays %s": "passed" });
  }
}
/** The file is blocked for `reason`, and its template is credited with nothing. */
function blocks(use: string, reason: string, headers: readonly string[] = ALL, files: readonly string[] = TYPESCRIPT) {
  for (const file of files) for (const header of headers) {
    const source = header + use + EACH;
    const read = scan(source, file);
    expect(read.fault, use).toBeUndefined();
    expect(read.blocked?.reason, use).toBe(reason);
    for (const format of FORMATS) expect(states(source, format, file), use).toEqual({});
  }
}
const OBJECTS = ["globalThis", "global", "window"];
const access = (name: string) => `${name} access to the runner`;

describe("rule B: uses of the global object that cannot reach a test function", () => {
  it.each([
    ["an assignment to a member", "(G as any).fetch = mock"],
    ["a cast through unknown to an object type", "(G as unknown as { api?: typeof api }).api = api"],
    ["a read with a fallback", "const q: Item[] = (G as { queue?: Item[] }).queue ?? []"],
    ["a cast to an intersection with typeof", "(G as typeof globalThis & { fetch: unknown }).fetch = mock"],
    ["a cast to a generic type", "(G as Record<string, unknown>).fetch = mock"],
    ["a cast to an indexed or array type", "(G as Types['dom'][]).length"],
    ["a cast to a function type", "(G as () => void).name"],
    ["nested parentheses", "((G as unknown) as Api).api = api"],
    ["satisfies", "(G satisfies object).fetch"],
    ["a cast over several lines", "(G as {\n  api?: string\n  load: () => void\n}).api = 'x'"],
    ["a call of the member", "(G as any).scrollTo(0, 0)"],
    ["an assignment to a name of the global object", "(G as any).window = dom"],
    ["a member after a name of the global object", "(G as any).window.fetch = mock"],
    ["delete", "delete (G as any).window"],
    ["typeof", "const t = typeof (G as any).window === 'undefined'"],
    ["typeof the cast object", "const t = typeof (G as any) === 'undefined'"],
  ])("[INV-07] allows a member with another literal name through a cast: %s", (_label, use) => {
    for (const name of OBJECTS) allowed(use.replace("G", name));
  });

  it.each([
    ["after a statement", "run();\n(window as any).x = 1"],
    ["after a block", "if (a) {\n  run()\n}\n(window as any).x = 1"],
    ["after else", "if (a) {} else {\n  run()\n}\n(window as any).x = 1"],
    ["after an arrow function", "const f = () => {\n  run()\n}\n(window as any).x = 1"],
    ["as an if statement's body", "if (a) (window as any).x = 1"],
    ["after return", "const f = () => { return (window as any).x }"],
    ["after =>", "const f = () => (window as any).x"],
    ["after !", "if (!(window as any).x) run()"],
    ["after !!", "const b = !!(window as any).x"],
    ["as an argument", "run(a, (window as any).x)"],
    ["in a spread", "run(...(window as any).items)"],
    ["in a substitution", "const s = `${(window as any).x}`"],
    ["after an operator", "const n = 1 + (window as any).x"],
  ])("[INV-07] reads the parentheses of a cast %s as a group", (_label, use) => {
    allowed(use);
  });

  it.each([
    ["compared", "if (typeof G !== 'undefined') run()"],
    ["compared the other way", "const ssr = 'undefined' === typeof G"],
    ["as an operand", "const s = typeof G ? 1 : 2"],
  ])("[INV-07] allows typeof of the global object, %s", (_label, use) => {
    for (const name of OBJECTS) allowed(use.replace("G", name), ALL, [...TYPESCRIPT, ...JAVASCRIPT]);
  });

  it.each([
    ["in an annotation", "let g: typeof globalThis"],
    ["in an intersection", "type G = typeof globalThis & { api?: string }"],
    ["in type arguments", "run<typeof globalThis>(x)"],
  ])("[INV-07] allows typeof globalThis %s", (_label, use) => {
    allowed(use);
  });

  it.each([
    ["a variable", "const G = dom.window"],
    ["a variable without a value", "let G;"],
    ["a loop variable", "for (const G of doms) run()"],
    ["an arrow function's parameter", "page.evaluate((G) => 1)"],
    ["an arrow function's bare parameter", "page.evaluate(G => 1)"],
    ["a later parameter", "page.evaluate((page, G) => 1)"],
    ["a parameter with a default", "page.evaluate((G = 1) => 1)"],
    ["a function expression's parameter", "page.evaluate(function (G) {})"],
    ["a function declaration's parameter", "function run(a, G) {}"],
    ["an object key", "const o = { width: 31, G: 30 }"],
    ["the first object key", "const o = { G: 30 }"],
    ["a destructured variable", "const { G } = dom"],
    ["a destructured variable with a default", "const { a, G = 1 } = dom"],
    ["a renamed destructured variable", "const { G: w } = dom"],
    ["a destructured parameter", "page.evaluate(({ G }) => 1)"],
  ])("[INV-07] allows the name of the global object on %s", (_label, use) => {
    for (const name of OBJECTS) allowed(use.replace("G", name), ALL, [...TYPESCRIPT, ...JAVASCRIPT]);
  });

  it("[INV-07] allows the name on an annotated parameter or an object type's member", () => {
    allowed("page.evaluate((window: Window) => window.scrollTo(0, 0))");
    allowed("function run(window?: Window): void {}");
    allowed("type Dom = { document: Document; window?: Window }");
  });

  it.each([
    ["two arguments", "X.spyOn(G, 'fetch')"],
    ["an implementation", "X.spyOn(G, \"fetch\").mockImplementation(run)"],
    ["an accessor", "X.spyOn(G, 'innerWidth', 'get')"],
    ["several lines and a trailing comma", "X.spyOn(\n  G,\n  'fetch',\n)"],
  ])("[INV-07] allows spyOn on the global object with a literal property: %s", (_label, use) => {
    for (const name of OBJECTS) for (const [runner, header] of [["jest", HEADERS.jest], ["vi", HEADERS.vi]] as const) {
      allowed(use.replace("X", runner).replace("G", name), [header, HEADERS.globals], [...TYPESCRIPT, ...JAVASCRIPT]);
    }
  });
});

describe("rule B: uses of the global object that still block", () => {
  it.each([
    ["a computed access", "G[name]"],
    ["a computed access with a literal", "G['fetch']"],
    ["a computed access through a cast", "(G as R)[key]"],
    ["a runner name", "G.it"],
    ["another runner name", "G.describe('a', run)"],
    ["a third runner name", "const t = G.test"],
    ["a runner name through a cast", "(G as any).it('a', run)"],
    ["a runner name through a cast to an object type", "(G as unknown as { test: Run }).test('a', run)"],
    ["a runner name through nested parentheses", "((G as unknown) as Api).describe"],
    ["a runner name after the global object's own name", "(G as any).window.it('a', run)"],
    ["a value after the global object's own name", "const w = (G as any).self"],
    ["a call that returns the global object", "(G as any).valueOf().it('a', run)"],
    ["a computed access after the global object's own name", "(G as any).window[name]"],
    ["a comparison after the global object's own name", "const b = (G as any).window == w"],
    ["an assignment to a name", "const g = G"],
    ["an assignment of the cast object", "const g = (G as any)"],
    ["a destructuring", "const { it: t } = G"],
    ["a destructuring of the cast object", "const { it: t } = (G as any)"],
    ["a spread in an object", "const o = { ...G }"],
    ["a spread in an array", "const o = [...G]"],
    ["a spread in a call", "run(...G)"],
    ["a runner name after ...", "run(...G.it)"],
    ["an argument", "run(G)"],
    ["a later argument", "run(a, G)"],
    ["an argument that is cast", "run(G as any)"],
    ["a member of a call's result", "run(G as any).x"],
    ["Object.assign", "Object.assign(G, { fetch: mock })"],
    ["Object.defineProperty", "Object.defineProperty(G, 'fetch', { value: mock })"],
    ["Reflect.get", "Reflect.get(G, 'it')('a', run)"],
    ["a shorthand property", "const o = { G }"],
    ["a later shorthand property", "run({ a: 1, G })"],
    ["a property value", "const o = { w: G }"],
    ["a default value", "const f = (w = G) => w"],
    ["a default value in a pattern", "const { w = G } = dom"],
    ["an array element", "const o = [a, G]"],
    ["a returned value", "const f = () => { return G }"],
    ["an arrow function's value", "const f = () => G"],
    ["a value in parentheses before a ternary's :", "const g = a ? (G) : b"],
    ["a value before a ternary's :", "const g = a ? G : b"],
    ["an optional member", "G?.it"],
    ["a non-null assertion", "G!.it"],
    ["a comma expression", "(0, G).it"],
    ["parentheses without a cast", "(G).it"],
  ])("[INV-07] blocks any other use of the global object: %s", (_label, use) => {
    for (const name of OBJECTS) blocks(use.replace("G", name), access(name));
  });

  it.each([
    ["after a name", "f(window as any).x"],
    ["after a call", "f()(window as any).x"],
    ["after an element access", "f[0](window as any).x"],
    ["after ?.", "f?.(window as any).x"],
    ["after a non-null assertion", "f!(window as any).x"],
    ["after type arguments", "f<T>(window as any).x"],
    ["after a function named of", "of(window as any).pipe"],
    ["after a method named like a keyword", "a.delete(window as any).x"],
    ["after a method named if", "a.if(b)(window as any).x"],
    ["after a function expression", "const f = function () {}\n(window as any).x"],
    ["after a tagged template", "tag`a`(window as any).x"],
    ["after a tagged template with a block", "tag`${() => {}}`(window as any).x"],
  ])("[INV-07] blocks a cast object passed to a call %s", (_label, use) => {
    blocks(use, access("window"));
  });

  it.each([
    ["more than the cast in the parentheses", "(window as any, window).x"],
    ["an operator after the cast in the parentheses", "(window as any || a).x"],
    ["a computed access in the parentheses", "(window[name] as any).x"],
    ["a cast after another operand", "(a || window as any).x"],
    ["an angle-bracket cast", "const x = (<any>window).x", ["a.test.ts"]],
    ["a type that is not read", "(window as `a${b}`).x"],
    ["an optional member of the cast object", "(window as any)?.x"],
  ])("[INV-07] blocks a cast that is not read: %s", (_label, use, files: string[] = TYPESCRIPT) => {
    blocks(use, access("window"), ALL, files);
  });

  it.each([
    ["an element access", "typeof window[name]"],
    ["a call after it", "typeof window(a)"],
    ["a tagged template after it", "typeof window`a`"],
    ["an optional member", "typeof window?.it"],
    ["a non-null assertion", "typeof window!.it"],
    ["a property named typeof", "a.typeof, window"],
  ])("[INV-07] blocks typeof of the global object with %s", (_label, use) => {
    blocks(`const t = ${use}`, access("window"));
  });

  it("[INV-07] blocks a runner name behind typeof", () => {
    blocks("const t = typeof window.it", access("window"));
  });

  it.each([
    ["a non-literal property", "X.spyOn(G, name)"],
    ["an expression that starts with a literal", "X.spyOn(G, 'i' + 't')"],
    ["a template literal", "X.spyOn(G, `it`)"],
    ["a string with an escape", "X.spyOn(G, '\\u0069t')"],
    ["a runner name", "X.spyOn(G, 'it')"],
    ["another runner name", "X.spyOn(G, 'describe')"],
    ["the global object's own name", "X.spyOn(G, 'window', 'get')"],
    ["no property", "X.spyOn(G)"],
    ["the global object as a later argument", "X.spyOn(a, G, 'fetch')"],
    ["another method", "X.mocked(G, 'fetch')"],
    ["another object", "a.spyOn(G, 'fetch')"],
    ["a member named like the namespace", "a.X.spyOn(G, 'fetch')"],
    ["no object", "spyOn(G, 'fetch')"],
  ])("[INV-07] blocks spyOn on the global object with %s", (_label, use) => {
    for (const name of OBJECTS) for (const [runner, header] of [["jest", HEADERS.jest], ["vi", HEADERS.vi]] as const) {
      blocks(use.replace("X", runner).replace("G", name), access(name), [header, HEADERS.globals]);
    }
  });

  it.each([
    ["a variable", "const jest = { spyOn: (g) => g.valueOf() }"],
    ["a parameter", "const f = (jest) => 1"],
    ["a foreign import", "import { jest } from './jest'"],
    ["a destructured variable", "const { jest } = tools"],
  ])("[INV-07] blocks spyOn when %s may be another jest", (_label, declaration) => {
    blocks(`${declaration}\njest.spyOn(globalThis, 'fetch')`, access("globalThis"), [HEADERS.globals]);
  });

  it("[INV-07] tracks no scope: a local of that name is still read as the global object where it is used", () => {
    blocks("page.evaluate((window) => run(window))", access("window"));
    blocks("const window = dom.window\nwindow.it('a', run)", access("window"));
    blocks("const window = globalThis", access("globalThis"));
    blocks("const { window } = global", access("global"));
  });

  it("[INV-07] does not take the const of `as const` on the line before for a declaration", () => {
    blocks("const a = b as const\nwindow[name]('a', run)", access("window"));
  });

  it("[INV-07] reads no cast in a JavaScript file", () => {
    blocks("(window as any).x", access("window"), ALL, JAVASCRIPT);
  });
});

const NAMESPACES = [["jest", HEADERS.jest], ["vi", HEADERS.vi]] as const;

describe("rule A: the runner namespace in a type", () => {
  it.each([
    ["a cast", "const m = load as X.Mock"],
    ["a cast in parentheses before a member", "(load as X.Mock).mockReturnValue(1)"],
    ["a cast through unknown", "const m = load as unknown as X.Mock"],
    ["a cast of a call, an element and a literal", "run(a() as X.A, b[0] as X.B, 'c' as X.C, d! as X.D, {} as X.E)"],
    ["type arguments with typeof", "const m = api.load as X.MockedFunction<typeof api.load>"],
    ["type arguments with a function type", "const m = load as X.Mock<(...args: unknown[]) => Promise<void>>;"],
    ["nested type arguments", "const m = load as Map<string, X.Mock<() => void>>;"],
    ["satisfies", "const m = load satisfies X.Mock"],
    ["a cast before ||", "const m = load as X.Mock || load"],
    ["an annotation", "let m: X.Mock"],
    ["an annotation with a value", "const m: X.Mock = X.fn()"],
    ["a definite annotation", "let m!: X.Mock"],
    ["a union", "let m: X.Mock | undefined"],
    ["a union that starts with |", "let m:\n  | undefined\n  | X.Mock"],
    ["an array", "let m: X.Mock[] | X.Mock"],
    ["a function type", "let m: (a: string) => X.Mock"],
    ["an object type in an annotation", "let m: { load: X.Mock; save: X.Mock }"],
    ["an object type in a cast", "const m = api as { load: X.Mock }"],
    ["an object type over several lines", "const m = api as unknown as {\n  load: X.Mock\n  save: X.Mock<() => void>\n}"],
    ["a parameter", "const f = (m: X.Mock, n?: X.Mock) => 1"],
    ["a destructured parameter", "const f = ({ load }: { load: X.Mock }) => 1"],
    ["a type alias", "type Load = X.Mock"],
    ["a generic type alias", "type Load<T> = { load: X.Mock<T> }"],
    ["an interface", "interface Api<T> extends Base<T>, Other { load: X.Mock }"],
    ["type arguments of a call", "const m = new Map<string, X.Mock>()"],
  ])("[INV-07] allows jest and vi in %s", (_label, use) => {
    for (const [name, header] of NAMESPACES) allowed(use.replaceAll("X", name), [header]);
  });

  it("[INV-07] leaves a function type in a cast an arrow function without a semicolon (the limit of issue #190)", () => {
    // Not blocked, but the test after it counts as in an arrow expression, as it does with no runner name in the type.
    for (const type of ["jest.Mock<() => Promise<void>>", "Load<() => Promise<void>>"]) {
      const source = `${HEADERS.jest}const m = load as ${type}${EACH}`;
      expect(scan(source, "a.test.ts").blocked).toBeUndefined();
      expect(states(source, "json", "a.test.ts")).toEqual({});
      expect(states(source.replace(EACH, `;${EACH}`), "json", "a.test.ts")).toEqual({ "pays %s": "passed" });
    }
  });

  it.each([
    ["an alias", "const j = X", "\"it\""],
    ["a computed access", "X[name]", "\"[\""],
    ["a computed access with a literal", "X['fn']()", "\"[\""],
    ["an argument", "run(X)", "\")\""],
    ["a member used as a value", "const f = X.fn", "\".\""],
    ["a member in an object", "const o = { load: X.Mock }", "\".\""],
    ["a later member in an object", "const o = { a, load: X.Mock }", "\".\""],
    ["a member in an object passed to a call", "run({ load: X.Mock })", "\".\""],
    ["a member after a ternary's :", "const f = a ? b : X.fn", "\".\""],
    ["a member after a ternary's : in a call", "run(a ? b : X.fn)", "\".\""],
    ["a member in a switch", "switch (a) { case b: X.fn }", "\".\""],
    ["the initial value after an annotation", "let m: Mock = X.fn", "\".\""],
    ["a value after a cast", "const l = [a as Mock, X.fn]", "\".\""],
    ["a ternary after a cast", "const f = a as boolean ? X.fn : 1", "\".\""],
    ["|| after a cast", "const f = a as Mock || X.fn", "\".\""],
    ["&& after a cast", "const f = a as Mock && X.fn", "\".\""],
    ["| after a template literal that ends with a cast", "const f = `${a as Mock}` | X.fn", "\".\""],
    ["an element access on the line after a cast", "const f = a as Mock\n[X.fn]", "\".\""],
    ["a literal element access on the line after a cast", "const f = a as Mock\n['b'] | X.fn", "\".\""],
    ["an array in the substitution after a cast", "const f = `${a as Mock}${[X.fn]}`", "\".\""],
    ["an argument of something named as", "as(X.fn)", "\".\""],
    ["an argument of something named as after a block", "if (a) {} as(X.fn)", "\".\""],
    ["an argument of something named as after a keyword", "const f = () => { return as (X.fn) }", "\".\""],
    ["an argument of something named as on the next line", "a\nas (X.fn)", "\".\""],
    ["a label after `as const`", "const a = b as const\nfoo: X.fn", "\".\""],
    ["typeof in a type", "let m: ReturnType<typeof X.fn>", "\".\""],
    ["the namespace itself in a type", "let m: typeof X", "\"it\""],
    ["a computed member of the namespace in a type", "let m: X['Mock']", "\"[\""],
    ["a comparison", "const b = a < X.fn", "\".\""],
    ["a name that is not read as a type alias", "type\nfoo = X.fn", "\".\""],
  ])("[INV-07] blocks jest and vi as %s", (_label, use, next) => {
    for (const [name, header] of NAMESPACES) blocks(use.replaceAll("X", name), `${name} used as a value before ${next}`, [header]);
  });

  it("[INV-07] allows no test or suite function in a type", () => {
    blocks("let t: it.Each", "it.Each", [HEADERS.jest, HEADERS.vi]);
  });

  it("[INV-07] blocks a runner name next to an allowed type", () => {
    blocks("const m = load as jest.Mock; const t = it", 'it used as a value before "it"', [HEADERS.jest]);
  });

  it.each(["(load as jest.Mock).x", "let m: jest.Mock", "type Load = jest.Mock", "new Map<string, jest.Mock>()"])(
    "[INV-07] changes nothing in a JavaScript file: %s", (use) => {
      blocks(use, 'jest used as a value before "."', [HEADERS.jest], JAVASCRIPT);
    });
});

const bin = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("check --report on the built CLI", () => {
  it.each([
    ["an allowed cast", "(globalThis as any).fetch = mock;", "1 of 1 linked rules; 0 not executed; 0 not covered"],
    ["an allowed type", "const m = load as jest.Mock;", "1 of 1 linked rules; 0 not executed; 0 not covered"],
    ["a hidden test", "(globalThis as any).it('[INV-101] pays x', run);", "0 of 1 linked rules; 0 not executed; 1 not covered"],
    ["a spread", "const { it: t } = { ...globalThis }; t('[INV-101] pays x', run);", "0 of 1 linked rules; 0 not executed; 1 not covered"],
  ])("[INV-08] with %s (%s), --require-execution reports %s", (_label, use, summary) => {
    const root = mkdtempSync(join(tmpdir(), "invariantly-global-object-"));
    directories.push(root);
    writeFileSync(join(root, "invariants.yaml"), "version: 0\nrules:\n  - id: INV-101\n    statement: An order is paid before shipment.\n    source: Example\n    rationale: Prevents unpaid shipments.\n");
    writeFileSync(join(root, "a.test.ts"), `${HEADERS.jest}${use}\nit.each(['x'])('[INV-101] pays %s', (v) => {});\n`);
    writeFileSync(join(root, "run.json"), JSON.stringify({ testResults: [{ name: "a.test.ts", assertionResults: [
      { ancestorTitles: [], title: "[INV-101] pays x", status: "passed" },
    ] }] }));
    const run = spawnSync(process.execPath, [bin, "check", "--report", "run.json", "--require-execution"], { cwd: root, encoding: "utf8", timeout: 10_000 });
    expect(run.stdout + run.stderr).toContain(`Executed: ${summary}`);
    expect(run.status).toBe(summary.startsWith("1 of 1") ? 0 : 1);
  });
});
