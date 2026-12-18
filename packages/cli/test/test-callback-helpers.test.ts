import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkFile, scanTests } from "../src/check.js";

// A test file that declares its own helper named like a runner function (`const test = (t, state) => …`) and calls it
// inside a test's callback got links to tests that do not exist: `group > [INV-01] real one > x::y`. Such a call runs
// when the test runs, after collection, so it registers nothing. The scan now reads no test or suite call inside the
// body of a function written in a test call's argument list.

const schema = JSON.parse(readFileSync(new URL("../schema/invariants.v0.schema.json", import.meta.url), "utf8")) as object;

/** `ok` and the ref (after the file) of every link of INV-01 in a throwaway repository holding `test/a.test.ts`. */
async function checked(source: string): Promise<{ ok: boolean; links: string[] }> {
  const root = mkdtempSync(join(tmpdir(), "invariantly-callback-"));
  writeFileSync(join(root, "invariants.yaml"),
    "version: 0\nrules:\n  - id: INV-01\n    statement: An order is never shipped before it is paid.\n    source: ADR-007\n    rationale: Goods would leave unpaid.\n");
  mkdirSync(join(root, "test"));
  writeFileSync(join(root, "test", "a.test.ts"), source);
  const result = await checkFile(join(root, "invariants.yaml"), schema);
  return { ok: result.ok, links: result.links.filter((l) => l.id === "INV-01").map((l) => l.ref.slice("test/a.test.ts::".length)) };
}
const links = async (source: string) => (await checked(source)).links;

const names = (source: string) => scanTests(source).tests.map((t) => t.name);

describe("a helper named like a runner function, called inside a test's callback", () => {
  it("[INV-07] links only the real test when the helper is an arrow constant (the reproduction)", async () => {
    const source = `import { describe, it, expect } from "vitest";
const test = (t: string, state: string) => ({ t, state });
describe("group", () => {
  it("[INV-01] real one", () => {
    const x = [test("x::y", "confirmed"), test("other name", "no")];
    expect(x.length).toBe(2);
  });
});
`;
    expect(await links(source)).toEqual(["group > [INV-01] real one"]);
  });

  it("[INV-07] links only the real test when the helper is a function declaration", async () => {
    const source = `import { describe, it, expect } from "vitest";
function test(t: string, state: string) { return { t, state }; }
describe("group", () => {
  it("[INV-01] real one", () => {
    const x = [test("x::y", "confirmed"), test("other name", "no")];
    expect(x.length).toBe(2);
  });
});
`;
    expect(await links(source)).toEqual(["group > [INV-01] real one"]);
  });

  it("[INV-07] links the real test declarations and not the calls of a local helper named it", async () => {
    const source = `import { test, expect } from "vitest";
const it = (name: string, fn?: () => number) => (fn ? fn() : name);
test("[INV-01] first", () => {
  expect(it("[INV-01] not a test", () => 1)).toBe(1);
  expect(it("[INV-01] nor this")).toBe("[INV-01] nor this");
});
test("[INV-01] second", async () => { await Promise.resolve(it("[INV-01] still not", () => 2)); });
`;
    expect(await links(source)).toEqual(["[INV-01] first", "[INV-01] second"]);
  });

  it("[INV-07] reads no registration in any function body written in a test's arguments", () => {
    const source = `import { describe, it, test } from "vitest";
it("expression body", () => test("a", () => {}));
it("parenthesised expression body", () => (test("b", () => {}), describe("c", () => {})));
it("function keyword", function () { test("d", () => {}); });
it("async function", async function named(ctx) { describe("e", () => { it("f", () => {}); }); });
it("handed to a wrapper", wrap(() => { test("g", () => {}); }));
it("with options", { timeout: 10 }, () => { test.each([1])("h %s", () => {}); });
it.each([1, 2])("each %s", (n) => { it("i", () => {}); });
`;
    expect(names(source)).toEqual([
      "expression body", "parenthesised expression body", "function keyword", "async function", "handed to a wrapper",
      "with options", "each %s",
    ]);
  });

  it("[INV-07] gives a helper call under a marked suite no inherited link, and keeps the suite's real tests and runner calls next to it", async () => {
    const source = `import { describe, it, expect } from "vitest";
const test = (t: string) => t;
describe("[INV-01] group", () => {
  it("inherits", () => { expect(test("x")).toBe("x"); });
  describe("inner", () => { it("deeper", () => {}); });
});
it("[INV-01] top level", () => {});
`;
    expect(await links(source)).toEqual(["[INV-01] group > inherits", "[INV-01] group > inner > deeper", "[INV-01] top level"]);
  });

  it("[INV-07] reads no helper call in a function called at once inside a test's callback", async () => {
    const source = `import { describe, it, expect } from "vitest";
const test = (t: string, state: string) => ({ t, state });
describe("group", () => {
  it("[INV-01] real one", () => {
    const x = (() => [test("x::y", "confirmed")])();
    const y = (function () { return test("other name", "no"); })();
    expect([x, y].length).toBe(2);
  });
});
`;
    expect(await links(source)).toEqual(["group > [INV-01] real one"]);
  });
});

