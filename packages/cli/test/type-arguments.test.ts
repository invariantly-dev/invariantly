import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { indexJsTests, matchRunnerReports, scanTests, TestIndex, type Warning } from "../src/check.js";
import type { ReportEntry, ReportStatus, RunnerReport } from "../src/report.js";

// Rule A (docs/format.md, runner reports): a call of a non-test member of an imported runner object with explicit type
// arguments (`jest.fn<number>()`, `vi.fn<() => number>()`) is the same direct call as without them. Before, the scan
// stopped at `<`, read `jest` / `vi` as a value and blocked every `.each` / `.for` template in the file.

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

const JEST = "import { describe, it, jest } from '@jest/globals'\n";
const VITEST = "import { describe, it, vi } from 'vitest'\n";
const EACH = "  it.each(['x', 'y'])('pays %s', async (v) => {})";
const PAYS: Entry[] = [[["s", "pays x"]], [["s", "pays y"]]];
const PAID = { "s > pays %s": "passed" };
const suite = (header: string, inner: string, semi = "") => `${header}describe('s', () => {\n  ${inner}${semi}\n${EACH}${semi}\n})${semi}\n`;

const attributed = (source: string) => {
  expect(scanTests(source).blocked).toBeUndefined();
  // In a .tsx file a `<` after a name is no JSX element either.
  expect(scanTests(source, { jsx: true })).not.toHaveProperty("blocked");
  expect(scanTests(source, { jsx: true }).fault).toBeUndefined();
  for (const format of FORMATS) expect(attribute(source, PAYS, format).states).toEqual(PAID);
};
const blocked = (source: string, reason?: string) => {
  const scan = scanTests(source);
  expect(scan.blocked).toBeDefined();
  if (reason) expect(scan.blocked!.reason).toBe(reason);
  for (const format of FORMATS) expect(attribute(source, PAYS, format).states).toEqual({});
};

describe("rule A: type arguments on a non-test member of an imported runner object", () => {
  it.each([
    ["@jest/globals", "const p = jest.fn<number>()"],
    ["@jest/globals", "const p = jest.fn<() => number>()"],
    ["@jest/globals", "const s = jest.spyOn<typeof api, 'get'>(api, 'get')"],
    ["@jest/globals", "const m = jest.mocked<typeof api>(api)"],
    ["vitest", "const p = vi.fn<number>()"],
    ["vitest", "const p = vi.fn<() => number>()"],
    ["vitest", "const m = vi.mocked<typeof api>(api)"],
    ["vitest", "const s = vi.spyOn<typeof api, 'get'>(api, 'get')"],
  ])("[INV-07] attributes an .each test next to a typed mock imported from %s: %s", (module, mock) => {
    for (const semi of ["", ";"]) attributed(suite(module === "vitest" ? VITEST : JEST, mock, semi));
  });

  it.each([
    ["an arrow type", "vi.fn<(a: number, b: string) => Promise<void>>()"],
    ["an object type", "vi.fn<() => { id: number; name?: string }>()"],
    ["a union", "vi.fn<() => 'a' | 'b' | null>()"],
    ["an intersection and an array type", "vi.fn<() => (A & B)[]>()"],
    ["nested generics", "vi.fn<() => Map<string, Array<Set<number>>>>()"],
    ["several type arguments", "vi.spyOn<Record<string, number>, 'x'>(api, 'x')"],
    ["string literal types", "vi.fn<(kind: 'a' | \"b\") => void>()"],
    ["a qualified type and a tuple", "vi.fn<() => [api.Row, ...api.Row[]]>()"],
    ["a conditional type", "vi.fn<() => T extends string ? 1 : 2>()"],
    ["keyof and typeof", "vi.fn<(k: keyof typeof api) => void>()"],
    ["a member chain", "vi.mocked<typeof api>(api).get.mockReturnValue(1)"],
    ["a direct call of an imported non-test function", "expectTypeOf<number>().toEqualTypeOf<number>()"],
    ["arguments after the type arguments", "vi.fn<(n: number) => number>((n) => n + 1)"],
  ])("[INV-07] attributes an .each test next to type arguments with %s", (_label, mock) => {
    const header = "import { describe, it, vi, expectTypeOf } from 'vitest'\n";
    attributed(suite(header, `const p = ${mock}`));
    attributed(suite(header, `const p = ${mock}`, ";"));
  });

  it("[INV-07] attributes an .each test next to type arguments spread over lines", () => {
    attributed(suite(VITEST, "const p = vi.fn<\n    (\n      a: number,\n    ) => {\n      ok: boolean\n    }\n  >()"));
    attributed(suite(JEST, "const s = jest.spyOn<\n    typeof api,\n    'get'\n  >(api, 'get')"));
  });

  it("[INV-07] keeps matching a literal test in such a file and never credits a skipped literal test with another test's pass", () => {
    const literal = `${VITEST}const p = vi.fn<() => number>()\ndescribe('s', () => {\n  it('plain', () => {})\n${EACH}\n})\n`;
    for (const format of FORMATS) {
      expect(attribute(literal, [[["s", "plain"]], ...PAYS], format).states).toEqual({ "s > plain": "passed", ...PAID });
    }
    // The ambiguity rule is unchanged: a skipped literal test next to a template that renders the same title.
    const skipped = `${VITEST}const p = vi.fn<number>()\nit.skipIf(env)('refund 1', () => {})\nit.each([1, 2])('refund %i', () => {})\n`;
    expect(scanTests(skipped).blocked).toBeUndefined();
    for (const format of FORMATS) {
      const result = attribute(skipped, [[["refund 1"], "skipped"], [["refund 1"]], [["refund 2"]]], format);
      expect(result.states).toEqual({ "refund %i": "passed" });
      expect(result.states).not.toHaveProperty("refund 1");
      expect(result.ambiguous).toEqual(["refund %i", "refund 1"]);
    }
  });

  it("[INV-07] leaves a typed mock on the global jest as it was (no import, not a runner binding)", () => {
    attributed(suite("", "const p = jest.fn<number>()"));
  });
});

