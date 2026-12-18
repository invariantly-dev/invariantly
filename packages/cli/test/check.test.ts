import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { expectCheckGolden } from "./check-golden.js";
import { checkFile as checkRegistry, findPytestTests, findTests } from "../src/check.js";

const schema = JSON.parse(
  readFileSync(new URL("../schema/invariants.v0.schema.json", import.meta.url), "utf8"),
) as object;

const registry = (...ids: string[]) =>
  `version: 0\nrules:\n${ids
    .map((id) => `  - id: ${id}\n    statement: An order is never shipped before it is paid.\n    source: ADR-007\n    rationale: Goods would leave unpaid.\n`)
    .join("")}`;

/** The `rules-not-approved` warning for a registry of `n` rules without `status`: each counts as `proposed`. */
const notApproved = (n: number) => ({
  code: "rules-not-approved",
  message: `${n} of ${n} rules are not approved yet (proposed ${n}, to-confirm 0)`,
  path: "invariants.yaml",
});

/** Creates a throwaway repository: the registry at its root plus the given files. */
const repo = (ids: string[], files: Record<string, string>) => {
  const root = mkdtempSync(join(tmpdir(), "invariantly-check-"));
  writeFileSync(join(root, "invariants.yaml"), registry(...ids));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return join(root, "invariants.yaml");
};

const checkFile: typeof checkRegistry = (file, schema, options) => {
  // The live repository is expected to evolve. The synthetic registries pin the CLI contract.
  if (file !== fileURLToPath(new URL("../../../invariants.yaml", import.meta.url))) {
    expectCheckGolden([file], dirname(file));
  }
  return checkRegistry(file, schema, options);
};

const markers = (source: string) =>
  findTests(source)
    .filter((t) => t.kind === "test")
    .map((t) => `${t.markers.join(",")}:${t.active ? "active" : "inactive"}`);

describe("findTests", () => {
  it("reads markers from it, test and describe names in any quote style", () => {
    const source = `
      describe("orders [INV-01]", () => {
        it('[INV-02] single', () => {});
        test(\`[INV-03] template \${x}\`, async () => {});
      });`;
    expect(markers(source)).toEqual(["INV-01,INV-02:active", "INV-01,INV-03:active"]);
  });

  it("follows modifier chains such as .each, .concurrent and .only", () => {
    const source = `
      it.each([[1, 2]])("[INV-01] adds %i", () => {});
      test.concurrent("[INV-02] runs", () => {});
      it.only("[INV-03] focused", () => {});
      describe.each([1])("[INV-04] suite %i", () => { it("inner", () => {}); });`;
    expect(markers(source)).toEqual(["INV-01:active", "INV-02:active", "INV-03:active", "INV-04:active"]);
  });

  it("[INV-07] reads only literal skipIf(true) / runIf(false) as skipped, through suites and chains", () => {
    const source = `
      it.skipIf(true)("[INV-01] a", () => {});
      it.runIf(false).concurrent("[INV-02] b", () => {});
      describe.skipIf(true)("[INV-03] s", () => { it("inner", () => {}); });
      it.skipIf(false)("[INV-04] c", () => {});
      it.runIf(true)("[INV-05] d", () => {});
      it.skipIf(cond)("[INV-06] e", () => {});
      it.runIf(process.env.CI)("[INV-07] f", () => {});`;
    expect(markers(source)).toEqual([
      "INV-01:inactive", "INV-02:inactive", "INV-03:inactive",
      "INV-04:active", "INV-05:active", "INV-06:active", "INV-07:active",
    ]);
  });

  it("ignores markers inside comments, plain strings, regexes and other objects' methods", () => {
    const source = `
      // it("[INV-01] commented out", () => {});
      /* test("[INV-02] block comment", () => {}); */
      const fixture = 'it("[INV-03] in a string", () => {})';
      const re = /it\\("[INV-04]/;
      router.it("[INV-05] not vitest", () => {});
      it("[INV-06] real", () => { expect(a / b).toBe(c / d); });`;
    expect(markers(source)).toEqual(["INV-06:active"]);
  });

  it("[INV-07] reads a member call on a variable named test, it, describe or suite as no test (external review of 0.0.9)", () => {
    // The original shape from this repository's own check.test.ts: a callback parameter named `test`.
    const source = `
      it.each(["a::b"])("[INV-02] reads %s", (test) => { expect(test.slice(0, test.indexOf("::"))).toBe("a"); });
      const it2 = (it) => it.ref.slice(1);
      describe.name.at("x");
      suite.length.toString("y", 2);
      test.replace("a", "b");
      test.indexOf("::");
      test.skip.each([1]).concurrent("[INV-03] chain %i", () => {});`;
    // A chain with a member outside the runner modifiers is a test only with a string title and a function, so
    // `suite.length.toString("y", () => {})` would by design be read as a test (a runner extension's shape).
    expect(findTests(source).map((t) => `${t.kind}:${t.name}:${t.markers.join(",")}`)).toEqual([
      "test:[INV-02] reads %s:INV-02",
      "test:[INV-03] chain %i:INV-03",
    ]);
  });

  it("[INV-07] still reads the original shape from the review as exactly one test", () => {
    const source = 'it.each(["a::b"])("[INV-02] reads %s", (test) => { expect(test.slice(0, test.indexOf("::"))).toBe("a") })';
    expect(findTests(source).map((t) => t.name)).toEqual(["[INV-02] reads %s"]);
  });

  it.each([
    ['it.effect("[INV-01] a", () => {})', "a"],
    ['it.live("[INV-01] b", async () => {})', "b"],
    ['it.prop("[INV-01] c", [x], (n) => {})', "c"],
    ['it.scoped("[INV-01] d", function* () {})', "d"],
  ])("[INV-07] reads a runner extension's member call with a string title and a function as a test, as 0.0.9 did: %s", (source, title) => {
    expect(findTests(source).map((t) => ({ kind: t.kind, name: t.name, active: t.active, markers: t.markers }))).toEqual([
      { kind: "test", name: `[INV-01] ${title}`, active: true, markers: ["INV-01"] },
    ]);
  });

  it("[INV-07] reads a mixed modifier chain by the same rule", () => {
    expect(findTests("test.skip.slice(1);")).toEqual([]);
    expect(findTests('it.skip.effect("[INV-01] e", () => {});').map((t) => ({ name: t.name, active: t.active, markers: t.markers }))).toEqual([
      { name: "[INV-01] e", active: false, markers: ["INV-01"] },
    ]);
  });

  it("reports the line of each test", () => {
    const found = findTests(`\n\nit("[INV-01] a", () => {});\n/* x\n y */\ntest("[INV-02] b", () => {});`);
    expect(found.map((t) => t.line)).toEqual([3, 6]);
  });
});

const py = (source: string) =>
  findPytestTests(source)
    .filter((t) => t.kind === "test")
    .map((t) => `${t.name}=${t.markers.join(",")}:${t.active ? "active" : "inactive"}`);

describe("findPytestTests", () => {
  it("ignores markers inside comments, strings and docstrings", () => {
    const source = [
      `# @pytest.mark.invariant("INV-01")`,
      `NOTE = '@pytest.mark.invariant("INV-02")'`,
      `RAW = rb"@pytest.mark.invariant('INV-03')"`,
      `DOC = """`,
      `@pytest.mark.invariant("INV-04")`,
      `def test_fake(): pass`,
      `"""`,
      `F = f"{x!r:>{width}} {d['k']} @pytest.mark.invariant('INV-05')"`,
      `@pytest.mark.invariant("INV-06")`,
      `def test_real():`,
      `    """@pytest.mark.invariant("INV-07")"""`,
    ].join("\n");
    expect(py(source)).toEqual(["test_real=INV-06:active"]);
  });

  it("reports the line of the def, not the decorator, across triple-quoted strings", () => {
    const source = `'''\nline 2\n'''\n\n@pytest.mark.invariant("INV-01")\n@pytest.mark.slow\ndef test_a():\n    x = (1,\n         2)\n\nclass TestB:\n    @pytest.mark.invariant(\n        "INV-02",\n    )\n    async def test_c(self): ...\n`;
    expect(findPytestTests(source).map((t) => `${t.name}:${t.line}`)).toEqual(["test_a:7", "TestB:11", "TestB::test_c:15"]);
  });

  it("links functions, class methods and nested classes, with every id and marker", () => {
    const source = [
      `@pytest.mark.invariant("INV-01", "INV-02")`,
      `@pytest.mark.invariant("INV-03")`,
      `def test_many(): pass`,
      `@pytest.mark.invariant("INV-04")`,
      `class TestOuter:`,
      `    def test_one(self): pass`,
      `    def helper(self): pass`,
      `    class TestInner:`,
      `        @pytest.mark.invariant("INV-05")`,
      `        def test_two(self): pass`,
      `    class Inner:`,
      `        def test_three(self): pass`,
    ].join("\n");
    expect(py(source)).toEqual([
      "test_many=INV-01,INV-02,INV-03:active",
      "TestOuter::test_one=INV-04:active",
      "TestOuter::TestInner::test_two=INV-04,INV-05:active",
    ]);
  });

  it("applies pytestmark at module and class level: single, list and tuple", () => {
    const source = [
      `pytestmark = pytest.mark.invariant("INV-01")`,
      `def test_a(): pass`,
      `class TestB:`,
      `    pytestmark = [pytest.mark.invariant("INV-02"), pytest.mark.slow]`,
      `    def test_b(self): pass`,
      `class TestC:`,
      `    pytestmark = (pytest.mark.invariant("INV-03"),)`,
      `    def test_c(self): pass`,
    ].join("\n");
    expect(py(source)).toEqual(["test_a=INV-01:active", "TestB::test_b=INV-01,INV-02:active", "TestC::test_c=INV-01,INV-03:active"]);
  });

  it.each([
    ["@pytest.mark.skip", `@pytest.mark.skip(reason="x")\n@pytest.mark.invariant("INV-01")\ndef test_a(): pass`],
    ["@mark.skip alias", `@mark.skip\n@pytest.mark.invariant("INV-01")\ndef test_a(): pass`],
    ["bare @skip", `@skip("later")\n@pytest.mark.invariant("INV-01")\ndef test_a(): pass`],
    ["strict xfail", `@pytest.mark.xfail(strict=True)\n@pytest.mark.invariant("INV-01")\ndef test_a(): pass`],
    ["unittest.skipIf", `@unittest.skipIf(True, "x")\n@pytest.mark.invariant("INV-01")\ndef test_a(): pass`],
    ["unittest.skipUnless", `@unittest.skipUnless(False, "x")\n@pytest.mark.invariant("INV-01")\ndef test_a(): pass`],
    ["expectedFailure", `@unittest.expectedFailure\n@pytest.mark.invariant("INV-01")\ndef test_a(): pass`],
    ["a skipped class", `@pytest.mark.skip\nclass TestA:\n    @pytest.mark.invariant("INV-01")\n    def test_a(self): pass`],
    ["class pytestmark", `class TestA:\n    pytestmark = pytest.mark.skip\n    @pytest.mark.invariant("INV-01")\n    def test_a(self): pass`],
    ["module pytestmark list", `pytestmark = [pytest.mark.skip, pytest.mark.invariant("INV-01")]\ndef test_a(): pass`],
    ["module-level pytest.skip", `import pytest\npytest.skip("no db", allow_module_level=True)\n@pytest.mark.invariant("INV-01")\ndef test_a(): pass`],
    ["module-level raise SkipTest", `import unittest\nif True:\n    raise unittest.SkipTest("x")\n@pytest.mark.invariant("INV-01")\ndef test_a(): pass`],
  ])("makes a test inactive: %s", (_label, source) => {
    expect(py(source)).toEqual([expect.stringMatching(/=INV-01:inactive$/)]);
  });

  it("keeps skipif tests active but conditional, and parametrize marks out of it", () => {
    const tests = findPytestTests(
      [
        `@pytest.mark.skipif(sys.platform == "win32", reason="posix")`,
        `@pytest.mark.invariant("INV-01")`,
        `def test_a(): pass`,
        `@pytest.mark.parametrize("x", [1, pytest.param(2, marks=pytest.mark.skip)])`,
        `@pytest.mark.invariant("INV-02")`,
        `def test_b(x): pass`,
        `def test_c(): pytest.skip("runtime")`,
      ].join("\n"),
    );
    expect(tests.map((t) => [t.name, t.active, t.conditional, t.marks])).toEqual([
      ["test_a", true, true, ["skipif", "invariant"]],
      ["test_b", true, false, ["parametrize", "invariant"]],
      ["test_c", true, false, []],
    ]);
  });

  it("collects nothing pytest does not collect", () => {
    const source = [
      `class TestInit:`,
      `    def __init__(self): pass`,
      `    @pytest.mark.invariant("INV-01")`,
      `    def test_a(self): pass`,
      `class TestOff:`,
      `    __test__ = False`,
      `    @pytest.mark.invariant("INV-02")`,
      `    def test_b(self): pass`,
      `class Helpers:`,
      `    @pytest.mark.invariant("INV-03")`,
      `    def test_c(self): pass`,
      `@pytest.fixture`,
      `@pytest.mark.invariant("INV-04")`,
      `def make_order(): pass`,
      `def test_outer():`,
      `    @pytest.mark.invariant("INV-05")`,
      `    def test_inner(): pass`,
      `@mark.invariant("INV-06")`,
      `def test_alias(): pass`,
      `inv = pytest.mark.invariant("INV-07")`,
      `@inv`,
      `def test_alias_two(): pass`,
    ].join("\n");
    expect(py(source)).toEqual(["test_outer=:active", "test_alias=:active", "test_alias_two=:active"]);
    expect(py(`__test__ = False\n@pytest.mark.invariant("INV-01")\ndef test_a(): pass`)).toEqual([]);
  });

  it("collects classes with a direct base ending in TestCase, even with __init__", () => {
    const source = [
      `class OrderChecks(unittest.TestCase):`,
      `    @pytest.mark.invariant("INV-01")`,
      `    def test_a(self): pass`,
      `class More(TestCase, metaclass=Meta):`,
      `    def __init__(self, *a): super().__init__(*a)`,
      `    @pytest.mark.invariant("INV-02")`,
      `    def test_b(self): pass`,
      `class Aliased(Base):`,
      `    @pytest.mark.invariant("INV-03")`,
      `    def test_c(self): pass`,
    ].join("\n");
    expect(py(source)).toEqual(["OrderChecks::test_a=INV-01:active", "More::test_b=INV-02:active"]);
  });

  it.each([
    ["a later redefinition replaces the marked test", `@pytest.mark.invariant("INV-01")\ndef test_a(): pass\n@pytest.mark.skip\n@pytest.mark.invariant("INV-01")\ndef test_a(): pass`, "inactive"],
    ["a skipped base class", `@pytest.mark.skip\nclass Base: pass\nclass TestChild(Base):\n    @pytest.mark.invariant("INV-01")\n    def test_a(self): pass`, "inactive"],
    ["a base class pytestmark", `class Base:\n    pytestmark = pytest.mark.skip\nclass Mid(Base): pass\nclass TestChild(Mid):\n    @pytest.mark.invariant("INV-01")\n    def test_a(self): pass`, "inactive"],
    ["a base class with __test__ = False", `class Base:\n    __test__ = False\nclass TestA(Base):\n    @pytest.mark.invariant("INV-01")\n    def test_a(self): pass`, "none"],
    ["statements joined by ';'", `import pytest; pytestmark = pytest.mark.skip\n@pytest.mark.invariant("INV-01")\ndef test_a(): pass`, "inactive"],
    ["pytestmark +=", `pytestmark = [pytest.mark.invariant("INV-01")]\npytestmark += [pytest.mark.skip]\ndef test_a(): pass`, "inactive"],
    ["pytestmark.append", `pytestmark = [pytest.mark.invariant("INV-01")]\npytestmark.append(pytest.mark.skip)\ndef test_a(): pass`, "inactive"],
    ["a concatenated pytestmark", `pytestmark = [pytest.mark.skip] + [pytest.mark.invariant("INV-01")]\ndef test_a(): pass`, "inactive"],
    ["a Test class with __new__", `class TestA:\n    def __new__(cls): return super().__new__(cls)\n    @pytest.mark.invariant("INV-01")\n    def test_a(self): pass`, "none"],
    ["an annotated __test__", `__test__: bool = False\n@pytest.mark.invariant("INV-01")\ndef test_a(): pass`, "none"],
    ["a parenthesized decorator", `@(pytest.mark.skip)\n@pytest.mark.invariant("INV-01")\ndef test_a(): pass`, "inactive"],
    ["an imported skip at module level", `from pytest import skip\nskip("no db", allow_module_level=True)\n@pytest.mark.invariant("INV-01")\ndef test_a(): pass`, "inactive"],
  ])("follows pytest's runtime result: %s", (_label, source, expected) => {
    expect(py(source)).toEqual(expected === "none" ? [] : [expect.stringMatching(new RegExp(`=INV-01:${expected}$`))]);
  });

  it("raises no false lexical fault for valid raw f-strings", () => {
    const tests = findPytestTests(`x = rf"a\\{{b"\ny = rf"\\d{n}"\nz = r"\\""\n@pytest.mark.invariant("INV-01")\ndef test_a(): pass\n`);
    expect(tests.map((t) => t.name)).toEqual(["test_a"]);
  });

  it("reads only positional string literals as ids, concatenating adjacent ones", () => {
    const source = `@pytest.mark.invariant("INV-" "01", RULE, f"INV-{n}", b"INV-03", reason="INV-04")\ndef test_a(): pass`;
    expect(py(source)).toEqual(["test_a=INV-01:active"]);
  });
});