describe("what the scan reads as before (preservation)", () => {
  it("[INV-07] links it and test imported together, with no local of those names", async () => {
    const source = `import { describe, it, test } from "vitest";
it("[INV-01] a", () => {});
test("[INV-01] b", () => {});
describe("s", () => {
  it("[INV-01] c", () => {});
  test("[INV-01] d", () => {});
});
describe("[INV-01] marked", () => {
  it("inherits", () => {});
  describe("inner", () => { test("deeper", () => {}); });
});
`;
    expect(await links(source)).toEqual([
      "[INV-01] a", "[INV-01] b", "s > [INV-01] c", "s > [INV-01] d", "[INV-01] marked > inherits", "[INV-01] marked > inner > deeper",
    ]);
  });

  it("[INV-07] links tests in globals mode with no local declaration", async () => {
    const source = `describe("s", () => {
  it("[INV-01] a", () => {});
  test("[INV-01] b", () => {});
  suite("inner", () => { it("[INV-01] c", () => {}); });
});
`;
    expect(await links(source)).toEqual(["s > [INV-01] a", "s > [INV-01] b", "s > inner > [INV-01] c"]);
  });

  it("[INV-07] links a test of a fixture made with base.extend(), outside the runner and blocking templates, as before", async () => {
    // Today's behaviour, kept: `test` is not a runner binding (only `base` is imported), so the test links but is
    // `outsideRunner` (no `.each` template pattern), and `base.extend` blocks templates in the file (rule A).
    const source = `import { test as base, expect } from "vitest";
const test = base.extend<{ n: number }>({ n: async ({}, use) => use(1) });
test("[INV-01] real test", () => {});
test("[INV-01] with a fixture", ({ n }) => { expect(n).toBe(1); });
`;
    expect(await links(source)).toEqual(["[INV-01] real test", "[INV-01] with a fixture"]);
    const scan = scanTests(source);
    expect(scan.tests.map((t) => [t.name, t.outsideRunner === true])).toEqual([["[INV-01] real test", true], ["[INV-01] with a fixture", true]]);
    expect(scan.blocked?.reason).toBeDefined();
  });

  it("[INV-07] ignores object properties named test, it and describe, and callback parameters named test", async () => {
    const source = `import { describe, it } from "vitest";
const o = { test: (s: string) => s, it: 1, describe: 2 };
o.test("[INV-01] property");
[1].forEach((test) => test);
describe("s", () => {
  it("[INV-01] real", () => { expect(o.test("[INV-01] property")).toBe("[INV-01] property"); });
});
`;
    expect(await links(source)).toEqual(["s > [INV-01] real"]);
  });

  it("[INV-07] still reads a local helper named like a runner function when it is called outside any test's callback (a documented limit)", async () => {
    // No scope is tracked: a call at the top level or in a suite's callback is read as a test, as before.
    const source = `import { describe, it } from "vitest";
const test = (t: string, state: string) => ({ t, state });
const rows = [test("[INV-01] top", "x")];
describe("s", () => {
  const more = [test("[INV-01] in suite", "y")];
  it("[INV-01] real", () => {});
});
`;
    expect(await links(source)).toEqual(["[INV-01] top", "s > [INV-01] in suite", "s > [INV-01] real"]);
  });

  it("[INV-07] still reads a call in a test's arguments that is not inside a function", () => {
    expect(names(`it("outer", (test("inner", () => {}), () => {}));\n`)).toEqual(["outer", "inner"]);
  });

  it("[INV-07] reads tests inside test.describe (a member outside the test API) as before, also two levels deep", async () => {
    // Issue #224 review: only a call that is certainly a test (every chain member in the test API) has a callback whose
    // registrations are skipped. On main and 0.0.22 these give these links, and ok.
    const one = `import { test, expect } from "vitest";
test.describe("grp", () => { test("[INV-01] inner", () => { expect(1).toBe(1); }); });
`;
    expect(await checked(one)).toEqual({ ok: true, links: ["grp > [INV-01] inner"] });
    const two = `import { test, expect } from "vitest";
test.describe("a", () => {
  test.describe("b", () => { test("[INV-01] inner", () => { expect(1).toBe(1); }); });
});
`;
    expect(await checked(two)).toEqual({ ok: true, links: ["a > b > [INV-01] inner"] });
  });

  it("[INV-07] reads a test registered by a function called at once in a test's arguments, as before", async () => {
    // Issue #224 review: the function runs during collection, so vitest registers and runs both tests (5.1.2 reports
    // the inner one at file level). The scan keeps main's link, with main's title chain under the outer test.
    const arrow = `import { test, expect } from "vitest";

test("outer", (() => {
  test("[INV-01] inner", () => {
    expect(1).toBe(1);
  });
  return () => { expect(1).toBe(1); };
})());
`;
    expect(await checked(arrow)).toEqual({ ok: true, links: ["outer > [INV-01] inner"] });
    const fn = arrow.replace("(() => {", "(function () {");
    expect(await checked(fn)).toEqual({ ok: true, links: ["outer > [INV-01] inner"] });
    expect(names(`test("outer", function () { test("inner", () => {}); return () => {}; }());\n`)).toEqual(["outer", "inner"]);
    expect(names(`test("outer", (() => test("inner", () => {}))());\n`)).toEqual(["outer", "inner"]);
  });
});

