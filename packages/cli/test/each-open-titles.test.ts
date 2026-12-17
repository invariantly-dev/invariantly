import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { indexJsTests, matchRunnerReports, scanOptionsFor, scanTests, TestIndex, type Warning } from "../src/check.js";
import type { ReportEntry, ReportStatus, RunnerReport } from "../src/report.js";

// Issue #203: `%p`, suites created by `.each` whose title has no literal text, and `$key` forms.

type Entry = [titles: string[], status?: ReportStatus];
const FORMATS = ["json", "junit"] as const;

function attribute(source: string, entries: Entry[], format: (typeof FORMATS)[number] = "json", file = "a.test.ts") {
  const index = new TestIndex();
  const scan = scanTests(source, scanOptionsFor(file));
  indexJsTests(index, file, scan.tests, scan);
  const warnings: Warning[] = [];
  const report: RunnerReport = {
    path: "report",
    format: format === "json" ? "vitest-json" : "junit",
    entries: entries.map(([titles, status = "passed"]): ReportEntry => format === "json"
      ? { kind: "json", file, title: titles.join(" > "), titles, status, record: 0 }
      : { kind: "junit", classname: file, title: titles.join(" > "), status, record: 0 }),
  };
  const result = matchRunnerReports([report], "/repo", [], index, [file], [], (warning) => warnings.push(warning));
  const ref = (test: { ref: string }): string => test.ref.slice(file.length + 2);
  return {
    states: Object.fromEntries([...result.states].map(([test, status]) => [ref(test), status])),
    ambiguous: [...result.ambiguous].map(ref).sort(),
    matched: result.summaries[0]!.matched,
    warnings,
  };
}

/** Every entry is attributed, in both report forms. */
function credits(source: string, entries: Entry[], states: Record<string, ReportStatus>, file?: string): void {
  for (const format of FORMATS) {
    expect(attribute(source, entries, format, file)).toMatchObject({ states, matched: entries.length, ambiguous: [] });
  }
}

/** No entry is attributed, in both report forms. */
function creditsNone(source: string, entries: Entry[], file?: string): void {
  for (const format of FORMATS) expect(attribute(source, entries, format, file).states).toEqual({});
}

const IMPORT = 'import { load } from "./load";\n';

describe("the placeholder p of Jest", () => {
  it("[INV-07] attributes its entries, next to other placeholders and in .for too", () => {
    // Titles as Jest 29 renders them.
    credits("it.each(['x', { a: 1 }, null])('accepts %p', () => {})", [[['accepts "x"']], [['accepts {"a": 1}']], [["accepts null"]]], { "accepts %p": "passed" });
    credits("it.each([['x', 1]])('maps %s to %p', () => {})", [[["maps x to 1"]]], { "maps %s to %p": "passed" });
    credits("it.for([{ a: 1 }])('row %p ok', () => {})", [[['row {"a": 1} ok']]], { "row %p ok": "passed" });
    credits("describe('s', () => { it.each([['x', 1]])('%p gives %p', () => {}) })", [[["s", '"x" gives 1']]], { "s > %p gives %p": "passed" });
  });

  it("[INV-07] keeps an entry two templates, or a template and a literal title, could have produced ambiguous", () => {
    for (const [other, name] of [["it.each(['a'])('x %s', () => {})", "x %s"], ["it.skip('x 1', () => {})", "x 1"]] as const) {
      for (const format of FORMATS) {
        const { states, ambiguous } = attribute(`it.each([1])('x %p', () => {})\n${other}`, [[["x 1"]]], format);
        expect(states).toEqual({});
        expect(ambiguous).toEqual(["x %p", name].sort());
      }
    }
  });

  it("[INV-07] leaves a test in a loop, a helper or with an unreadable title a competitor", () => {
    for (const other of ["for (const n of ns) it('x 1', () => {});", "function shared() { it('x 1', () => {}) }", "it('x ' + n, () => {});"]) {
      creditsNone(`it.skip.each([1])('x %p', () => {});\n${other}`, [[["x 1"]]]);
    }
  });
});