describe("check", () => {
  it("[INV-07] reports a rule without a test and exits non-zero", async () => {
    const file = repo(["INV-01", "INV-02"], { "test/a.test.ts": `it("[INV-01] works", () => {});` });
    const result = await checkFile(file, schema);
    expect(result.ok).toBe(false);
    expect(result.untested).toEqual([{ id: "INV-02", path: "/rules/1", skipped: 0 }]);
    expect(result.unknownMarkers).toEqual([]);
  });

  it("[INV-07] reports the file and line of a marker that names an unknown rule", async () => {
    const file = repo(["INV-01"], {
      "test/a.test.ts": `it("[INV-01] works", () => {});\n\nit("[INV-07] stale", () => {});`,
    });
    const result = await checkFile(file, schema);
    expect(result.ok).toBe(false);
    expect(result.unknownMarkers).toEqual([
      { id: "INV-07", file: "test/a.test.ts", line: 3, test: "[INV-07] stale", active: true },
    ]);
  });

  it.each([
    ["it.skip", `it.skip("[INV-01] x", () => {});`],
    ["test.skip", `test.skip("[INV-01] x", () => {});`],
    ["describe.skip", `describe.skip("group", () => { it("[INV-01] x", () => {}); });`],
    ["it.todo", `it.todo("[INV-01] x");`],
    ["test.todo", `test.todo("[INV-01] x");`],
    ["a test without a body", `test("[INV-01] x");`],
    ["xit", `xit("[INV-01] x", () => {});`],
    ["a skipped suite carrying the marker", `describe.skip("[INV-01] group", () => { it("x", () => {}); });`],
  ])("[INV-07] does not count a guarding test that is skipped: %s", async (_label, source) => {
    const file = repo(["INV-01"], { "test/a.test.ts": source });
    const result = await checkFile(file, schema);
    expect(result.ok).toBe(false);
    expect(result.untested).toEqual([{ id: "INV-01", path: "/rules/0", skipped: 1 }]);
  });

  // Issue #77: vitest's .skipIf(cond) skips when cond is truthy, .runIf(cond) runs only when it is.
  // Only the bare literals `true` / `false` are read; any other argument is not evaluated and stays active.
  it.each([
    ["describe.skipIf(true)", `describe.skipIf(true)("[INV-01] group", () => { it("x", () => {}); });`],
    ["it.skipIf(true)", `it.skipIf(true)("[INV-01] x", () => {});`],
    ["test.skipIf(true)", `test.skipIf(true)("[INV-01] x", () => {});`],
    ["describe.runIf(false)", `describe.runIf(false)("[INV-01] group", () => { it("x", () => {}); });`],
    ["it.runIf(false)", `it.runIf(false)("[INV-01] x", () => {});`],
    ["test.runIf(false)", `test.runIf(false)("[INV-01] x", () => {});`],
    ["it.skipIf(true).each", `it.skipIf(true).each([[1], [2]])("[INV-01] x %i", () => {});`],
    ["describe.concurrent.skipIf(true)", `describe.concurrent.skipIf(true)("[INV-01] group", () => { it("x", () => {}); });`],
    ["it.runIf(false).concurrent", `it.runIf(false).concurrent("[INV-01] x", () => {});`],
    ["a test inside a describe.skipIf(true) suite", `describe.skipIf(true)("group", () => { it("[INV-01] x", () => {}); });`],
    ["a test inside a describe.runIf(false) suite", `describe.runIf(false)("group", () => { it("[INV-01] x", () => {}); });`],
    ["whitespace inside the parentheses", `it.skipIf( true )("[INV-01] x", () => {});`],
    ["a newline inside the parentheses", `it.runIf(\n  false\n)("[INV-01] x", () => {});`],
    ["a block comment inside the parentheses", `it.skipIf(/* c */ true)("[INV-01] x", () => {});`],
    ["a line comment inside the parentheses", `it.runIf( // never\n  false)("[INV-01] x", () => {});`],
  ])("[INV-07] does not count a guarding test skipped by a literal condition (issue #77): %s", async (_label, source) => {
    const file = repo(["INV-01"], { "test/a.test.ts": source });
    const result = await checkFile(file, schema);
    expect(result.ok).toBe(false);
    expect(result.untested).toEqual([{ id: "INV-01", path: "/rules/0", skipped: 1 }]);
    expect(result.warnings).toEqual([notApproved(1)]);
  });

  it.each([
    ["it.skipIf(false)", `it.skipIf(false)("[INV-01] x", () => {});`],
    ["it.runIf(true)", `it.runIf(true)("[INV-01] x", () => {});`],
    ["describe.skipIf(false)", `describe.skipIf(false)("[INV-01] group", () => { it("x", () => {}); });`],
    ["describe.runIf(true)", `describe.runIf(true)("group", () => { it("[INV-01] x", () => {}); });`],
    ["skipIf(cond)", `const cond = true;\nit.skipIf(cond)("[INV-01] x", () => {});`],
    ["runIf(process.env.CI)", `test.runIf(process.env.CI)("[INV-01] x", () => {});`],
    ["skipIf(!true)", `it.skipIf(!true)("[INV-01] x", () => {});`],
    ["skipIf(1)", `it.skipIf(1)("[INV-01] x", () => {});`],
    ["runIf(!false)", `it.runIf(!false)("[INV-01] x", () => {});`],
    ["runIf(0)", `it.runIf(0)("[INV-01] x", () => {});`],
    ["skipIf(true && cond)", `it.skipIf(true && cond)("[INV-01] x", () => {});`],
    ["skipIf(\"true\")", `it.skipIf("true")("[INV-01] x", () => {});`],
    ["skipIf(true) on another object", `const x = obj.skipIf(true);\nit("[INV-01] x", () => {});`],
    ["it.skipIf(false).each", `it.skipIf(false).each([[1]])("[INV-01] x %i", () => {});`],
  ])("[INV-07] still counts a guarding test whose skipIf/runIf condition is not the skipping literal: %s", async (_label, source) => {
    const file = repo(["INV-01"], { "test/a.test.ts": source });
    const result = await checkFile(file, schema);
    expect(result).toMatchObject({ ok: true, untested: [], unknownMarkers: [], warnings: [notApproved(1)] });
    expect(result.links).toEqual([expect.objectContaining({ id: "INV-01", active: true })]);
  });

  it("[INV-07] reports both rules of the issue #77 reproduction as untested", async () => {
    const file = repo(["INV-01", "INV-02"], {
      "test/gate.test.ts": [
        `import { describe, it, expect } from "vitest";`,
        ``,
        `describe.skipIf(true)("[INV-01] suite skipped by a literal", () => {`,
        `  it("checks the banner", () => { expect(1).toBe(1); });`,
        `});`,
        ``,
        `it.runIf(false)("[INV-02] test never run by a literal", () => {`,
        `  expect(1).toBe(1);`,
        `});`,
      ].join("\n"),
    });
    const result = await checkFile(file, schema);
    expect(result.ok).toBe(false);
    expect(result.untested).toEqual([
      { id: "INV-01", path: "/rules/0", skipped: 1 },
      { id: "INV-02", path: "/rules/1", skipped: 1 },
    ]);
    expect(result.links.map((l) => `${l.id}:${l.test}:${l.active}`)).toEqual([
      "INV-01:checks the banner:false",
      "INV-02:[INV-02] test never run by a literal:false",
    ]);
  });

  it("[INV-07] reports every problem in one run, across files", async () => {
    const file = repo(["INV-01", "INV-02", "INV-03"], {
      "src/a.test.ts": `it("[INV-01] ok", () => {}); it("[INV-08] stale", () => {});`,
      "test/deep/b.spec.js": `it.skip("[INV-02] off", () => {}); test("[INV-09] stale too", () => {});`,
    });
    const result = await checkFile(file, schema);
    expect(result.untested.map((r) => r.id)).toEqual(["INV-02", "INV-03"]);
    expect(result.unknownMarkers.map((m) => `${m.file}:${m.id}`)).toEqual([
      "src/a.test.ts:INV-08",
      "test/deep/b.spec.js:INV-09",
    ]);
    expect(result.testFileCount).toBe(2);
  });

  it("passes when every rule has an active test and every marker names a rule", async () => {
    const file = repo(["INV-01", "INV-02"], {
      "test/a.test.ts": `describe("[INV-01] suite", () => { it("x", () => {}); });`,
      "test/b.spec.mts": `test("[INV-02] y", () => {}); it.skip("[INV-02] z", () => {});`,
    });
    const result = await checkFile(file, schema);
    expect(result).toMatchObject({ ok: true, untested: [], unknownMarkers: [], testFileCount: 2 });
  });

  it("skips node_modules, dist, dot-directories and non-test files", async () => {
    const file = repo(["INV-01"], {
      "test/a.test.ts": `it("[INV-01] ok", () => {});`,
      "node_modules/pkg/x.test.js": `it("[INV-90] dep", () => {});`,
      "dist/x.test.js": `it("[INV-91] build", () => {});`,
      ".cache/x.test.ts": `it("[INV-92] hidden", () => {});`,
      "src/helpers.ts": `it("[INV-93] not a test file", () => {});`,
    });
    const result = await checkFile(file, schema);
    expect(result).toMatchObject({ ok: true, testFileCount: 1 });
  });

  it("discovers JS test files as before, and pytest files outside venv and site-packages", async () => {
    const marked = `@pytest.mark.invariant("INV-01")\ndef test_x(): pass\n`;
    const file = repo(["INV-01"], {
      "a.test.ts": `it("[INV-01] a", () => {});`,
      "b.spec.js": `it("[INV-01] b", () => {});`,
      "venv/c.test.ts": `it("[INV-01] c", () => {});`,
      ".venv/d.test.ts": `it("[INV-01] d", () => {});`,
      "test_e.py": marked,
      "venv/test_f.py": marked,
      "lib/site-packages/test_g.py": marked,
      ".tox/test_h.py": marked,
      "conftest.py": marked,
      "helpers.py": marked,
    });
    const result = await checkFile(file, schema);
    expect(result.testFileCount).toBe(4);
    expect([...new Set(result.links.map((l) => l.file))]).toEqual(["a.test.ts", "b.spec.js", "venv/c.test.ts", "test_e.py"]);
  });

  it("reports validate problems and links nothing when the registry is invalid", async () => {
    const file = repo(["INV-01", "INV-01"], { "test/a.test.ts": `it("[INV-05] x", () => {});` });
    const result = await checkFile(file, schema);
    expect(result.ok).toBe(false);
    expect(result.problems).toEqual([{ path: "/rules/1/id", message: "duplicate id INV-01 (first used at /rules/0/id)" }]);
    expect(result).toMatchObject({ testFileCount: 0, untested: [], unknownMarkers: [], links: [] });
  });

  it("links INV-01 to INV-04 in this repository", async () => {
    const result = await checkFile(fileURLToPath(new URL("../../../invariants.yaml", import.meta.url)), schema);
    expect(result.problems).toEqual([]);
    for (const id of ["INV-01", "INV-02", "INV-03", "INV-04"]) {
      expect(result.links.some((l) => l.id === id && l.active)).toBe(true);
    }
  });
});