describe("a helper named like a runner function, in a test callback written as a function with a return type (issue #228)", () => {
  // `function (): T {…}` was not recognised as a function body: the helper call inside was read as a nested test and
  // gave a link to a test that does not exist. The return type is read with the scan's type reader (`typeEnd`).
  const covered = [
    "void", "Promise<void>", "string | undefined", "A & B", "{ a: number }", "Array<{ a: 1 }>", "[number, string]",
    "ns.Type<T>", "string[]", "'lit'", "keyof T", "typeof x", "() => void",
  ];
  const callback = (head: string, type: string | undefined) => `import { it, expect } from "vitest";
const test = (t: string, state: string) => ({ t, state });
it("unrelated", ${head}${type === undefined ? "" : `: ${type}`} {
  test("[INV-01] fake", "ok");
});
it("[INV-01] real", ${head}${type === undefined ? "" : `: ${type}`} {
  expect(test("x", "y").t).toBe("x");
});
`;

  for (const head of ["function ()", "async function ()", "function named(ctx)", "async function named(ctx)", "function* ()"]) {
    it(`[INV-07] gives the same links with and without a return type on \`${head}\``, async () => {
      const without = await checked(callback(head, undefined));
      expect(without).toEqual({ ok: true, links: ["[INV-01] real"] });
      for (const type of covered) expect({ type, ...(await checked(callback(head, type))) }).toEqual({ type, ...without });
    });
  }

  it("[INV-07] reproduction of issue #228: no link, INV-01 without an active test", async () => {
    const source = `import { it } from "vitest";
const test = (x: string, y: string) => ({ x, y });
it("unrelated", function (): void {
  test("[INV-01] fake", "ok");
});
`;
    expect(await checked(source)).toEqual({ ok: false, links: [] });
    expect(await checked(source.replace(": void", ""))).toEqual({ ok: false, links: [] });
  });

  it("[INV-07] arrow functions with a return type give the same links as without one (control)", async () => {
    for (const type of covered) {
      const source = (t: string) => `import { it } from "vitest";
const test = (x: string, y: string) => ({ x, y });
it("unrelated", async (ctx)${t} => {
  test("[INV-01] fake", "ok");
});
it("[INV-01] real", ()${t} => test("[INV-01] fake too", "ok"));
`;
      expect({ type, ...(await checked(source(`: ${type}`))) }).toEqual({ type, ...(await checked(source(""))) });
      expect(await links(source(`: ${type}`))).toEqual(["[INV-01] real"]);
    }
  });

  it("[INV-07] still reads a test registered by a returned-typed function called at once in a test's arguments", () => {
    expect(names(`test("outer", function (): Fn { test("inner", () => {}); return () => {}; }());\n`)).toEqual(["outer", "inner"]);
    expect(names(`test("outer", (function (): Fn { test("inner", () => {}); return () => {}; })());\n`)).toEqual(["outer", "inner"]);
  });

  it("[INV-07] still reads tests in a suite's callback written as a function with a return type", () => {
    expect(names(`describe("s", function (): void { it("a", function (): void {}); });\n`)).toEqual(["s", "a"]);
  });
});