describe("rule A: what keeps blocking next to type arguments", () => {
  it.each([
    ["it passed as a value", () => "run(it)"],
    ["an alias", () => "const t = it"],
    ["it.call", () => "it.call(null, 'pays x', () => {})"],
    ["an element access with type arguments", (mock: string) => `${mock}[name]<number>()`],
  ])("[INV-07] still blocks %s in a file with a typed mock", (_label, use) => {
    for (const [header, mock] of [[JEST, "jest"], [VITEST, "vi"]] as const) {
      blocked(suite(header, `const p = ${mock}.fn<number>()\n  ${use(mock)}`));
    }
  });

  it("[INV-07] still blocks test.extend with type arguments", () => {
    blocked(suite("import { describe, it, test } from 'vitest'\n", "const my = test.extend<{ db: number }>({ db: 1 })"), "test.extend");
  });

  it.each([
    ["a spaced comparison", "const c = vi.x < b > (c)"],
    ["a comparison spaced before the parenthesis", "const c = vi.x<b> (c)"],
    ["a comparison spaced before <", "const c = vi.x <b>(c)"],
    ["a comparison with an operator inside", "const c = vi.x<a + b>(c)"],
    ["a comparison with a negation inside", "const c = vi.x<!a>(c)"],
    ["a comparison inside parentheses", "const c = vi.x<(a > b)>(c)"],
    ["an assignment inside", "const c = vi.x<a = b>(c)"],
    ["a semicolon outside an object type", "const c = vi.x<a; b>(c)"],
    ["a template literal inside", "const c = vi.x<`a${b}`>(c)"],
    ["a closing parenthesis inside", "const c = f(vi.x<a)>(c)"],
    ["a parenthesis closing a <", "const c = [f(vi.x<a), g<b>(c)]"],
    ["a > closing a parenthesis", "const c = f(vi.x<(a>b>(c)))"],
    ["an unclosed list", "const c = vi.x<a"],
    ["an instantiation expression", "const f = vi.fn<number>"],
    ["an instantiation expression before a member", "const f = vi.fn<number>.name"],
    ["an optional call", "const f = vi.fn?.<number>()"],
  ])("[INV-07] still blocks %s on a runner binding", (_label, use) => {
    blocked(suite(VITEST, use));
    blocked(suite(VITEST, use, ";"));
  });

  it("[INV-07] still blocks a list of type arguments longer than the scan reads", () => {
    const long = Array.from({ length: 1100 }, (_, i) => `'v${i}'`).join(" | ");
    blocked(suite(VITEST, `const p = vi.fn<() => ${long}>()`));
    // The same list, shorter, is read.
    attributed(suite(VITEST, `const p = vi.fn<() => ${long.split(" | ").slice(0, 400).join(" | ")}>()`));
  });

  it("[INV-07] still blocks a runner name used inside type arguments", () => {
    blocked(suite(VITEST, "const p = vi.fn<typeof it>()"));
    blocked(suite(VITEST, "const p = vi.fn<typeof vi.fn>()"));
  });

  // The known limit of issue #188, lifted by issue #198: see test-call-type-arguments.test.ts.
  it.each([
    ["a test function", "import { describe, it } from 'vitest'\n", "it<{ db: number }>('other', () => {})", "other"],
    ["a test modifier", "import { describe, it, test } from 'vitest'\n", "test.each<number>([1])('other %i', () => {})", "other %i"],
    ["a suite function", "import { describe, it } from 'vitest'\n", "describe<number>('other', () => {})", "other"],
    ["a global test function", "", "it<{ db: number }>('other', () => {})", "other"],
  ])("[INV-07] reads a test with type arguments on %s and no longer blocks the file (issue #198)", (_label, header, use, name) => {
    const source = suite(header, use);
    expect(scanTests(source).blocked).toBeUndefined();
    expect(scanTests(source).tests.map((t) => t.name)).toEqual(["s", name, "pays %s"]);
    for (const format of FORMATS) expect(attribute(source, PAYS, format).states).toEqual(PAID);
  });
});