describe("check with pytest", () => {
  const run = async (ids: string[], files: Record<string, string>) => {
    const warnings: string[] = [];
    const result = await checkFile(repo(ids, files), schema, { warn: (m) => warnings.push(m) });
    return { result, warnings };
  };

  it('[INV-07] links a pytest test function marked invariant("INV-02")', async () => {
    const { result, warnings } = await run(["INV-02"], {
      "tests/test_orders.py": `import pytest\n\n@pytest.mark.invariant("INV-02")\ndef test_paid_first():\n    assert True\n`,
    });
    expect(result).toMatchObject({ ok: true, untested: [], unknownMarkers: [], testFileCount: 1 });
    expect(result.links).toEqual([{ id: "INV-02", file: "tests/test_orders.py", line: 4, test: "test_paid_first", active: true, via: "marker", ref: "tests/test_orders.py::test_paid_first" }]);
    expect(warnings).toEqual([]);
  });

  it("[INV-07] a marker on a pytest test class covers every test in it", async () => {
    const { result } = await run(["INV-01"], {
      "test_a.py": `@pytest.mark.invariant("INV-01")\nclass TestOrders:\n    def test_a(self): pass\n    class TestNested:\n        def test_b(self): pass\n`,
    });
    expect(result.ok).toBe(true);
    expect(result.links.map((l) => l.test)).toEqual(["TestOrders::test_a", "TestOrders::TestNested::test_b"]);
  });

  it("[INV-07] several ids in one pytest marker, and several markers on one test, each count", async () => {
    const { result } = await run(["INV-01", "INV-02", "INV-03"], {
      "test_a.py": `@pytest.mark.invariant("INV-01", "INV-02")\n@pytest.mark.invariant("INV-03")\ndef test_a(): pass\n`,
    });
    expect(result.ok).toBe(true);
    expect(result.links.map((l) => l.id)).toEqual(["INV-01", "INV-02", "INV-03"]);
  });

  it("[INV-07] reports the file and line of a pytest marker that names an unknown rule", async () => {
    const { result } = await run(["INV-01"], {
      "tests/test_a.py": [
        `pytestmark = pytest.mark.invariant("INV-08")`,
        `@pytest.mark.invariant("INV-01")`,
        `def test_ok(): pass`,
        `class TestX:`,
        `    @pytest.mark.invariant("INV-2")`,
        `    def test_stale(self): pass`,
        `@pytest.fixture`,
        `@pytest.mark.invariant("INV-09")`,
        `def make_order(): pass`,
      ].join("\n"),
    });
    expect(result.ok).toBe(false);
    expect(result.unknownMarkers).toEqual([
      { id: "INV-08", file: "tests/test_a.py", line: 1, test: "pytestmark", active: true },
      { id: "INV-2", file: "tests/test_a.py", line: 6, test: "TestX::test_stale", active: true },
      { id: "INV-09", file: "tests/test_a.py", line: 9, test: "make_order", active: true },
    ]);
  });

  it.each([
    ["function", `@pytest.mark.skip\n@pytest.mark.invariant("INV-01")\ndef test_a(): pass`],
    ["function, xfail", `@pytest.mark.xfail(strict=True)\n@pytest.mark.invariant("INV-01")\ndef test_a(): pass`],
    ["function, bare @skip alias", `from unittest import skip\n@skip("x")\n@pytest.mark.invariant("INV-01")\ndef test_a(): pass`],
    ["class", `@mark.skip\nclass TestA:\n    @pytest.mark.invariant("INV-01")\n    def test_a(self): pass`],
    ["class pytestmark", `class TestA:\n    pytestmark = [pytest.mark.xfail]\n    @pytest.mark.invariant("INV-01")\n    def test_a(self): pass`],
    ["module pytestmark", `pytestmark = (pytest.mark.skip, pytest.mark.invariant("INV-01"))\ndef test_a(): pass`],
    ["unittest", `class T(unittest.TestCase):\n    @unittest.skipUnless(HAS_DB, "db")\n    @pytest.mark.invariant("INV-01")\n    def test_a(self): pass`],
  ])("[INV-07] does not count a pytest test that is also skip / xfail: %s", async (_label, source) => {
    const { result } = await run(["INV-01"], { "test_a.py": source });
    expect(result.ok).toBe(false);
    expect(result.untested).toEqual([{ id: "INV-01", path: "/rules/0", skipped: 1 }]);
  });

  it("[INV-07] does not count tests in a module skipped at module level, or in a class pytest does not collect", async () => {
    const marked = (id: string) => `@pytest.mark.invariant("${id}")\ndef test_a(): pass\n`;
    const { result } = await run(["INV-01", "INV-02", "INV-03", "INV-04", "INV-05"], {
      "test_a.py": `pytest.skip("no db", allow_module_level=True)\n${marked("INV-01")}`,
      "test_b.py": `try:\n    import db\nexcept ImportError:\n    raise unittest.SkipTest("no db")\n${marked("INV-02")}`,
      "test_c.py": `__test__ = False\n${marked("INV-03")}`,
      "test_d.py": `class TestD:\n    def __init__(self): pass\n    @pytest.mark.invariant("INV-04")\n    def test_a(self): pass\n`,
      "test_e.py": `class TestE:\n    __test__ = False\n    @pytest.mark.invariant("INV-05")\n    def test_a(self): pass\n`,
    });
    expect(result.untested.map((r) => `${r.id}:${r.skipped}`)).toEqual(["INV-01:1", "INV-02:1", "INV-03:0", "INV-04:0", "INV-05:0"]);
    expect(result.unknownMarkers).toEqual([]);
  });

  const configs: [string, string, string][] = [
    ["pytest.ini", "[pytest]", "testpaths = tests\npython_files = test_*.py check_*.py\nnorecursedirs = fixtures\naddopts = -q -m \"not slow\""],
    ["pyproject.toml", "[tool.pytest.ini_options]", `testpaths = ["tests"]\npython_files = ["test_*.py", "check_*.py"]\nnorecursedirs = ["fixtures"]\naddopts = '-q -m "not slow"'`],
    ["pyproject.toml", "[tool.pytest]", `testpaths = ["tests"]\npython_files = [\n  "test_*.py",  # default\n  "check_*.py",\n]\nnorecursedirs = ["fixtures"]\naddopts = ["-q", "-m", "not slow"]`],
    ["tox.ini", "[pytest]", "testpaths =\n    tests\npython_files =\n    test_*.py\n    check_*.py\nnorecursedirs = fixtures\naddopts = -q -m 'not slow'"],
    ["setup.cfg", "[tool:pytest]", "testpaths = tests\npython_files = test_*.py check_*.py\nnorecursedirs = fixtures\naddopts = -q -m \"not slow\""],
  ];
  it.each(configs)(
    "[INV-07] credits pytest tests selected by static configuration and warns on skipif: %s %s",
    async (name, header, body) => {
      const marked = (id: string, extra = "") => `${extra}@pytest.mark.invariant("${id}")\ndef test_a(): pass\n`;
      const { result, warnings } = await run(["INV-01", "INV-02", "INV-03", "INV-04", "INV-05", "INV-06", "INV-07", "INV-08"], {
        [name]: `${header}\n${body}\n`,
        "tests/test_ok.py": marked("INV-01"),
        "tests/check_orders.py": marked("INV-02"),
        "examples/test_outside_testpaths.py": marked("INV-03"),
        "tests/orders_test.py": marked("INV-04"),
        "tests/fixtures/test_pruned.py": marked("INV-05"),
        "tests/test_slow.py": marked("INV-06", "@pytest.mark.slow\n"),
        "tests/test_skipped.py": marked("INV-07", "@pytest.mark.skip\n"),
        "tests/test_maybe.py": marked("INV-08", `@pytest.mark.skipif(sys.platform == "win32", reason="posix")\n`),
      });
      expect(result.untested.map((r) => `${r.id}:${r.skipped}`)).toEqual(["INV-03:0", "INV-04:0", "INV-05:0", "INV-06:0", "INV-07:1"]);
      expect(result.testFileCount).toBe(5);
      expect(warnings).toEqual(["tests/test_maybe.py:3: test_a: coverage depends on a runtime condition (skipif)"]);
    },
  );

  it.each([
    ["pytest.toml", `[pytest]\naddopts = ["-m", "not slow"]\n`],
    [".pytest.toml", `[pytest]\naddopts = ["-m", "not slow"]\n`],
    [".pytest.ini", `[pytest]\naddopts = -m "not slow"\n`],
    ["pyproject.toml", `[tool]\npytest.ini_options.addopts = '-m "not slow"'\n`],
    ["pyproject.toml", `[project]\ndescription = """Say "hi""""\n[tool.pytest.ini_options]\naddopts = "-m 'not slow'"\n`],
    ["pytest.ini", `[pytest]\naddopts = -k "not \\"x\\"" -m "not slow"\n`],
  ])("[INV-07] deselects marked pytest tests through %s", async (name, text) => {
    const { result } = await run(["INV-01", "INV-02"], {
      [name]: text,
      "test_a.py": `@pytest.mark.slow\n@pytest.mark.invariant("INV-01")\ndef test_slow(): pass\n@pytest.mark.invariant("INV-02")\ndef test_fast(): pass\n`,
    });
    expect(result.untested.map((r) => r.id)).toEqual(["INV-01"]);
  });

  it.each([
    ["two terms", `["-m", "not integration and not e2e"]`],
    ["three terms", `["-m", "not integration and not e2e and not slow"]`],
    ["parentheses", `["-m", "(not integration) and (not e2e and not slow)"]`],
    ["outer parentheses, odd whitespace", `["-m", " ( not\\tintegration   and\\nnot e2e ) "]`],
    ["attached -m", `["-mnot integration and not e2e"]`],
    ["string addopts", `'-q -m "not integration and not e2e"'`],
  ])("[INV-07] deselects every mark in a conjunction of `not NAME` terms: %s", async (_label, addopts) => {
    const marked = (id: string, extra = "") => `${extra}@pytest.mark.invariant("${id}")\ndef test_a(): pass\n`;
    const three = addopts.includes("slow");
    const { result, warnings } = await run(["INV-01", "INV-02", "INV-03", "INV-04", "INV-05", "INV-06"], {
      "pyproject.toml": `[tool.pytest.ini_options]\naddopts = ${addopts}\n`,
      "tests/test_integration.py": marked("INV-01", "@pytest.mark.integration\n"),
      "tests/test_e2e.py": marked("INV-02", "@pytest.mark.e2e\n"),
      "tests/test_module.py": `pytestmark = [pytest.mark.e2e]\n${marked("INV-03")}`,
      "tests/test_both.py": marked("INV-04", "@pytest.mark.smoke\n@pytest.mark.integration\n"),
      "tests/test_plain.py": marked("INV-05", "@pytest.mark.smoke\n"),
      "tests/test_slow.py": marked("INV-06", "@pytest.mark.slow\n"),
    });
    expect(warnings).toEqual([]);
    expect(result.untested.map((r) => `${r.id}:${r.skipped}`)).toEqual([
      "INV-01:0",
      "INV-02:0",
      "INV-03:0",
      "INV-04:0",
      ...(three ? ["INV-06:0"] : []),
    ]);
    expect(result.links.map((l) => l.id)).toEqual(three ? ["INV-05"] : ["INV-05", "INV-06"]);
  });

  it.each([
    ["a positive NAME", "integration"],
    ["a positive NAME in the conjunction", "smoke and not e2e"],
    ["or", "not integration or not e2e"],
    ["or inside parentheses", "not integration and (not e2e or not slow)"],
    ["not before parentheses", "not (integration and e2e)"],
    ["double not", "not not integration"],
    ["a mark with arguments", "not integration(phase=1)"],
    ["unbalanced parentheses", "(not integration and not e2e"],
    ["a dangling and", "not integration and"],
    ["a keyword as NAME", "not and"],
    ["an empty expression", ""],
    ["a non-name identifier", "not e2e-slow"],
    ["an unknown character", "not integration & not e2e"],
  ])("[INV-07] withholds Python coverage for an -m expression it does not understand: %s", async (_label, expression) => {
    const { result, warnings } = await run(["INV-01", "INV-02"], {
      "pyproject.toml": `[tool.pytest.ini_options]\naddopts = ["-m", ${JSON.stringify(expression)}]\n`,
      "tests/test_a.py": `@pytest.mark.invariant("INV-01")\ndef test_a(): pass\n`,
      "a.test.ts": `it("[INV-02] still scanned", () => {});`,
    });
    expect(result.untested.map((r) => r.id)).toEqual(["INV-01"]);
    expect(warnings).toEqual([
      `pyproject.toml: addopts: unsupported -m expression "${expression}" (only "not NAME" terms joined by "and" are supported); Python tests supply no coverage`,
    ]);
  });

  it("[INV-07] warns about pytest settings check does not evaluate", async () => {
    const { result, warnings } = await run(["INV-01"], {
      "pytest.ini": `[pytest]\npython_functions = check_*\naddopts = --ignore=tests -k smoke\n`,
      "test_a.py": `@pytest.mark.invariant("INV-01")\ndef test_a(): pass\n`,
    });
    expect(result.ok).toBe(true);
    expect(warnings).toEqual([
      "pytest.ini: python_functions, addopts --ignore, addopts -k not evaluated; Python coverage may include tests pytest does not select",
    ]);
  });

  it("[INV-07] uses only the first applicable configuration file and withholds Python coverage when it cannot be used", async () => {
    const marked = `@pytest.mark.invariant("INV-01")\ndef test_a(): pass\n`;
    const first = await run(["INV-01"], {
      "pyproject.toml": `[project]\nname = "x"\n`,
      "tox.ini": "[pytest]\ntestpaths = tests\n",
      "setup.cfg": "[tool:pytest]\ntestpaths = elsewhere\n",
      "tests/test_a.py": marked,
    });
    expect(first.result.ok).toBe(true);

    for (const [name, text] of [
      ["pytest.ini", `[pytest]\naddopts = -m "smoke and not slow"\n`],
      ["pytest.ini", `[pytest]\naddopts = -m "not slow\n`],
      ["pyproject.toml", `[tool.pytest.ini_options]\ntestpaths = ["tests"\n`],
    ]) {
      const { result, warnings } = await run(["INV-01", "INV-02"], {
        [name!]: text!,
        "tests/test_a.py": marked,
        "a.test.ts": `it("[INV-02] still scanned", () => {});`,
      });
      expect(result.untested.map((r) => r.id)).toEqual(["INV-01"]);
      expect(result.testFileCount).toBe(1);
      expect(warnings).toEqual([expect.stringMatching(new RegExp(`^${name!.replace(".", "\\.")}: .*; Python tests supply no coverage$`))]);
    }
  });

  it("[INV-07] withholds file coverage and reports the first Python lexical fault", async () => {
    const { result, warnings } = await run(["INV-01", "INV-02"], {
      "tests/test_broken.py": [
        `@pytest.mark.invariant("INV-01")`,
        `def test_ok(): pass`,
        `@pytest.mark.invariant("INV-77")`,
        `def test_stale(): pass`,
        `def test_bad():`,
        `    x = "never closed`,
        `    y = (1, 2`,
      ].join("\n"),
      "tests/test_unclosed.py": `@pytest.mark.invariant("INV-01")\ndef test_a(): pass\nx = foo(1,\n  [2, 3]\n`,
      "tests/test_good.py": `@pytest.mark.invariant("INV-02")\ndef test_a(): pass\n`,
    });
    expect(result.untested.map((r) => `${r.id}:${r.skipped}`)).toEqual(["INV-01:0"]);
    expect(result.unknownMarkers.map((m) => `${m.file}:${m.line}:${m.id}`)).toEqual(["tests/test_broken.py:4:INV-77"]);
    expect(result.testFileCount).toBe(3);
    expect(warnings).toEqual([
      "tests/test_broken.py:6:9: unterminated string; this file supplies no coverage",
      "tests/test_unclosed.py:3:8: '(' was never closed; this file supplies no coverage",
    ]);
  });

  it("[INV-07] credits methods in Test-prefixed classes and direct bases ending in TestCase", async () => {
    const { result } = await run(["INV-01", "INV-02", "INV-03"], {
      "test_a.py": [
        `class TestOrders:`,
        `    @pytest.mark.invariant("INV-01")`,
        `    def test_a(self): pass`,
        `class OrderChecks(unittest.TestCase):`,
        `    @pytest.mark.invariant("INV-02")`,
        `    def test_b(self): pass`,
        `from unittest import TestCase as Base`,
        `class AliasChecks(Base):`,
        `    @pytest.mark.invariant("INV-03")`,
        `    def test_c(self): pass`,
      ].join("\n"),
    });
    expect(result.untested.map((r) => r.id)).toEqual(["INV-03"]);
    expect(result.links.map((l) => l.test)).toEqual(["TestOrders::test_a", "OrderChecks::test_b"]);
  });

  it("[INV-07] combines vitest and pytest markers in one report", async () => {
    const { result } = await run(["INV-01", "INV-02", "INV-03"], {
      "web/orders.test.ts": `it("[INV-01] paid first", () => {}); it("[INV-09] stale", () => {});`,
      "api/tests/test_orders.py": `@pytest.mark.invariant("INV-02")\ndef test_paid(): pass\n@pytest.mark.invariant("INV-08")\ndef test_stale(): pass\n`,
    });
    expect(result.testFileCount).toBe(2);
    expect(result.untested.map((r) => r.id)).toEqual(["INV-03"]);
    expect(result.links.map((l) => `${l.file}:${l.id}`)).toEqual(["web/orders.test.ts:INV-01", "api/tests/test_orders.py:INV-02"]);
    expect(result.unknownMarkers.map((m) => `${m.file}:${m.id}`)).toEqual(["api/tests/test_orders.py:INV-08", "web/orders.test.ts:INV-09"]);
  });
});