describe("a suite created by .each", () => {
  const suite = (title: string): string => `${IMPORT}describe.each(cases)('${title}', () => {
  it('rejects x', () => { load() })
  it.each(rows)('maps %s', () => { load() })
  it.each(rows)('reads $q.r', () => { load() })
})`;

  it.each([
    ["percent s", "%s", "a"], ["percent p", "%p", '"a"'], ["a key", "$name", "a"], ["a key path", "$user.name", "a"],
    ["two keys", "$commandId $mode", "a.b fast"], ["percent p and text", "%p handler", '"a" handler'], ["a key and text", "$name handler", "a handler"],
  ])("[INV-07] attributes the tests under it in a file with an import: %s", (_label, title, rendered) => {
    credits(suite(title), [[[rendered, "rejects x"], "failed"], [[rendered, "maps 1"]], [[rendered, "reads 2"]]], {
      [`${title} > rejects x`]: "failed", [`${title} > maps %s`]: "passed", [`${title} > reads $q.r`]: "passed",
    });
  });

  it("[INV-07] attributes the tests two such suites deep", () => {
    const source = `${IMPORT}describe('o', () => { describe.each(a)('$name', () => { describe.each(b)('%p', () => {
      it('lit', () => {}); it.each(c)('has %s', () => {}) }) }) })`;
    credits(source, [[["o", "n", "1", "lit"]], [["o", "n", "1", "has y"]]], { "o > $name > %p > lit": "passed", "o > $name > %p > has %s": "passed" });
  });

  it("[INV-07] keeps an entry of a second suite ambiguous and credits the others", () => {
    const literal = `${IMPORT}describe.each(a)('%s', () => { it('rejects', () => {}) }); describe('c', () => { it.skip('rejects', () => {}) })`;
    const template = `${IMPORT}describe.each(a)('%s', () => { it('rejects', () => {}) }); describe.each(b)('$n x', () => { it.skip('rejects', () => {}) })`;
    for (const format of FORMATS) {
      const first = attribute(literal, [[["a", "rejects"]], [["c", "rejects"]]], format);
      expect(first).toMatchObject({ states: { "%s > rejects": "passed" }, ambiguous: ["%s > rejects", "c > rejects"], matched: 1 });
      const second = attribute(template, [[["a", "rejects"]], [["b x", "rejects"]]], format);
      expect(second).toMatchObject({ states: { "%s > rejects": "passed" }, ambiguous: ["$n x > rejects", "%s > rejects"], matched: 1 });
    }
  });

  it("[INV-07] keeps entries a test in a loop or a helper, or a concatenated title, could have produced unattributed", () => {
    for (const other of [
      "for (const n of ns) { describe(n, () => { it('rejects', () => {}) }) }",
      "const shared = () => it('rejects', () => {});",
      "describe(name, () => { it('rejects', () => {}) })",
    ]) creditsNone(`${IMPORT}describe.each(a)('%s', () => { it.skip('rejects', () => {}) });\n${other}`, [[["a", "rejects"]]]);
  });

  it("[INV-07] does not credit a chain without literal text at any level in a file with an import", () => {
    creditsNone(`${IMPORT}it.each(a)('$name', () => {})`, [[["x"]]]);
    creditsNone(`${IMPORT}describe.each(a)('%s', () => { it.each(b)('[%p]', () => {}) })`, [[["x", "[1]"]]]);
    // Without another module every test is scanned, so the same chain is attributed.
    credits("describe.each(a)('%s', () => { it.each(b)('[%p]', () => {}) })", [[["x", "[1]"]]], { "%s > [%p]": "passed" });
  });
});

