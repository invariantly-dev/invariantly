import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { checkFile, scanOptionsFor, scanTests } from "../src/check.js";

// Issue #192 (a trial of 0.0.17 on a large TypeScript repository; 21 valid test files rejected): in a `.tsx` file, a
// JSX element with type arguments (`<DataTable<Row> columns={columns} />`) and a generic function type in a type
// position (`{ structuredClone?: <T>(value: T) => T }`) gave a `lexical-fault`, so the file supplied no coverage.
// The safety property of the JSX series (#76, #81, #83, #85) must hold: anything the reader cannot decide still faults.

const schema = JSON.parse(readFileSync(new URL("../schema/invariants.v0.schema.json", import.meta.url), "utf8")) as object;
const bin = fileURLToPath(new URL("../dist/index.js", import.meta.url));

const registry = (...ids: string[]) =>
  `version: 0\nrules:\n${ids
    .map((id) => `  - id: ${id}\n    statement: An order is never shipped before it is paid.\n    source: ADR-007\n    rationale: Goods would leave unpaid.\n`)
    .join("")}`;

const repo = (ids: string[], files: Record<string, string>) => {
  const root = mkdtempSync(join(tmpdir(), "invariantly-tsx-type-arguments-"));
  writeFileSync(join(root, "invariants.yaml"), registry(...ids));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return { root, file: join(root, "invariants.yaml") };
};

const run = async (ids: string[], files: Record<string, string>) => {
  const warnings: string[] = [];
  const result = await checkFile(repo(ids, files).file, schema, { warn: (m) => warnings.push(m) });
  return { result, warnings, links: result.links.map((l) => `${l.id}:${l.test}:${l.active}`) };
};

/** A suite marked INV-01 whose skipped test holds `line`, then a later active test marked INV-02. */
const around = (line: string) =>
  [
    `import { describe, it } from "vitest";`,
    ``,
    `describe("[INV-01] s", () => {`,
    `  it("a", () => {`,
    line
      .split("\n")
      .map((l) => `    ${l}`)
      .join("\n"),
    `  });`,
    `  it.skip("b", () => {});`,
    `});`,
    `it("[INV-02] c", () => {});`,
    ``,
  ].join("\n");
const EXPECTED = ["INV-01:a:true", "INV-01:b:false", "INV-02:[INV-02] c:true"];

const ELEMENTS: [string, string][] = [
  ["self-closing (the trial's first form)", `render(<DataTable<Row> columns={columns} />);`],
  ["with attributes on the following lines (the trial's second form)", `return wrap(<CrudForm<Values>\n  spotId={SPOT}\n/>);`],
  ["with children", `render(<List<Item> items={items}>{(i) => <li key={i.id}>it's {i.name}</li>}</List>);`],
  ["nested inside another element", `render(<Provider value={v}><p>rows:</p><Table<Row> rows={rows} /></Provider>);`],
  ["with children that have type arguments", `render(<Outer<A> a="1"><Inner<B> b={2} /><Inner<C>>x</Inner></Outer>);`],
  ["nested generics", `render(<Grid<A<B<C>>> data={d} />);`],
  ["several type arguments", `render(<Picker<string, number> value={1} />);`],
  ["a function type argument", `render(<Form<(v: Values) => void> onSubmit={f} />);`],
  ["an object type argument", `render(<Form<{ a: string; b: number, c?: Array<[string, number]> }> />);`],
  ["string literal union types", `render(<Select<"a" | 'b' | "it's"> value="a" />);`],
  ["a member name", `render(<Table.Row<Row> cells={cells} />);`],
  ["type arguments over lines", `render(\n  <Table<\n    Row,\n    { id: number } & Base\n  >\n    rows={rows}\n  >\n    text\n  </Table>,\n);`],
  ["keyof, typeof, indexed and tuple types", `render(<Pick<keyof typeof obj, T["k"], [a: string, ...rest: number[]], -1>/>);`],
  ["in an object literal and a ternary", `const cases = { a: <T<X> />, b: ok ? <U<Y> /> : <V<Z>>v</V> };`],
];

const TYPES: [string, string][] = [
  ["the trial's form: a member of an object type after as", `const g = globalThis as { structuredClone?: <T>(value: T) => T };`],
  ["a variable annotation", `let f: <T>(x: T) => T;`],
  ["a type alias", `type F = <T>(x: T) => T;`],
  ["a parameter annotation", `function apply(f: <T>(x: T) => T) { return f; }`],
  ["an object type in the parameters", `let f: <T>(o: { a: T; b: "x" }) => T;`],
  ["parameters over lines", `let f: <T>(\n  a: T,\n  b: Array<T>,\n) => T;`],
  ["a function type returning a function type", `let f: <T>(x: T) => (y: T) => void;`],
  ["an interface member", `interface Clone { structuredClone?: <T>(value: T) => T }`],
];

