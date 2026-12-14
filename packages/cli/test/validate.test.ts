import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { draftKind } from "../src/draft-note.js";
import { validateFile, validateText } from "../src/validate.js";

const schema = JSON.parse(
  readFileSync(new URL("../schema/invariants.v0.schema.json", import.meta.url), "utf8"),
) as object;

const rule = (id: string, extra = "") => `
  - id: ${id}
    statement: An order is never shipped before it is paid.
    source: ADR-007
    rationale: Goods would leave the warehouse unpaid.${extra}`;

const registry = (...rules: string[]) => `version: 0\nrules:${rules.join("")}\n`;

describe("validate", () => {
  it("accepts a minimal valid registry", () => {
    const result = validateText(registry(rule("INV-01")), schema);
    expect(result).toMatchObject({ ok: true, ruleCount: 1, problems: [] });
  });

  it("accepts every optional field", () => {
    const text = `${registry(rule("INV-01", "\n    status: to-confirm\n    check: graph\n    components: [orders/lifecycle.ts]"))}contract_paths: ["orders/**"]\n`;
    expect(validateText(text, schema).ok).toBe(true);
  });

  it("[INV-01] rejects duplicate ids and names both places", () => {
    const result = validateText(registry(rule("INV-01"), rule("INV-02"), rule("INV-01")), schema);
    expect(result.ok).toBe(false);
    expect(result.problems).toEqual([
      { path: "/rules/2/id", message: "duplicate id INV-01 (first used at /rules/0/id)" },
    ]);
  });

  it("[INV-02] reports every missing required field", () => {
    const result = validateText("version: 0\nrules:\n  - id: INV-01\n", schema);
    expect(result.ok).toBe(false);
    expect(result.problems.map((p) => p.message).sort()).toEqual([
      'missing required field "rationale"',
      'missing required field "source"',
      'missing required field "statement"',
    ]);
  });

  it("rejects badly formed ids, unknown fields and unknown statuses", () => {
    const result = validateText(registry(rule("INV-1", "\n    status: maybe\n    owner: me")), schema);
    const messages = result.problems.map((p) => `${p.path} ${p.message}`);
    expect(messages).toContain("/rules/0/id must look like INV-01");
    expect(messages).toContain('/rules/0 unknown field "owner"');
    expect(messages).toContain("/rules/0/status must be one of: approved, proposed, to-confirm");
  });

  it("rejects an unsupported format version and an empty rule list", () => {
    const result = validateText("version: 1\nrules: []\n", schema);
    expect(result.problems.map((p) => p.message)).toEqual(
      expect.arrayContaining(["must be 0", expect.stringContaining("fewer than 1")]),
    );
  });

  it("reports YAML syntax errors and duplicate keys instead of throwing", () => {
    expect(validateText("version: 0\nrules: [\n", schema).ok).toBe(false);
    const dup = validateText("version: 0\nversion: 0\nrules: []\n", schema);
    expect(dup.ok).toBe(false);
    expect(dup.problems[0]?.message).toMatch(/^YAML:/);
  });

  describe("tests (registry links)", () => {
    const withTests = (...entries: string[]) =>
      registry(rule("INV-01", `\n    tests:${entries.map((e) => `\n      - ${JSON.stringify(e)}`).join("")}`));
    const problems = (...entries: string[]) => validateText(withTests(...entries), schema).problems;
    const shape = "must be <file>::<test name>, with the file relative to the registry's directory using / (no leading /, no empty, . or .. segment, no backslash or drive letter)";

    it("accepts vitest and pytest identifiers, titles with ' > ', '::' or a backslash in the name", () => {
      expect(
        problems(
          "packages/cli/test/validate.test.ts::validateFile > never writes to disk",
          "tests/test_registry.py::TestValidate::test_read_only",
          "a.test.ts::suite > case",
          "a.test.ts::a > b > c > title with > inside",
          "test_a.py::test_x",
          "src/x.test.ts::matches C:\\ and ..\\up",
          "dir.d/..hidden/x.test.ts::t",
        ),
      ).toEqual([]);
      expect(validateText(registry(rule("INV-01", "\n    tests: []")), schema).ok).toBe(true);
    });

    it("names /rules/<i>/tests/<j> for an empty entry or one without '::' or without a name", () => {
      expect(problems("a.test.ts::ok", "")).toEqual([
        { path: "/rules/0/tests/1", message: "must NOT have fewer than 1 characters" },
        { path: "/rules/0/tests/1", message: shape },
      ]);
      expect(problems("a.test.ts > suite > case")).toEqual([{ path: "/rules/0/tests/0", message: shape }]);
      expect(problems("a.test.ts::")).toEqual([{ path: "/rules/0/tests/0", message: shape }]);
      expect(problems("::name")).toEqual([{ path: "/rules/0/tests/0", message: shape }]);
    });

    it.each([
      ["a leading /", "/abs/a.test.ts::t"],
      ["a leading ./", "./a.test.ts::t"],
      ["a leading ../", "../a.test.ts::t"],
      ["a .. segment", "test/../a.test.ts::t"],
      ["a final .. segment", "test/..::t"],
      ["a backslash in the path", "test\\a.test.ts::t"],
      ["a drive letter", "C:/repo/a.test.ts::t"],
      ["a . segment inside", "test/./a.test.ts::t"],
      ["an empty segment", "test//a.test.ts::t"],
      ["a trailing /", "test/::t"],
    ])("rejects a path with %s", (_label, entry) => {
      expect(problems(entry)).toEqual([{ path: "/rules/0/tests/0", message: shape }]);
    });

    it("names /rules/<i>/tests for a repeated entry, and /rules/<i>/tests/<j> for a non-string", () => {
      expect(problems("a.test.ts::t", "b.test.ts::u", "a.test.ts::t")).toEqual([
        { path: "/rules/0/tests", message: "must not repeat an entry (items 0 and 2 are the same)" },
      ]);
      const text = registry(rule("INV-01", "\n    tests: [42]"));
      expect(validateText(text, schema).problems).toEqual([{ path: "/rules/0/tests/0", message: "must be string" }]);
      expect(validateText(registry(rule("INV-01", "\n    tests: a.test.ts::t")), schema).problems).toEqual([
        { path: "/rules/0/tests", message: "must be array" },
      ]);
    });
  });

  it("[INV-03] never modifies the registry file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "invariantly-"));
    const file = join(dir, "invariants.yaml");
    const text = registry(rule("INV-01"), rule("INV-01"));
    writeFileSync(file, text);
    const before = statSync(file).mtimeMs;
    await validateFile(file, schema);
    expect(readFileSync(file, "utf8")).toBe(text);
    expect(statSync(file).mtimeMs).toBe(before);
  });

  it("[INV-03] recognises a draft from the text it is given alone: the module opens no file", () => {
    const source = readFileSync(new URL("../src/draft-note.ts", import.meta.url), "utf8");
    expect([...source.matchAll(/^import .* from "([^"]+)";$/gm)].map((m) => m[1])).toEqual(["yaml"]);
    expect(source).not.toMatch(/\bimport\s*\(|\brequire\s*\(/);
    expect(draftKind("# Draft test links written by `invariantly link`, prompt link-v1.\nlinks: []\n")).toBe("link");
    expect(draftKind("﻿# Draft test links written by `invariantly link`, prompt link-v1.\r\nlinks: [\n")).toBe("link");
    expect(draftKind("no_test_found: []\n")).toBe("link");
    expect(draftKind("version: 0\nrules: []\nlinks: []\n")).toBe("link");
    expect(draftKind("# Draft registry written by `invariantly propose`, prompt candidates-v3.\nversion: 0\n")).toBe("propose");
    expect(draftKind("# note\n# Draft registry written by `invariantly propose`\nversion: 0\n")).toBeUndefined();
    expect(draftKind("# Registry written by `invariantly init`, prompt candidates-v3. No test is linked yet.\nversion: 0\n")).toBeUndefined();
    expect(draftKind(registry(rule("INV-01")))).toBeUndefined();
    expect(draftKind("- links\n")).toBeUndefined();
  });
});