describe("check with a JS lexical fault", () => {
  const run = async (ids: string[], files: Record<string, string>) => {
    const warnings: string[] = [];
    const result = await checkFile(repo(ids, files), schema, { warn: (m) => warnings.push(m) });
    return { result, warnings };
  };

  // The reproduction from issue #76: an apostrophe in JSX text opened a string that never closed.
  const issue76 = [
    `describe("[INV-01] banner", () => {`,
    `  it.skip("shows text", () => {`,
    `    render(<p>don't panic</p>);`,
    `  });`,
    `});`,
    ``,
    `describe("[INV-02] other", () => {`,
    `  it.skip("y", () => {});`,
    `});`,
    ``,
    `it("unrelated helper test", () => {`,
    `  expect(1).toBe(1);`,
    `});`,
    ``,
  ].join("\n");

  // Maintainer decision (2026-12-11): in files read as JSX, an apostrophe in JSX text is
  // plain text, so the #76 reproduction links correctly; in .ts/.mts/.cts, where JSX is not read, it still fails closed.
  it.each(["ui.test.tsx", "ui.test.jsx", "ui.test.js", "ui.test.mjs", "ui.test.cjs"])(
    "[INV-07] reads a JSX file whose text holds an apostrophe with correct links (issue #76): %s",
    async (name) => {
      const { result, warnings } = await run(["INV-01", "INV-02"], { [name]: issue76 });
      expect(warnings).toEqual([]);
      expect(result.ok).toBe(false);
      expect(result.untested).toEqual([
        { id: "INV-01", path: "/rules/0", skipped: 1 },
        { id: "INV-02", path: "/rules/1", skipped: 1 },
      ]);
      expect(result.links.filter((l) => l.test === "unrelated helper test")).toEqual([]);
      expect(result.links).toEqual([
        { id: "INV-01", file: name, line: 2, test: "shows text", active: false, via: "marker", ref: `${name}::[INV-01] banner > shows text` },
        { id: "INV-02", file: name, line: 8, test: "y", active: false, via: "marker", ref: `${name}::[INV-02] other > y` },
      ]);
    },
  );

  it.each(["ui.test.ts", "ui.test.mts", "ui.test.cts"])(
    "[INV-07] still withholds coverage from the issue #76 file where JSX is not read: %s",
    async (name) => {
      const { result, warnings } = await run(["INV-01", "INV-02"], { [name]: issue76 });
      expect(result.ok).toBe(false);
      expect(result.untested.map((r) => r.id)).toEqual(["INV-01", "INV-02"]);
      expect(result.links).toEqual([]);
      expect(result.warnings).toEqual([
        { code: "lexical-fault", message: `${name}:3:18: unterminated string; this file supplies no coverage`, path: name, line: 3 },
        notApproved(2),
      ]);
      expect(warnings).toEqual([result.warnings[0]!.message]);
    },
  );

  it.each(["ui.test.tsx", "ui.test.jsx", "ui.test.js", "ui.test.mjs", "ui.test.cjs"])(
    "[INV-07] reads the single-line variant of issue #76 with correct links: %s",
    async (name) => {
      const { result, warnings } = await run(["INV-01", "INV-02"], { [name]: issue76.replace(/\n\s*/g, " ") });
      expect(warnings).toEqual([]);
      expect(result.ok).toBe(false);
      expect(result.untested.map((r) => `${r.id}:${r.skipped}`)).toEqual(["INV-01:1", "INV-02:1"]);
      expect(result.links.filter((l) => l.test === "unrelated helper test")).toEqual([]);
      expect(result.links.map((l) => `${l.id}:${l.test}:${l.active}`)).toEqual(["INV-01:shows text:false", "INV-02:y:false"]);
    },
  );

  it.each(["ui.test.ts", "ui.test.mts", "ui.test.cts"])(
    "[INV-07] still withholds coverage from the single-line variant of issue #76 where JSX is not read: %s",
    async (name) => {
      const { result } = await run(["INV-01", "INV-02"], { [name]: issue76.replace(/\n\s*/g, " ") });
      expect(result.ok).toBe(false);
      expect(result.untested.map((r) => r.id)).toEqual(["INV-01", "INV-02"]);
      expect(result.links).toEqual([]);
      expect(result.warnings).toEqual([
        {
          code: "lexical-fault",
          message: expect.stringMatching(new RegExp(`^${name.replace(".", "\\.")}:1:\\d+: unterminated string; this file supplies no coverage$`)),
          path: name,
          line: 1,
        },
        notApproved(2),
      ]);
    },
  );

  it("[INV-07] withholds coverage from a test file it cannot tokenize, and only from that file", async () => {
    const { result, warnings } = await run(["INV-01", "INV-02"], {
      "test/a_string.test.ts": `it("[INV-01] a", () => {});\nit("[INV-01] b", () => { const s = "never closed;\n});\n`,
      "test/b_template.test.ts": "it(\"[INV-01] a\", () => {});\nit(\"[INV-01] b\", () => { const s = `never closed; });\n",
      "test/c_brackets.test.ts": `it("[INV-01] a", () => {});\ndescribe("x", () => {\n  it("[INV-01] b", () => {});\n`,
      "test/d_closer.test.ts": `it("[INV-01] a", () => {});\n});\nit("[INV-01] b", () => {});\n`,
      "test/e_good.test.ts": `it("[INV-02] fine", () => {});\n`,
    });
    expect(result.untested).toEqual([{ id: "INV-01", path: "/rules/0", skipped: 0 }]);
    expect(result.links.map((l) => `${l.file}:${l.id}`)).toEqual(["test/e_good.test.ts:INV-02"]);
    expect(result.testFileCount).toBe(5);
    expect(warnings).toEqual([
      "test/a_string.test.ts:2:36: unterminated string; this file supplies no coverage",
      "test/b_template.test.ts:2:36: unterminated template literal; this file supplies no coverage",
      "test/c_brackets.test.ts:2:9: '(' was never closed; this file supplies no coverage",
      "test/d_closer.test.ts:2:1: unmatched '}'; this file supplies no coverage",
    ]);
    expect(result.warnings.map((w) => `${w.code}:${w.path}:${w.line}`)).toEqual([
      "lexical-fault:test/a_string.test.ts:2",
      "lexical-fault:test/b_template.test.ts:2",
      "lexical-fault:test/c_brackets.test.ts:2",
      "lexical-fault:test/d_closer.test.ts:2",
      "rules-not-approved:invariants.yaml:undefined",
    ]);
  });

  it("[INV-07] still reports unknown markers read before a JS lexical fault, as for pytest", async () => {
    const { result, warnings } = await run(["INV-01"], {
      "a.test.ts": `it("[INV-01] ok", () => {});\nit("[INV-77] stale", () => {});\nconst s = 'never closed;\nit("[INV-78] after the fault", () => {});\n`,
    });
    expect(result.ok).toBe(false);
    expect(result.untested.map((r) => r.id)).toEqual(["INV-01"]);
    expect(result.unknownMarkers.map((m) => `${m.file}:${m.line}:${m.id}`)).toEqual(["a.test.ts:2:INV-77"]);
    expect(warnings).toEqual(["a.test.ts:3:11: unterminated string; this file supplies no coverage"]);
  });

  it.each([
    ["apostrophes in comments", `// don't panic\n/* it's fine\n   isn't it */\nit("[INV-01] a", () => {});\n`],
    ["apostrophes in double-quoted and template strings", "it(\"[INV-01] doesn't fail\", () => {\n  expect(`it's ${\"don't\"}`).toBe(\"it's don't\");\n});\n"],
    ["apostrophes and brackets in regex literals", `it("[INV-01] a", () => {\n  expect(s).toMatch(/don't [(]/);\n  expect(s.replace(/['"]/g, "")).toBe(x);\n});\n`],
    ["a line-continued single-quoted string with CRLF", `it("[INV-01] a", () => {\r\n  const s = 'one \\\r\n  two';\r\n});\r\n`],
    ["a regex opening a template substitution", "it(\"[INV-01] a\", () => {\n  const u = `/${/^\\w:/.test(f) ? \"@fs/\" : \"\"}${f}`.replace(/\\/+/g, \"/\");\n});\n"],
    ["divisions that are not regexes", `it("[INV-01] a", () => {\n  expect(a / b / (c / d)).toBe(x[0] / 2);\n});\n`],
    ["divisions after a keyword-named property", `it("[INV-01] a", () => {\n  expect(range.in / 2).toBe(1);\n  expect(stats.delete / (total)).toBe(1);\n});\n`],
  ])("[INV-07] raises no lexical fault and keeps coverage for %s", async (_label, source) => {
    const { result, warnings } = await run(["INV-01"], { "a.test.ts": source });
    expect(warnings).toEqual([]);
    expect(result).toMatchObject({ ok: true, untested: [] });
    expect(result.links.map((l) => `${l.id}:${l.active}`)).toEqual(["INV-01:true"]);
  });

  it("[INV-07] reads JSX closing tags without a lexical fault and keeps suite markers inside their suite", async () => {
    const { result, warnings } = await run(["INV-01", "INV-02"], {
      "ui.test.tsx": [
        `describe("[INV-01] banner", () => {`,
        `  it.skip("shows text", () => {`,
        `    render(<p>hello <b>world</b></p>);`,
        `    render(<><Banner title="x" /><br/></>);`,
        `  });`,
        `});`,
        `it("[INV-02] other", () => {`,
        `  render(<div className={a / b}>text</div>);`,
        `});`,
        `it("unrelated helper test", () => {});`,
      ].join("\n"),
    });
    expect(warnings).toEqual([]);
    expect(result.untested).toEqual([{ id: "INV-01", path: "/rules/0", skipped: 1 }]);
    expect(result.links).toEqual([
      { id: "INV-01", file: "ui.test.tsx", line: 2, test: "shows text", active: false, via: "marker", ref: "ui.test.tsx::[INV-01] banner > shows text" },
      { id: "INV-02", file: "ui.test.tsx", line: 7, test: "[INV-02] other", active: true, via: "marker", ref: "ui.test.tsx::[INV-02] other" },
    ]);
  });

  it("[INV-07] raises no lexical fault on this repository's own test files", async () => {
    const result = await checkFile(fileURLToPath(new URL("../../../invariants.yaml", import.meta.url)), schema);
    expect(result.warnings).toEqual([]);
  });
});