describe("check reads type arguments on a JSX element in .tsx (issue #192)", () => {
  it("[INV-07] the issue #192 reproduction links both markers with no warning (CLI)", () => {
    const { root } = repo(["INV-01", "INV-02"], {
      "table.test.tsx": [
        `import { describe, it } from "vitest";`,
        ``,
        `describe("[INV-01] typed elements", () => {`,
        `  it("renders typed rows", () => {`,
        `    render(<DataTable<Row> columns={columns} />);`,
        `  });`,
        `  it("renders a typed form", () => {`,
        `    return wrap(<CrudForm<Values>`,
        `      spotId={SPOT}`,
        `    />);`,
        `  });`,
        `});`,
        ``,
      ].join("\n"),
      "clone.test.tsx": [
        `import { it } from "vitest";`,
        ``,
        `it("[INV-02] uses structuredClone when present", () => {`,
        `  const g = globalThis as { structuredClone?: <T>(value: T) => T };`,
        `  expect(g).toBeDefined();`,
        `});`,
        ``,
      ].join("\n"),
    });
    const out = spawnSync(process.execPath, [bin, "check", "invariants.yaml", "--json"], { cwd: root, encoding: "utf8", timeout: 10_000 });
    expect(out.status).toBe(0);
    const json = JSON.parse(out.stdout) as { ok: boolean; warnings: { code: string }[]; links: { id: string; test: string }[] };
    expect(json.ok).toBe(true);
    expect(json.warnings.filter((w) => w.code === "lexical-fault")).toEqual([]);
    expect(json.links.map((l) => `${l.id}:${l.test}`).sort()).toEqual([
      "INV-01:renders a typed form",
      "INV-01:renders typed rows",
      "INV-02:[INV-02] uses structuredClone when present",
    ]);
  });

  it.each(ELEMENTS)("[INV-07] reads an element with type arguments in .tsx and keeps every marker: %s", async (_label, line) => {
    const { result, warnings, links } = await run(["INV-01", "INV-02"], { "ui.test.tsx": around(line) });
    expect(warnings).toEqual([]);
    expect(links).toEqual(EXPECTED);
    expect(result.untested).toEqual([]);
  });

  it.each(TYPES)("[INV-07] reads a generic function type in a type position of .tsx as a type: %s", async (_label, line) => {
    const { warnings, links } = await run(["INV-01", "INV-02"], { "ui.test.tsx": around(line) });
    expect(warnings).toEqual([]);
    expect(links).toEqual(EXPECTED);
  });

  it("[INV-07] a marker in the attribute strings, text or comments of a typed element is not a test", async () => {
    const line = `render(<Table<Row> title="[INV-03] t" note='it("[INV-03] x", () => {})'>{/* it("[INV-03] y") */}it("[INV-03] z", function () {})</Table>);`;
    const { result, warnings, links } = await run(["INV-01", "INV-02", "INV-03"], { "ui.test.tsx": around(line) });
    expect(warnings).toEqual([]);
    expect(links).toEqual(EXPECTED);
    expect(result.untested).toEqual([{ id: "INV-03", path: "/rules/2", skipped: 0 }]);
  });

  it("[INV-07] a test inside a typed element's container is still read as a test", () => {
    const source = `render(<List<Item> render={() => { it("[INV-01] inside", () => {}); }} />);\nit("[INV-02] after", () => {});\n`;
    const scan = scanTests(source, scanOptionsFor("ui.test.tsx"));
    expect(scan.fault).toBeUndefined();
    expect(scan.tests.map((t) => t.name)).toEqual(["[INV-01] inside", "[INV-02] after"]);
  });

  it.each([
    ["type arguments that never close", `render(<Table<Row columns={c} />);`],
    ["an = in the type arguments", `render(<Table<T = U> />);`],
    ["a template literal type", "render(<Table<`x${string}`> />);"],
    ["a comment in the type arguments", `render(<Table</* c */ Row> />);`],
    ["a string with an escape in the type arguments (not decided)", `render(<Table<"a\\"b"> />);`],
    ["a string that is not closed on its line", `render(<Table<"a\n"> />);`],
    ["brackets that do not pair", `render(<Table<Array<string]> />);`],
    ["a ; outside an object type", `render(<Table<A; B> />);`],
    ["type arguments after an attribute", `render(<Table a="1" <Row> />);`],
    ["type arguments after a space (not decided)", `render(<Table <Row> />);`],
    ["type arguments on a dashed name", `render(<my-el<T> />);`],
    ["type arguments on a namespaced name", `render(<svg:rect<T> />);`],
    ["type arguments on a closing tag", `render(<Table<Row>>x</Table<Row>>);`],
    ["a '>' in the text after a typed element", `render(<Table<Row>>a > b</Table>);`],
  ])("[INV-07] still fails closed in .tsx: %s", async (_label, line) => {
    const { result, warnings } = await run(["INV-01", "INV-02"], { "ui.test.tsx": around(line) });
    expect(result.links).toEqual([]);
    expect(warnings).toEqual([expect.stringMatching(/^ui\.test\.tsx:\d+:\d+: .+; this file supplies no coverage$/)]);
  });

  it.each([
    ["a generic arrow function with a return type (invalid .tsx)", `const id = <T>(x: T): T => x;`],
    ["a generic arrow function after = (invalid .tsx)", `const id = <T>(x: T) => x;`],
    ["a generic function type inside type arguments (not decided)", `const m: Map<string, <T>(v: T) => T> = new Map();`],
    ["a generic function type in a union (not decided)", `let f: A | (<T>(x: T) => T);`],
    ["an element after : whose parenthesised text holds an element", `const c = { a: <p>(<b>x</b>) => y</p> };`],
    ["an element after : whose parenthesised text holds an attribute", `const c = { a: <p>(<b x="1" />) => y</p> };`],
    ["an element after : whose parenthesised text holds a container", `const c = { a: <p>({x = 1}) => y</p> };`],
    ["a => split over lines", `let f: <T>(x: T) =\n> T;`],
    ["invalid .tsx read as code after : (a '>' in JSX text), with an apostrophe", `const c = { a: <p>(x) => it's</p> };`],
  ])("[INV-07] still fails closed on code that is not a type in a type position of .tsx: %s", async (_label, line) => {
    const { result, warnings } = await run(["INV-01", "INV-02"], { "ui.test.tsx": around(line) });
    expect(result.links).toEqual([]);
    expect(warnings).toEqual([expect.stringMatching(/^ui\.test\.tsx:\d+:\d+: .+; this file supplies no coverage$/)]);
  });

  it.each([
    ["JSX elements", `render(<Foo bar="it's" on={() => a < b}>say "hi" :) ({n})</Foo>);`],
    ["a typed element", `render(<DataTable<Row> columns={columns} />);`],
    ["a generic function type after as", `const g = globalThis as { structuredClone?: <T>(value: T) => T };`],
    ["a generic function type in an annotation", `let f: <T>(x: T) => T;`],
    ["a generic function type in a type alias", `type F = <T>(x: T) => T;`],
  ])("[INV-07] reads .jsx, .js, .mjs and .cjs exactly as before: %s", (_label, line) => {
    // Type arguments are not valid there: the scan of these files does not depend on the .tsx reading.
    const source = around(line);
    for (const name of ["ui.test.jsx", "ui.test.js", "ui.test.mjs", "ui.test.cjs"]) {
      expect(scanOptionsFor(name)).toEqual({ jsx: true });
      expect(scanTests(source, scanOptionsFor(name))).toEqual(scanTests(source, { jsx: true }));
    }
  });

  it.each(["ui.test.jsx", "ui.test.js", "ui.test.mjs", "ui.test.cjs"])("[INV-07] still fails closed on JSX type arguments in %s", async (name) => {
    for (const line of [`render(<DataTable<Row> columns={columns} />);`, `const g = globalThis as { structuredClone?: <T>(value: T) => T };`]) {
      const { result, warnings } = await run(["INV-01", "INV-02"], { [name]: around(line) });
      expect(result.links).toEqual([]);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatch(/; this file supplies no coverage$/);
    }
  });

  it("[INV-07] reads .ts, .mts and .cts exactly as before", () => {
    for (const name of ["a.test.ts", "a.test.mts", "a.test.cts"]) expect(scanOptionsFor(name)).toEqual({ jsx: false });
    expect(scanOptionsFor("ui.test.tsx")).toEqual({ jsx: true, typescript: true });
  });
});