const bin = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("check --report on the built CLI with a typed mock", () => {
  it.each([
    ["@jest/globals", "import { describe, it, jest } from '@jest/globals'", "jest.fn<number>()"],
    ["vitest", "import { describe, it, vi } from 'vitest'", "vi.fn<() => number>()"],
  ])("[INV-08] executes a rule guarded only by an .each test in a file importing %s", (_module, header, mock) => {
    const root = mkdtempSync(join(tmpdir(), "invariantly-type-arguments-"));
    directories.push(root);
    writeFileSync(join(root, "invariants.yaml"), "version: 0\nrules:\n  - id: INV-101\n    statement: An order is paid before shipment.\n    source: Example\n    rationale: Prevents unpaid shipments.\n");
    writeFileSync(join(root, "a.test.ts"), `${header}\ndescribe('s', () => {\n  const p = ${mock};\n  it.each(['x', 'y'])('[INV-101] pays %s', async (v) => {});\n})\n`);
    writeFileSync(join(root, "run.json"), JSON.stringify({ testResults: [{ name: "a.test.ts", assertionResults: [
      { ancestorTitles: ["s"], title: "[INV-101] pays x", status: "passed" },
      { ancestorTitles: ["s"], title: "[INV-101] pays y", status: "passed" },
    ] }] }));
    writeFileSync(join(root, "run.xml"), '<testsuites><testsuite name="a.test.ts">'
      + '<testcase classname="a.test.ts" name="s &gt; [INV-101] pays x"/><testcase classname="a.test.ts" name="s &gt; [INV-101] pays y"/>'
      + "</testsuite></testsuites>");
    for (const report of ["run.json", "run.xml"]) {
      const run = spawnSync(process.execPath, [bin, "check", "--report", report, "--require-execution"], { cwd: root, encoding: "utf8", timeout: 10_000 });
      expect(run.status, run.stderr).toBe(0);
      expect(run.stdout).toMatch(/^Executed: 1 of 1 linked rules; 0 not executed; 0 not covered by a report/m);
    }
  });
});
