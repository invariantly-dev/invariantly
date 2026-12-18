import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkFile, compileTemplate, findTests, indexJsTests, matchesPattern, matchRunnerReports, scanTests, TestIndex,
  type Warning,
} from "../src/check.js";
import type { ReportEntry, ReportStatus, RunnerReport } from "../src/report.js";

// Phase 4 of .ai/specs/2026-12-12-check-runner-report.md (Q10): `.each` / `.for` title templates.

const fixtures = fileURLToPath(new URL("./fixtures/each/", import.meta.url));

describe("scanner: .each / .for", () => {
  const corpus = readFileSync(join(fixtures, "scan-corpus.ts.template"), "utf8");
  const before = JSON.parse(readFileSync(join(fixtures, "scan-corpus.before.json"), "utf8")) as unknown;
  const withoutPhase4 = (value: unknown): unknown =>
    JSON.parse(JSON.stringify(value, (key, field: unknown) => (["each", "levels", "floating", "outsideRunner", "blocked", "external"].includes(key) ? undefined : field)));

  it.each([false, true])("[INV-07] changes no scan result but the new each, levels, floating, outsideRunner, blocked and external fields (jsx: %s)", (jsx) => {
    // scan-corpus.before.json is the scanner's output on the corpus before phase 4, written by the 0.0.8 code.
    expect(withoutPhase4(scanTests(corpus, { jsx }))).toEqual(before);
  });

  it("[INV-07] records each on the call that is .each / .for and the template level of every enclosed test", () => {
    const found = findTests(corpus);
    const by = (name: string) => found.find((t) => t.name === name)!;
    expect(by("[INV-01] adds %i and %i")).toMatchObject({ each: true, levels: [{ title: "[INV-01] adds %i and %i", each: true }] });
    expect(by("[INV-02] for %d").each).toBe(true);
    expect(by("[INV-01] plain literal")).not.toHaveProperty("each");
    expect(by("[INV-01] plain literal").levels).toEqual([{ title: "[INV-01] plain literal" }]);
    expect(by("nested $name")).toMatchObject({ kind: "suite", each: true });
    expect(by("deep literal")).not.toHaveProperty("each");
    expect(by("deep literal").levels).toEqual([
      { title: "outer [INV-07]" }, { title: "nested $name", each: true }, { title: "deep literal" },
    ]);
    expect(by("deep for %#").levels.at(-1)).toEqual({ title: "deep for %#", each: true });
    expect(by("under dynamic").levels).toEqual([{ title: "outer [INV-07]" }, {}, { title: "under dynamic" }]);
    // Issue #182: a whole template literal keeps its literal text (never as a `title`, which only a literal has).
    expect(by("[INV-06] template ${…}").levels).toEqual([{ template: ["[INV-06] template ", ""] }]);
  });
});

describe("title templates", () => {
  it.each([
    ["%s", ["", ""]],
    ["adds %i and %d", ["adds ", " and ", ""]],
    ["%f %j %o %O %# done", ["", " ", " ", " ", " ", " done"]],
    ["100%% of %s", ["100% of ", ""]],
    ["case $name ok", ["case ", " ok"]],
    ["$user.address.city lives", ["", " lives"]],
    ["costs $5 or %x or %", ["costs $5 or %x or %"]],
    ["dot after $name.", ["dot after ", "."]],
  ])("[INV-07] compiles %j strictly to its literal parts", (template, parts) => {
    expect(compileTemplate(template, true)).toEqual(parts);
  });

  it("[INV-07] reads every possible placeholder when ruling entries out", () => {
    expect(compileTemplate("costs $5 or %x or %", false)).toEqual(["costs ", " or ", " or %"]);
    expect(compileTemplate("dot after $name.", false)).toEqual(["dot after ", ""]);
    // vitest 5.1 renders `100%% of %s` with the case `x` as `100% x of undefined`: the generous pattern must fit it.
    expect(compileTemplate("100%% of %s", false)).toEqual(["100%", " of ", ""]);
    expect(matchesPattern("100% x of undefined", compileTemplate("100%% of %s", false), 0)).toBe(true);
    expect(compileTemplate("für $größe.wert ok", false)).toEqual(["für ", " ok"]);
    expect(compileTemplate("für $größe.wert ok", true)).toEqual(["für ", " ok"]);
  });

  it.each([
    ["adds %i", "adds 1", true],
    ["adds %i", "adds ", false],
    ["adds %i", "adds", false],
    ["adds %i", "add 1", false],
    ["%s and %s", "a and b", true],
    ["%s and %s", " and b", false],
    ["%s%s", "ab", true],
    ["%s%s", "a", false],
    ["100%% of %s", "100% of x", true],
    ["100%% of %s", "100%% of x", false],
    ["regex .*+?^${}()|[]\\ chars %s", "regex .*+?^${}()|[]\\ chars 1", true],
    ["regex .*+?^${}()|[]\\ chars %s", "regex anything chars 1", false],
    ["same title", "same title", true],
    ["same title", "same titles", false],
    ["a %s a", "a a", false],
    ["a %s a", "a b a", true],
  ])("[INV-07] matches %j against %j: %s (each placeholder one or more characters)", (template, title, expected) => {
    expect(matchesPattern(title, compileTemplate(template, true), 1)).toBe(expected);
  });

  it("[INV-07] matches a long adversarial title without backtracking", () => {
    // A regular expression `^a.+a.+…a{1000}b.+a$` would backtrack through every split of the title.
    const pattern = compileTemplate("a%s".repeat(64) + "a".repeat(1000) + "b%sa", true);
    const title = "a".repeat(4_000_000);
    const started = performance.now();
    expect(matchesPattern(title, pattern, 1)).toBe(false);
    expect(matchesPattern(title + "b", compileTemplate("%s".repeat(200) + "b", true), 1)).toBe(true);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

// ---------------------------------------------------------------------------
// Attribution of report entries, on the scan of one file.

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
        ? { kind: "json", file: FILE, title: titles.join(" > "), titles, status }
        : { kind: "junit", classname: FILE, title: titles.join(" > "), status }),
    ],
  };
  const result = matchRunnerReports([report], "/repo", [], index, [FILE], [], (warning) => warnings.push(warning));
  const states = Object.fromEntries([...result.states].map(([test, status]) => [test.ref.slice(FILE.length + 2), status]));
  const ambiguous = [...result.ambiguous].map((test) => test.ref.slice(FILE.length + 2)).sort();
  return { states, ambiguous, summary: result.summaries[0]!, warnings };
}