describe("entries of a template another module's test could have produced", () => {
  const source = `${IMPORT}describe.each(a)('%s', () => { it.skipIf(off)('rejects', () => {}) })`;

  it("[INV-07] credits no mix of run and not-run entries, whatever their rendered titles", () => {
    // `b > rejects` may come from a test an imported module registers while every case of the template was skipped.
    for (const format of FORMATS) {
      for (const status of ["passed", "failed"] as const) {
        const { states, ambiguous, warnings } = attribute(source, [[["a", "rejects"], "skipped"], [["b", "rejects"], status]], format);
        expect(states).toEqual({});
        expect(ambiguous).toEqual(["%s > rejects"]);
        expect(warnings.map(({ code }) => code)).toEqual(["report-entry-ambiguous", "report-entry-ambiguous"]);
        expect(warnings[0]!.message).toContain("some entries of the .each/.for template at a.test.ts:2 ran and others did not: 2 entries");
      }
    }
  });

  it("[INV-07] credits entries that all ran, or were all skipped", () => {
    credits(source, [[["a", "rejects"]], [["b", "rejects"], "failed"]], { "%s > rejects": "passed" });
    credits(source, [[["a", "rejects"], "skipped"], [["b", "rejects"], "skipped"]], { "%s > rejects": "skipped" });
  });

  it("[INV-07] still credits a mix when the title has literal text, or the file imports no other module", () => {
    for (const other of [source.replace("%s", "case %s"), source.slice(IMPORT.length)]) {
      const prefix = other.includes("case") ? "case " : "";
      const { states } = attribute(other, [[[`${prefix}a`, "rejects"], "skipped"], [[`${prefix}b`, "rejects"]]]);
      expect(Object.values(states)).toEqual(["passed"]);
    }
  });
});