describe("check with quotes that pair up in JSX text (issue #81)", () => {
  const run = async (ids: string[], files: Record<string, string>) => {
    const warnings: string[] = [];
    const result = await checkFile(repo(ids, files), schema, { warn: (m) => warnings.push(m) });
    return { result, warnings };
  };

  // INV-01 is guarded only by the skipped test "x"; "y" sits in an unrelated suite.
  const notLinkedToY = (result: Awaited<ReturnType<typeof checkFile>>) => {
    expect(result.ok).toBe(false);
    expect(result.untested.map((r) => r.id)).toContain("INV-01");
    expect(result.links.filter((l) => l.id === "INV-01" && l.test === "y")).toEqual([]);
  };

  const singleLine =
    `describe("[INV-01] a", () => { render(<p>don't</p>); it.skip("x", () => {}); }); ` +
    `describe("b", () => { render(<p>won't</p>); it("y", () => {}); }); it("[INV-02] z", () => {});\n`;

  // Exit code of `invariantly check` on the registry `run` just wrote (the last repo created).
  const exitCode = (registryFile: string) =>
    spawnSync(process.execPath, [fileURLToPath(new URL("../dist/index.js", import.meta.url)), "check", registryFile], { encoding: "utf8" }).status;
  const runWithExit = async (ids: string[], files: Record<string, string>) => {
    const file = repo(ids, files);
    const warnings: string[] = [];
    const result = await checkFile(file, schema, { warn: (m) => warnings.push(m) });
    return { result, warnings, exit: exitCode(file) };
  };

  it.each(["ui.test.tsx", "ui.test.jsx", "ui.test.js"])(
    "[INV-07] the single-line reproduction of issue #81 gives no false link (%s)",
    async (name) => {
      const { result, warnings, exit } = await runWithExit(["INV-01", "INV-02"], { [name]: singleLine });
      notLinkedToY(result);
      expect(exit).toBe(1);
      expect(result.untested).toEqual([{ id: "INV-01", path: "/rules/0", skipped: 1 }]);
      expect(result.links).toEqual([
        { id: "INV-01", file: name, line: 1, test: "x", active: false, via: "marker", ref: `${name}::[INV-01] a > x` },
        { id: "INV-02", file: name, line: 1, test: "[INV-02] z", active: true, via: "marker", ref: `${name}::[INV-02] z` },
      ]);
      expect(warnings).toEqual([]);
    },
  );

  const multiLine = [
    `describe("[INV-01] a", () => {`,
    `  render(<p>don't</p>); it.skip("x", () => {}); }); describe("b", () => { render(<p>won't</p>);`,
    `  it("y", () => {});`,
    `});`,
    `it("[INV-02] z", () => {});`,
    ``,
  ].join("\n");

  it("[INV-07] the multi-line variant of issue #81 gives no false link", async () => {
    const { result, warnings, exit } = await runWithExit(["INV-01", "INV-02"], { "ui.test.tsx": multiLine });
    notLinkedToY(result);
    expect(exit).toBe(1);
    expect(result.untested).toEqual([{ id: "INV-01", path: "/rules/0", skipped: 1 }]);
    expect(result.links).toEqual([
      { id: "INV-01", file: "ui.test.tsx", line: 2, test: "x", active: false, via: "marker", ref: "ui.test.tsx::[INV-01] a > x" },
      { id: "INV-02", file: "ui.test.tsx", line: 5, test: "[INV-02] z", active: true, via: "marker", ref: "ui.test.tsx::[INV-02] z" },
    ]);
    expect(warnings).toEqual([]);
  });

  it.each([
    ["single-line", singleLine, `ui.test.ts:1:45: quote directly after "don"; this file supplies no coverage`],
    ["multi-line", multiLine, `ui.test.ts:2:16: quote directly after "don"; this file supplies no coverage`],
  ])("[INV-07] the %s reproduction of issue #81 still fails closed in .ts, where JSX is not read", async (_label, source, message) => {
    const { result, warnings, exit } = await runWithExit(["INV-01", "INV-02"], { "ui.test.ts": source });
    expect(exit).toBe(1);
    expect(result.untested.map((r) => r.id)).toEqual(["INV-01", "INV-02"]);
    expect(result.links).toEqual([]);
    expect(warnings).toEqual([message]);
  });

  it("[INV-07] the <Text value=x>don't</Text> … t('won't') variant of issue #81 gives no false link", async () => {
    const source = [
      `describe("[INV-01] a", () => {`,
      `  render(<Text value=x>don't</Text>); it.skip("x", () => {}); }); describe("b", () => { t('won't');`,
      `  it("y", () => {});`,
      `});`,
      `it("[INV-02] z", () => {});`,
      ``,
    ].join("\n");
    for (const name of ["ui.test.tsx", "ui.test.js"]) {
      const { result, warnings } = await run(["INV-01", "INV-02"], { [name]: source });
      notLinkedToY(result);
      expect(result.links).toEqual([]);
      expect(warnings).toEqual([expect.stringMatching(new RegExp(`^${name.replace(".", "\\.")}:2:\\d+: .+; this file supplies no coverage$`))]);
    }
  });

  // The variant the PR #80 reviewer described: one backtick in JSX text in one suite, another in a later suite.
  const backticks = [
    `describe("[INV-01] a", () => {`,
    "  render(<p>press `Enter</p>);",
    `  it.skip("x", () => {});`,
    `});`,
    `describe("b", () => {`,
    "  render(<p>or `Esc</p>);",
    `  it("y", () => {});`,
    `});`,
    `it("[INV-02] z", () => {});`,
    ``,
  ].join("\n");

  it("[INV-07] backticks that pair up across JSX text in two suites are read as text in .tsx", async () => {
    const { result, warnings } = await run(["INV-01", "INV-02"], { "ui.test.tsx": backticks });
    expect(warnings).toEqual([]);
    expect(result.untested).toEqual([{ id: "INV-01", path: "/rules/0", skipped: 1 }]);
    expect(result.links).toEqual([
      { id: "INV-01", file: "ui.test.tsx", line: 3, test: "x", active: false, via: "marker", ref: "ui.test.tsx::[INV-01] a > x" },
      { id: "INV-02", file: "ui.test.tsx", line: 9, test: "[INV-02] z", active: true, via: "marker", ref: "ui.test.tsx::[INV-02] z" },
    ]);
  });

  it("[INV-07] reads quotes, brackets and // in .tsx JSX text as text and keeps links correct", async () => {
    const source = [
      `describe("[INV-01] a", () => {`,
      `  render(<p>say "hi" :) see https://example.com {"don't"} ('x' [</p>);`,
      `  render(<Foo bar="it's" baz='say "hi"' qux={1} {...rest} />);`,
      `  it.skip("x", () => {});`,
      `});`,
      `describe("b", () => {`,
      `  render(<p>rock 'n roll {/* note */} "</p>);`,
      `  it("y", () => {});`,
      `});`,
      `it("[INV-02] z", () => {});`,
      ``,
    ].join("\n");
    for (const name of ["ui.test.tsx", "ui.test.jsx"]) {
      const { result, warnings } = await run(["INV-01", "INV-02"], { [name]: source });
      expect(warnings).toEqual([]);
      expect(result.untested).toEqual([{ id: "INV-01", path: "/rules/0", skipped: 1 }]);
      expect(result.links.map((l) => `${l.id}:${l.test}:${l.active}`)).toEqual(["INV-01:x:false", "INV-02:[INV-02] z:true"]);
    }
  });

  it.each([
    ["an element that is never closed", `it("[INV-01] a", () => { render(<p>hello); });\n`],
    ["a closing tag that does not match", `it("[INV-01] a", () => { render(<p>hello</b>); });\n`],
    ["a '}' in JSX text", `it("[INV-01] a", () => { render(<p>a } b</p>); });\n`],
    ["an attribute value that is neither a string nor an expression", `it("[INV-01] a", () => { render(<p a=b>x</p>); });\n`],
  ])("[INV-07] fails closed on malformed JSX in .tsx: %s", async (_label, source) => {
    const { result, warnings } = await run(["INV-01"], { "ui.test.tsx": source });
    expect(result.links).toEqual([]);
    expect(warnings).toEqual([expect.stringMatching(/^ui\.test\.tsx:1:\d+: .+; this file supplies no coverage$/)]);
  });

  it.each([
    ["minified string after keywords", `it("[INV-01] a", () => {\n  function f(x){switch(x){case"a":return'x';default:return typeof'x'}}\n  if('a'in{a:1})void"x";\n});\n`],
    ["more keywords before a string", `import'./setup';\nimport x from"./x";\nexport*from'./y';\nit("[INV-01] a", async function*(){ for(const c of"ab")yield"c"; await'x'; throw"e"; });\n`],
    ["tagged templates", "it(\"[INV-01] a\", () => {\n  const q = sql`select 'x'`;\n  expect(String.raw`a\\b`).toBe(html`<p>don't</p>`);\n});\n"],
    ["TS generics", `it("[INV-01] a", () => {\n  const m: Map<string, Array<number>> = new Map<string, Array<number>>();\n  const s = useState<string>("");\n});\n`],
    ["comparisons next to strings", `it("[INV-01] a", () => {\n  expect(a > 'b' && a < "b").toBe(c<d && e>f);\n  for (let i = 0; i++ < n;) x!<y;\n});\n`],
  ])("[INV-07] raises no lexical fault on valid code: %s", async (_label, source) => {
    for (const name of ["a.test.ts", "a.test.tsx"]) {
      const { result, warnings } = await run(["INV-01"], { [name]: source });
      expect(warnings).toEqual([]);
      expect(result.links.map((l) => `${l.id}:${l.active}`)).toEqual(["INV-01:true"]);
    }
  });

  it.each([
    ["arrow functions with type parameters", `it("[INV-01] a", () => {\n  const id = <T,>(x: T) => x;\n  const f = <T extends object>(x: T): T => x;\n  const g = <const T,>(x: T) => x;\n  expect(id('x')).toBe(f("y"));\n});\n`],
    ["JSX attribute strings and expressions", `it("[INV-01] a", () => {\n  render(<Foo bar="it's" baz='a "b"' on={() => { if (a < b) return 'x'; }} />);\n  render(cond ? <a href="x">{list.map((i) => <li key={i}>{i}</li>)}</a> : <></>);\n});\n`],
    ["JSX after return and in arrays", `it("[INV-01] a", () => {\n  const C = () => { return <div>it is (fine)</div>; };\n  const items = [<A />, <B.C x="1" />, <svg:rect />];\n});\n`],
  ])("[INV-07] raises no lexical fault on valid .tsx code: %s", async (_label, source) => {
    const { result, warnings } = await run(["INV-01"], { "a.test.tsx": source });
    expect(warnings).toEqual([]);
    expect(result.links.map((l) => `${l.id}:${l.active}`)).toEqual(["INV-01:true"]);
  });
});

describe("check reads JSX in .js, .mjs and .cjs test files", () => {
  const run = async (ids: string[], files: Record<string, string>) => {
    const warnings: string[] = [];
    const result = await checkFile(repo(ids, files), schema, { warn: (m) => warnings.push(m) });
    return { result, warnings };
  };
  const JS = ["ui.test.js", "ui.test.mjs", "ui.test.cjs"];

  // Verified in PR #82: as `.js`, the two quotes on one line were read as one string and `y` was linked to INV-01.
  const quotes =
    `describe("[INV-01] a", () => { render(<p>rock 'n roll</p>); it.skip("x", () => {}); }); ` +
    `describe("b", () => { render(<p>'cause</p>); it("y", () => {}); }); it("[INV-02] z", () => {});\n`;
  const backticks = [
    `describe("[INV-01] a", () => {`,
    "  render(<p>press `Enter</p>);",
    `  it.skip("x", () => {});`,
    `});`,
    `describe("b", () => {`,
    "  render(<p>or `Esc</p>);",
    `  it("y", () => {});`,
    `});`,
    `it("[INV-02] z", () => {});`,
    ``,
  ].join("\n");

  it.each(JS)("[INV-07] quotes that pair up across JSX text give no false link in %s", async (name) => {
    const { result, warnings } = await run(["INV-01", "INV-02"], { [name]: quotes });
    expect(warnings).toEqual([]);
    expect(result.ok).toBe(false);
    expect(result.untested).toEqual([{ id: "INV-01", path: "/rules/0", skipped: 1 }]);
    expect(result.links.filter((l) => l.id === "INV-01" && l.test === "y")).toEqual([]);
    expect(result.links.map((l) => `${l.id}:${l.test}:${l.active}`)).toEqual(["INV-01:x:false", "INV-02:[INV-02] z:true"]);
  });

  it.each(JS)("[INV-07] backticks that pair up across JSX text give no false link in %s", async (name) => {
    const { result, warnings } = await run(["INV-01", "INV-02"], { [name]: backticks });
    expect(warnings).toEqual([]);
    expect(result.untested).toEqual([{ id: "INV-01", path: "/rules/0", skipped: 1 }]);
    expect(result.links.map((l) => `${l.id}:${l.test}:${l.active}`)).toEqual(["INV-01:x:false", "INV-02:[INV-02] z:true"]);
  });

  it.each([
    ["comparisons and shifts", `it("[INV-01] a", () => {\n  if (a < b && c > d) x = a<b ? 'l' : "g";\n  for (let i = 0; i < n; i++) y = i << 2 >> 1 >>> 0;\n  while (i-- < 0) z = f(a) < g[0];\n});\n`],
    ["comparisons next to strings and templates", "it(\"[INV-01] a\", () => {\n  expect(a > 'b' && a < \"b\" && `x` < y).toBe(true);\n});\n"],
    ["minified code", `it("[INV-01] a", function(){var e=1;switch(e){case"a":return'x';default:return typeof'x'}if(e<2&&e>0)void"x";return e<this.n?1:0});\n`],
    ["Flow-style annotations outside expressions", `it("[INV-01] a", () => {\n  function id<T>(x: T): T { return x; }\n  const m: Map<string, Array<number>> = new Map();\n});\n`],
    ["JSX elements, attributes and text", `it("[INV-01] a", () => {\n  render(<Foo bar="it's" on={() => a < b}>say "hi" :) https://x.y/z ({n})</Foo>);\n  const C = () => <><b>rock 'n' roll</b></>;\n});\n`],
    ["a regex and a division", `it("[INV-01] a", () => {\n  expect(/<p>/.test(s)).toBe(a / b < 1);\n});\n`],
  ])("[INV-07] keeps coverage for valid .js, .mjs and .cjs code: %s", async (_label, source) => {
    for (const name of JS) {
      const { result, warnings } = await run(["INV-01"], { [name]: source });
      expect(warnings).toEqual([]);
      expect(result.links.map((l) => `${l.id}:${l.active}`)).toEqual(["INV-01:true"]);
    }
  });

  it("[INV-07] fails closed on a Flow-style generic arrow function in a .js file", async () => {
    const { result, warnings } = await run(["INV-01"], {
      "ui.test.js": `it("[INV-01] a", () => {\n  const id = <T>(x: T): T => x;\n  expect(id(1)).toBe(1);\n});\n`,
    });
    expect(result.links).toEqual([]);
    expect(warnings).toEqual([expect.stringMatching(/^ui\.test\.js:\d+:\d+: .+; this file supplies no coverage$/)]);
  });

  it("[INV-07] does not read JSX in .ts, .mts and .cts files, where <T>x is a type assertion", async () => {
    for (const name of ["a.test.ts", "a.test.mts", "a.test.cts"]) {
      const { result, warnings } = await run(["INV-01"], { [name]: `it("[INV-01] a", () => {\n  const n = <number>value;\n  expect(n).toBe(1);\n});\n` });
      expect(warnings).toEqual([]);
      expect(result.links.map((l) => `${l.id}:${l.active}`)).toEqual(["INV-01:true"]);
    }
  });
});