// The edges of the .tsx reading, each pinned so that loosening one of its conditions changes a result.
describe("check pins the edges of the .tsx type reading (issue #192)", () => {
  /** `line`, then a test marked INV-01 on the next line, scanned as .tsx. */
  const scan = (line: string) => scanTests(`${line}\nit("[INV-01] z", () => {});\n`, scanOptionsFor("ui.test.tsx"));

  it("[INV-07] reads type arguments of exactly 4,000 characters and faults on 4,001", () => {
    // The list runs from its `<` to its `>`, both included.
    const exact = scan(`render(<Table<${"A".repeat(3998)}> />);`);
    expect(exact.fault).toBeUndefined();
    expect(exact.tests.map((t) => t.name)).toEqual(["[INV-01] z"]);
    const longer = scan(`render(<Table<${"A".repeat(3999)}> />);`);
    expect(longer.fault).toEqual({ line: 1, column: 14, message: "malformed JSX tag" });
    expect(longer.tests).toEqual([]);
  });

  it("[INV-07] faults on a generic function type whose parameters are longer than 4,000 characters", () => {
    expect(scan(`let f: <T>(${"a".repeat(3998)}) => T;`).fault).toBeUndefined();
    expect(scan(`let f: <T>(${"a".repeat(3999)}) => T;`).fault).toMatchObject({ line: 1, message: "'>' in JSX text" });
  });

  it.each([
    ["an escaped backslash", `render(<Table<"a\\\\"> />);`, 14],
    ["an escaped quote", `render(<Table<'a\\'b'> />);`, 14],
    ["an escaped quote, then a string holding '>'", `render(<Table<'a\\'b' | '>'> />);`, 14],
  ])("[INV-07] faults at the tag on a quoted string with a backslash escape in .tsx type arguments: %s", (_label, line, column) => {
    const result = scan(line);
    expect(result.fault).toEqual({ line: 1, column, message: "malformed JSX tag" });
    expect(result.tests).toEqual([]);
  });

  it.each([
    ["in a JSX expression container after :", `const c = { a: <p>{<T>(x) => y}</p> };`, 28],
    ["in a JSX attribute container after :", `const c = { a: <p q={<T>(x) => y} /> };`, 30],
    ["in a template substitution after :", "const c = { a: `${<T>(x) => y}` };", 27],
  ])("[INV-07] reads <T>(…) => as JSX, not a type, when it is the first token of a substitution: %s", (_label, line, column) => {
    // A substitution starts an expression, so `<T>` there opens an element, and its text holds the `>` of `=>`.
    const result = scan(line);
    expect(result.fault).toEqual({ line: 1, column, message: "'>' in JSX text" });
    expect(result.tests).toEqual([]);
  });

  it.each([
    ["an assignment to a member named type", `x.type = <T>(v) => v;`, 1, 18],
    ["a member named type, then an assignment on the next line", `x.type\nF = <T>(v) => v;`, 2, 13],
  ])("[INV-07] does not read = after a member named type as a type alias: %s", (_label, line, l, column) => {
    const result = scan(line);
    expect(result.fault).toEqual({ line: l, column, message: "'>' in JSX text" });
    expect(result.tests).toEqual([]);
  });

  it.each([
    ["a fragment", `const c = { a: <>(v) => z</> };`, 23],
    ["an element whose text opens with a container", `const c = { a: <p>{x} => y</p> };`, 24],
    ["an element whose text opens with a bracket", `const c = { a: <p>[x] => y</p> };`, 24],
  ])("[INV-07] still fails closed after : on JSX that is not a generic function type: %s", (_label, line, column) => {
    const result = scan(line);
    expect(result.fault).toEqual({ line: 1, column, message: "'>' in JSX text" });
    expect(result.tests).toEqual([]);
  });

  it("[INV-07] reports the line of a test declared after type arguments that span several lines", async () => {
    const source = [
      `import { it } from "vitest";`,
      `render(<Table<`,
      `  Row,`,
      `  { id: number }`,
      `> rows={rows} />);`,
      `it("[INV-01] after", () => {});`,
      ``,
    ].join("\n");
    const result = scanTests(source, scanOptionsFor("ui.test.tsx"));
    expect(result.fault).toBeUndefined();
    expect(result.tests.map((t) => [t.name, t.line])).toEqual([["[INV-01] after", 6]]);
    const { links, warnings, result: checked } = await run(["INV-01"], { "ui.test.tsx": source });
    expect(warnings).toEqual([]);
    expect(links).toEqual(["INV-01:[INV-01] after:true"]);
    expect(checked.links[0]).toMatchObject({ file: "ui.test.tsx", line: 6 });
  });
});
