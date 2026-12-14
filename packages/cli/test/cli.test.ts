import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { expectCheckGolden } from "./check-golden.js";

// Runs the built CLI (the test script builds first), exactly as `npx invariantly` would.
const bin = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const run = (...args: string[]) => {
  if (args[0] === "check") {
    const file = args.find((arg) => arg.startsWith(tmpdir() + sep));
    expectCheckGolden(args.slice(1).filter((arg) => arg !== "--json"), file ? dirname(file) : process.cwd(), process.cwd());
  }
  return spawnSync(process.execPath, [bin, ...args], { encoding: "utf8" });
};

const write = (text: string) => {
  const file = join(mkdtempSync(join(tmpdir(), "invariantly-")), "invariants.yaml");
  writeFileSync(file, text);
  return file;
};

const valid = `version: 0
rules:
  - id: INV-01
    statement: An order is never shipped before it is paid.
    source: ADR-007
    rationale: Goods would leave the warehouse unpaid.
`;

describe("invariantly CLI", () => {
  it("[INV-04] exits 0 for a valid registry", () => {
    const r = run("validate", write(valid));
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("1 rule(s)");
  });

  it("[INV-04] exits 1 for an invalid registry and lists the problems", () => {
    const r = run("validate", write(`${valid}  - id: INV-01\n    statement: x\n    source: y\n    rationale: z\n`));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("duplicate id INV-01");
  });

  it("[INV-04] exits 2 for a missing file or an unknown command", () => {
    expect(run("validate", "/nonexistent/invariants.yaml").status).toBe(2);
    expect(run("frobnicate").status).toBe(2);
    expect(run().status).toBe(2);
  });

  it("prints machine-readable output with --json, schemaVersion first", () => {
    const r = run("validate", write(valid), "--json");
    const doc = JSON.parse(r.stdout);
    expect(doc).toEqual({ schemaVersion: 1, file: expect.stringMatching(/invariants\.yaml$/), ok: true, ruleCount: 1, problems: [] });
    expect(Object.keys(doc)[0]).toBe("schemaVersion");
  });

  describe("check", () => {
    const repo = (registry: string, tests: string) => {
      const file = write(registry);
      writeFileSync(join(file, "..", "a.test.ts"), tests);
      return file;
    };

    it("[INV-08] exits 0 when every rule has an active test", () => {
      const r = run("check", repo(valid, `it("[INV-01] holds", () => {});`));
      expect(r.status).toBe(0);
      expect(r.stdout).toContain("1 rule(s), each with an active test");
    });

    it("[INV-08] exits 1 for a rule without an active test or an unknown marker", () => {
      const untested = run("check", repo(valid, `it.skip("[INV-01] holds", () => {});`));
      expect(untested.status).toBe(1);
      expect(untested.stderr).toContain("INV-01  no active test (1 skipped or todo)");

      const unknown = run("check", repo(valid, `it("[INV-01] a", () => {});\nit("[INV-07] b", () => {});`));
      expect(unknown.status).toBe(1);
      expect(unknown.stderr).toContain("a.test.ts:2  marker [INV-07]");
    });

    it("[INV-07] reports rules guarded only by skipIf(true) or runIf(false) as untested and exits 1 (issue #77)", () => {
      const two = `${valid}  - id: INV-02\n    statement: A refund never exceeds the amount paid.\n    source: ADR-008\n    rationale: Money would leak.\n`;
      const source = [
        `describe.skipIf(true)("[INV-01] suite skipped by a literal", () => {`,
        `  it("checks the banner", () => {});`,
        `});`,
        `it.runIf(false)("[INV-02] test never run by a literal", () => {});`,
      ].join("\n");
      const r = run("check", repo(two, source));
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("INV-01  no active test (1 skipped or todo)");
      expect(r.stderr).toContain("INV-02  no active test (1 skipped or todo)");
    });

    describe("registry links", () => {
      const withTests = (...tests: string[]) => `${valid}    tests:\n${tests.map((t) => `      - ${JSON.stringify(t)}\n`).join("")}`;
      const source = `describe("orders", () => {\n  it("ship after payment", () => {});\n  it("twice", () => {});\n  it("twice", () => {});\n});\n`;

      it("[INV-08] exits 0 when a rule's only active test is linked in the registry, and reports via and ref in --json", () => {
        const file = repo(withTests("a.test.ts::orders > ship after payment"), source);
        const human = run("check", file);
        expect(human.status).toBe(0);
        expect(human.stdout).toContain("1 rule(s), each with an active test (1 test file(s))");
        const json = run("check", file, "--json");
        expect(json.status).toBe(0);
        const doc = JSON.parse(json.stdout);
        expect(doc).toMatchObject({ ok: true, untested: [], linkProblems: [] });
        expect(doc.links).toEqual([
          { id: "INV-01", file: "a.test.ts", line: 2, test: "ship after payment", active: true, via: "registry", ref: "a.test.ts::orders > ship after payment" },
        ]);
        expect(Object.keys(doc)).toEqual(["schemaVersion", "file", "ok", "ruleCount", "problems", "testFileCount", "untested", "unknownMarkers", "links", "linkProblems", "warnings"]);
      }, 30_000);

      it("[INV-08] exits 1 for a linked test that is not found or ambiguous, even when the rule is covered", () => {
        const file = repo(withTests("a.test.ts::orders > ship after payment", "a.test.ts::orders > shipped", "a.test.ts::orders > twice", "a.test.ts::orders"), source);
        const human = run("check", file);
        expect(human.status).toBe(1);
        expect(human.stdout).toBe("ℹ 1 of 1 rules are not approved yet (proposed 1, to-confirm 0)\n");
        expect(human.stderr.split("\n")).toEqual([
          `✖ ${file}: 3 problem(s) (1 test file(s))`,
          "  INV-01  linked test not found: a.test.ts::orders > shipped  [/rules/0/tests/1]",
          "  INV-01  linked test is ambiguous (matches 2 tests): a.test.ts::orders > twice  [/rules/0/tests/2]",
          "  INV-01  linked test not found (names a suite, not a test): a.test.ts::orders  [/rules/0/tests/3]",
          "",
        ]);
        const json = run("check", file, "--json");
        expect(json.status).toBe(1);
        const doc = JSON.parse(json.stdout);
        expect(doc.untested).toEqual([]);
        expect(doc.linkProblems).toEqual([
          { code: "link-not-found", id: "INV-01", path: "/rules/0/tests/1", test: "a.test.ts::orders > shipped" },
          { code: "link-ambiguous", id: "INV-01", path: "/rules/0/tests/2", test: "a.test.ts::orders > twice" },
          { code: "link-not-found", id: "INV-01", path: "/rules/0/tests/3", test: "a.test.ts::orders" },
        ]);
        expect(doc).not.toHaveProperty("linkNotes");
      }, 30_000);

      it("[INV-08] a link outside the test set warns and exits 1 only because the rule it leaves is untested", () => {
        const outside = run("check", repo(withTests("src/orders.ts::x"), source));
        expect(outside.status).toBe(1);
        expect(outside.stderr).toContain("⚠ INV-01: linked test src/orders.ts::x is not in the test set");
        expect(outside.stderr).toContain("INV-01  no active test");
        const covered = run("check", repo(withTests("src/orders.ts::x"), `${source}it("[INV-01] marked", () => {});\n`), "--json");
        expect(covered.status).toBe(0);
        expect(JSON.parse(covered.stdout).warnings.map((w: { code: string }) => w.code)).toEqual(["link-outside-test-set", "rules-not-approved"]);
      }, 30_000);
    });

    it("[INV-08] exits 1 for an invalid registry and reports the validate problems", () => {
      const r = run("check", repo(`${valid}  - id: INV-01\n    statement: x\n    source: y\n    rationale: z\n`, ""));
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("duplicate id INV-01");
    });

    it("[INV-08] exits 2 for a missing registry, an unknown flag or extra arguments", () => {
      expect(run("check", "/nonexistent/invariants.yaml").status).toBe(2);
      expect(run("check", "--frobnicate").status).toBe(2);
      expect(run("check", "a.yaml", "b.yaml").status).toBe(2);
    });

    it("[INV-08] exits 0 for a pytest-only repository whose rules all have active tests, 1 when one is only skipped", () => {
      const pytestRepo = (source: string) => {
        const file = write(valid);
        writeFileSync(join(file, "..", "test_orders.py"), source);
        return file;
      };
      const ok = run("check", pytestRepo(`import pytest\n\n@pytest.mark.invariant("INV-01")\ndef test_paid_first():\n    pass\n`));
      expect(ok.status).toBe(0);
      expect(ok.stdout).toContain("1 rule(s), each with an active test (1 test file(s))");

      const skipped = run("check", pytestRepo(`@pytest.mark.skip\n@pytest.mark.invariant("INV-01")\ndef test_paid_first(): pass\n`));
      expect(skipped.status).toBe(1);
      expect(skipped.stderr).toContain("INV-01  no active test (1 skipped or todo)");

      const conditional = run("check", pytestRepo(`@pytest.mark.skipif(X, reason="x")\n@pytest.mark.invariant("INV-01")\ndef test_a(): pass\n`), "--json");
      expect(conditional.status).toBe(0);
      expect(JSON.parse(conditional.stdout)).toMatchObject({
        ok: true,
        testFileCount: 1,
        links: [{ file: "test_orders.py", test: "test_a" }],
        warnings: [{ code: "skipif-runtime-condition", path: "test_orders.py", line: 3 }, { code: "rules-not-approved" }],
      });
      expect(conditional.stderr).toBe("");
      const human = run("check", pytestRepo(`@pytest.mark.skipif(X, reason="x")\n@pytest.mark.invariant("INV-01")\ndef test_a(): pass\n`));
      expect(human.status).toBe(0);
      expect(human.stderr).toContain("test_orders.py:3: test_a: coverage depends on a runtime condition");
    });

    it("[INV-08] prints exactly one JSON document with --json and keeps the exit code", () => {
      const file = repo(valid, `it("[INV-02] stale", () => {});`);
      const r = run("check", file, "--json");
      expect(r.status).toBe(1);
      const doc = JSON.parse(r.stdout);
      expect(Object.keys(doc)[0]).toBe("schemaVersion");
      expect(doc).toMatchObject({
        schemaVersion: 1,
        ok: false,
        ruleCount: 1,
        problems: [],
        testFileCount: 1,
        untested: [{ id: "INV-01", path: "/rules/0", skipped: 0 }],
        unknownMarkers: [{ id: "INV-02", file: "a.test.ts", line: 1, test: "[INV-02] stale", active: true }],
        warnings: [{ code: "rules-not-approved", message: "1 of 1 rules are not approved yet (proposed 1, to-confirm 0)", path: "invariants.yaml" }],
      });
      expect(run("check", repo(valid, `it("[INV-01] ok", () => {});`), "--json").status).toBe(0);
    });

    it("reports a skipif warning in warnings[], not on stderr, with exactly one JSON document on stdout with --json", () => {
      const file = write(valid);
      writeFileSync(
        join(file, "..", "test_orders.py"),
        `import pytest\n\n@pytest.mark.skipif(X, reason="x")\n@pytest.mark.invariant("INV-01")\ndef test_a():\n    pass\n`,
      );
      const r = run("check", file, "--json");
      expect(r.status).toBe(0);
      const doc = JSON.parse(r.stdout);
      expect(doc).toMatchObject({ schemaVersion: 1, ok: true, links: [{ id: "INV-01", file: "test_orders.py", line: 5, active: true }] });
      expect(doc.warnings).toEqual([
        {
          code: "skipif-runtime-condition",
          message: "test_orders.py:5: test_a: coverage depends on a runtime condition (skipif)",
          path: "test_orders.py",
          line: 5,
        },
        { code: "rules-not-approved", message: "1 of 1 rules are not approved yet (proposed 1, to-confirm 0)", path: "invariants.yaml" },
      ]);
      expect(r.stderr).toBe("");

      const human = run("check", file);
      expect(human.status).toBe(0);
      expect(human.stderr.trim()).toBe("⚠ test_orders.py:5: test_a: coverage depends on a runtime condition (skipif)");
    });

    it("includes schemaVersion and an empty warnings list in check --json for an invalid registry", () => {
      const r = run("check", repo(`${valid}  - id: INV-01\n    statement: x\n    source: y\n    rationale: z\n`, ""), "--json");
      expect(r.status).toBe(1);
      const doc = JSON.parse(r.stdout);
      expect(Object.keys(doc)[0]).toBe("schemaVersion");
      expect(doc).toMatchObject({ schemaVersion: 1, ok: false, warnings: [] });
    });
  });

  it("prints the version and help", () => {
    expect(run("--version").stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
    expect(run("--help").status).toBe(0);
  });

  it("[INV-18] help lists analyze and its exit codes", () => {
    const help = run("--help");
    expect(help.status).toBe(0);
    expect(help.stdout).toContain("invariantly analyze [dir] [--json]");
    expect(help.stdout).toMatch(/^  analyze   0 at least one candidate rule kept, 1 /m);
  });

  it("[INV-20] help lists propose and its exit codes", () => {
    const help = run("--help");
    expect(help.status).toBe(0);
    expect(help.stdout).toContain("invariantly propose [dir] [--json]");
    expect(help.stdout).toMatch(/^  propose   0 a draft with at least one rule written, 1 /m);
  });

  describe("a draft beside the registry", () => {
    // `validate` and `check` read only the registry they are given (default invariants.yaml);
    // `check` never reads invariants.proposed.yaml as a registry or a test file. A pin of today's behaviour.
    const draft = `version: 0
rules:
  # evidence: README.md:1 "[INV-99] must hold"
  - id: INV-90
    statement: "A draft rule that names [INV-99]."
    source: README.md
    rationale: "Not a registry rule [INV-99]."
    status: proposed
  - id: INV-91
    statement: Another draft rule.
    source: README.md
    rationale: Not adopted.
    status: to-confirm
`;
    const setupDir = () => {
      const dir = mkdtempSync(join(tmpdir(), "invariantly-draft-"));
      writeFileSync(join(dir, "invariants.yaml"), valid);
      writeFileSync(join(dir, "invariants.proposed.yaml"), draft);
      writeFileSync(join(dir, "registry.test.ts"), `it("[INV-01] holds", () => {});\n`);
      return dir;
    };
    const runIn = (dir: string, ...args: string[]) => {
      if (args[0] === "check") expectCheckGolden(args.slice(1).filter((arg) => arg !== "--json"), dir);
      return spawnSync(process.execPath, [bin, ...args], { encoding: "utf8", cwd: dir });
    };

    it("check and validate ignore invariants.proposed.yaml unless it is named", () => {
      const dir = setupDir();
      const check = runIn(dir, "check");
      expect(check.status, check.stderr).toBe(0);
      const json = runIn(dir, "check", "--json");
      expect(json.status).toBe(0);
      const doc = JSON.parse(json.stdout) as { ruleCount: number; unknownMarkers: unknown[] };
      expect(doc.ruleCount).toBe(1);
      expect(doc.unknownMarkers).toEqual([]);
      const validate = runIn(dir, "validate");
      expect(validate.status).toBe(0);
      expect(validate.stdout).toContain("1 rule(s)");
      const named = runIn(dir, "validate", "invariants.proposed.yaml");
      expect(named.status, named.stderr).toBe(0);
      expect(named.stdout).toContain("2 rule(s)");
    });

    it("a draft rule does not count as a registry rule: a test marked with its id is an unknown marker", () => {
      const dir = setupDir();
      writeFileSync(join(dir, "a.test.ts"), `it("[INV-90] from the draft", () => {});\n`);
      const check = runIn(dir, "check");
      expect(check.status).toBe(1);
      expect(check.stderr).toContain("a.test.ts:1  marker [INV-90] names no rule in the registry");
    });
  });
  describe("doctor", () => {
    // A temp PATH entry holding a fake `claude` shell script; `CI` is removed so the
    // test also passes when the suite itself runs in CI.
    const fakeClaude = (script: string) => {
      const dir = mkdtempSync(join(tmpdir(), "invariantly-doctor-"));
      writeFileSync(join(dir, "claude"), `#!/bin/sh\nPATH=/usr/bin:/bin\n${script}\n`);
      chmodSync(join(dir, "claude"), 0o755);
      return dir;
    };
    const doctor = (path: string, env: Record<string, string> = {}, ...args: string[]) => {
      const { CI: _ci, ...rest } = process.env;
      return spawnSync(process.execPath, [bin, "doctor", ...args], { encoding: "utf8", env: { ...rest, PATH: path, ...env } });
    };

    it("exits 0 and reports the version and path when claude starts", () => {
      const dir = fakeClaude(`echo "2.1.211 (Claude Code)"`);
      const r = doctor(dir);
      expect(r.status).toBe(0);
      expect(r.stdout).toContain(`✔ Claude CLI starts — 2.1.211 (Claude Code) at ${join(dir, "claude")}`);
      expect(r.stdout).toContain("sign-in: not checked");
    });

    it("exits 2, names the install page and starts nothing when claude is missing", () => {
      const empty = mkdtempSync(join(tmpdir(), "invariantly-doctor-"));
      const r = doctor(empty);
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("missing");
      expect(r.stderr).toContain("https://code.claude.com/docs/en/setup");
      expect(r.stderr).toContain("does not download or install it");
    });

    it("does not use a claude in a relative PATH entry", () => {
      const dir = fakeClaude(`echo "2.1.211 (Claude Code)"`);
      const r = spawnSync(process.execPath, [bin, "doctor"], { encoding: "utf8", cwd: dir, env: { ...process.env, CI: "", PATH: "." } });
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("missing");
    });

    it("exits 2 when --version fails, without printing the CLI's stderr", () => {
      const dir = fakeClaude(`echo "do-not-print-this" >&2\nexit 1`);
      const r = doctor(dir);
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("found but not usable — `--version` exited with code 1");
      expect(r.stderr).toContain(`${join(dir, "claude")} --version`);
      expect(r.stderr).not.toContain("do-not-print-this");
    });

    it("exits 2 when --version prints nothing", () => {
      const r = doctor(fakeClaude("exit 0"));
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("printed no version line");
    });

    it("exits 2 with a timeout when --version hangs", { timeout: 30_000 }, () => {
      const started = Date.now();
      const r = doctor(fakeClaude("exec sleep 60"));
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("did not finish within 10 s");
      expect(Date.now() - started).toBeLessThan(25_000);
    });

    it("exits 2 in CI and does not start claude; CI=false behaves as unset", () => {
      const dir = fakeClaude(`touch "$(dirname "$0")/started"\necho "2.1.211 (Claude Code)"`);
      const ci = doctor(dir, { CI: "true" });
      expect(ci.status).toBe(2);
      expect(ci.stderr).toContain("not available in CI (CI=true)");
      expect(ci.stderr).toContain("invariantly check");
      expect(existsSync(join(dir, "started"))).toBe(false);
      expect(doctor(dir, { CI: "false" }).status).toBe(0);
      expect(existsSync(join(dir, "started"))).toBe(true);
    });

    it("exits 2 with the usage text for a file, --json or --base", () => {
      const dir = fakeClaude(`echo "2.1.211 (Claude Code)"`);
      for (const args of [["invariants.yaml"], ["--json"], ["--base", "main"]]) {
        const r = doctor(dir, {}, ...args);
        expect(r.status).toBe(2);
        expect(r.stderr).toContain("Usage:");
      }
    });
  });

  // .ai/specs/2026-12-13-init.md, "check says how many rules are not approved yet".
  describe("check counts the rules not approved yet", () => {
    const statuses = (...list: (string | undefined)[]) => {
      const file = write(`version: 0\nrules:\n${list.map((status, i) => `  - id: INV-0${i + 1}
    statement: Promise ${i + 1} holds.
    source: ADR-007
    rationale: It would break.
${status === undefined ? "" : `    status: ${status}\n`}`).join("")}`);
      writeFileSync(join(file, "..", "a.test.ts"), list.map((_, i) => `it("[INV-0${i + 1}] holds", () => {});`).join("\n"));
      return file;
    };

    it("[INV-08] prints one ℹ line on stdout after the result, counts a rule without status as proposed, and keeps exit 0", () => {
      const file = statuses("approved", "proposed", undefined, "to-confirm");
      const human = run("check", file);
      expect(human.status).toBe(0);
      expect(human.stderr).toBe("");
      expect(human.stdout.split("\n")).toEqual([
        `✔ ${file}: 4 rule(s), each with an active test (1 test file(s))`,
        "ℹ 3 of 4 rules are not approved yet (proposed 2, to-confirm 1)",
        "",
      ]);
      const json = run("check", file, "--json");
      expect(json.status).toBe(0);
      const doc = JSON.parse(json.stdout);
      expect(Object.keys(doc)).toEqual(["schemaVersion", "file", "ok", "ruleCount", "problems", "testFileCount", "untested", "unknownMarkers", "links", "linkProblems", "warnings"]);
      expect(doc.warnings).toEqual([
        { code: "rules-not-approved", message: "3 of 4 rules are not approved yet (proposed 2, to-confirm 1)", path: "invariants.yaml" },
      ]);
    });

    it("[INV-08] keeps exit 1 for a failing check and still prints the count", () => {
      const file = statuses("to-confirm", "approved");
      writeFileSync(join(file, "..", "a.test.ts"), `it("[INV-02] holds", () => {});\n`);
      const human = run("check", file);
      expect(human.status).toBe(1);
      expect(human.stdout).toBe("ℹ 1 of 2 rules are not approved yet (proposed 0, to-confirm 1)\n");
      expect(human.stderr).not.toContain("not approved");
    });

    it("[INV-08] prints no line and no warning when every rule is approved", () => {
      const file = statuses("approved", "approved");
      const human = run("check", file);
      expect(human.status).toBe(0);
      expect(human.stdout).toBe(`✔ ${file}: 2 rule(s), each with an active test (1 test file(s))\n`);
      expect(JSON.parse(run("check", file, "--json").stdout).warnings).toEqual([]);
    });

    it("[INV-04] validate prints no count", () => {
      const r = run("validate", statuses(undefined));
      expect(r.status).toBe(0);
      expect(r.stdout).not.toContain("not approved");
    });
  });

  // .ai/specs/2026-12-13-init.md, "validate / check recognise a draft".
  describe("validate and check recognise a draft given as the registry", () => {
    const LINK_NOTE = "This is a link draft from invariantly link, not a registry: restore invariants.yaml (for example from git), then run invariantly apply invariants.links.proposed.yaml.";
    const PROPOSE_NOTE = "This file still starts with the propose draft header: review each rule's status, then delete the header lines.";
    const linkDraft = `# Draft test links written by \`invariantly link\`, prompt link-v1.
# This is not a registry.
links:
  - id: INV-01
    tests:
      - test: a.test.ts::holds
        reason: It checks the rule.
no_test_found: []
`;
    const header = (first: string) => `# ${first}\n# A second comment line.\n${valid}`;

    it.each([
      ["the link draft as written", linkDraft],
      ["a link draft without its header (top-level links)", linkDraft.replace(/^#.*\n/gm, "")],
      ["only no_test_found", "no_test_found:\n  - INV-01\n"],
      ["the link draft header above broken YAML", "# Draft test links written by `invariantly link`, prompt link-v1.\nlinks: [\n"],
    ])("[INV-04] %s: exit 1 with the same problems, then one sentence naming apply", (_label, text) => {
      const file = write(text);
      for (const command of ["validate", "check"]) {
        const human = run(command, file);
        expect(human.status).toBe(1);
        expect(human.stdout).toBe("");
        const lines = human.stderr.trimEnd().split("\n");
        expect(lines.at(-1)).toBe(LINK_NOTE);
        expect(lines.filter((l) => l === LINK_NOTE)).toHaveLength(1);
        const json = run(command, file, "--json");
        expect(json.status).toBe(1);
        expect(json.stderr).toBe("");
        const doc = JSON.parse(json.stdout);
        // The human problems are exactly the --json problems; --json carries no note.
        expect(lines.slice(1, -1)).toEqual(doc.problems.map((p: { path: string; message: string }) => `  ${p.path || "(file)"}  ${p.message}`));
        expect(json.stdout).not.toContain("link draft");
      }
    });

    it("[INV-04] a file that still starts with the propose draft header stays valid, with one sentence", () => {
      const file = write(header("Draft registry written by `invariantly propose`, prompt candidates-v3."));
      const validate = run("validate", file);
      expect(validate.status).toBe(0);
      expect(validate.stdout.split("\n")).toEqual([`✔ ${file}: 1 rule(s), format v0 valid`, PROPOSE_NOTE, ""]);
      expect(validate.stderr).toBe("");
      expect(run("validate", file, "--json").stdout).not.toContain("propose draft");

      writeFileSync(join(file, "..", "a.test.ts"), `it("[INV-01] holds", () => {});\n`);
      const check = run("check", file);
      expect(check.status).toBe(0);
      expect(check.stdout.split("\n")).toEqual([
        `✔ ${file}: 1 rule(s), each with an active test (1 test file(s))`,
        "ℹ 1 of 1 rules are not approved yet (proposed 1, to-confirm 0)",
        PROPOSE_NOTE,
        "",
      ]);
    });

    it("[INV-08] a propose draft that fails check keeps exit 1; the sentence goes to stderr with the problems", () => {
      const file = write(header("Draft registry written by `invariantly propose`, prompt candidates-v3."));
      const check = run("check", file);
      expect(check.status).toBe(1);
      expect(check.stderr.trimEnd().split("\n").at(-1)).toBe(PROPOSE_NOTE);
    });

    it("[INV-04] a valid registry whose first line is the link draft header gets no link sentence", () => {
      const file = write(header("Draft test links written by `invariantly link`, prompt link-v1."));
      writeFileSync(join(file, "..", "a.test.ts"), `it("[INV-01] holds", () => {});\n`);
      for (const command of ["validate", "check"]) {
        const r = run(command, file);
        expect(r.status, r.stderr).toBe(0);
        expect(r.stdout + r.stderr).not.toContain(LINK_NOTE);
        expect(r.stdout + r.stderr).not.toContain("link draft");
      }
    });

    it("[INV-04] an invalid file that starts with the propose draft header gets no propose sentence", () => {
      const file = write(header("Draft registry written by `invariantly propose`, prompt candidates-v3.").replace(/^    rationale: .*\n/m, ""));
      writeFileSync(join(file, "..", "a.test.ts"), `it("[INV-01] holds", () => {});\n`);
      for (const command of ["validate", "check"]) {
        const r = run(command, file);
        expect(r.status).toBe(1);
        expect(r.stderr).toContain('missing required field "rationale"');
        expect(r.stdout + r.stderr).not.toContain(PROPOSE_NOTE);
        expect(r.stdout + r.stderr).not.toContain("propose draft header");
      }
    });

    it("[INV-04] a registry written by invariantly init gets neither sentence", () => {
      const file = write(header("Registry written by `invariantly init`, prompts candidates-v3 and link-v1."));
      writeFileSync(join(file, "..", "a.test.ts"), `it("[INV-01] holds", () => {});\n`);
      for (const command of ["validate", "check"]) {
        const r = run(command, file);
        expect(r.status).toBe(0);
        expect(r.stdout + r.stderr).not.toContain("draft");
      }
    });
  });
});