describe("check reads quotes in JSX text as text", () => {
  const JSX_FILES = ["ui.test.tsx", "ui.test.jsx", "ui.test.js", "ui.test.mjs", "ui.test.cjs"];
  const run = async (ids: string[], files: Record<string, string>) => {
    const file = repo(ids, files);
    const warnings: string[] = [];
    const result = await checkFile(file, schema, { warn: (m) => warnings.push(m) });
    const exit = spawnSync(process.execPath, [fileURLToPath(new URL("../dist/index.js", import.meta.url)), "check", file], { encoding: "utf8" }).status;
    return { result, warnings, exit };
  };
  const lines = (...l: string[]) => [...l, ""].join("\n");

  // Every false-green reproduction from #76, #81 and #83 (and the PR #80/#81 review variants). In each, INV-01 is
  // guarded only by skipped tests; a false green linked a later, unrelated active test to it.
  const issue76 = lines(
    `describe("[INV-01] banner", () => {`, `  it.skip("shows text", () => {`, `    render(<p>don't panic</p>);`, `  });`, `});`,
    ``, `describe("[INV-02] other", () => {`, `  it.skip("y", () => {});`, `});`, ``, `it("unrelated helper test", () => {`, `  expect(1).toBe(1);`, `});`,
  );
  const reproductions: [string, string][] = [
    ["#76 multi-line apostrophe", issue76],
    ["#76 single-line apostrophe", issue76.replace(/\n\s*/g, " ")],
    ["PR #80 JSX without an apostrophe", lines(`describe("[INV-01] a", () => {`, `  it.skip("x", () => { render(<p>hello</p>); });`, `});`, `it("[INV-02] other", () => {});`, `it("unrelated helper test", () => {});`)],
    ["#81 paired quotes, single line", `describe("[INV-01] a", () => { render(<p>don't</p>); it.skip("x", () => {}); }); describe("b", () => { render(<p>won't</p>); it("y", () => {}); }); it("[INV-02] z", () => {});\n`],
    ["#81 paired quotes, multi-line", lines(`describe("[INV-01] a", () => {`, `  render(<p>don't</p>); it.skip("x", () => {}); }); describe("b", () => { render(<p>won't</p>);`, `  it("y", () => {});`, `});`, `it("[INV-02] z", () => {});`)],
    ["#81 <Text value=x>don't</Text> … t('won't')", lines(`describe("[INV-01] a", () => {`, `  render(<Text value=x>don't</Text>); it.skip("x", () => {}); }); describe("b", () => { t('won't');`, `  it("y", () => {});`, `});`, `it("[INV-02] z", () => {});`)],
    ["#81 backticks across two suites", lines(`describe("[INV-01] a", () => {`, "  render(<p>press `Enter</p>);", `  it.skip("x", () => {});`, `});`, `describe("b", () => {`, "  render(<p>or `Esc</p>);", `  it("y", () => {});`, `});`, `it("[INV-02] z", () => {});`)],
    ["#83 paired quotes after spaces", `describe("[INV-01] a", () => { render(<p>rock 'n roll</p>); it.skip("x", () => {}); }); describe("b", () => { render(<p>'cause</p>); it("y", () => {}); }); it("[INV-02] z", () => {});\n`],
    ["#83 double quotes after spaces", `describe("[INV-01] a", () => { render(<p>say "hi</p>); it.skip("x", () => {}); }); describe("b", () => { render(<p>"bye</p>); it("y", () => {}); }); it("[INV-02] z", () => {});\n`],
  ];
  const cases = reproductions.flatMap(([label, source]) => JSX_FILES.map((name) => [label, name, source] as const));

  it.each(cases)("[INV-07] the %s reproduction stays non-green in %s", async (_label, name, source) => {
    const { result, exit } = await run(["INV-01", "INV-02"], { [name]: source });
    expect(exit).toBe(1);
    expect(result.ok).toBe(false);
    expect(result.untested.map((r) => r.id)).toContain("INV-01");
    expect(result.links.filter((l) => l.id === "INV-01" && l.active)).toEqual([]);
  });

  it.each(JSX_FILES)("[INV-07] a React Testing Library test with quotes, brackets, & and // in JSX text keeps its coverage: %s", async (name) => {
    const source = lines(
      `import { render, screen } from "@testing-library/react";`,
      ``,
      `describe("[INV-01] checkout banner", () => {`,
      `  it("shows the warning", () => {`,
      `    render(`,
      `      <Banner kind="warning" title='Heads up'>`,
      `        <p>Don't stop now, it's almost done.</p>`,
      `        <p>Press "Pay" to finish (5) items & save</p>`,
      `        <a href="https://example.com/help">https://example.com/help // docs</a>`,
      `        <span>{count > 1 ? "items" : 'item'}</span>`,
      `      </Banner>,`,
      `    );`,
      `    expect(screen.getByText(/don't stop/i)).toBeTruthy();`,
      `  });`,
      `});`,
      ``,
      `it("[INV-02] renders the footer", () => {`,
      `  render(<footer>We're here: Mon–Fri (9–17) & "on call"</footer>);`,
      `});`,
    );
    const { result, warnings, exit } = await run(["INV-01", "INV-02"], { [name]: source });
    expect(warnings).toEqual([]);
    expect(exit).toBe(0);
    expect(result.links).toEqual([
      { id: "INV-01", file: name, line: 4, test: "shows the warning", active: true, via: "marker", ref: `${name}::[INV-01] checkout banner > shows the warning` },
      { id: "INV-02", file: name, line: 17, test: "[INV-02] renders the footer", active: true, via: "marker", ref: `${name}::[INV-02] renders the footer` },
    ]);
  });

  it.each([
    ["a JSX attribute expression", `it("[INV-01] a", () => { render(<p title={don't}>x</p>); });\n`],
    ["a {…} container in JSX text", `it("[INV-01] a", () => { render(<p>{won't}</p>); });\n`],
  ])("[INV-07] still faults on a quote directly after a word in %s", async (_label, source) => {
    for (const name of ["ui.test.tsx", "ui.test.js"]) {
      const { result, warnings } = await run(["INV-01"], { [name]: source });
      expect(result.links).toEqual([]);
      expect(warnings).toEqual([expect.stringMatching(new RegExp(`^${name.replace(".", "\\.")}:1:\\d+: .+; this file supplies no coverage$`))]);
    }
  });
});

describe("check collects structured warnings", () => {
  const marked = `@pytest.mark.invariant("INV-01")\ndef test_a(): pass\n`;
  const run = async (files: Record<string, string>) => {
    const messages: string[] = [];
    const result = await checkFile(repo(["INV-01"], files), schema, { warn: (m) => messages.push(m) });
    // The `warn` callback still receives every message, in the same order, except `rules-not-approved`:
    // the CLI prints that one as an `ℹ` line on stdout, not as a `⚠` warning.
    expect(messages).toEqual(result.warnings.filter((w) => w.code !== "rules-not-approved").map((w) => w.message));
    return result;
  };

  it("returns an empty list when nothing produces a diagnostic, and works without a warn callback", async () => {
    expect((await run({ "test_a.py": marked })).warnings).toEqual([notApproved(1)]);
    const result = await checkFile(repo(["INV-01"], { "test_a.py": `@pytest.mark.skipif(X, reason="x")\n${marked}` }), schema);
    expect(result.warnings.map((w) => w.code)).toEqual(["skipif-runtime-condition", "rules-not-approved"]);
  });

  it("returns an empty list for an invalid registry", async () => {
    const result = await checkFile(repo(["INV-01", "INV-01"], { "pytest.ini": `[pytest]\npython_functions = x\n` }), schema);
    expect(result.ok).toBe(false);
    expect(result.warnings).toEqual([]);
  });

  it("reports skipif-runtime-condition with the test file and the def line", async () => {
    const result = await run({ "tests/test_maybe.py": `import pytest\n@pytest.mark.skipif(X, reason="x")\n${marked}` });
    expect(result.warnings).toEqual([
      {
        code: "skipif-runtime-condition",
        message: "tests/test_maybe.py:4: test_a: coverage depends on a runtime condition (skipif)",
        path: "tests/test_maybe.py",
        line: 4,
      },
      notApproved(1),
    ]);
  });

  it("reports lexical-fault with the fault line, and the column in the message", async () => {
    const result = await run({ "tests/test_broken.py": `${marked}def test_bad():\n    x = "never closed\n` });
    expect(result.warnings).toEqual([
      {
        code: "lexical-fault",
        message: "tests/test_broken.py:4:9: unterminated string; this file supplies no coverage",
        path: "tests/test_broken.py",
        line: 4,
      },
      notApproved(1),
    ]);
  });

  it("reports pytest-option-ignored for the configuration file, without a line", async () => {
    const result = await run({ "pytest.ini": `[pytest]\npython_functions = check_*\n`, "test_a.py": marked });
    expect(result.warnings).toEqual([
      {
        code: "pytest-option-ignored",
        message: "pytest.ini: python_functions not evaluated; Python coverage may include tests pytest does not select",
        path: "pytest.ini",
      },
      notApproved(1),
    ]);
    expect(result.warnings[0]).not.toHaveProperty("line");
  });

  it.each([
    ["pytest.ini", `[pytest]\naddopts = -m "smoke and not slow"\n`],
    ["pyproject.toml", `[tool.pytest.ini_options]\ntestpaths = ["tests"\n`],
    ["setup.cfg", `[tool:pytest]\n  continuation\n`],
  ])("reports pytest-config-invalid for %s, without a line", async (name, text) => {
    const result = await run({ [name]: text, "test_a.py": marked });
    expect(result.warnings).toHaveLength(2);
    expect(result.warnings[1]).toEqual(notApproved(1));
    expect(result.warnings[0]).toEqual({
      code: "pytest-config-invalid",
      message: expect.stringMatching(new RegExp(`^${name.replace(".", "\\.")}: .*; Python tests supply no coverage$`)),
      path: name,
    });
  });
});

