import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { expectCheckGolden } from "./check-golden.js";
import { BaseRefError, compareWithBase as compareRegistryWithBase, matchContractPath, type ContractReason } from "../src/base.js";
import { QUIET_GIT_ENV } from "./quiet-git.js";

// Fixture repositories are built with the real git binary; `check --base` itself never runs git.
const schema = JSON.parse(readFileSync(new URL("../../../schema/invariants.v0.schema.json", import.meta.url), "utf8")) as object;
const bin = fileURLToPath(new URL("../dist/index.js", import.meta.url));

const compareWithBase: typeof compareRegistryWithBase = (file, schema, baseRef) => {
  expectCheckGolden([file, "--base", baseRef], dirname(file));
  return compareRegistryWithBase(file, schema, baseRef);
};

const env = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
  GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
  GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
  // Background maintenance off for every fixture git call (see quiet-git.ts).
  ...QUIET_GIT_ENV,
};

const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync("git", args, { cwd, env, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};

type Files = Record<string, string | null>;

const write = (root: string, files: Files) => {
  for (const [path, text] of Object.entries(files)) {
    const full = join(root, path);
    if (text === null) rmSync(full, { force: true });
    else {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, text);
    }
  }
};

/** A repo whose `main` holds `base`, with branch `feature` adding `change` on top. */
const fixture = (base: Files, change: Files): string => {
  const root = mkdtempSync(join(tmpdir(), "invariantly-base-"));
  git(root, "init", "-q", "-b", "main");
  write(root, base);
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "base");
  git(root, "checkout", "-q", "-b", "feature");
  write(root, change);
  git(root, "add", "-A");
  git(root, "commit", "-q", "--allow-empty", "-m", "change");
  return root;
};

const registry = (rules: { id: string; statement?: string; status?: string }[], paths = ["src/core/**", "invariants.yaml"]) =>
  `version: 0\nrules:\n${rules
    .map((r) => `  - id: ${r.id}\n    statement: ${r.statement ?? `Rule ${r.id} holds.`}\n    source: s\n    rationale: r\n${r.status ? `    status: ${r.status}\n` : ""}`)
    .join("")}contract_paths:\n${paths.map((p) => `  - ${JSON.stringify(p)}\n`).join("")}`;

const two = registry([{ id: "INV-01" }, { id: "INV-02" }]);
const tests = `it("[INV-01] a", () => {});\nit("[INV-02] b", () => {});\n`;
const baseFiles: Files = { "invariants.yaml": two, "test/a.test.ts": tests, "src/core/x.ts": "1", "src/app.ts": "1" };

const reasons = async (change: Files, base: Files = baseFiles): Promise<ContractReason[]> => {
  const root = fixture(base, change);
  return (await compareWithBase(join(root, "invariants.yaml"), schema, "main")).contractChange.reasons;
};