describe("attributing report entries to .each tests", () => {
  it.each(["json", "junit"] as const)("[INV-07] attributes the expansions of the placeholders s, i and name (%s)", (format) => {
    const source = [
      'it.each(["a b", "c"])("greets %s", () => {});',
      'it.each([[1, 2]])("adds %i to %i", () => {});',
      'it.each([{ name: "x", user: { id: 1 } }])("case $name of $user.id", () => {});',
    ].join("\n");
    const { states, summary } = attribute(source, [
      [["greets a b"]], [["greets c"], "failed"], [["adds 1 to 2"]], [["case x of 1"]], [["greets "]],
    ], format);
    expect(states).toEqual({ "greets %s": "passed", "adds %i to %i": "passed", "case $name of $user.id": "passed" });
    expect(summary.matched).toBe(4 + (format === "json" ? 1 : 0));
  });

  it("[INV-07] reads %% as a literal %", () => {
    const { states } = attribute('it.each([1])("100%% of %s", () => {});', [[["100%% of 1"]]]);
    expect(states).toEqual({});
    expect(attribute('it.each([1])("100%% of %s", () => {});', [[["100% of 1"]]]).states).toEqual({ "100%% of %s": "passed" });
  });

  it("[INV-07] attributes nothing when two scanned templates match the entry", () => {
    const source = 'it.each([1])("adds %i", () => {});\nit.each(["1"])("adds %s", () => {});\nit.each([2])("subtracts %i", () => {});';
    const { states, ambiguous, summary, warnings } = attribute(source, [[["adds 1"]], [["subtracts 2"]]]);
    expect(states).toEqual({ "subtracts %i": "passed" });
    expect(ambiguous).toEqual(["adds %i", "adds %s"]);
    expect(summary.ambiguous).toBe(1);
    expect(warnings.map(({ code }) => code)).toContain("report-entry-ambiguous");
  });

  it("[INV-07] gives no literal title an entry a template in the same file could also have produced (external review of 0.0.9)", () => {
    // Amended 2026-12-13: a literal title no longer always wins. `adds %i` can render `adds 1`, so either test could
    // have produced the entry: it is ambiguous and supplies no evidence to either.
    const source = 'it("adds 1", () => {});\nit.each([2, 3])("adds %i", () => {});';
    for (const format of ["json", "junit"] as const) {
      const { states, ambiguous, summary, warnings } = attribute(source, [[["adds 1"], "skipped"], [["adds 2"]]], format);
      expect(states).toEqual({ "adds %i": "passed" });
      expect(ambiguous).toEqual(["adds %i", "adds 1"]);
      expect(summary.ambiguous).toBe(1);
      expect(warnings).toEqual([{
        code: "report-entry-ambiguous", path: "report",
        message: `report: ambiguous report entry "${FILE}" :: "adds 1" (could be any of ${FILE}:1, ${FILE}:2)`,
      }]);
    }
  });

  it.each([
    ["a template with other literal text", 'it.each([2, 3])("subtracts %i", () => {});'],
    ["a template in another suite chain", 'describe("other", () => { it.each([2, 3])("adds %i", () => {}); });'],
    ["a template with more literal text", 'it.each([2, 3])("adds 1 and %i", () => {});'],
    ["a plain literal test", 'it("smoke", () => {});'],
  ])("[INV-07] still attributes a literal title when nothing else in the file can produce it: %s", (_label, other) => {
    const source = `it("adds 1", () => {});\n${other}`;
    for (const format of ["json", "junit"] as const) {
      const { states, ambiguous, warnings } = attribute(source, [[["adds 1"], "skipped"]], format);
      expect(states).toEqual({ "adds 1": "skipped" });
      expect(ambiguous).toEqual([]);
      expect(warnings).toEqual([]);
    }
  });

  it.each([
    ["a loop", 'for (const x of xs) { it("adds 1", () => {}); }'],
    ["a helper", 'function helper() { it("adds 1", () => {}); }\nhelper();'],
    ["an arrow expression", 'xs.forEach((x) => it("adds 1", () => {}));'],
  ])("[INV-07] attributes its own entry to a floating literal test alone in its file, in %s (never ambiguous with itself)", (_label, source) => {
    for (const format of ["json", "junit"] as const) {
      const { states, ambiguous, warnings } = attribute(source, [[["adds 1"]]], format);
      expect(states).toEqual({ "adds 1": "passed" });
      expect(ambiguous).toEqual([]);
      expect(warnings).toEqual([]);
    }
  });

  it.each([
    ["a test with an unreadable title", 'it(name, () => {});'],
    ["a test whose title is not a whole literal", 'it("adds " + n, () => {});'],
    ["a floating test in a helper", 'function helper(t) { it(t, () => {}); }'],
    ["a floating template in a loop", 'for (const x of xs) { it.each([1])("adds %i", () => {}); }'],
  ])("[INV-07] gives no literal title an entry %s could also have produced", (_label, other) => {
    const source = `it("adds 1", () => {});\n${other}`;
    for (const format of ["json", "junit"] as const) {
      const { states, warnings } = attribute(source, [[["adds 1"]]], format);
      expect(states).toEqual({});
      expect(warnings.map(({ code }) => code)).toEqual(["report-entry-ambiguous"]);
      expect(warnings[0]!.message).toContain(`(could be any of ${FILE}:1, ${FILE}:2)`);
    }
  });

  it("[INV-07] gives no literal title an entry a template could also have produced in a file blocked by rule A or B", () => {
    for (const blocker of ["const run = it;", 'const v = await import(name);', "globalThis.it;"]) {
      const source = `${blocker}\nit("adds 1", () => {});\nit.each([2, 3])("adds %i", () => {});`;
      expect(scanTests(source).blocked).toBeDefined();
      for (const format of ["json", "junit"] as const) {
        const { states, ambiguous } = attribute(source, [[["adds 1"], "skipped"], [["adds 2"]]], format);
        // A blocked file attributes no template, and the literal test does not take the entry either.
        expect(states).toEqual({});
        expect(ambiguous).toEqual(["adds %i", "adds 1"]);
      }
      // A literal title no template there fits is attributed as before.
      expect(attribute(`${blocker}\nit("adds 1", () => {});\nit.each([2])("subtracts %i", () => {});`, [[["adds 1"]]]).states).toEqual({ "adds 1": "passed" });
    }
  });

  it("[INV-07] attributes plain tests inside a parameterised suite (describe.each)", () => {
    const source = 'describe.each(["eur", "usd"])("ships in %s", () => {\n  it("rejects unpaid", () => {});\n  it("accepts paid", () => {});\n});';
    const { states } = attribute(source, [
      [["ships in eur", "rejects unpaid"], "failed"], [["ships in usd", "rejects unpaid"]], [["ships in eur", "accepts paid"], "skipped"],
    ]);
    expect(states).toEqual({ "ships in %s > rejects unpaid": "passed", "ships in %s > accepts paid": "skipped" });
  });

  it("[INV-07] attributes the several entries of an .each title with no placeholder", () => {
    const { states, summary } = attribute('it.each([1, 2, 3])("same title", () => {});', [
      [["same title"], "skipped"], [["same title"]], [["same title"], "skipped"],
    ]);
    expect(states).toEqual({ "same title": "passed" });
    expect(summary.matched).toBe(4);
  });

  it("[INV-07] matches regular-expression metacharacters in a title literally", () => {
    const source = 'it.each([1])("costs .* (+?) [x] ^$ | \\\\ %s", () => {});';
    expect(attribute(source, [[["costs anything (+?) [x] ^$ | \\ 1"]]]).states).toEqual({});
    expect(attribute(source, [[["costs .* (+?) [x] ^$ | \\ 1"]]]).states).toEqual({ "costs .* (+?) [x] ^$ | \\ %s": "passed" });
  });

  it("[INV-07] respects the suite chain: a template never matches an entry of another suite or depth", () => {
    const source = [
      'describe("A", () => {',
      '  it.each([1])("%s", () => {});',
      '  describe("B", () => { it(dynamic, () => {}); });',
      "});",
      'describe("C", () => { it("x", () => {}); });',
    ].join("\n");
    for (const format of ["json", "junit"] as const) {
      // An entry under A > B (from the test whose title the scan cannot read) and one under C (unscanned).
      expect(attribute(source, [[["A", "B", "x"]], [["C", "y"]]], format).states).toEqual({});
      expect(attribute(source, [[["A", "1"]]], format).states).toEqual({ "A > %s": "passed" });
    }
  });

  it("[INV-07] attributes an entry of a nested template by its levels, and nothing when only the joined title is known", () => {
    const source = 'describe("A", () => {\n  it.each([1])("%s", () => {});\n  describe("B", () => { it.each([1])("y %s", () => {}); });\n});';
    expect(attribute(source, [[["A", "B", "y 1"]]]).states).toEqual({ "A > B > y %s": "passed" });
    // JUnit gives `A > B > y 1` only; `A > %s` could have produced it too, so no evidence.
    const junit = attribute(source, [[["A", "B", "y 1"]]], "junit");
    expect(junit.states).toEqual({});
    expect(junit.ambiguous).toEqual(["A > %s", "A > B > y %s"]);
  });

  it("[INV-07] attributes nothing when a test whose title the scan cannot read could have produced the entry", () => {
    const source = 'it.each([1])("adds %i", () => {});\nit(`adds ${2}`, () => {});';
    const { states, ambiguous } = attribute(source, [[["adds 1"]], [["adds 2"]]]);
    expect(states).toEqual({});
    expect(ambiguous).toEqual(["adds %i"]);
  });

  it("[INV-07] attributes nothing when a placeholder the strict pattern does not know could have produced the entry", () => {
    // `x %$` is no documented placeholder, but vitest might expand it: `x 1` could come from either test.
    const source = 'it.each([1])("x %i", () => {});\nit.each([1])("x %$", () => {});';
    expect(attribute(source, [[["x 1"]]]).states).toEqual({});
  });

  it("[INV-07] attributes nothing when a %% template, as vitest 5.1 renders it, could have produced the entry", () => {
    // `rate %% %s` with the case `5` is rendered `rate % 5 undefined`, which `rate %i` also fits.
    const source = 'it.each([1])("rate %i", () => {});\nit.each(["5"])("rate %% %s", () => {});';
    expect(attribute(source, [[["rate % 5 undefined"]]]).states).toEqual({});
  });

  it("[INV-07] records titles that are not the whole argument as unknown, and helper-function tests as floating", () => {
    const scan = scanTests([
      'it("adds " + n, () => {});',
      'function shared() { it("in helper", () => {}); }',
      'const arrow = () => it("in arrow", () => {});',
      'describe("x", () => { it("in callback", () => {}); for (const n of [1]) { it("in loop", () => {}); } });',
    ].join("\n"));
    const by = (name: string) => scan.tests.find((t) => t.name === name)!;
    expect(by("adds ")).toMatchObject({ titles: ["adds "], levels: [{}] });
    expect(by("adds ")).not.toHaveProperty("floating");
    expect(by("in helper").floating).toBe(true);
    expect(by("in arrow").floating).toBe(true);
    expect(by("in callback")).not.toHaveProperty("floating");
    expect(by("in loop").floating).toBe(true);
  });

  it("[INV-07] attributes nothing when a concatenated title could have produced the entry", () => {
    const source = 'it.skipIf(env).each([1, 2])("adds %i", () => {});\nfor (const n of [1, 2]) it("adds " + n, () => {});';
    for (const format of ["json", "junit"] as const) {
      const { states, ambiguous } = attribute(source, [[["adds 1"]], [["adds 2"]]], format);
      expect(states).toEqual({});
      expect(ambiguous).toEqual(["adds ", "adds %i"]);
    }
  });

  it("[INV-07] attributes nothing when a test in a shared helper, run under an outer suite, could have produced the entry", () => {
    for (const helper of ['function shared() { it("returns 1", () => {}); }', 'const shared = () => it("returns 1", () => {});']) {
      const source = helper + '\ndescribe("x", () => { shared(); it.skipIf(env).each([1])("returns %i", () => {}); });';
      expect(attribute(source, [[["x", "returns 1"]]]).states).toEqual({});
      expect(attribute(source, [[["x", "returns 1"]]], "junit").states).toEqual({});
      // An entry the helper cannot have produced is still attributed.
      expect(attribute(source, [[["x", "returns 2"]]]).states).toEqual({ "x > returns %i": "passed" });
    }
  });

  it("[INV-07] keeps a literal test and an .each test with the same title ambiguous", () => {
    const source = 'it.skipIf(env)("same", () => {});\nit.each([1])("same", () => {});';
    for (const format of ["json", "junit"] as const) {
      const { states, ambiguous } = attribute(source, [[["same"]]], format);
      expect(states).toEqual({});
      expect(ambiguous).toEqual(["same", "same"]);
    }
  });

  it("[INV-07] attributes nothing when a $ variable built with %# could have produced the entry", () => {
    // vitest 5.1 replaces %# by the case index before reading variables: `x $%#` + ["hello"] renders `x hello`.
    expect(attribute('it.each(["hello"])("x $%#", () => {});\nit.each(["a"])("x %s", () => {});', [[["x hello"]]]).states).toEqual({});
    expect(attribute('it.each([{ a: 1 }])("when $a%#b", () => {});\nit.each(["a"])("when %s", () => {});', [[["when undefined"]]]).states).toEqual({});
  });

  it.each([
    ["an arrow helper with a parenthesised body", 'const shared = () => (it("returns 1", () => {}));'],
    ["an arrow helper with a conditional body", 'const shared = (ok) => ok ? it("returns 1", () => {}) : null;'],
    ["an arrow helper with a logical body", 'const shared = (ok) => ok && it("returns 1", () => {});'],
    ["an array of tests", 'const shared = () => [it("returns 1", () => {})];'],
    ["an immediately invoked function", '(function () { it("returns 1", () => {}); })();'],
  ])("[INV-07] treats a test in %s as possibly under unseen suites", (_label, helper) => {
    const source = helper + '\ndescribe("x", () => { it.skipIf(env).each([1])("returns %i", () => {}); });';
    expect(attribute(source, [[["x", "returns 1"]]]).states).toEqual({});
    expect(attribute(source, [[["x", "returns 1"]]], "junit").states).toEqual({});
  });

  // Rules A, B and C (review round 3): the runner used as a value, dynamic access to it, imports.
  const RUNNER_IMPORT = 'import { describe, it, test } from "vitest";\n';
  const EMPTY = 'it.each([] as string[])("handles %s", () => {});';
  const blockedIn = (source: string, entry: string[]) => {
    expect(scanTests(source).blocked).toBeDefined();
    expect(attribute(source, [[entry]]).states).toEqual({});
    expect(attribute(source, [[entry]], "junit").states).toEqual({});
  };

  it.each([
    ["1 object shorthand", 'const o = { it }; o.it("handles a", () => {});'],
    ["2 Reflect.apply", 'Reflect.apply(it, null, ["handles a", () => {}]);'],
    ["3 element access", '[it][0]("handles a", () => {});'],
    ["4 passed to a helper", 'function make(run: typeof it) { run("handles a", () => {}); } make(it);'],
    ["5 dynamic import of the runner", '(await import("vitest")).it("handles a", () => {});'],
    ["6 dynamic namespace", 'const V = await import("vitest"); V.test("handles a", () => {});'],
    ["7 returned from a callback", 'const run = [1].map(() => it)[0]!; run("handles a", () => {});'],
  ])("[INV-07] blocks the round 3 decoy %s, with and without a runner import", (_label, decoy) => {
    for (const prefix of ["", RUNNER_IMPORT]) blockedIn(prefix + decoy + "\n" + EMPTY, ["handles a"]);
  });

  it("[INV-07] blocks the round 3 decoy 8: a side-effect import next to a template without literal text", () => {
    for (const prefix of ["", RUNNER_IMPORT]) {
      const source = prefix + 'import "./side.js";\nit.each([] as string[])("%s", () => {});';
      expect(scanTests(source).external).toEqual({ line: prefix ? 2 : 1, module: "./side.js" });
      expect(attribute(source, [[["anything"]]]).states).toEqual({});
      expect(attribute(source, [[["anything"]]], "junit").states).toEqual({});
    }
  });

  it.each([
    ["test.call", 'test.call(null, "adds 1", () => {});'],
    ["test.apply", 'test.apply(null, ["adds 1", () => {}]);'],
    ["test.skip.call", 'test.skip.call(null, "adds 1", () => {});'],
    ["test.extend", 'const myTest = test.extend({});\nmyTest("adds 1", () => {});'],
    ["an assigned alias", 'const check = test;\ncheck("adds 1", () => {});'],
    ["an import alias", 'import { test as check } from "vitest";\ncheck("adds 1", () => {});'],
    ["a vitest namespace", 'import * as v from "vitest";\nv.it("adds 1", () => {});'],
    ["globalThis", 'const { test: t } = globalThis;\nt("adds 1", () => {});'],
    ["import.meta.vitest", 'const { it: t } = import.meta.vitest!;\nt("adds 1", () => {});'],
    ["a computed CommonJS require", 'const v = require(name);\nv.it("adds 1", () => {});'],
    ["an optional call", 'it?.("adds 1", () => {});'],
    ["a parenthesised callee", '(it)("adds 1", () => {});'],
    ["a comma expression", '(0, it)("adds 1", () => {});'],
    ["a computed member", 'it["only"]("adds 1", () => {});'],
    ["a spread argument list", 'it(...["adds 1", () => {}]);'],
    ["a tagged-template table", 'it.each`a ${1}`("adds $a", () => {});'],
    ["a property outside the test API", 'test.slice(0, 1);'],
  ])("[INV-07] blocks template attribution in a file that uses %s", (_label, other) => {
    blockedIn(other + '\nit.skipIf(env).each([1])("adds %i", () => {});', ["adds 1"]);
  });

  it("[INV-07] rule A: in a file importing the runner, only the imported names are runner bindings", () => {
    // Positive control: `test` and `suite` are ordinary locals when the file imports only `it` and `describe`.
    const source = [
      'import { describe, it } from "vitest";',
      'const cases = ["a", "b"];',
      'for (const test of cases) console.log(test);',
      'const label = (suite: string) => suite.trim();',
      'describe("x", () => { it.each([1])("adds %i", () => {}); });',
    ].join("\n");
    expect(scanTests(source).blocked).toBeUndefined();
    expect(attribute(source, [[["x", "adds 1"]]]).states).toEqual({ "x > adds %i": "passed" });
    expect(attribute(source, [[["x", "adds 1"]]], "junit").states).toEqual({ "x > adds %i": "passed" });
    // An imported `test` used as a value blocks, and so does a local that shadows it (no scope tracking).
    blockedIn('import { it, test } from "vitest";\nconst run = test;\nit.each([1])("adds %i", () => {});', ["adds 1"]);
    blockedIn('import { it, test } from "vitest";\n[1].map((test) => test);\nit.each([1])("adds %i", () => {});', ["adds 1"]);
  });

  it("[INV-07] rule A: a call through a runner name the file does not import is not a competitor", () => {
    const source = 'import { it } from "vitest";\nconst refs = [{ ref: "x" }].map((test) => test.ref.slice(2));\nit.each([1])("adds %i", () => {});';
    // Since the external review of 0.0.9, `test.ref.slice(…)` is not read as a test call at all (it was read as one
    // the file does not import, `outsideRunner`); either way it is no competitor.
    expect(scanTests(source).tests.map((t) => t.name)).toEqual(["adds %i"]);
    const unimported = 'import { it } from "vitest";\ntest.skip("other", () => {});\nit.each([1])("adds %i", () => {});';
    expect(scanTests(unimported).tests.find((t) => t.name === "other")).toMatchObject({ outsideRunner: true });
    expect(attribute(source, [[["adds 1"]]]).states).toEqual({ "adds %i": "passed" });
  });

  it("[INV-07] rule A: in globals mode (no runner import) the fixed names are runner bindings", () => {
    blockedIn('const run = test;\nit.each([1])("adds %i", () => {});', ["adds 1"]);
    blockedIn('for (const test of ["a"]) console.log(test);\nit.each([1])("adds %i", () => {});', ["adds 1"]);
  });

  it("[INV-07] rules A and B: an ordinary file with direct calls and static imports is still attributed", () => {
    const source = [
      'import { describe, expect, it, vi } from "vitest";',
      'import { readFileSync } from "node:fs";',
      'import { helper } from "./helper.js";',
      'const data = await import("./data.js");',
      'const spy = vi.fn();',
      'describe("x", () => {',
      '  it("plain", () => { expect(helper(data)).toEqual(expect.any(String)); });',
      '  it.skip("later", () => {});',
      '  it.each([1])("adds %i", (n) => { expect(n).toBe(1); });',
      '  describe.for([1])("group %i", () => { it("inside", () => {}); });',
      '});',
    ].join("\n");
    expect(scanTests(source).blocked).toBeUndefined();
    expect(scanTests(source).external).toEqual({ line: 3, module: "./helper.js" });
    for (const format of ["json", "junit"] as const) {
      expect(attribute(source, [[["x", "adds 1"]], [["x", "group 1", "inside"]]], format).states)
        .toEqual({ "x > adds %i": "passed", "x > group %i > inside": "passed" });
    }
  });

  it.each([
    ["an imported helper", 'import { shared } from "./shared.js";\nshared();'],
    ["an imported fixture", 'import { myTest } from "./fixtures.js";\nmyTest("returns 1", () => {});'],
    ["a side-effect import", 'import "./side.js";'],
  ])("[INV-07] rule C: keeps a template without literal text unmatchable in a file with %s", (_label, other) => {
    for (const [template, entry] of [["%s", ["returns 1"]], ["$name", ["returns 1"]], ["[%i]", ["[1]"]]] as const) {
      const source = other + `\nit.each([{ name: "a" }])("${template}", () => {});`;
      expect(attribute(source, [[[...entry]]]).states).toEqual({});
      expect(attribute(source, [[[...entry]]], "junit").states).toEqual({});
    }
    // A level the template relies on is literal-free even under a literal suite title.
    const nested = other + '\ndescribe("x", () => { it.each([1])("%s", () => {}); });';
    expect(attribute(nested, [[["x", "1"]]]).states).toEqual({});
    // So is a describe.each level with only a placeholder, above a literal test title.
    const suiteEach = other + '\ndescribe.each([1])("%s", () => { it("returns", () => {}); });';
    expect(attribute(suiteEach, [[["1", "returns"]]]).states).toEqual({});
  });

  it.each([
    ["an imported helper", 'import { shared } from "./shared.js";\nshared();'],
    ["an imported fixture", 'import { myTest } from "./fixtures.js";\nmyTest("returns 1", () => {});'],
    ["a side-effect import", 'import "./side.js";'],
  ])("[INV-07] rule C: still attributes a template with literal text in a file with %s (documented limit)", (_label, other) => {
    const source = other + '\nit.each([1])("returns %i", () => {});';
    expect(attribute(source, [[["returns 1"]]]).states).toEqual({ "returns %i": "passed" });
    expect(attribute(source, [[["returns 1"]]], "junit").states).toEqual({ "returns %i": "passed" });
  });

  it("[INV-07] rule C: attributes a template without literal text when the file imports only the runner and built-ins", () => {
    const source = 'import { it } from "vitest";\nimport { join } from "path";\nimport type { X } from "./types.js";\nit.each([1])("%s", () => {});';
    expect(scanTests(source).external).toBeUndefined();
    expect(attribute(source, [[["1"]]]).states).toEqual({ "%s": "passed" });
  });

  it("[INV-07] leaves a template with a positional $0 placeholder unmatched (not in the documented list)", () => {
    // vitest 5.1 renders `adds %i ($0)` with the case [1] as `adds 1 (1)`; `$0` is no documented placeholder.
    expect(compileTemplate("adds %i ($0)", true)).toEqual(["adds ", " ($0)"]);
    expect(attribute('it.each([[1]])("adds %i ($0)", () => {});', [[["adds 1 (1)"]]]).states).toEqual({});
  });

  it("[INV-07] does not read an object or type key named test as the runner", () => {
    const source = 'const pick = (link: { id: string; test: string }) => link.test;\nconst row = { test: 1 };\nit.each([1])("adds %i", () => {});';
    expect(scanTests(source).blocked).toBeUndefined();
    expect(attribute(source, [[["adds 1"]]]).states).toEqual({ "adds %i": "passed" });
  });


  it("[INV-07] attributes nothing when a case value merges with the template's text only after Unicode NFC", () => {
    // `e%s` with a combining acute accent renders `e\u0301`, which NFC turns into `é`, what `%s` with `é` renders.
    const source = 'it.each(["\\u0301"])("e%s", () => {});\nit.skipIf(env).each(["é"])("%s", () => {});';
    expect(attribute(source, [[["e\u0301"]]]).states).toEqual({});
    expect(attribute(source, [[["é"], "skipped"]]).states).toEqual({ "%s": "skipped" });
  });

  it("[INV-07] [INV-23] matches a long adversarial report title quickly", () => {
    const source = 'it.each([1])("' + "a %s ".repeat(40) + 'b %s end", () => {});';
    const title = "a ".repeat(500_000) + "end";
    const started = performance.now();
    const { states } = attribute(source, Array.from({ length: 20 }, () => [[title]] as Entry), "junit");
    expect(states).toEqual({});
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

// ---------------------------------------------------------------------------
// The execution of a linked .each test, through `checkFile`.

const schema = JSON.parse(readFileSync(new URL("../schema/invariants.v0.schema.json", import.meta.url), "utf8")) as object;
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

async function check(source: string, reports: Record<string, Entry[]>, tests?: string[]) {
  const root = mkdtempSync(join(tmpdir(), "invariantly-each-"));
  directories.push(root);
  const file = join(root, "invariants.yaml");
  writeFileSync(file, "version: 0\nrules:\n  - id: INV-01\n    statement: An order is paid before shipment.\n    source: Example\n    rationale: Prevents unpaid shipments.\n"
    + (tests ? `    tests:\n${tests.map((test) => `      - ${JSON.stringify(test)}\n`).join("")}` : ""));
  writeFileSync(join(root, FILE), source);
  const runnerReports = Object.entries(reports).map(([path, entries]): RunnerReport => path.endsWith(".xml")
    ? {
      path, format: "junit",
      entries: entries.map(([titles, status = "passed"]): ReportEntry => ({ kind: "junit", classname: FILE, title: titles.join(" > "), status })),
    }
    : {
      path, format: "vitest-json",
      entries: [{ kind: "json", file: FILE }, ...entries.map(([titles, status = "passed"]): ReportEntry =>
        ({ kind: "json", file: FILE, title: titles.join(" > "), titles, status }))],
    });
  return checkFile(file, schema, { runnerReports: { reports: runnerReports, roots: [] } });
}

describe("execution of a literal test next to a template that renders its title (external review of 0.0.9)", () => {
  // The reviewer's reproduction, run with real vitest 5.1.2: the report holds `refund 1: skipped` (the literal test),
  // `refund 1: passed` and `refund 2: passed` (the .each cases). 0.0.8 and 0.0.9 said the link passed.
  const source = [
    'import { it, expect } from "vitest";',
    "const disabled = true;",
    'it.skipIf(disabled)("refund 1", () => { expect(false).toBe(true); });',
    'it.each([1, 2])("refund %i", (n) => expect(n).toBeGreaterThan(0));',
  ].join("\n") + "\n";
  const entries: Entry[] = [[["refund 1"], "skipped"], [["refund 1"]], [["refund 2"]]];

  it.each(["a.json", "a.xml"])("[INV-07] [INV-08] leaves the literal link unmatchable, not passed, with the ambiguity named (%s)", async (report) => {
    const result = await check(source, { [report]: entries }, [`${FILE}::refund 1`]);
    expect(result.links).toMatchObject([{ id: "INV-01", line: 3, test: "refund 1", via: "registry", execution: "unmatchable" }]);
    expect(result.ruleFacts).toEqual([{ id: "INV-01", path: "/rules/0", linked: true, executed: "unknown" }]);
    expect(result.notExecuted).toEqual([]);
    expect(result.ok).toBe(true);
    // The JSON report's file record counts as a matched entry too.
    expect(result.reports).toMatchObject([{ path: report, matched: report.endsWith(".json") ? 2 : 1, ambiguous: 2 }]);
    // One warning for the collision, with the number of entries (external review of 0.0.10, fix 2).
    const message = `${report}: ambiguous report entry "${FILE}" :: "refund 1" (2 entries; could be any of ${FILE}:3, ${FILE}:4)`;
    expect(result.warnings.map(({ code, message }) => ({ code, message }))).toEqual([
      { code: "report-entry-ambiguous", message },
      { code: "report-test-unmatchable", message: `INV-01: linked test cannot be matched to report entries: ${FILE}::refund 1` },
      { code: "rules-not-approved", message: "1 of 1 rules are not approved yet (proposed 1, to-confirm 0)" },
    ]);
  });

  it.each(["a.json", "a.xml"])("[INV-07] [INV-08] control: with an unrelated test instead of the template, the literal link is skipped and the rule not executed (%s)", async (report) => {
    const control = source.replace('it.each([1, 2])("refund %i", (n) => expect(n).toBeGreaterThan(0));', 'it("smoke", () => {});');
    const result = await check(control, { [report]: [[["refund 1"], "skipped"], [["smoke"]]] }, [`${FILE}::refund 1`]);
    expect(result.links).toMatchObject([{ execution: "skipped" }]);
    expect(result.ruleFacts).toMatchObject([{ executed: "no" }]);
    expect(result.notExecuted).toEqual([{ id: "INV-01", path: "/rules/0" }]);
    expect(result.ok).toBe(false);
    expect(result.warnings.map(({ code }) => code)).toEqual(["rules-not-approved"]);
  });
});

describe("report warnings (external review of 0.0.10)", () => {
  it.each(["json", "junit"] as const)("[INV-07] names the first five unmatched entries, escaped and cut, and counts the rest (%s)", (format) => {
    const long = "y".repeat(300);
    const { warnings } = attribute('it("adds 1", () => {});', [
      [["one \u0007 bell"]], [["two \u009b csi \u202e rlo"]], [["three \"quoted\""]], [[long]], [["five"]], [["six"]], [["seven"]],
    ], format);
    expect(warnings).toEqual([{
      code: "report-entries-unmatched", path: "report",
      message: `report: 7 unmatched report entries: "${FILE}" :: "one \\u0007 bell", "${FILE}" :: "two \\u009b csi \\u202e rlo", `
        + `"${FILE}" :: "three \\"quoted\\"", "${FILE}" :: "${"y".repeat(120)}…${"y".repeat(40)}", "${FILE}" :: "five" and 2 more`,
    }]);
  });

  it("[INV-07] names an unmatched entry without more", () => {
    const { warnings } = attribute('it("adds 1", () => {});', [[["other"]]]);
    expect(warnings.map(({ message }) => message)).toEqual([`report: 1 unmatched report entries: "${FILE}" :: "other"`]);
  });

  const surplus = (statuses: ReportStatus[], records: number[], format: "json" | "junit" = "json") => {
    const index = new TestIndex();
    const scan = scanTests('it.skipIf(off)("refund 1", () => {});');
    indexJsTests(index, FILE, scan.tests, scan);
    const warnings: Warning[] = [];
    const entries = statuses.map((status, i): ReportEntry => format === "json"
      ? { kind: "json", file: FILE, title: "refund 1", titles: ["refund 1"], status, record: records[i]! }
      : { kind: "junit", classname: FILE, title: "refund 1", status, record: records[i]! });
    const result = matchRunnerReports([{ path: "report", format: format === "json" ? "vitest-json" : "junit", entries }],
      "/repo", [], index, [FILE], [], (warning) => warnings.push(warning));
    return { states: [...result.states.values()], ambiguous: result.ambiguous.size, warnings: warnings.map(({ code }) => code) };
  };

  it.each(["json", "junit"] as const)("[INV-07] makes a mixed surplus group of one file record ambiguous, never one spread over two records (%s)", (format) => {
    expect(surplus(["skipped", "passed"], [0, 0], format)).toEqual({ states: [], ambiguous: 1, warnings: ["report-entry-ambiguous"] });
    expect(surplus(["skipped", "failed"], [0, 0], format)).toEqual({ states: [], ambiguous: 1, warnings: ["report-entry-ambiguous"] });
    expect(surplus(["skipped", "passed"], [0, 1], format)).toEqual({ states: ["passed"], ambiguous: 0, warnings: [] });
    // Every entry ran: the evidence stays. Every entry skipped: it stays skipped.
    expect(surplus(["passed", "failed"], [0, 0], format)).toEqual({ states: ["passed"], ambiguous: 0, warnings: [] });
    expect(surplus(["skipped", "skipped"], [0, 0], format)).toEqual({ states: ["skipped"], ambiguous: 0, warnings: [] });
  });

  it("[INV-07] counts a JUnit <error> as executed in a surplus group", () => {
    expect(surplus(["passed", "error"], [0, 0], "junit")).toEqual({ states: ["passed"], ambiguous: 0, warnings: [] });
    expect(surplus(["skipped", "error"], [0, 0], "junit")).toEqual({ states: [], ambiguous: 1, warnings: ["report-entry-ambiguous"] });
  });
});

describe("execution of a linked .each test", () => {
  const source = 'it.each([1, 2, 3])("[INV-01] ships order %i", () => {});\n';

  it("[INV-07] [INV-08] counts one executed parameter for the linked test", async () => {
    const result = await check(source, { "a.json": [[["[INV-01] ships order 1"], "skipped"], [["[INV-01] ships order 2"]]] });
    expect(result.links).toMatchObject([{ execution: "passed" }]);
    expect(result.ruleFacts).toEqual([{ id: "INV-01", path: "/rules/0", linked: true, executed: "yes" }]);
    expect(result.ok).toBe(true);
  });

  it("[INV-07] [INV-08] keeps only skipped parameters not executed", async () => {
    const result = await check(source, { "a.json": [[["[INV-01] ships order 1"], "skipped"]] });
    expect(result.links).toMatchObject([{ execution: "skipped" }]);
    expect(result.notExecuted).toEqual([{ id: "INV-01", path: "/rules/0" }]);
    expect(result.ok).toBe(false);
  });

  it("[INV-07] [INV-08] leaves a template no entry matches unmatchable, never absent", async () => {
    const result = await check(source + 'it("other", () => {});\n', { "a.json": [[["other"]]] });
    expect(result.links).toMatchObject([{ execution: "unmatchable" }]);
    expect(result.ruleFacts).toMatchObject([{ executed: "unknown" }]);
    expect(result.ok).toBe(true);
  });

  it.each([
    // One report holding both: never the same path on both sides of "but" (owner decision D42).
    ["one report", { "a.json": [[["[INV-01] ships order 1"]], [["[INV-01] ships order 2"], "failed"]] as Entry[] }, "failed in 1 of 2 cases in a.json"],
    ["two reports", { "a.json": [[["[INV-01] ships order 1"], "failed"]] as Entry[], "b.json": [[["[INV-01] ships order 3"]]] as Entry[] }, "passed in b.json but failed in a.json"],
  ])("[INV-07] [INV-08] counts the pass of a passed and a failed parameter and warns report-test-conflict (%s)", async (_label, reports, wording) => {
    const result = await check(source, reports);
    expect(result.links).toMatchObject([{ execution: "passed" }]);
    expect(result.ok).toBe(true);
    expect(result.warnings.filter(({ code }) => code === "report-test-conflict")).toEqual([
      expect.objectContaining({ message: `INV-01: linked test ${wording}: ${FILE}::[INV-01] ships order %i` }),
    ]);
  });
});