describe("check is read-only and offline", () => {
  const snapshot = (root: string): string[] =>
    readdirSync(root, { recursive: true, withFileTypes: true })
      .map((e) => join(e.parentPath, e.name))
      .map((p) => `${p} ${statSync(p).size} ${statSync(p).mtimeMs}`)
      .sort();

  it("[INV-05] never writes, moves or deletes a file and never runs the scanned tests", async () => {
    const file = repo(["INV-01"], {
      // If check ever imported or ran this file, it would leave a sentinel behind.
      "test/a.test.ts": `import { writeFileSync } from "node:fs";\nwriteFileSync(new URL("./RAN", import.meta.url), "x");\nit("[INV-01] x", () => {});`,
      "test/b.test.js": `require("fs").writeFileSync(__dirname + "/RAN", "x");\nit("[INV-01] y", () => {});`,
    });
    const root = join(file, "..");
    const before = snapshot(root);
    await checkFile(file, schema);
    expect(snapshot(root)).toEqual(before);
  });

  const source = (name: string) => readFileSync(new URL(`../src/${name}`, import.meta.url), "utf8");
  const imports = (text: string) => [...text.matchAll(/^\s*import\s[^"']*["']([^"']+)["']/gm)].map((m) => m[1]);

  it("[INV-05] never runs Python or installs anything when scanning pytest files", async () => {
    const sentinel = (name: string) =>
      `import pathlib, subprocess\npathlib.Path(__file__).with_name("${name}").write_text("x")\nsubprocess.run(["pip", "install", "hypothesis"])\n`;
    const file = repo(["INV-01"], {
      "tests/conftest.py": sentinel("RAN_CONFTEST"),
      "tests/test_a.py": `${sentinel("RAN_TEST")}import pytest\n\n@pytest.mark.invariant("INV-01")\ndef test_a():\n    pass\n`,
      "pyproject.toml": `[tool.pytest.ini_options]\naddopts = "-p hypothesis"\n`,
    });
    const root = join(file, "..");
    const before = snapshot(root);
    const result = await checkFile(file, schema);
    expect(result.ok).toBe(true);
    expect(snapshot(root)).toEqual(before);
  });

  it("[INV-05] check.ts can only read: it imports no write, process or code-loading API", () => {
    const text = source("check.ts");
    expect(imports(text).sort()).toEqual(["./probe-read.js", "./report.js", "./validate.js", "node:fs/promises", "node:path", "yaml"]);
    expect(text).toMatch(/import \{ readdir, readFile \} from "node:fs\/promises";/);
    expect(text).not.toMatch(/\b(import\s*\(|require\s*\(|eval\s*\(|new Function)/);
  });

  it("[INV-05] [INV-39] probe-read.ts, which check uses for probe states, can only read: no write, process or code-loading API", () => {
    const text = source("probe-read.ts");
    expect(imports(text).sort()).toEqual(["./check.js", "./report.js", "ajv/dist/2020.js", "node:crypto", "node:fs/promises", "node:path", "yaml"]);
    // check.ts is imported for a type only (erased at build time).
    expect(text).toMatch(/^import type \{ TestLink \} from "\.\/check\.js";$/m);
    expect(text).toMatch(/import \{ constants, lstat, open, realpath \} from "node:fs\/promises";/);
    expect(text).not.toMatch(/\b(import\s*\(|require\s*\(|eval\s*\(|new Function)/);
    expect(text).not.toMatch(/\b(writeFile|appendFile|mkdir|rename|unlink|rm|rmdir|copyFile|symlink|truncate|chmod|utimes)\s*\(/);
    expect(text).not.toMatch(/O_WRONLY|O_RDWR|O_CREAT|O_TRUNC|O_APPEND/);
    // Every open is read-only and does not follow a final symbolic link.
    const opens = [...text.matchAll(/\bopen\(([^)]*)\)/g)].map((m) => m[1]);
    expect(opens.length).toBeGreaterThan(0);
    for (const args of opens) expect(args).toMatch(/constants\.O_RDONLY .*O_NOFOLLOW/);
  });

  it("[INV-05] git.ts and base.ts can only read: they import no write, process or code-loading API", () => {
    expect(imports(source("git.ts")).sort()).toEqual(["node:fs/promises", "node:path", "node:zlib"]);
    expect(imports(source("base.ts")).sort()).toEqual(["./check.js", "./git.js", "./validate.js", "node:path", "yaml"]);
    for (const name of ["git.ts", "base.ts"]) {
      const text = source(name);
      expect(text, name).not.toMatch(/\b(import\s*\(|require\s*\(|eval\s*\(|new Function)/);
      expect(text, name).not.toMatch(/\b(writeFile|appendFile|mkdir|rename|unlink|rm|rmdir|copyFile|symlink|truncate|chmod|utimes)\s*\(/);
    }
  });

  it("[INV-06] the check command imports no network, process or AI module", () => {
    const allowed = new Set([
      // node:crypto: report.ts hashes the report bytes it read, to compare with a provenance manifest (SHA-256 only).
      "node:crypto", "node:fs", "node:fs/promises", "node:path", "node:util", "node:zlib", "yaml", "ajv/dist/2020.js",
      "./base.js", "./check.js", "./draft-note.js", "./git.js", "./probe-read.js", "./report.js", "./validate.js",
    ]);
    for (const name of ["base.ts", "check.ts", "draft-note.ts", "git.ts", "index.ts", "probe-read.ts", "report.ts", "validate.ts"]) {
      const text = source(name);
      for (const spec of imports(text)) expect(allowed, `${name} imports ${spec}`).toContain(spec);
      expect(text, name).not.toMatch(/\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\b/);
      if (name !== "index.ts") expect(text, name).not.toMatch(/\bimport\s*\(/);
    }
    // index.ts loads its command modules lazily. Each dynamic import names one of the
    // allowed modules, `./doctor.js`, `./analyze.js`, `./propose.js`, `./link.js` or `./init.js`, the only modules that start a
    // process, or `./apply.js`, which starts none and writes invariants.yaml (INV-24); each is loaded for its own
    // command alone, which the runtime tests below (and apply.test.ts for apply, stamp.test.ts for stamp) confirm.
    // `./stamp.js` starts no process either and writes only <report>.provenance.json (INV-28).
    // `./probe.js` starts no process either and writes only invariants.probes.record.json (INV-37; probe.test.ts).
    const index = source("index.ts");
    const dynamic = [...index.matchAll(/\bimport\s*\(\s*"([^"]+)"\s*\)/g)].map((m) => m[1]);
    expect(dynamic.length).toBe([...index.matchAll(/\bimport\s*\(/g)].length);
    for (const spec of dynamic) expect([...allowed, "./doctor.js", "./analyze.js", "./propose.js", "./link.js", "./init.js", "./apply.js", "./stamp.js", "./probe.js"], `index.ts imports ${spec}`).toContain(spec);
    // ./doctor.js is imported exactly once, and only inside the `doctor` branch.
    const doctorImports = [...index.matchAll(/\bimport\s*\(\s*"\.\/doctor\.js"\s*\)/g)];
    expect(doctorImports).toHaveLength(1);
    const branch = index.indexOf(`if (command === "doctor") {`);
    expect(branch).toBeGreaterThan(-1);
    const branchEnd = index.indexOf("\n  }\n", branch);
    expect(doctorImports[0].index).toBeGreaterThan(branch);
    expect(doctorImports[0].index).toBeLessThan(branchEnd);
    // ./analyze.js is imported exactly once, and only inside the `analyze` branch.
    const analyzeImports = [...index.matchAll(/\bimport\s*\(\s*"\.\/analyze\.js"\s*\)/g)];
    expect(analyzeImports).toHaveLength(1);
    const analyzeBranch = index.indexOf(`if (command === "analyze") {`);
    expect(analyzeBranch).toBeGreaterThan(-1);
    const analyzeBranchEnd = index.indexOf("\n  }\n", analyzeBranch);
    expect(analyzeImports[0].index).toBeGreaterThan(analyzeBranch);
    expect(analyzeImports[0].index).toBeLessThan(analyzeBranchEnd);
    // ./propose.js is imported exactly once, and only inside the `propose` branch.
    const proposeImports = [...index.matchAll(/\bimport\s*\(\s*"\.\/propose\.js"\s*\)/g)];
    expect(proposeImports).toHaveLength(1);
    const proposeBranch = index.indexOf(`if (command === "propose") {`);
    expect(proposeBranch).toBeGreaterThan(-1);
    const proposeBranchEnd = index.indexOf("\n  }\n", proposeBranch);
    expect(proposeImports[0].index).toBeGreaterThan(proposeBranch);
    expect(proposeImports[0].index).toBeLessThan(proposeBranchEnd);
    // ./init.js is imported exactly once, and only inside the `init` branch.
    const initImports = [...index.matchAll(/\bimport\s*\(\s*"\.\/init\.js"\s*\)/g)];
    expect(initImports).toHaveLength(1);
    const initBranch = index.indexOf(`if (command === "init") {`);
    expect(initBranch).toBeGreaterThan(-1);
    const initBranchEnd = index.indexOf("\n  }\n", initBranch);
    expect(initImports[0].index).toBeGreaterThan(initBranch);
    expect(initImports[0].index).toBeLessThan(initBranchEnd);
    // ./link.js is imported exactly once, and only inside the `link` branch.
    const linkImports = [...index.matchAll(/\bimport\s*\(\s*"\.\/link\.js"\s*\)/g)];
    expect(linkImports).toHaveLength(1);
    const linkBranch = index.indexOf(`if (command === "link") {`);
    expect(linkBranch).toBeGreaterThan(-1);
    const linkBranchEnd = index.indexOf("\n  }\n", linkBranch);
    expect(linkImports[0].index).toBeGreaterThan(linkBranch);
    expect(linkImports[0].index).toBeLessThan(linkBranchEnd);
    // ./apply.js is imported exactly once, and only inside the `apply` branch.
    const applyImports = [...index.matchAll(/\bimport\s*\(\s*"\.\/apply\.js"\s*\)/g)];
    expect(applyImports).toHaveLength(1);
    const applyBranch = index.indexOf(`if (command === "apply") {`);
    expect(applyBranch).toBeGreaterThan(-1);
    const applyBranchEnd = index.indexOf("\n  }\n", applyBranch);
    expect(applyImports[0].index).toBeGreaterThan(applyBranch);
    expect(applyImports[0].index).toBeLessThan(applyBranchEnd);
    // ./stamp.js is imported exactly once, and only inside the `stamp` branch.
    const stampImports = [...index.matchAll(/\bimport\s*\(\s*"\.\/stamp\.js"\s*\)/g)];
    expect(stampImports).toHaveLength(1);
    const stampBranch = index.indexOf(`if (stampCall) {`);
    expect(stampBranch).toBeGreaterThan(-1);
    const stampBranchEnd = index.indexOf("\n  }\n", stampBranch);
    expect(stampImports[0].index).toBeGreaterThan(stampBranch);
    expect(stampImports[0].index).toBeLessThan(stampBranchEnd);
    expect(index).not.toMatch(/\brequire\s*\(|\beval\s*\(|new Function/);
  });

  it("[INV-06] running check or validate resolves no network or process module", () => {
    const bin = fileURLToPath(new URL("../dist/index.js", import.meta.url));
    const preload = fileURLToPath(new URL("./fixtures/import-trace.mjs", import.meta.url));
    const registryFile = fileURLToPath(new URL("../../../invariants.yaml", import.meta.url));
    const forbidden = /^node:(child_process|net|http|https|http2|tls|dgram|dns|cluster|worker_threads|inspector)(\/|$)/;
    const resolved = (args: string[], extraEnv: Record<string, string> = {}) => {
      const trace = join(mkdtempSync(join(tmpdir(), "invariantly-imports-")), "imports.jsonl");
      writeFileSync(trace, "");
      const { CI: _ci, ...env } = process.env;
      const r = spawnSync(process.execPath, ["--import", preload, bin, ...args], { encoding: "utf8", env: { ...env, ...extraEnv, INVARIANTLY_IMPORT_TRACE: trace } });
      const urls = readFileSync(trace, "utf8").split("\n").filter(Boolean).map((line) => (JSON.parse(line) as { url: string }).url);
      return { status: r.status, urls };
    };
    const invalid = join(mkdtempSync(join(tmpdir(), "invariantly-invalid-")), "invariants.yaml");
    writeFileSync(invalid, "version: 0\nrules:\n  - id: INV-01\n");
    const cases: [string[], number][] = [
      [["check", registryFile], 0],
      [["check", registryFile, "--json"], 0],
      [["check", registryFile, "--base", "HEAD"], 0],
      [["check", invalid], 1],
      [["check", "/nonexistent/invariants.yaml"], 2],
      [["check", registryFile, "--base", "no-such-ref"], 2],
      [["validate", registryFile], 0],
      [["validate", invalid, "--json"], 1],
    ];
    for (const [args, expected] of cases) {
      const { status, urls } = resolved(args);
      expect(status, args.join(" ")).toBe(expected);
      expect(urls.length, args.join(" ")).toBeGreaterThan(0);
      expect(urls.filter((url) => forbidden.test(url) || url.endsWith("/dist/doctor.js")), args.join(" ")).toEqual([]);
    }
    // Control: the trace does see a process module when one is loaded. PATH is an
    // empty directory, so no real `claude` on this machine is started.
    const emptyPath = mkdtempSync(join(tmpdir(), "invariantly-empty-path-"));
    expect(resolved(["doctor"], { PATH: emptyPath }).urls).toContain("node:child_process");
  }, 30_000);

  it("[INV-06] running check or validate never resolves analyze.js or runner.js; analyze does", () => {
    const bin = fileURLToPath(new URL("../dist/index.js", import.meta.url));
    const preload = fileURLToPath(new URL("./fixtures/import-trace.mjs", import.meta.url));
    const registryFile = fileURLToPath(new URL("../../../invariants.yaml", import.meta.url));
    const forbidden = /^node:(child_process|net|http|https|http2|tls|dgram|dns|cluster|worker_threads|inspector)(\/|$)/;
    const agentModule = (url: string) => url.endsWith("/dist/analyze.js") || url.endsWith("/dist/propose.js") || url.endsWith("/dist/link.js") || url.endsWith("/dist/runner.js") || url.endsWith("/dist/doctor.js");
    const resolved = (args: string[], extraEnv: Record<string, string> = {}) => {
      const trace = join(mkdtempSync(join(tmpdir(), "invariantly-imports-")), "imports.jsonl");
      writeFileSync(trace, "");
      const { CI: _ci, ...env } = process.env;
      const r = spawnSync(process.execPath, ["--import", preload, bin, ...args], { encoding: "utf8", env: { ...env, ...extraEnv, INVARIANTLY_IMPORT_TRACE: trace } });
      const urls = readFileSync(trace, "utf8").split("\n").filter(Boolean).map((line) => (JSON.parse(line) as { url: string }).url);
      return { status: r.status, urls };
    };
    for (const args of [["check", registryFile], ["check", registryFile, "--json", "--base", "HEAD"], ["validate", registryFile], ["validate", "/nonexistent/invariants.yaml"]]) {
      const { urls } = resolved(args);
      expect(urls.length, args.join(" ")).toBeGreaterThan(0);
      expect(urls.filter((url) => forbidden.test(url) || agentModule(url)), args.join(" ")).toEqual([]);
    }
    // Control: analyze loads the runner and a process module. PATH is an empty directory and
    // the directory does not exist, so it exits 2 before any agent could be looked up.
    const emptyPath = mkdtempSync(join(tmpdir(), "invariantly-empty-path-"));
    const control = resolved(["analyze", join(emptyPath, "missing")], { PATH: emptyPath });
    expect(control.status).toBe(2);
    expect(control.urls).toContain("node:child_process");
    expect(control.urls.some((url) => url.endsWith("/dist/analyze.js"))).toBe(true);
    expect(control.urls.some((url) => url.endsWith("/dist/runner.js"))).toBe(true);
    // Control: propose loads propose.js and the runner the same way, and analyze does not load propose.js.
    expect(control.urls.some((url) => url.endsWith("/dist/propose.js"))).toBe(false);
    const proposeControl = resolved(["propose", join(emptyPath, "missing")], { PATH: emptyPath });
    expect(proposeControl.status).toBe(2);
    expect(proposeControl.urls).toContain("node:child_process");
    expect(proposeControl.urls.some((url) => url.endsWith("/dist/propose.js"))).toBe(true);
    expect(proposeControl.urls.some((url) => url.endsWith("/dist/runner.js"))).toBe(true);
    // Control: link loads link.js and the runner the same way, and propose does not load link.js.
    expect(proposeControl.urls.some((url) => url.endsWith("/dist/link.js"))).toBe(false);
    const linkControl = resolved(["link", join(emptyPath, "missing")], { PATH: emptyPath });
    expect(linkControl.status).toBe(2);
    expect(linkControl.urls).toContain("node:child_process");
    expect(linkControl.urls.some((url) => url.endsWith("/dist/link.js"))).toBe(true);
    expect(linkControl.urls.some((url) => url.endsWith("/dist/runner.js"))).toBe(true);
  }, 30_000);
});


// Characterization (spec 2026-12-12-link-tests-to-rules, phase 1, step 1): today's result for a
// registry that links tests by markers only. Registry links must leave every field pinned here
// unchanged; the new optional fields of `links[]` (`via`, `ref`) are projected away on purpose.
describe("check with markers only: characterization", () => {
  const files = {
    "pytest.ini": `[pytest]\naddopts = -m "not slow"\n`,
    "test/a.test.ts": [
      `describe("orders [INV-01]", () => {`,
      `  it("ships after payment", () => {});`,
      `  describe("refunds", () => {`,
      `    it.skip("[INV-02] refunds skipped", () => {});`,
      `  });`,
      `});`,
      `it("[INV-09] names no rule", () => {});`,
      ``,
    ].join("\n"),
    "test/broken.test.ts": "it(\"[INV-05] a\", () => {});\nconst t = `never closed;\n",
    "tests/test_b.py": [
      `import pytest`,
      ``,
      `@pytest.mark.invariant("INV-03")`,
      `def test_paid():`,
      `    pass`,
      ``,
      `class TestC:`,
      `    @pytest.mark.slow`,
      `    @pytest.mark.invariant("INV-04")`,
      `    def test_slow(self):`,
      `        pass`,
      ``,
    ].join("\n"),
  };
  const ids = ["INV-01", "INV-02", "INV-03", "INV-04", "INV-05"];
  const pinned = (links: { id: string; file: string; line: number; test: string; active: boolean }[]) =>
    links.map(({ id, file, line, test, active }) => ({ id, file, line, test, active }));

  it("[INV-07] pins untested rules, unknown markers, links and warnings for a marker-only registry", async () => {
    const result = await checkFile(repo(ids, files), schema);
    expect(result.ok).toBe(false);
    expect(result.ruleCount).toBe(5);
    expect(result.problems).toEqual([]);
    expect(result.testFileCount).toBe(3);
    expect(result.untested).toEqual([
      { id: "INV-02", path: "/rules/1", skipped: 1 },
      { id: "INV-04", path: "/rules/3", skipped: 0 },
      { id: "INV-05", path: "/rules/4", skipped: 0 },
    ]);
    expect(result.unknownMarkers).toEqual([{ id: "INV-09", file: "test/a.test.ts", line: 7, test: "[INV-09] names no rule", active: true }]);
    expect(pinned(result.links)).toEqual([
      { id: "INV-01", file: "test/a.test.ts", line: 2, test: "ships after payment", active: true },
      { id: "INV-01", file: "test/a.test.ts", line: 4, test: "[INV-02] refunds skipped", active: false },
      { id: "INV-02", file: "test/a.test.ts", line: 4, test: "[INV-02] refunds skipped", active: false },
      { id: "INV-03", file: "tests/test_b.py", line: 4, test: "test_paid", active: true },
    ]);
    expect(result.warnings).toEqual([
      {
        code: "lexical-fault",
        message: "test/broken.test.ts:2:11: unterminated template literal; this file supplies no coverage",
        path: "test/broken.test.ts",
        line: 2,
      },
      notApproved(5),
    ]);
  });

  it("[INV-08] pins the exit code, the human report and the --json fields of a marker-only registry", () => {
    const bin = fileURLToPath(new URL("../dist/index.js", import.meta.url));
    const file = repo(ids, files);
    expectCheckGolden([file], dirname(file));
    const human = spawnSync(process.execPath, [bin, "check", file], { encoding: "utf8" });
    expect(human.status).toBe(1);
    expect(human.stdout).toBe("ℹ 5 of 5 rules are not approved yet (proposed 5, to-confirm 0)\n");
    expect(human.stderr.split("\n")).toEqual([
      "⚠ test/broken.test.ts:2:11: unterminated template literal; this file supplies no coverage",
      `✖ ${file}: 4 problem(s) (3 test file(s))`,
      "  INV-02  no active test (1 skipped or todo)",
      "  INV-04  no active test",
      "  INV-05  no active test",
      `  test/a.test.ts:7  marker [INV-09] names no rule in the registry: "[INV-09] names no rule"`,
      "",
    ]);
    const json = spawnSync(process.execPath, [bin, "check", file, "--json"], { encoding: "utf8" });
    expect(json.status).toBe(1);
    expect(json.stderr).toBe("");
    const doc = JSON.parse(json.stdout);
    expect(Object.keys(doc)[0]).toBe("schemaVersion");
    expect(Object.keys(doc).at(-1)).toBe("warnings");
    expect(doc).toMatchObject({ schemaVersion: 1, file, ok: false, ruleCount: 5, problems: [], testFileCount: 3 });
    expect(doc.untested.map((r: { id: string }) => r.id)).toEqual(["INV-02", "INV-04", "INV-05"]);
    expect(pinned(doc.links)).toEqual([
      { id: "INV-01", file: "test/a.test.ts", line: 2, test: "ships after payment", active: true },
      { id: "INV-01", file: "test/a.test.ts", line: 4, test: "[INV-02] refunds skipped", active: false },
      { id: "INV-02", file: "test/a.test.ts", line: 4, test: "[INV-02] refunds skipped", active: false },
      { id: "INV-03", file: "tests/test_b.py", line: 4, test: "test_paid", active: true },
    ]);
    expect(doc.warnings.map((w: { code: string }) => w.code)).toEqual(["lexical-fault", "rules-not-approved"]);

    const passing = repo(["INV-01"], { "test/a.test.ts": `it("[INV-01] holds", () => {});\n` });
    expectCheckGolden([passing], dirname(passing));
    const ok = spawnSync(process.execPath, [bin, "check", passing], { encoding: "utf8" });
    expect(ok.status).toBe(0);
    expect(ok.stdout).toBe(`✔ ${passing}: 1 rule(s), each with an active test (1 test file(s))\nℹ 1 of 1 rules are not approved yet (proposed 1, to-confirm 0)\n`);
  }, 30_000);
});

// Registry links (spec 2026-12-12-link-tests-to-rules, phase 1): a rule's `tests` list names tests by
// `<file>::<name>`, and `check` counts an active linked test exactly as it counts a marker.
describe("check with registry links", () => {
  const linked = (rules: { id: string; tests?: string[] }[], files: Record<string, string>) => {
    const root = mkdtempSync(join(tmpdir(), "invariantly-links-"));
    const text = `version: 0\nrules:\n${rules
      .map((r) => `  - id: ${r.id}\n    statement: S.\n    source: s\n    rationale: r\n${r.tests ? `    tests:\n${r.tests.map((t) => `      - ${JSON.stringify(t)}\n`).join("")}` : ""}`)
      .join("")}`;
    writeFileSync(join(root, "invariants.yaml"), text);
    for (const [path, body] of Object.entries(files)) {
      mkdirSync(join(root, path, ".."), { recursive: true });
      writeFileSync(join(root, path), body);
    }
    return join(root, "invariants.yaml");
  };
  const run = async (rules: { id: string; tests?: string[] }[], files: Record<string, string>) => {
    const warnings: string[] = [];
    const result = await checkFile(linked(rules, files), schema, { warn: (m) => warnings.push(m) });
    return { result, warnings };
  };

  const vitest = [
    `describe("orders", () => {`,
    `  describe("refunds", () => {`,
    `    it("never exceed the payment", () => {});`,
    `    it.skip("are logged", () => {});`,
    `  });`,
    `  it("ship after payment", () => {});`,
    `});`,
    `it("top level", () => {});`,
    `it("twice", () => {});`,
    `it("twice", () => {});`,
    `it(\`template \${x}\`, () => {});`,
    `describe.each([1, 2])("each %i", () => { it("case", () => {}); });`,
    ``,
  ].join("\n");
  const pytest = [
    `import pytest`,
    ``,
    `def test_plain():`,
    `    pass`,
    ``,
    `class TestValidate:`,
    `    def test_read_only(self):`,
    `        pass`,
    ``,
    `    @pytest.mark.skip`,
    `    def test_skipped(self):`,
    `        pass`,
    ``,
    `    @pytest.mark.slow`,
    `    def test_slow(self):`,
    `        pass`,
    ``,
    `@pytest.mark.parametrize("n", [1, 2])`,
    `def test_param(n):`,
    `    pass`,
    ``,
    `@pytest.mark.skipif(sys.platform == "win32", reason="posix")`,
    `def test_posix():`,
    `    pass`,
    ``,
  ].join("\n");
  const files = { "test/orders.test.ts": vitest, "tests/test_registry.py": pytest, "pytest.ini": `[pytest]\naddopts = -m "not slow"\n` };

  it("[INV-07] counts an active registry-linked vitest or pytest test with no marker, with via: registry", async () => {
    const { result, warnings } = await run(
      [
        { id: "INV-01", tests: ["test/orders.test.ts::orders > refunds > never exceed the payment"] },
        { id: "INV-02", tests: ["tests/test_registry.py::TestValidate::test_read_only", "tests/test_registry.py::test_plain"] },
        { id: "INV-03", tests: ["test/orders.test.ts::top level"] },
        { id: "INV-04", tests: ["tests/test_registry.py::test_param", "test/orders.test.ts::each %i > case"] },
      ],
      files,
    );
    expect(warnings).toEqual([]);
    expect(result).toMatchObject({ ok: true, untested: [], unknownMarkers: [], linkProblems: [] });
    expect(result.links).toEqual([
      { id: "INV-01", file: "test/orders.test.ts", line: 3, test: "never exceed the payment", active: true, via: "registry", ref: "test/orders.test.ts::orders > refunds > never exceed the payment" },
      { id: "INV-02", file: "tests/test_registry.py", line: 7, test: "TestValidate::test_read_only", active: true, via: "registry", ref: "tests/test_registry.py::TestValidate::test_read_only" },
      { id: "INV-02", file: "tests/test_registry.py", line: 3, test: "test_plain", active: true, via: "registry", ref: "tests/test_registry.py::test_plain" },
      { id: "INV-03", file: "test/orders.test.ts", line: 8, test: "top level", active: true, via: "registry", ref: "test/orders.test.ts::top level" },
      { id: "INV-04", file: "tests/test_registry.py", line: 19, test: "test_param", active: true, via: "registry", ref: "tests/test_registry.py::test_param" },
      { id: "INV-04", file: "test/orders.test.ts", line: 12, test: "case", active: true, via: "registry", ref: "test/orders.test.ts::each %i > case" },
    ]);
  });

  it("[INV-07] a skipped or deselected linked test gives no coverage: the rule is untested and counted as skipped", async () => {
    const { result } = await run(
      [
        { id: "INV-01", tests: ["test/orders.test.ts::orders > refunds > are logged"] },
        { id: "INV-02", tests: ["tests/test_registry.py::TestValidate::test_skipped"] },
        { id: "INV-03", tests: ["tests/test_registry.py::TestValidate::test_slow"] },
      ],
      files,
    );
    expect(result.ok).toBe(false);
    expect(result.linkProblems).toEqual([]);
    expect(result.untested).toEqual([
      { id: "INV-01", path: "/rules/0", skipped: 1 },
      { id: "INV-02", path: "/rules/1", skipped: 1 },
      { id: "INV-03", path: "/rules/2", skipped: 1 },
    ]);
    expect(result.links.map((l) => `${l.id}:${l.via}:${l.active}`)).toEqual(["INV-01:registry:false", "INV-02:registry:false", "INV-03:registry:false"]);
  });

  it("[INV-07] reports link-not-found for a missing file, a missing test, a suite, a parametrised case or a non-literal title", async () => {
    const tests = [
      "test/missing.test.ts::x",
      "test/orders.test.ts::orders > refunds > never exceeds the payment",
      "test/orders.test.ts::orders > refunds",
      "tests/test_registry.py::TestValidate",
      "tests/test_registry.py::test_param[1]",
      "test/orders.test.ts::template ${…}",
      "test/orders.test.ts::each 1 > case",
      "tests/test_missing.py::test_x",
    ];
    const { result, warnings } = await run([{ id: "INV-01", tests }, { id: "INV-02", tests: ["test/orders.test.ts::top level"] }], files);
    expect(warnings).toEqual([]);
    expect(result.ok).toBe(false);
    expect(result.linkProblems).toEqual(tests.map((test, j) => ({ code: "link-not-found", id: "INV-01", path: `/rules/0/tests/${j}`, test })));
    expect(result.untested).toEqual([{ id: "INV-01", path: "/rules/0", skipped: 0 }]);
  });

  it("[INV-07] reports link-ambiguous when two scanned tests share the identifier", async () => {
    const { result } = await run([{ id: "INV-01", tests: ["test/orders.test.ts::twice"] }], files);
    expect(result.ok).toBe(false);
    expect(result.linkProblems).toEqual([{ code: "link-ambiguous", id: "INV-01", path: "/rules/0/tests/0", test: "test/orders.test.ts::twice" }]);
    expect(result.untested).toEqual([{ id: "INV-01", path: "/rules/0", skipped: 0 }]);
  });

  it("[INV-07] a link problem fails check even when every rule is covered", async () => {
    const { result } = await run(
      [{ id: "INV-01", tests: ["test/orders.test.ts::top level", "test/orders.test.ts::gone"] }],
      files,
    );
    expect(result.untested).toEqual([]);
    expect(result.linkProblems).toEqual([{ code: "link-not-found", id: "INV-01", path: "/rules/0/tests/1", test: "test/orders.test.ts::gone" }]);
    expect(result.ok).toBe(false);
  });

  it.each([
    ["a file that is not a test file", "src/orders.ts::x", {}],
    ["a dot-directory", ".hidden/a.test.ts::x", { ".hidden/a.test.ts": `it("x", () => {});` }],
    ["node_modules", "node_modules/p/a.test.ts::x", { "node_modules/p/a.test.ts": `it("x", () => {});` }],
    ["a venv", "venv/lib/test_v.py::test_x", { "venv/lib/test_v.py": "def test_x(): pass\n" }],
    ["a file outside testpaths", "other/test_o.py::test_x", { "pytest.ini": "[pytest]\ntestpaths = tests\n", "other/test_o.py": "def test_x(): pass\n" }],
    ["a name python_files does not match", "tests/check_x.py::test_x", { "tests/check_x.py": "def test_x(): pass\n" }],
    ["Python coverage withheld by an unsupported -m", "tests/test_registry.py::test_plain", { "pytest.ini": `[pytest]\naddopts = -m "slow or fast"\n` }],
  ])("[INV-07] warns link-outside-test-set, with no coverage and no link problem, for %s", async (_label, test, extra) => {
    const { result } = await run([{ id: "INV-01", tests: [test] }], { ...files, ...extra });
    expect(result.linkProblems).toEqual([]);
    expect(result.untested).toEqual([{ id: "INV-01", path: "/rules/0", skipped: 0 }]);
    expect(result.links).toEqual([]);
    const outside = result.warnings.filter((w) => w.code === "link-outside-test-set");
    expect(outside).toEqual([
      {
        code: "link-outside-test-set",
        message: `INV-01: linked test ${test} is not in the test set (not a test file, or excluded by discovery or the pytest configuration); it supplies no coverage`,
        path: test.slice(0, test.indexOf("::")),
      },
    ]);
  });

  it("[INV-07] a link into a file with a lexical fault gives no coverage and only the existing lexical-fault warning", async () => {
    const { result } = await run([{ id: "INV-01", tests: ["test/broken.test.ts::a"] }], {
      "test/broken.test.ts": "it(\"a\", () => {});\nconst t = `never closed;\n",
    });
    expect(result.linkProblems).toEqual([]);
    expect(result.untested).toEqual([{ id: "INV-01", path: "/rules/0", skipped: 0 }]);
    expect(result.warnings.map((w) => w.code)).toEqual(["lexical-fault", "rules-not-approved"]);
  });

  it("[INV-07] a test linked by a marker and by the registry counts once; each link is listed with its own via", async () => {
    const { result } = await run(
      [{ id: "INV-01", tests: ["test/a.test.ts::s > [INV-01] guarded"] }, { id: "INV-02", tests: ["test/a.test.ts::s > [INV-01] guarded"] }],
      { "test/a.test.ts": `describe("s", () => { it.skip("[INV-01] guarded", () => {}); });\n` },
    );
    expect(result.untested).toEqual([
      { id: "INV-01", path: "/rules/0", skipped: 1 },
      { id: "INV-02", path: "/rules/1", skipped: 1 },
    ]);
    expect(result.links.map((l) => `${l.id}:${l.via}:${l.ref}`)).toEqual([
      "INV-01:marker:test/a.test.ts::s > [INV-01] guarded",
      "INV-01:registry:test/a.test.ts::s > [INV-01] guarded",
      "INV-02:registry:test/a.test.ts::s > [INV-01] guarded",
    ]);
  });

  it("[INV-07] matches after Unicode NFC only: no case folding, no whitespace collapsing, no prefix match", async () => {
    const composed = "café pays";
    const decomposed = "café pays";
    const { result } = await run(
      [
        { id: "INV-01", tests: [`test/a.test.ts::${decomposed}`] },
        { id: "INV-02", tests: ["test/a.test.ts::CAFÉ PAYS", "test/a.test.ts::café  pays", "test/a.test.ts::café"] },
      ],
      { "test/a.test.ts": `it("${composed}", () => {});\n` },
    );
    expect(result.untested.map((r) => r.id)).toEqual(["INV-02"]);
    expect(result.linkProblems.map((p) => p.path)).toEqual(["/rules/1/tests/0", "/rules/1/tests/1", "/rules/1/tests/2"]);
    expect(result.links[0]).toMatchObject({ id: "INV-01", via: "registry", ref: `test/a.test.ts::${composed}` });
  });

  it("[INV-07] warns skipif-runtime-condition once for a registry-linked skipif test", async () => {
    const { result } = await run([{ id: "INV-01", tests: ["tests/test_registry.py::test_posix"] }], files);
    expect(result.ok).toBe(true);
    expect(result.warnings).toEqual([
      { code: "skipif-runtime-condition", message: "tests/test_registry.py:23: test_posix: coverage depends on a runtime condition (skipif)", path: "tests/test_registry.py", line: 23 },
      notApproved(1),
    ]);
  });

  it("[INV-07] a renamed vitest test breaks its registry link: link-not-found", async () => {
    const before = await run([{ id: "INV-01", tests: ["test/a.test.ts::orders > ship after payment"] }], {
      "test/a.test.ts": `describe("orders", () => { it("ship after payment", () => {}); });\n`,
    });
    expect(before.result.ok).toBe(true);
    const after = await run([{ id: "INV-01", tests: ["test/a.test.ts::orders > ship after payment"] }], {
      "test/a.test.ts": `describe("orders", () => { it("ships only after payment", () => {}); });\n`,
    });
    expect(after.result.ok).toBe(false);
    expect(after.result.linkProblems).toEqual([{ code: "link-not-found", id: "INV-01", path: "/rules/0/tests/0", test: "test/a.test.ts::orders > ship after payment" }]);
  });

  it("returns no link problems for an invalid registry", async () => {
    const { result } = await run([{ id: "INV-01", tests: ["no-separator"] }], files);
    expect(result).toMatchObject({ ok: false, linkProblems: [], links: [], untested: [] });
  });
});

describe("check with registry links: escaped titles", () => {
  it("[INV-07] a vitest title holding an escape other than \\\\, \\' or \\\" cannot be linked; markers in it still count", async () => {
    const root = mkdtempSync(join(tmpdir(), "invariantly-escapes-"));
    const tests = ["a.test.ts::cafu00e9 x", "a.test.ts::café x", "a.test.ts::line n", "a.test.ts::it's \"quoted\" \\ ok"];
    writeFileSync(
      join(root, "invariants.yaml"),
      `version: 0\nrules:\n  - id: INV-01\n    statement: S.\n    source: s\n    rationale: r\n    tests:\n${tests.map((t) => `      - ${JSON.stringify(t)}\n`).join("")}`,
    );
    writeFileSync(
      join(root, "a.test.ts"),
      [`it("caf\\u00e9 x", () => {});`, `it("line\\n", () => {});`, `it('it\\'s "quoted" \\\\ ok', () => {});`, `describe("s\\t[INV-01]", () => { it("inner", () => {}); });`, ``].join("\n"),
    );
    const result = await checkFile(join(root, "invariants.yaml"), schema);
    expect(result.linkProblems.map((p) => p.test)).toEqual(tests.slice(0, 3));
    expect(result.links.map((l) => `${l.via}:${l.test}:${l.ref ?? "-"}`)).toEqual([
      "marker:inner:-",
      `registry:it's "quoted" \\ ok:a.test.ts::it's "quoted" \\ ok`,
    ]);
  });
});