describe("rule C: whether code of another module may register tests", () => {
  const BODY = "describe.each(a)('%s', () => { it('rejects', () => {}) });";
  const registering = (code: string, file = "a.test.ts") => scanTests(`${code}\n${BODY}`, scanOptionsFor(file)).registering;

  it.each([
    "import './side';",
    "import { shared } from './shared';\nshared();",
    "import shared from './shared';\nshared('x');",
    "import * as helpers from './shared';\nhelpers.shared();",
    "import { suite as contract } from './shared';\ncontract();",
    "import { it } from './fixtures';\nit('rejects', () => {});",
    "import { myTest } from './fixtures';\nmyTest.skip('rejects', () => {});",
    "import { shared } from './shared';\nshared?.();",
    "import { shared } from './shared';\nshared<Row>();",
    "import { shared } from './shared';\nshared`x`;",
    "import { shared } from './shared';\nawait shared();",
    "import { Shared } from './shared';\nnew Shared();",
    "import { shared } from './shared';\nif (ok) shared();",
    "import { shared } from './shared';\nok && shared();",
    "import { shared } from './shared';\nok ? shared() : 0;",
    "import { shared } from './shared';\nok ? 0 : shared();",
    "import { shared } from './shared';\n(shared());",
    "import { shared } from './shared';\n(0, shared());",
    "import { shared } from './shared';\nlist.forEach((x) => shared(x));",
    "import { shared } from './shared';\nlist.forEach(shared);",
    "import { shared } from './shared';\nrun('x', shared);",
    "import { shared } from './shared';\nlist.filter(Boolean).forEach(shared);",
    "import { shared } from './shared';\ndescribe('x', shared);",
    "import { shared } from './shared';\nconst s = describe('x', shared);",
    "import { shared } from './shared';\ndescribe('x', () => { shared(); });",
    "import { shared } from './shared';\ndescribe('x', () => shared());",
    "import { shared } from './shared';\ndescribe.each(a)('x %s', () => { shared(); });",
    "import { shared } from './shared';\nfunction all() { shared(); }\nall();",
    "import { shared } from './shared';\nfunction all() { return shared(); }\ndescribe('x', all);",
    "import { shared } from './shared';\nconst inner = () => shared();\nconst outer = () => { inner(); };\nouter();",
    "import { shared } from './shared';\nconst all = async (): Promise<void> => { shared(); };\nawait all();",
    "import { shared } from './shared';\n(function all() { shared(); })();",
    "import { shared } from './shared';\nconst all = function () { shared(); }();",
    // A suite created by .each / .for runs its callback during collection too.
    ...["each", "for", "skip.each", "only.each", "concurrent.for", "skipIf(off).each"].map((api) =>
      `import { shared } from './shared';\ndescribe.${api}(cases)('y %s', shared);`),
    "import { shared } from './shared';\ndescribe.each<Row>(cases)('y %s', shared);",
    "import * as helpers from './shared';\ndescribe.each(cases)('y %s', helpers.shared);",
    "import { shared } from './shared';\ndescribe.each(cases)('y %s', { timeout: 5 }, shared);",
    "import { shared } from './shared';\ndescribe(title('y', 1), ok ? shared : other);",
    "import { shared } from './shared';\nconst s = describe.each(cases)('y %s', (shared as Fn));",
    "import { shared } from './shared';\nrun('x')('y', shared as Fn);",
    // A callee in parentheses.
    "import { shared } from './shared';\n(shared)();",
    "import { shared } from './shared';\n((shared))('x');",
    "import { shared } from './shared';\n(0, shared)();",
    "import * as helpers from './shared';\n(helpers.shared)();",
    "import { shared } from './shared';\n(shared as Fn)();",
    "import { shared } from './shared';\n(ok ? shared : other)();",
    "import { shared } from './shared';\nif (ok) (shared)();",
    "import { shared } from './shared';\nlist.forEach((x) => (shared)(x));",
    // A class field runs when the class is declared (static) or constructed.
    "import { shared } from './shared';\nclass A { x = shared() }\nnew A();",
    "import { shared } from './shared';\nclass A { static x = shared() }",
    "import { shared } from './shared';\nclass A { static { shared(); } }",
    "import { shared } from './shared';\nconst A = class { x = shared(); };\nnew A();",
    "import { shared } from './shared';\nclass A<T> extends Base<{ a: T }> implements I { m(): void {}\n static x = { y: [shared()] }; }",
    "import { shared } from './shared';\nclass A extends mix(Base, {}) { x = run(1, shared); }\nnew A();",
    "import { shared } from './shared';\nclass A extends Base<{ a: 1 }> { x = shared() }\nnew A();",
    "import { shared } from './shared';\nclass A { x = (shared)(); }\nnew A();",
    "await import('./side');",
    "require('./side');",
    "const { shared } = require('./shared');\nshared();",
    "const helpers = await import('./shared');\nhelpers.shared();",
    "const { shared: again } = await import('./shared');\nagain();",
  ])("[INV-07] refuses a suite title without literal text next to %j", (code) => {
    expect(registering(code)).toBeDefined();
    creditsNone(`${code}\n${BODY}`, [[["a", "rejects"]]]);
  });

  it.each([
    "import { load } from './load';\nit('x', () => { load(); });",
    "import { load } from './load';\nit.each(load())('x %s', () => {});",
    "import { load } from './load';\nbeforeEach(() => { load.reset(); });\nafterAll(load);",
    "import { load } from './load';\njest.mock('./load', () => ({ load: () => load() }));",
    "import { load } from './load';\nvi.mocked(load).mockReturnValue(1);",
    "import { load, same } from './load';\nexpect.extend(load);\nexpect.extend({ same: same() });",
    "import { load } from './load';\nconst value = load();\nconst other = await load.all(), [more] = [load()];",
    "import { build } from './load';\nconst rows = [build(1), build(2)];\nconst all = { rows, one: build(3), ...build(4) };",
    "import { build } from './load';\nconst wrapped = wrap(build(1), build);",
    "import { load } from './load';\nconst label = `a ${load()}`;\nconst kept = list.filter(Boolean).map(load);",
    "import { load } from './load';\nif (load) { setup(); }\nfunction other(load) {}\nother();",
    "import { build } from './load';\ndescribe.each(list.map((x) => build(x)))('x %s', () => {});",
    "import { join } from 'node:path';\nimport { load } from './load';\njoin('a');\nit('x', () => { load(); });",
    "import { title, Row } from './load';\ndescribe.each(list)(title, (row: Row): void => {});\ndescribe.for(list)(title.y, () => {});",
    "import { load } from './load';\ndescribe.each(load)('y %s', () => {});",
    "import { load } from './load';\nconst value = (0, load)();\nconst mock = (load as Fn);\nconst n = (load.a + 1) * 2;",
    "import { load } from './load';\nclass A { name = load.name; run() { const x = load(); return x; } }\nnew A();\nconst value = load();",
    "import { load } from './load';\nclass A { ['x'](load) {} run(): Row { const x = load(); return x; } }\nnew A();",
    "import { load } from './load';\nconst row = { class: 1 }\nif (ok) { const value = load(); }",
    "import { load } from './load';\ndescribe(join('a', 'b') + load.y, () => {});\nsetLevel(load.a + 1);",
    "import { load } from './load';\nclass A { x = 1 }\nconst value = { load: load(), all: [load()] };",
    "const row = { class: 1 };\nimport { load } from './load';\nconst value = load({ class: 2 });",
    // The documented limits (docs/format.md, Known limits): a name in a variable, a kept result, a mapped list.
    "import { load } from './load';\nconst run = load;\nrun();",
    "import { load } from './load';\nconst ctx = load();",
    "import { load } from './load';\nconst rows = cases.map(load);",
    "import { Store } from './load';\nconst store = new Store();",
    "import { Mode } from './load';\nconst cases = [{ mode: Mode.Fast }, Mode.Slow];",
    "import { title } from './load';\ndescribe(title, () => { it('other', () => {}); });",
    "import type { Load } from './load';\nconst load = {} as Load;",
    "import { type Load } from './load';\nconst load = {} as Load;",
    "import { load } from './load';\nfunction setup() { load(); return load(); }\nit('x', () => { setup(); });",
    "import { load } from './load';\nexport async function setup<T>(n: T): Promise<void> { load(n); }\nit('x', () => setup(1));",
    "import { load } from './load';\nconst run = () => load();\nconst setup = async (n: number): Promise<void> => { run(); };\nbeforeEach(setup);",
    "import { load } from './load';\nconst setup = function () { load(); };\nit('x', setup);",
    "const { load } = require('./load');\nit('x', () => { load(); });",
    "it('x', async () => { const { load } = await import('./load'); load(); await import('./more'); });",
  ])("[INV-07] credits a suite title without literal text next to %j", (code) => {
    expect(scanTests(`${code}\n${BODY}`).external ?? code.includes("import type")).toBeTruthy();
    expect(registering(code)).toBeUndefined();
    for (const format of FORMATS) {
      expect(attribute(`${code}\n${BODY}`, [[["a", "rejects"]]], format).states).toEqual({ "%s > rejects": "passed" });
    }
  });

  it("[INV-07] names the first place and only in a file that imports another module", () => {
    expect(registering("import { a, b } from './x';\nconst v = a();\nb();\na();")).toEqual({ line: 3, reason: "b of another module may register tests" });
    expect(registering("import './side';")).toEqual({ line: 1, reason: "side-effect import of ./side" });
    expect(registering("import { join } from 'node:path';\njoin('a');")).toBeUndefined();
    expect(registering("shared();")).toBeUndefined();
  });
});