describe("matchContractPath", () => {
  it("matches *, ?, ** and exact paths, segment by segment", () => {
    expect(matchContractPath("schema/**", "schema/a/b.json")).toBe(true);
    expect(matchContractPath("schema/**", "schema")).toBe(true);
    expect(matchContractPath("schema/*", "schema/a/b.json")).toBe(false);
    expect(matchContractPath("src/*.ts", "src/a.ts")).toBe(true);
    expect(matchContractPath("src/?.ts", "src/ab.ts")).toBe(false);
    expect(matchContractPath("**/check.ts", "packages/cli/src/check.ts")).toBe(true);
    expect(matchContractPath("invariants.yaml", "invariants.yaml")).toBe(true);
    expect(matchContractPath("invariants.yaml", "docs/invariants.yaml")).toBe(false);
    expect(matchContractPath("a.b", "aXb")).toBe(false);
  });

  it("stays fast on hostile patterns", () => {
    const start = performance.now();
    expect(matchContractPath(`${"**/".repeat(11)}nomatch`, Array.from({ length: 22 }, (_, k) => `s${k}`).join("/"))).toBe(false);
    expect(matchContractPath(`${"a*".repeat(20)}b`, "a".repeat(200))).toBe(false);
    expect(matchContractPath("a*b?c*", "axxbycz")).toBe(true);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe("check --base: contract-change reasons", () => {
  it("[INV-09] reports a skipped pytest guard when a changed ignored directory matches testpaths", async () => {
    const guard = '@pytest.mark.invariant("INV-01")\ndef test_guard(): pass\n';
    const result = await reasons(
      { "build/test_noise.py": null, "test_guard.py": "@pytest.mark.skip\n" + guard },
      { ...baseFiles, "pytest.ini": "[pytest]\ntestpaths = build\n", "build/test_noise.py": "def test_noise(): pass\n", "test_guard.py": guard },
    );
    expect(result).toEqual([{ kind: "skip-added", path: "test_guard.py", ruleId: "INV-01" }]);
  });

  it("[INV-09] ignores a removed pytest marker outside unchanged testpaths", async () => {
    const guard = '@pytest.mark.invariant("INV-01")\ndef test_guard(): pass\n';
    const result = await reasons(
      { "test_outside.py": null },
      { ...baseFiles, "pytest.ini": "[pytest]\ntestpaths = tests\n", "tests/README.md": "Test root", "test_outside.py": guard },
    );
    expect(result).toEqual([]);
  });

  it.each([
    { change: 'it("unmarked", () => {});', kind: "marker-removed" },
    { change: 'it.skip("[INV-01] guard", () => {});', kind: "skip-added" },
  ] as const)("[INV-09] reports $kind when an added Python marker is outside testpaths", async ({ change, kind }) => {
    const guard = '@pytest.mark.invariant("INV-01")\ndef test_guard(): pass\n';
    const result = await reasons(
      { "test/js.test.ts": change, "test_outside.py": guard },
      { ...baseFiles, "pytest.ini": "[pytest]\ntestpaths = tests\n", "tests/README.md": "Test root", "test/js.test.ts": 'it("[INV-01] guard", () => {});' },
    );
    expect(result).toEqual([{ kind, path: "test/js.test.ts", ruleId: "INV-01" }]);
  });

  it("[INV-09] reports a removed pytest guard when another configured root survives", async () => {
    const guard = '@pytest.mark.invariant("INV-01")\ndef test_guard(): pass\n';
    const result = await reasons(
      { "tests_a/test_guard.py": null },
      {
        ...baseFiles,
        "pytest.ini": "[pytest]\ntestpaths = tests_a tests_b\n",
        "tests_a/test_guard.py": guard,
        "tests_b/README.md": "Surviving test root",
      },
    );
    expect(result).toEqual([{ kind: "marker-removed", path: "tests_a/test_guard.py", ruleId: "INV-01" }]);
  });

  it("[INV-09] reports a changed contract path and nothing for other code", async () => {
    expect(await reasons({ "src/core/x.ts": "2", "src/app.ts": "2" })).toEqual([{ kind: "contract-path", path: "src/core/x.ts" }]);
  });

  it("[INV-09] reports no contract change for code outside contract paths", async () => {
    const root = fixture(baseFiles, { "src/app.ts": "2" });
    const result = await compareWithBase(join(root, "invariants.yaml"), schema, "main");
    expect(result.contractChange).toEqual({ changed: false, reasons: [] });
  });

  it("[INV-09] reports a re-worded or re-statused rule with its id", async () => {
    const edited = registry([{ id: "INV-01", statement: "Changed." }, { id: "INV-02", status: "approved" }]);
    expect(await reasons({ "invariants.yaml": edited })).toEqual([
      { kind: "contract-path", path: "invariants.yaml" },
      { kind: "registry", path: "invariants.yaml", ruleId: "INV-01" },
      { kind: "registry", path: "invariants.yaml", ruleId: "INV-02" },
    ]);
  });

  it("[INV-09] reports an added and a removed rule", async () => {
    const r = await reasons({ "invariants.yaml": registry([{ id: "INV-02" }, { id: "INV-03" }]), "test/a.test.ts": `it("[INV-02] b", () => {});\nit("[INV-03] c", () => {});\n` });
    expect(r.filter((x) => x.kind === "registry")).toEqual([
      { kind: "registry", path: "invariants.yaml", ruleId: "INV-01" },
      { kind: "registry", path: "invariants.yaml", ruleId: "INV-03" },
    ]);
    // The removed rule's test went with it.
    expect(r).toContainEqual({ kind: "marker-removed", path: "test/a.test.ts", ruleId: "INV-01" });
  });

  it("[INV-09] ignores edits to source and rationale, but reports a changed contract_paths list", async () => {
    const r = await reasons({ "invariants.yaml": two.replace("rationale: r", "rationale: better"), "src/core/x.ts": null }, baseFiles);
    expect(r.filter((x) => x.kind === "registry")).toEqual([]);
    const narrowed = await reasons({ "invariants.yaml": registry([{ id: "INV-01" }, { id: "INV-02" }], ["invariants.yaml"]), "src/core/x.ts": "2" });
    // The union of base and HEAD globs still catches the file whose glob was removed.
    expect(narrowed).toEqual([
      { kind: "contract-path", path: "invariants.yaml" },
      { kind: "contract-path", path: "src/core/x.ts" },
      { kind: "registry", path: "invariants.yaml" },
    ]);
  });

  it("[INV-09] reports a newly skipped vitest test and a newly skipped pytest test", async () => {
    const base: Files = { ...baseFiles, "tests/test_b.py": `import pytest\n\n@pytest.mark.invariant("INV-02")\ndef test_b():\n    pass\n` };
    const r = await reasons(
      {
        "test/a.test.ts": `it.skip("[INV-01] a", () => {});\nit("[INV-02] b", () => {});\n`,
        "tests/test_b.py": `import pytest\n\n@pytest.mark.skip\n@pytest.mark.invariant("INV-02")\ndef test_b():\n    pass\n`,
      },
      base,
    );
    expect(r).toEqual([
      { kind: "skip-added", path: "test/a.test.ts", ruleId: "INV-01" },
      { kind: "skip-added", path: "tests/test_b.py", ruleId: "INV-02" },
    ]);
  });

  it("[INV-09] reads an -m conjunction of `not NAME` terms: a guard that gains any deselected mark is marker-removed", async () => {
    const guard = (id: string, mark = "") => `import pytest\n\n${mark}@pytest.mark.invariant("${id}")\ndef test_a():\n    pass\n`;
    const pytestIni = `[pytest]\naddopts = -m "(not integration) and not e2e"\n`;
    const base: Files = {
      ...baseFiles,
      "invariants.yaml": registry([{ id: "INV-01" }, { id: "INV-02" }, { id: "INV-03" }]),
      "pytest.ini": pytestIni,
      "tests/test_a.py": guard("INV-01"),
      "tests/test_b.py": guard("INV-02"),
      "tests/test_c.py": guard("INV-03"),
    };
    const r = await reasons(
      {
        "tests/test_a.py": guard("INV-01", "@pytest.mark.integration\n"),
        "tests/test_b.py": guard("INV-02", "@pytest.mark.e2e\n"),
        "tests/test_c.py": guard("INV-03", "@pytest.mark.smoke\n"),
      },
      base,
    );
    expect(r).toEqual([
      { kind: "marker-removed", path: "tests/test_a.py", ruleId: "INV-01" },
      { kind: "marker-removed", path: "tests/test_b.py", ruleId: "INV-02" },
    ]);
  });

  it("[INV-09] reports a deleted or renamed-away guarding test as marker-removed", async () => {
    expect(await reasons({ "test/a.test.ts": `it("[INV-01] a", () => {});\nit("b without marker", () => {});\n` })).toEqual([
      { kind: "marker-removed", path: "test/a.test.ts", ruleId: "INV-02" },
    ]);
    expect(await reasons({ "test/a.test.ts": null, "test/c.test.ts": `it("[INV-01] a", () => {});\n` })).toEqual([
      { kind: "marker-removed", path: "test/a.test.ts", ruleId: "INV-02" },
    ]);
  });

  it("[INV-09] reports nothing when a guarding test moves between files", async () => {
    expect(await reasons({ "test/a.test.ts": `it("[INV-01] a", () => {});\n`, "test/moved.test.ts": `it("[INV-02] b", () => {});\n` })).toEqual([]);
  });

  it("[INV-09] invents no marker reason from a lexical fault at HEAD", async () => {
    const base: Files = { ...baseFiles, "tests/test_b.py": `import pytest\n\n@pytest.mark.invariant("INV-02")\ndef test_b():\n    pass\n` };
    const r = await reasons({ "tests/test_b.py": `import pytest\n\n@pytest.mark.invariant("INV-02")\ndef test_b():\n    x = "unterminated\n` }, base);
    // The faulted file is left out of both sides; coverage reports the fault as a warning.
    expect(r).toEqual([]);
  });

  it("[INV-09] invents no marker reason from a JS lexical fault at HEAD", async () => {
    // The unterminated template swallows the INV-02 test; without failing closed that read as marker-removed.
    const r = await reasons({ "test/a.test.ts": "it(\"[INV-01] a\", () => {});\nconst t = `never closed;\nit(\"[INV-02] b\", () => {});\n" });
    expect(r).toEqual([]);
  });

  it("[INV-09] invents no marker reason from a JS lexical fault at the base that HEAD fixes", async () => {
    // At the base the unclosed `(` hides nothing, but the file cannot be trusted: it is left out of both sides.
    const base: Files = { ...baseFiles, "test/b.test.ts": `it("[INV-02] c", () => {});\nfoo(\n` };
    expect(await reasons({ "test/b.test.ts": `it("c without marker", () => {});\n` }, base)).toEqual([]);
  });

  it.each([
    ["it.skipIf(true)", `it.skipIf(true)("[INV-01] a", () => {});\nit("[INV-02] b", () => {});\n`],
    ["it.runIf(false)", `it.runIf(false)("[INV-01] a", () => {});\nit("[INV-02] b", () => {});\n`],
  ])("[INV-09] reports a guarding test newly skipped by %s like it.skip (issue #77)", async (_label, source) => {
    expect(await reasons({ "test/a.test.ts": source })).toEqual([{ kind: "skip-added", path: "test/a.test.ts", ruleId: "INV-01" }]);
  });

  it("[INV-09] reports a guarding test that is moved and skipped in one change", async () => {
    const base: Files = { ...baseFiles, "test/other.test.ts": `it("[INV-01] elsewhere", () => {});\n` };
    const r = await reasons({ "test/a.test.ts": `it("[INV-02] b", () => {});\n`, "test/b.test.ts": `it.skip("[INV-01] a", () => {});\n` }, base);
    expect(r).toEqual([{ kind: "skip-added", path: "test/b.test.ts", ruleId: "INV-01" }]);
  });

  it("[INV-09] with an invalid HEAD registry, reports contract paths only", async () => {
    const r = await reasons({ "invariants.yaml": `${two}  - id: INV-01\n    statement: dup\n    source: s\n    rationale: r\n`, "src/core/x.ts": "2", "test/a.test.ts": null });
    expect(r).toEqual([
      { kind: "contract-path", path: "invariants.yaml" },
      { kind: "contract-path", path: "src/core/x.ts" },
    ]);
  });

  it("compares an empty range for --base HEAD", async () => {
    const root = fixture(baseFiles, { "src/core/x.ts": "2" });
    expect((await compareWithBase(join(root, "invariants.yaml"), schema, "HEAD")).contractChange.changed).toBe(false);
  });

  it("resolves paths for a registry in a subdirectory against the registry's directory", async () => {
    const root = fixture(
      { "app/invariants.yaml": two, "app/src/core/x.ts": "1", "src/core/x.ts": "1" },
      { "app/src/core/x.ts": "2", "src/core/x.ts": "2" },
    );
    const r = await compareWithBase(join(root, "app", "invariants.yaml"), schema, "main");
    expect(r.contractChange.reasons).toEqual([{ kind: "contract-path", path: "app/src/core/x.ts" }]);
  });

  it("rejects a ref expression such as HEAD~1 without a fetch hint", async () => {
    const root = fixture(baseFiles, {});
    await expect(compareWithBase(join(root, "invariants.yaml"), schema, "HEAD~1")).rejects.toThrow(/^invalid base ref: HEAD~1 \(use a branch/);
  });

  it("throws BaseRefError naming an unknown ref, with a fetch hint", async () => {
    const root = fixture(baseFiles, {});
    await expect(compareWithBase(join(root, "invariants.yaml"), schema, "origin/release-9")).rejects.toThrow(BaseRefError);
    await expect(compareWithBase(join(root, "invariants.yaml"), schema, "origin/release-9")).rejects.toThrow(
      /base ref not found: origin\/release-9.*git fetch origin release-9/,
    );
  });
});

describe("check --base on the CLI", () => {
  const run = (cwd: string, ...args: string[]) => {
    if (args[0] === "check") expectCheckGolden(args.slice(1).filter((arg) => arg !== "--json"), cwd);
    return spawnSync(process.execPath, [bin, ...args], { cwd, encoding: "utf8" });
  };

  it("[INV-09] a contract change is advisory: exit 0 when every rule has an active test", () => {
    const root = fixture(baseFiles, { "src/core/x.ts": "2" });
    const r = run(root, "check", "invariants.yaml", "--base", "main");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("⚑ contract-change since main: 1 reason(s)");
    expect(r.stdout).toMatch(/contract-path\s+src\/core\/x\.ts\s+matches src\/core\/\*\*/);
  });

  it("names the matched glob only on contract-path lines", () => {
    const root = fixture(baseFiles, { "invariants.yaml": registry([{ id: "INV-01" }, { id: "INV-02" }], ["invariants.yaml"]) });
    const lines = run(root, "check", "invariants.yaml", "--base", "main").stdout.split("\n");
    expect(lines).toContain("  contract-path  invariants.yaml  matches invariants.yaml");
    expect(lines).toContain("  registry       invariants.yaml");
  });

  it("[INV-09] says so when there is no contract change, and gives changed: false in JSON", () => {
    const root = fixture(baseFiles, { "src/app.ts": "2" });
    expect(run(root, "check", "invariants.yaml", "--base", "main").stdout).toContain("✔ no contract change since main");
    const doc = JSON.parse(run(root, "check", "invariants.yaml", "--base", "main", "--json").stdout);
    expect(doc).toMatchObject({ schemaVersion: 1, ok: true, contractChange: { changed: false, reasons: [] }, warnings: [{ code: "rules-not-approved", message: "2 of 2 rules are not approved yet (proposed 2, to-confirm 0)", path: "invariants.yaml" }] });
    expect(Object.keys(doc).slice(-2)).toEqual(["contractChange", "warnings"]);
  });

  it("[INV-08] exits 1 for an invalid registry even with --base, still listing contract paths", () => {
    const root = fixture(baseFiles, { "invariants.yaml": "version: 0\nrules:\n  - id: INV-01\ncontract_paths: [invariants.yaml]\n" });
    const r = run(root, "check", "invariants.yaml", "--base", "main", "--json");
    expect(r.status).toBe(1);
    expect(JSON.parse(r.stdout).contractChange.reasons).toEqual([{ kind: "contract-path", path: "invariants.yaml" }]);
  });

  it("[INV-08] exits 2 for an unknown ref, --base with validate, or a ref starting with -", () => {
    const root = fixture(baseFiles, {});
    const missing = run(root, "check", "invariants.yaml", "--base", "nope", "--json");
    expect(missing.status).toBe(2);
    expect(missing.stdout).toBe("");
    expect(missing.stderr).toContain("base ref not found: nope");
    expect(run(root, "validate", "invariants.yaml", "--base", "main").status).toBe(2);
    expect(run(root, "check", "invariants.yaml", "--base=-x").status).toBe(2);
  });

  it("[INV-08] exits 2 outside a git repository", () => {
    const dir = mkdtempSync(join(tmpdir(), "invariantly-nogit-"));
    write(dir, baseFiles);
    expect(run(dir, "check", "invariants.yaml", "--base", "main").status).toBe(2);
  });

  it("[INV-05] check --base changes no file, ref or index entry", () => {
    const root = fixture(baseFiles, { "src/core/x.ts": "2", "test/a.test.ts": `it.skip("[INV-01] a", () => {});\nit("[INV-02] b", () => {});\n` });
    const hashAll = (dir: string) =>
      readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => join(e.parentPath, e.name))
        .sort()
        .map((p) => `${p} ${createHash("sha256").update(readFileSync(p)).digest("hex")}`);
    const before = hashAll(root);
    run(root, "check", "invariants.yaml", "--base", "main", "--json");
    expect(hashAll(root)).toEqual(before);
  });
});

// Characterization (spec 2026-12-12-link-tests-to-rules, phase 1, step 1): today's reasons for a
// registry that links tests by markers only. Registry links must leave every reason pinned here unchanged.
describe("check --base with markers only: characterization", () => {
  const base: Files = {
    "invariants.yaml": registry([{ id: "INV-01" }, { id: "INV-02" }, { id: "INV-03" }, { id: "INV-04" }]),
    "test/a.test.ts": `it("[INV-01] a", () => {});\nit("[INV-02] b", () => {});\n`,
    "test/c.test.ts": `it("[INV-03] c", () => {});\n`,
    "test/d.test.ts": `it("[INV-04] d", () => {});\n`,
    "src/core/x.ts": "1",
  };
  const change: Files = {
    "invariants.yaml": registry([{ id: "INV-01", statement: "Changed." }, { id: "INV-02" }, { id: "INV-03" }, { id: "INV-04" }]),
    "test/a.test.ts": `it.skip("[INV-01] a", () => {});\n`,
    "test/c.test.ts": null,
    "test/moved.test.ts": `it("[INV-03] c", () => {});\n`,
    "test/d.test.ts": `it("d without marker", () => {});\n`,
    "src/core/x.ts": "2",
  };
  const expected: ContractReason[] = [
    { kind: "contract-path", path: "invariants.yaml" },
    { kind: "contract-path", path: "src/core/x.ts" },
    { kind: "registry", path: "invariants.yaml", ruleId: "INV-01" },
    { kind: "marker-removed", path: "test/a.test.ts", ruleId: "INV-02" },
    { kind: "marker-removed", path: "test/d.test.ts", ruleId: "INV-04" },
    { kind: "skip-added", path: "test/a.test.ts", ruleId: "INV-01" },
  ];

  it("[INV-09] pins every reason kind, in order, and reports nothing for a moved test", async () => {
    expect(await reasons(change, base)).toEqual(expected);
  });

  it("[INV-09] pins the human and --json report of a marker-only change", () => {
    const root = fixture(base, change);
    const run = (...args: string[]) => {
      if (args[0] === "check") expectCheckGolden(args.slice(1).filter((arg) => arg !== "--json"), root);
      return spawnSync(process.execPath, [bin, ...args], { cwd: root, encoding: "utf8" });
    };
    const human = run("check", "invariants.yaml", "--base", "main");
    expect(human.status).toBe(1);
    expect(human.stdout.split("\n")).toEqual([
      "ℹ 4 of 4 rules are not approved yet (proposed 4, to-confirm 0)",
      "⚑ contract-change since main: 6 reason(s)",
      "  contract-path   invariants.yaml  matches invariants.yaml",
      "  contract-path   src/core/x.ts  matches src/core/**",
      "  registry        invariants.yaml  INV-01",
      "  marker-removed  test/a.test.ts  INV-02",
      "  marker-removed  test/d.test.ts  INV-04",
      "  skip-added      test/a.test.ts  INV-01",
      "",
    ]);
    const doc = JSON.parse(run("check", "invariants.yaml", "--base", "main", "--json").stdout);
    expect(doc.contractChange).toEqual({ changed: true, reasons: expected });
    expect(Object.keys(doc).slice(-2)).toEqual(["contractChange", "warnings"]);
  }, 30_000);
});

// Registry links (spec 2026-12-12-link-tests-to-rules, phase 1, step 5).
describe("check --base with registry links", () => {
  const linkedRegistry = (rules: { id: string; tests?: string[]; statement?: string }[], paths = ["src/core/**", "invariants.yaml"]) =>
    `version: 0\nrules:\n${rules
      .map((r) =>
        `  - id: ${r.id}\n    statement: ${r.statement ?? `Rule ${r.id} holds.`}\n    source: s\n    rationale: r\n` +
        (r.tests ? `    tests:\n${r.tests.map((t) => `      - ${JSON.stringify(t)}\n`).join("")}` : ""),
      )
      .join("")}contract_paths:\n${paths.map((p) => `  - ${JSON.stringify(p)}\n`).join("")}`;
  const vitest = `describe("orders", () => {\n  it("ship after payment", () => {});\n  it("refund", () => {});\n});\n`;
  const pytest = `import pytest\n\nclass TestOrders:\n    def test_paid(self):\n        pass\n`;
  const linkedBase: Files = {
    "invariants.yaml": linkedRegistry([
      { id: "INV-01", tests: ["test/a.test.ts::orders > ship after payment"] },
      { id: "INV-02", tests: ["tests/test_b.py::TestOrders::test_paid", "test/a.test.ts::orders > refund"] },
    ]),
    "test/a.test.ts": vitest,
    "tests/test_b.py": pytest,
    "src/core/x.ts": "1",
  };

  it("[INV-09] reports link-removed for a tests entry removed from a rule, with the registry path and rule id", async () => {
    const r = await reasons(
      { "invariants.yaml": linkedRegistry([{ id: "INV-01" }, { id: "INV-02", tests: ["tests/test_b.py::TestOrders::test_paid", "test/a.test.ts::orders > refund"] }]) },
      linkedBase,
    );
    expect(r).toEqual([
      { kind: "contract-path", path: "invariants.yaml" },
      { kind: "link-removed", path: "invariants.yaml", ruleId: "INV-01" },
    ]);
  });

  it("[INV-09] a link rewritten after a rename is link-removed for the old entry and link-added for the new one", async () => {
    const r = await reasons(
      {
        "invariants.yaml": linkedRegistry([
          { id: "INV-01", tests: ["test/a.test.ts::orders > ships after payment"] },
          { id: "INV-02", tests: ["tests/test_b.py::TestOrders::test_paid", "test/a.test.ts::orders > refund"] },
        ]),
        "test/a.test.ts": vitest.replace("ship after payment", "ships after payment"),
      },
      linkedBase,
    );
    expect(r).toEqual([
      { kind: "contract-path", path: "invariants.yaml" },
      { kind: "link-removed", path: "invariants.yaml", ruleId: "INV-01" },
      { kind: "link-added", path: "invariants.yaml", ruleId: "INV-01", test: "test/a.test.ts::orders > ships after payment" },
    ]);
  });

  it("[INV-09] reports linked-test-removed for an unchanged link whose vitest or pytest test was deleted or renamed", async () => {
    const r = await reasons(
      {
        "test/a.test.ts": `describe("orders", () => {\n  it("refund", () => {});\n});\n`,
        "tests/test_b.py": `import pytest\n\nclass TestOrders:\n    def test_paid_first(self):\n        pass\n`,
      },
      linkedBase,
    );
    expect(r).toEqual([
      { kind: "linked-test-removed", path: "test/a.test.ts", ruleId: "INV-01" },
      { kind: "linked-test-removed", path: "tests/test_b.py", ruleId: "INV-02" },
    ]);
    expect(await reasons({ "tests/test_b.py": null }, linkedBase)).toEqual([{ kind: "linked-test-removed", path: "tests/test_b.py", ruleId: "INV-02" }]);
  });

  it("[INV-09] a test moved to another file breaks an unchanged link (linked-test-removed); editing the link gives link-removed and link-added", async () => {
    const moved: Files = {
      "test/a.test.ts": `describe("orders", () => {\n  it("refund", () => {});\n});\n`,
      "test/moved.test.ts": `describe("orders", () => {\n  it("ship after payment", () => {});\n});\n`,
    };
    expect(await reasons(moved, linkedBase)).toEqual([{ kind: "linked-test-removed", path: "test/a.test.ts", ruleId: "INV-01" }]);
    const edited = await reasons(
      {
        ...moved,
        "invariants.yaml": linkedRegistry([
          { id: "INV-01", tests: ["test/moved.test.ts::orders > ship after payment"] },
          { id: "INV-02", tests: ["tests/test_b.py::TestOrders::test_paid", "test/a.test.ts::orders > refund"] },
        ]),
      },
      linkedBase,
    );
    expect(edited).toEqual([
      { kind: "contract-path", path: "invariants.yaml" },
      { kind: "link-removed", path: "invariants.yaml", ruleId: "INV-01" },
      { kind: "link-added", path: "invariants.yaml", ruleId: "INV-01", test: "test/moved.test.ts::orders > ship after payment" },
    ]);
  });

  it("[INV-09] reports skip-added for a registry-linked vitest or pytest test that became inactive", async () => {
    const r = await reasons(
      {
        "test/a.test.ts": vitest.replace(`it("ship after payment"`, `it.skip("ship after payment"`),
        "tests/test_b.py": pytest.replace("    def test_paid", "    @pytest.mark.skip\n    def test_paid"),
      },
      linkedBase,
    );
    expect(r).toEqual([
      { kind: "skip-added", path: "test/a.test.ts", ruleId: "INV-01" },
      { kind: "skip-added", path: "tests/test_b.py", ruleId: "INV-02" },
    ]);
  });

  it("[INV-09] reports skip-added for a registry-linked pytest test that gains a mark deselected by -m", async () => {
    const r = await reasons(
      { "tests/test_b.py": pytest.replace("    def test_paid", "    @pytest.mark.slow\n    def test_paid") },
      { ...linkedBase, "pytest.ini": `[pytest]\naddopts = -m "not slow"\n` },
    );
    expect(r).toEqual([{ kind: "skip-added", path: "tests/test_b.py", ruleId: "INV-02" }]);
  });

  it("[INV-09] a removed rule reports its links as link-removed next to the registry reason", async () => {
    const r = await reasons({ "invariants.yaml": linkedRegistry([{ id: "INV-02", tests: ["tests/test_b.py::TestOrders::test_paid", "test/a.test.ts::orders > refund"] }]) }, linkedBase);
    expect(r).toEqual([
      { kind: "contract-path", path: "invariants.yaml" },
      { kind: "registry", path: "invariants.yaml", ruleId: "INV-01" },
      { kind: "link-removed", path: "invariants.yaml", ruleId: "INV-01" },
    ]);
  });

  it("[INV-09] invents no link reason from a lexical fault, an unchanged file or a file outside the test set", async () => {
    expect(await reasons({ "test/a.test.ts": vitest + "const t = `never closed;\n" }, linkedBase)).toEqual([]);
    expect(await reasons({ "src/app.ts": "2" }, linkedBase)).toEqual([]);
    const outside: Files = {
      ...linkedBase,
      "invariants.yaml": linkedRegistry([{ id: "INV-01", tests: ["src/helpers.ts::orders > ship after payment"] }]),
      "src/helpers.ts": vitest,
    };
    expect(await reasons({ "src/helpers.ts": "export {};\n" }, outside)).toEqual([]);
  });

  it("[INV-09] reports the test file relative to the repository root for a registry in a subdirectory", async () => {
    const root = fixture(
      { "app/invariants.yaml": linkedBase["invariants.yaml"]!, "app/test/a.test.ts": vitest, "app/tests/test_b.py": pytest },
      { "app/test/a.test.ts": `describe("orders", () => {\n  it("refund", () => {});\n});\n` },
    );
    const r = await compareWithBase(join(root, "app", "invariants.yaml"), schema, "main");
    expect(r.contractChange.reasons).toEqual([{ kind: "linked-test-removed", path: "app/test/a.test.ts", ruleId: "INV-01" }]);
  });

  it("[INV-09] on the CLI: a deleted linked test is linked-test-removed and check exits 1 for link-not-found", () => {
    const root = fixture(linkedBase, { "test/a.test.ts": `describe("orders", () => {\n  it("refund", () => {});\n});\n` });
    const run = (...args: string[]) => {
      if (args[0] === "check") expectCheckGolden(args.slice(1).filter((arg) => arg !== "--json"), root);
      return spawnSync(process.execPath, [bin, ...args], { cwd: root, encoding: "utf8" });
    };
    const json = run("check", "invariants.yaml", "--base", "main", "--json");
    expect(json.status).toBe(1);
    const doc = JSON.parse(json.stdout);
    expect(doc.contractChange).toEqual({ changed: true, reasons: [{ kind: "linked-test-removed", path: "test/a.test.ts", ruleId: "INV-01" }] });
    expect(doc.linkProblems).toEqual([{ code: "link-not-found", id: "INV-01", path: "/rules/0/tests/0", test: "test/a.test.ts::orders > ship after payment" }]);
    const human = run("check", "invariants.yaml", "--base", "main");
    expect(human.status).toBe(1);
    expect(human.stdout).toContain("  linked-test-removed  test/a.test.ts  INV-01");
  }, 30_000);

  // link-added (spec 2026-12-13-init, Phasing PR 3). The registry is not a contract path in these
  // fixtures, so every reason comes from the links alone.
  describe("link-added", () => {
    const paths = ["src/core/**"];
    const ship = "test/a.test.ts::orders > ship after payment";
    const refund = "test/a.test.ts::orders > refund";
    const paid = "tests/test_b.py::TestOrders::test_paid";
    const base: Files = {
      ...linkedBase,
      "invariants.yaml": linkedRegistry([{ id: "INV-01", tests: [ship] }, { id: "INV-02", tests: [paid, refund] }], paths),
    };
    const head = (rules: { id: string; tests?: string[]; statement?: string }[]): Files => ({ "invariants.yaml": linkedRegistry(rules, paths) });

    it("[INV-09] reports link-added for one tests entry added to an existing rule, naming the rule and the test", async () => {
      const r = await reasons(head([{ id: "INV-01", tests: [ship, refund] }, { id: "INV-02", tests: [paid, refund] }]), base);
      expect(r).toEqual([{ kind: "link-added", path: "invariants.yaml", ruleId: "INV-01", test: refund }]);
    });

    it("[INV-09] reports one link-added per link for links added to two rules", async () => {
      const r = await reasons(head([{ id: "INV-01", tests: [ship, paid] }, { id: "INV-02", tests: [paid, refund, ship] }]), base);
      expect(r).toEqual([
        { kind: "link-added", path: "invariants.yaml", ruleId: "INV-01", test: paid },
        { kind: "link-added", path: "invariants.yaml", ruleId: "INV-02", test: ship },
      ]);
    });

    it("[INV-09] two links added to the same rule give two link-added reasons, one per test, sorted by test, in the human output and in --json", () => {
      // Written in reverse sort order, so the report's order comes from sorting by `test`.
      const root = fixture(base, head([{ id: "INV-01", tests: [ship, paid, refund] }, { id: "INV-02", tests: [paid, refund] }]));
      const run = (...args: string[]) => spawnSync(process.execPath, [bin, ...args], { cwd: root, encoding: "utf8" });
      expectCheckGolden(["invariants.yaml", "--base", "main"], root);
      const json = run("check", "invariants.yaml", "--base", "main", "--json");
      expect(json.status).toBe(0);
      expect(JSON.parse(json.stdout).contractChange).toEqual({
        changed: true,
        reasons: [
          { kind: "link-added", path: "invariants.yaml", ruleId: "INV-01", test: refund },
          { kind: "link-added", path: "invariants.yaml", ruleId: "INV-01", test: paid },
        ],
      });
      const human = run("check", "invariants.yaml", "--base", "main");
      expect(human.status).toBe(0);
      expect(human.stdout).toContain(
        `⚑ contract-change since main: 2 reason(s)\n  link-added  invariants.yaml  INV-01  ${refund}\n  link-added  invariants.yaml  INV-01  ${paid}\n`,
      );
    }, 30_000);

    it("[INV-09] a link added and another removed in the same rule gives link-removed and link-added", async () => {
      const r = await reasons(head([{ id: "INV-01", tests: [ship] }, { id: "INV-02", tests: [ship, refund] }]), base);
      expect(r).toEqual([
        { kind: "link-removed", path: "invariants.yaml", ruleId: "INV-02" },
        { kind: "link-added", path: "invariants.yaml", ruleId: "INV-02", test: ship },
      ]);
    });

    it("[INV-09] a link moved between rules is link-removed on the old rule and link-added on the new one", async () => {
      const r = await reasons(head([{ id: "INV-01", tests: [ship, refund] }, { id: "INV-02", tests: [paid] }]), base);
      expect(r).toEqual([
        { kind: "link-removed", path: "invariants.yaml", ruleId: "INV-02" },
        { kind: "link-added", path: "invariants.yaml", ruleId: "INV-01", test: refund },
      ]);
    });

    it("[INV-09] a new rule with links is one registry reason, with no link-added for its links", async () => {
      const r = await reasons(
        head([{ id: "INV-01", tests: [ship] }, { id: "INV-02", tests: [paid, refund] }, { id: "INV-03", tests: [refund, ship] }]),
        base,
      );
      expect(r).toEqual([{ kind: "registry", path: "invariants.yaml", ruleId: "INV-03" }]);
    });

    it("[INV-09] reordering a tests list without changing it gives no reason", async () => {
      expect(await reasons(head([{ id: "INV-01", tests: [ship] }, { id: "INV-02", tests: [refund, paid] }]), base)).toEqual([]);
    });

    it("[INV-09] a marker-based link added to a test is still not reported", async () => {
      const r = await reasons({ "test/a.test.ts": `${vitest}it("[INV-01] [INV-02] marked", () => {});\n` }, base);
      expect(r).toEqual([]);
    });

    it("[INV-09] on the CLI: link-added names the rule and the test in the human output and in --json, and the exit code does not change", () => {
      const root = fixture(base, head([{ id: "INV-01", tests: [ship, refund] }, { id: "INV-02", tests: [paid, refund] }]));
      const run = (...args: string[]) => spawnSync(process.execPath, [bin, ...args], { cwd: root, encoding: "utf8" });
      expectCheckGolden(["invariants.yaml", "--base", "main"], root);
      const json = run("check", "invariants.yaml", "--base", "main", "--json");
      expect(json.status).toBe(0);
      const doc = JSON.parse(json.stdout);
      expect(doc.schemaVersion).toBe(1);
      expect(doc.contractChange).toEqual({ changed: true, reasons: [{ kind: "link-added", path: "invariants.yaml", ruleId: "INV-01", test: refund }] });
      const human = run("check", "invariants.yaml", "--base", "main");
      expect(human.status).toBe(0);
      expect(human.stdout).toContain(`⚑ contract-change since main: 1 reason(s)\n  link-added  invariants.yaml  INV-01  ${refund}\n`);
    }, 30_000);
  });
});