describe("placeholders that name a key", () => {
  it("[INV-07] attributes a title that is only keys, under a suite with literal text, in a file with an import", () => {
    for (const [title, rendered] of [["$name", "a b"], ["$user.id", "3"], ["$method $path", "GET /x"]] as const) {
      credits(`${IMPORT}describe('s', () => { it.each(rows)('${title}', () => { load() }) })`, [[["s", rendered]]], { [`s > ${title}`]: "passed" });
    }
  });

  it("[INV-07] reads the dots after a key as part of the placeholder, as Jest and Vitest do", () => {
    // Jest 29 renders the value without the dot, Vitest 5.1 `undefined`; a row without the key leaves the text as it is.
    for (const rendered of ["greets a", "greets undefined", "greets $name."]) credits("it.each(rows)('greets $name.', () => {})", [[[rendered]]], { "greets $name.": "passed" });
    credits("it.each(rows)('greets $name. Then $b', () => {})", [[["greets a Then c"]]], { "greets $name. Then $b": "passed" });
    credits("it.each(rows)('is $a.$b', () => {})", [[["is xy"]], [["is undefined"]]], { "is $a.$b": "passed" });
    creditsNone("it.each(rows)('greets $name. Then $b', () => {})", [[["greets a Now c"]]]);
  });

  it("[INV-07] attributes the case index of Jest, and lets no literal title take its entry", () => {
    credits("it.each(rows)('case $# is $name', () => {})", [[["case 0 is a"]]], { "case $# is $name": "passed" });
    for (const format of FORMATS) {
      const { states, ambiguous } = attribute("it.skip('case 0', () => {})\nit.each(rows)('case $#', () => {})", [[["case 0"]]], format);
      expect(states).toEqual({});
      expect(ambiguous).toEqual(["case $#", "case 0"]);
    }
  });

  it("[INV-07] keeps an entry two key templates could have produced ambiguous", () => {
    for (const format of FORMATS) {
      const { states, ambiguous } = attribute("it.each(a)('is $name.', () => {})\nit.skip.each(b)('is $user.id', () => {})", [[["is a"]]], format);
      expect(states).toEqual({});
      expect(ambiguous).toEqual(["is $name.", "is $user.id"]);
    }
  });
});

describe("check --report on a Jest report with these titles", () => {
  const directories: string[] = [];
  afterEach(() => {
    for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
  });

  const run = (passedSuite: boolean) => {
    const root = mkdtempSync(join(tmpdir(), "invariantly-open-"));
    directories.push(root);
    writeFileSync(join(root, "invariants.yaml"), `version: 0
rules:
  - id: INV-01
    statement: A command runs once.
    source: Example
    rationale: Prevents double work.
    tests: ["run.test.ts::$commandId $mode > runs the command"]
`);
    writeFileSync(join(root, "run.test.ts"), `import { run } from './run'
describe.each(cases)('$commandId $mode', () => {
  it('runs the command', () => { run() })
  it.each(rows)('accepts %p', () => { run() })
})
`);
    const result = (title: string, status: string, suite = "a.b fast") => ({ ancestorTitles: [suite], title, fullName: `${suite} ${title}`, status });
    writeFileSync(join(root, "jest.json"), JSON.stringify({
      numTotalTests: 3, success: true, testResults: [{
        name: join(root, "run.test.ts"), status: "passed",
        assertionResults: [result("runs the command", passedSuite ? "passed" : "pending"), result('accepts "x"', "passed"),
          ...(passedSuite ? [] : [result("runs the command", "passed", "c.d slow")])],
      }],
    }));
    const cli = fileURLToPath(new URL("../dist/index.js", import.meta.url));
    const { status, stdout } = spawnSync(process.execPath, [cli, "check", "--json", "--report", "jest.json", "--require-execution", "invariants.yaml"], { cwd: root, encoding: "utf8" });
    return { status, output: JSON.parse(stdout) as { links: { execution: string }[]; reports: { entries: number; matched: number }[] } };
  };

  it("[INV-07] [INV-08] shows the linked rule as executed", () => {
    const { status, output } = run(true);
    expect(output.links).toMatchObject([{ execution: "passed" }]);
    expect(status).toBe(0);
  });

  it("[INV-07] [INV-08] does not credit a skipped case with another case's pass", () => {
    const { status, output } = run(false);
    expect(output.links).toMatchObject([{ execution: "unmatchable" }]);
    expect(status).toBe(1);
  });
});
