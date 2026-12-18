import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
// @ts-expect-error -- plain ESM script without type declarations
import { main, render } from "../../../action/run.mjs";
import { QUIET_GIT_ENV } from "./quiet-git.js";
import { cli, put, PY_TEST, pytestReport, registry, repository, SLOW } from "./report-directory-fixture.js";

// The GitHub Action (action.yml + action/run.mjs). Tests marked [INV-10] guard: no AI call, no secret, and
// a job result driven only by coverage (exit 1) or setup errors (exit 2), never by a contract change.
const root = fileURLToPath(new URL("../../../", import.meta.url));
const script = join(root, "action", "run.mjs");
const cliDir = fileURLToPath(new URL("../", import.meta.url));
const version = (JSON.parse(readFileSync(join(cliDir, "package.json"), "utf8")) as { version: string }).version;
const fixtureDir = fileURLToPath(new URL("./fixtures/action/", import.meta.url));
const fixture = (name: string) => readFileSync(join(fixtureDir, name), "utf8");
const BASE = "1111111111111111111111111111111111111111";

type Rendered = { summary: string; log: string; exit: number };
const show = (stdout: string, exit: number, base: string | undefined = BASE, stderr = ""): Rendered =>
  render({ stdout, stderr, exit, base, version });
const edit = (name: string, change: (doc: Record<string, any>) => void) => {
  const doc = JSON.parse(fixture(name));
  change(doc);
  return JSON.stringify(doc);
};

describe("action render()", () => {
  it("[INV-10] passes with full coverage and no contract change", () => {
    const r = show(fixture("pass-no-change.json"), 0);
    expect(r.exit).toBe(0);
    expect(r.summary).toContain("every rule has an active test");
    expect(r.summary).toContain(`No contract change since \`${BASE}\``);
    expect(r.summary).toContain(`@invariantly/cli@${version}`);
    expect(r.log).toContain("every rule has an active test");
  });

  it("[INV-10] shows a contract change as advisory and keeps exit 0", () => {
    const r = show(fixture("pass-contract-change.json"), 0);
    expect(r.exit).toBe(0);
    expect(r.summary).toContain("### Contract change (advisory — does not fail this job)");
    expect(r.summary).toContain("- `contract-path` `src/contract/api.ts`");
    expect(r.summary).toContain("- `registry` `invariants.yaml` `INV-02`");
    expect(r.summary).not.toContain("No contract change");
  });

  it("lists every recorded reason kind", () => {
    expect(show(fixture("pass-marker-removed.json"), 0).summary).toContain("- `marker-removed` `a.test.ts` `INV-01`");
    expect(show(fixture("fail-untested.json"), 1).summary).toContain("- `skip-added` `test/a.test.ts` `INV-03`");
  });

  it("[INV-10] fails naming untested rules with skipped counts and unknown markers", () => {
    const r = show(fixture("fail-untested.json"), 1);
    expect(r.exit).toBe(1);
    expect(r.summary).toContain("## ❌ invariantly check: 2 problem(s)");
    expect(r.summary).toContain("- `INV-03` no active test (1 skipped or todo)");
    expect(r.summary).toContain("- `test/a.test.ts:4` `[INV-99]`");
    expect(r.log).toContain("INV-03  no active test");
  });

  it("shows warnings in a collapsed block with their codes", () => {
    const r = show(fixture("fail-untested.json"), 1);
    expect(r.summary).toContain("<details><summary>Warnings (1)</summary>");
    expect(r.summary).toContain("- `lexical-fault` `test/test_bad.py:1`");
  });

  describe("rules-not-approved notice", () => {
    const MSG = "12 of 40 rules are not approved yet (proposed 9, to-confirm 3)";
    const LINE = `ℹ ${MSG}`;
    const notice = { code: "rules-not-approved", message: MSG, path: "invariants.yaml" };

    it("[INV-10] shows it as one visible line under the heading of an ok report, with no details block", () => {
      const r = show(fixture("pass-not-approved.json"), 0);
      expect(r.summary).toContain(`## ✅ invariantly check: every rule has an active test\n\n3 rule(s) in \`invariants.yaml\`\n\n${LINE}\n`);
      expect(r.summary).not.toContain("<details>");
      expect(r.log.split("\n")[1]).toBe(LINE);
    });

    it("[INV-10] shows it under the heading of a failing report, outside the collapsed list and its count", () => {
      const stdout = edit("fail-untested.json", (d) => { d.warnings.push(notice); });
      const r = show(stdout, 1);
      expect(r.summary).toContain(`problem(s)\n\n${r.summary.match(/\d+ rule\(s\) in `[^`]+`/)![0]}\n\n${LINE}\n`);
      expect(r.summary).toContain("<details><summary>Warnings (1)</summary>");
      expect(r.summary.split("<details>")[1]).not.toContain("rules-not-approved");
      expect(r.log.split("\n")[1]).toBe(LINE);
    });

    it("[INV-10] drops duplicate notices and leaves a report without one unchanged", () => {
      const twice = edit("pass-not-approved.json", (d) => { d.warnings.push({ ...notice, message: "again" }); });
      const r = show(twice, 0);
      expect(r.summary).toContain(LINE);
      expect(r.summary).not.toContain("again");
      expect(r.summary).not.toContain("<details>");
      expect(show(fixture("pass-no-change.json"), 0).summary).not.toContain("ℹ");
    });
  });

  it("[INV-10] shows the problems of an invalid registry", () => {
    const r = show(fixture("fail-invalid.json"), 1);
    expect(r.exit).toBe(1);
    expect(r.summary).toContain("### Invalid registry");
    expect(r.summary).toContain("- `(file)` YAML: Flow sequence");
  });

  it("[INV-10] prints an unknown reason kind as-is and keeps the exit code", () => {
    const stdout = edit("pass-contract-change.json", (d) => { d.contractChange.reasons[0].kind = "future-kind"; });
    const r = show(stdout, 0);
    expect(r.exit).toBe(0);
    expect(r.summary).toContain("- `future-kind` `src/contract/api.ts`");
  });

  it("prints an unknown warning code as-is and keeps the exit code", () => {
    const stdout = edit("fail-untested.json", (d) => { d.warnings[0].code = "brand-new-code"; d.extra = { ignored: true }; });
    const r = show(stdout, 1);
    expect(r.exit).toBe(1);
    expect(r.summary).toContain("`brand-new-code`");
  });

  it("reports coverage only when no base was given", () => {
    const r: Rendered = render({ stdout: fixture("nobase-fail.json"), stderr: "", exit: 1, base: undefined, version });
    expect(r.exit).toBe(1);
    expect(r.summary).toContain("Contract change not evaluated");
  });

  it("[INV-10] adds the fetch-depth hint for a missing base ref and exits 2", () => {
    const r = show("", 2, BASE, fixture("exit2-missing-base.stderr.txt"));
    expect(r.exit).toBe(2);
    expect(r.summary).toContain("base ref not found");
    expect(r.summary).toContain("set `fetch-depth: 0` on the `actions/checkout` step");
    expect(r.log).toContain("fetch-depth: 0");
    const merge = show("", 2, BASE, "merge base not found: abc and HEAD share no history");
    expect(merge.summary).toContain("fetch-depth: 0");
  });

  it("gives no hint for other exit 2 errors", () => {
    const r = show("", 2, BASE, "File not found: invariants.yaml\n");
    expect(r.exit).toBe(2);
    expect(r.summary).toContain("File not found: invariants.yaml");
    expect(r.summary).not.toContain("fetch-depth");
  });

  const bad: Array<[string, string, number, string | undefined]> = [
    ["empty output", "", 0, BASE],
    ["malformed JSON", "{", 0, BASE],
    ["a JSON array", "[]", 0, BASE],
    ["an unsupported schema version", edit("pass-no-change.json", (d) => { d.schemaVersion = 2; }), 0, BASE],
    ["ok disagreeing with exit 0", edit("pass-no-change.json", (d) => { d.ok = false; }), 0, BASE],
    ["ok disagreeing with exit 1", fixture("pass-no-change.json"), 1, BASE],
    ["a non-boolean ok", edit("pass-no-change.json", (d) => { d.ok = "yes"; }), 0, BASE],
    ["a missing untested list", edit("pass-no-change.json", (d) => { delete d.untested; }), 0, BASE],
    ["a malformed untested entry", edit("fail-untested.json", (d) => { d.untested[0].skipped = "1"; }), 1, BASE],
    ["a malformed problem", edit("fail-invalid.json", (d) => { d.problems[0] = { path: 1 }; }), 1, BASE],
    ["a malformed unknown marker", edit("fail-untested.json", (d) => { d.unknownMarkers[0].line = "4"; }), 1, BASE],
    ["a warning code that is not a string", edit("fail-untested.json", (d) => { d.warnings[0].code = 7; }), 1, BASE],
    ["missing contractChange with --base", edit("pass-no-change.json", (d) => { delete d.contractChange; }), 0, BASE],
    ["changed true with no reasons", edit("pass-no-change.json", (d) => { d.contractChange.changed = true; }), 0, BASE],
    ["changed false with reasons", edit("pass-contract-change.json", (d) => { d.contractChange.changed = false; }), 0, BASE],
    ["a null reason", edit("pass-contract-change.json", (d) => { d.contractChange.reasons = [null]; }), 0, BASE],
    ["a reason kind that is not a string", edit("pass-contract-change.json", (d) => { d.contractChange.reasons[0].kind = 3; }), 0, BASE],
    ["a ruleId that is not a string", edit("pass-contract-change.json", (d) => { d.contractChange.reasons[1].ruleId = 2; }), 0, BASE],
    ["an unexpected exit status", fixture("pass-no-change.json"), 3, BASE],
  ];
  it.each(bad)("[INV-10] exits 2 with 'unexpected CLI output' for %s", (_name, stdout, exit, base) => {
    const r = show(stdout, exit, base);
    expect(r.exit).toBe(2);
    expect(r.summary).toContain("unexpected CLI output");
    expect(r.log).toContain("unexpected CLI output");
  });

  describe("registry links (#111)", () => {
    it("[INV-10] counts and lists link problems when they are the only failure, and keeps exit 1", () => {
      const r = show(fixture("fail-link-problems.json"), 1);
      expect(r.exit).toBe(1);
      expect(r.summary).toContain("## ❌ invariantly check: 2 problem(s)");
      expect(r.log).toContain("❌ invariants.yaml: 2 problem(s)");
      expect(r.summary).toContain(
        "### Broken registry links\n\n" +
          "- `INV-01` `link-not-found` `test/a.test.ts::gone` `/rules/0/tests/0`\n" +
          "- `INV-02` `link-ambiguous` `test/a.test.ts::twice` `/rules/1/tests/1`\n",
      );
      expect(r.log).toContain("  INV-01  link-not-found  test/a.test.ts::gone  [/rules/0/tests/0]");
      expect(r.log).toContain("  INV-02  link-ambiguous  test/a.test.ts::twice  [/rules/1/tests/1]");
      expect(r.summary).not.toContain("### Rules without an active test");
      expect(r.summary).not.toContain("### Markers naming no rule");
    });

    it("[INV-10] adds link problems to untested rules and unknown markers in the count, after the marker section", () => {
      const stdout = edit("fail-untested.json", (d) => {
        d.linkProblems = [{ code: "link-not-found", id: "INV-02", path: "/rules/1/tests/0", test: "test/a.test.ts::x" }];
      });
      const r = show(stdout, 1);
      expect(r.exit).toBe(1);
      expect(r.summary).toContain("## ❌ invariantly check: 3 problem(s)");
      expect(r.summary.indexOf("### Markers naming no rule")).toBeLessThan(r.summary.indexOf("### Broken registry links"));
      expect(r.summary.indexOf("### Broken registry links")).toBeLessThan(r.summary.indexOf("### Contract change"));
    });

    it("shows link-outside-test-set like any other warning", () => {
      const r = show(fixture("fail-link-problems.json"), 1);
      expect(r.summary).toContain("<details><summary>Warnings (1)</summary>");
      expect(r.summary).toContain("- `link-outside-test-set` `e2e/flow.spec.ts` INV-02: linked test e2e/flow.spec.ts::login is not in the test set");
      expect(r.log).toContain("  ⚠ link-outside-test-set  e2e/flow.spec.ts  INV-02: linked test");
    });

    it("[INV-10] lists link-removed and linked-test-removed as advisory reasons with the existing layout", () => {
      const r = show(fixture("fail-link-problems.json"), 1);
      expect(r.exit).toBe(1);
      expect(r.summary).toContain(
        "### Contract change (advisory — does not fail this job)\n\n" +
          "- `link-removed` `invariants.yaml` `INV-01`\n" +
          "- `linked-test-removed` `test/a.test.ts` `INV-02`\n",
      );
      expect(r.log).toContain("  link-removed  invariants.yaml  INV-01");
      expect(r.log).toContain("  linked-test-removed  test/a.test.ts  INV-02");
      const pass = edit("pass-no-change.json", (d) => {
        d.linkProblems = [];
        d.contractChange = { changed: true, reasons: [{ kind: "link-removed", path: "invariants.yaml", ruleId: "INV-01" }] };
      });
      const p = show(pass, 0);
      expect(p.exit).toBe(0);
      expect(p.summary).toContain("- `link-removed` `invariants.yaml` `INV-01`");
    });

    it("makes link problem text inert in the summary", () => {
      const stdout = edit("fail-link-problems.json", (d) => {
        d.linkProblems[0].test = "a`b.test.ts::<img src=x onerror=alert(1)>\n## heading";
        d.linkProblems[0].id = "INV-<b>";
      });
      const r = show(stdout, 1);
      expect(r.summary).toContain("- `INV-<b>` `link-not-found` ``a`b.test.ts::<img src=x onerror=alert(1)> ## heading`` `/rules/0/tests/0`");
      expect(r.summary).not.toContain("\n## heading");
      expect(r.log).not.toContain("\n## heading");
    });

    // Golden outputs were produced by the renderer before #111 (fixtures without linkProblems,
    // the shape older CLIs emit); a CLI with registry links emits linkProblems: [] for the same registry.
    const golden = JSON.parse(fixture("render-golden.json")) as {
      version: string;
      cases: Record<string, { fixture: string; exit: number; base: string | null; output: Rendered }>;
    };
    const goldenCases = Object.entries(golden.cases).map(([name, c]) => ({ name, ...c, base: c.base ?? undefined }));

    it("covers every marker-only fixture with and without a base", () => {
      expect(goldenCases).toHaveLength(12);
    });

    it.each(goldenCases)("[INV-10] renders $name byte-identically to before registry links", ({ fixture: file, exit, base, output }) => {
      const stdout = fixture(file);
      expect(JSON.parse(stdout)).not.toHaveProperty("linkProblems");
      expect(render({ stdout, stderr: "", exit, base, version: golden.version })).toEqual(output);
    });

    it.each(goldenCases)("[INV-10] renders $name byte-identically with an empty linkProblems", ({ fixture: file, exit, base, output }) => {
      const stdout = edit(file, (d) => { d.linkProblems = []; });
      expect(render({ stdout, stderr: "", exit, base, version: golden.version })).toEqual(output);
    });

    const malformed: Array<[string, (d: Record<string, any>) => void, string]> = [
      ["linkProblems null", (d) => { d.linkProblems = null; }, "linkProblems is not an array"],
      ["linkProblems an object", (d) => { d.linkProblems = { code: "link-not-found" }; }, "linkProblems is not an array"],
      ["a null link problem", (d) => { d.linkProblems = [null]; }, "linkProblems[0] is malformed"],
      ["a link problem without test", (d) => { delete d.linkProblems[1].test; }, "linkProblems[1] is malformed"],
      ["a link problem whose code is not a string", (d) => { d.linkProblems[0].code = 1; }, "linkProblems[0] is malformed"],
      ["a link problem whose id is not a string", (d) => { d.linkProblems[0].id = ["INV-01"]; }, "linkProblems[0] is malformed"],
      ["a link problem whose path is not a string", (d) => { d.linkProblems[0].path = 0; }, "linkProblems[0] is malformed"],
    ];
    it.each(malformed)("[INV-10] exits 2 with 'unexpected CLI output' for %s", (_name, change, reason) => {
      const r = show(edit("fail-link-problems.json", change), 1);
      expect(r.exit).toBe(2);
      expect(r.summary).toContain("unexpected CLI output");
      expect(r.summary).toContain(reason);
    });
  });

  describe("runner reports", () => {
    // reports-not-executed.json is verbatim `check --report --json` output of CLI 0.0.8 (plus contractChange):
    // INV-01 passed, INV-02 absent, INV-03 failed, INV-04 parameterised (unmatchable), INV-05 skipped.
    const NOT_EXECUTED = "reports-not-executed.json";
    const withReports = (stdout: string, exit: number, base: string | undefined = BASE): Rendered =>
      render({ stdout, stderr: "", exit, base, version, reports: true });

    it("[INV-10] shows 'Execution not checked' once, after the contract change and before the warnings, without the reports input", () => {
      const r = show(fixture("fail-untested.json"), 1);
      expect(r.summary.split("Execution not checked (no reports input).")).toHaveLength(2);
      expect(r.summary).toContain("- `skip-added` `test/a.test.ts` `INV-03`\n\nExecution not checked (no reports input).\n\n<details>");
      expect(show(fixture("pass-no-change.json"), 0).summary).toContain("No contract change since `" + BASE + "`.\n\nExecution not checked (no reports input).\n\n---");
      expect(r.log).toContain("Execution not checked (no reports input).");
      expect(r.summary).not.toContain("### Execution");
      const nobase = render({ stdout: fixture("nobase-fail.json"), stderr: "", exit: 1, base: undefined, version });
      expect(nobase.summary).toContain("Contract change not evaluated (not a pull request event).\n\nExecution not checked (no reports input).");
    });

    it("[INV-10] renders the Execution section: reports, Executed line, unmatchable line, rules not executed and notes", () => {
      const r = withReports(fixture(NOT_EXECUTED), 1);
      expect(r.exit).toBe(1);
      expect(r.summary).toContain("## ❌ invariantly check: 2 problem(s)");
      expect(r.summary).toContain(
        "### Execution (from 1 report)\n\n" +
          "- `report.json` vitest-json, 5 entries, 4 matched\n\n" +
          "Executed: 2 of 5 linked rules; 2 not executed; 1 not covered by a report.\n" +
          "1 linked test could not be matched to a report entry.\n" +
          "Provenance: not reported by this CLI version.\n\n" +
          "#### Rules linked but not executed\n\n" +
          "- `INV-02` `test/a.test.ts::suite > [INV-02] never runs` (absent from reports)\n" +
          "- `INV-05` `test/a.test.ts::suite > [INV-05] skipped at run time` (skipped in reports)\n\n" +
          "#### Notes\n\n" +
          "- INV-03: linked test failed in a report: test/a.test.ts::suite &gt; \\[INV-03\\] fails\n\n" +
          "No contract change since",
      );
      expect(r.summary).not.toContain("Execution not checked");
      // The failed test also stays in the Warnings details.
      expect(r.summary).toContain("- `report-test-failed` `test/a.test.ts:4`");
      expect(r.log).toContain("Execution (from 1 report)");
      expect(r.log).toContain("Executed: 2 of 5 linked rules; 2 not executed; 1 not covered by a report.");
      expect(r.log).toContain("1 linked test could not be matched to a report entry.\nProvenance: not reported by this CLI version.");
      expect(r.log).toContain("  ✖ INV-02: linked but not executed: test/a.test.ts::suite > [INV-02] never runs (absent from reports)");
      expect(r.log).toContain("  ✖ INV-05: linked but not executed: test/a.test.ts::suite > [INV-05] skipped at run time (skipped in reports)");
    });

    it("[INV-10] renders 0.0.8-shaped JSON (no report-test-conflict warning) and counts unmatchable tests from links alone", () => {
      const stdout = edit(NOT_EXECUTED, (d) => {
        d.warnings = d.warnings.filter((w: { code: string }) => w.code !== "report-test-unmatchable");
        d.links.push({ ...d.links[3], line: 9, ref: "test/a.test.ts::suite > [INV-04] other %s" });
      });
      const r = withReports(stdout, 1);
      expect(r.exit).toBe(1);
      expect(r.summary).toContain("2 linked tests could not be matched to a report entry.");
      expect(r.summary).not.toContain("report-test-conflict");
    });

    it("[INV-10] lists report-test-conflict warnings as notes and keeps them in the warnings", () => {
      const stdout = edit(NOT_EXECUTED, (d) => {
        d.warnings.push({ code: "report-test-conflict", message: "INV-01: reports <disagree> on test/a.test.ts::x", path: "test/a.test.ts", line: 2 });
      });
      const r = withReports(stdout, 1);
      expect(r.summary).toContain("#### Notes\n\n- INV-03: linked test failed in a report: test/a.test.ts::suite &gt; \\[INV-03\\] fails\n- INV-01: reports &lt;disagree&gt; on test/a.test.ts::x\n");
      expect(r.summary).toContain("- `report-test-conflict` `test/a.test.ts:2`");
    });

    it("[INV-10] passes with every linked rule executed, pluralises reports and formats numbers", () => {
      const stdout = edit(NOT_EXECUTED, (d) => {
        d.ok = true;
        d.notExecuted = [];
        d.links = d.links.map((l: Record<string, unknown>) => ({ ...l, execution: "passed" }));
        d.ruleFacts = d.ruleFacts.map((f: Record<string, unknown>) => ({ ...f, executed: "yes" }));
        d.reports.push({ path: "junit.xml", format: "junit-xml", families: ["python"], entries: 12345, matched: 1000, ambiguous: 0 });
        d.warnings = [];
      });
      const r = withReports(stdout, 0);
      expect(r.exit).toBe(0);
      expect(r.summary).toContain("## ✅ invariantly check: every rule has an active test");
      expect(r.summary).toContain("### Execution (from 2 reports)");
      expect(r.summary).toContain("- `junit.xml` junit-xml, 12,345 entries, 1,000 matched");
      expect(r.summary).toContain("Executed: 5 of 5 linked rules; 0 not executed; 0 not covered by a report.");
      expect(r.summary).not.toContain("could not be matched");
      expect(r.summary).not.toContain("#### Rules linked but not executed");
      expect(r.summary).not.toContain("#### Notes");
    });

    it("makes report text inert in the Execution section", () => {
      const stdout = edit(NOT_EXECUTED, (d) => {
        d.reports[0].path = "r`<img src=x>.json\n## heading";
        d.reports[0].format = "<b>*x*</b>";
        d.links[1].ref = "t.test.ts::<script>`x`";
      });
      const r = withReports(stdout, 1);
      expect(r.summary).toContain("- ``r`<img src=x>.json ## heading`` &lt;b&gt;\\*x\\*&lt;/b&gt;, 5 entries");
      expect(r.summary).toContain("- `INV-02` `` t.test.ts::<script>`x` `` (absent from reports)");
      expect(r.summary).not.toContain("\n## heading");
    });

    const malformed: Array<[string, (d: Record<string, any>) => void, string]> = [
      ["reports missing", (d) => { delete d.reports; }, "reports is missing although reports were given"],
      ["notExecuted missing", (d) => { delete d.notExecuted; }, "notExecuted is missing although reports were given"],
      ["ruleFacts missing", (d) => { delete d.ruleFacts; }, "ruleFacts is missing although reports were given"],
      ["reports an object", (d) => { d.reports = {}; }, "reports is not an array"],
      ["a report without format", (d) => { delete d.reports[0].format; }, "reports[0] is malformed"],
      ["a report with negative entries", (d) => { d.reports[0].entries = -1; }, "reports[0] is malformed"],
      ["a report whose families are not strings", (d) => { d.reports[0].families = [1]; }, "reports[0] is malformed"],
      ["a not-executed rule without id", (d) => { delete d.notExecuted[0].id; }, "notExecuted[0] is malformed"],
      ["a rule fact whose linked is not a boolean", (d) => { d.ruleFacts[0].linked = "yes"; }, "ruleFacts[0] is malformed"],
      ["a rule fact whose executed is a number", (d) => { d.ruleFacts[0].executed = 1; }, "ruleFacts[0] is malformed"],
      ["links not an array", (d) => { d.links = null; }, "links is not an array"],
      ["a link whose execution is not a string", (d) => { d.links[0].execution = true; }, "links[0] is malformed"],
      ["a link without line", (d) => { delete d.links[2].line; }, "links[2] is malformed"],
    ];
    it.each(malformed)("[INV-10] exits 2 with 'unexpected CLI output' for %s", (_name, change, reason) => {
      const r = withReports(edit(NOT_EXECUTED, change), 1);
      expect(r.exit).toBe(2);
      expect(r.summary).toContain("unexpected CLI output");
      expect(r.summary).toContain(reason);
    });

    it("[INV-10] ignores unknown execution states, executed values and fields", () => {
      const stdout = edit(NOT_EXECUTED, (d) => {
        d.links[1].execution = "future-state";
        d.ruleFacts[3].executed = "maybe";
        d.reports[0].extra = { ignored: true };
      });
      const r = withReports(stdout, 1);
      expect(r.exit).toBe(1);
      expect(r.summary).toContain("- `INV-02` `test/a.test.ts::suite > [INV-02] never runs` (future-state)");
    });

    describe("required execution (require-execution input)", () => {
      /** reports-not-executed.json as a CLI from 0.0.15 prints it: INV-04 unmatchable, INV-06 only in a pytest file, INV-07 a future reason. */
      const covered = (required: boolean) =>
        edit(NOT_EXECUTED, (d) => {
          d.ruleCount = 7;
          d.links.push({ id: "INV-06", file: "tests/test_b.py", line: 4, test: "test_b", active: true, via: "marker", ref: "tests/test_b.py::test_b", execution: "out-of-scope" });
          d.ruleFacts.push({ id: "INV-06", path: "/rules/5", linked: true, executed: "unknown" }, { id: "INV-07", path: "/rules/6", linked: true, executed: "unknown" });
          d.notCovered = [
            { id: "INV-04", path: "/rules/3", reasons: ["unmatchable"] },
            { id: "INV-06", path: "/rules/5", reasons: ["no-report-for-family"] },
            { id: "INV-07", path: "/rules/6", reasons: ["future-reason"] },
          ];
          d.executionRequired = required;
        });
      const LIST = "- `INV-04` no report entry can be matched to its tests: `test/a.test.ts::suite > [INV-04] case %i`\n" +
        "- `INV-06` no supplied report has python tests: `tests/test_b.py::test_b`\n- `INV-07` future-reason\n";

      it("[INV-10] without the input lists not-covered rules as notes and keeps the problem count and exit code", () => {
        const r = withReports(covered(false), 1);
        expect(r.exit).toBe(1);
        expect(r.summary).toContain("## ❌ invariantly check: 2 problem(s)");
        expect(r.summary).toContain(`#### Rules not covered by a report: notes (set require-execution: true to fail on them)\n\n${LIST}`);
        expect(r.summary).not.toContain("Execution: required");
        expect(r.log).not.toContain("not covered by a report:");
        // The notes follow the rules not executed.
        expect(r.summary.indexOf("#### Rules linked but not executed")).toBeLessThan(r.summary.indexOf("#### Rules not covered by a report"));
      });

      it("[INV-10] with the input counts them as problems, adds the Execution line after the Executed line and logs each rule", () => {
        const r = render({ stdout: covered(true), stderr: "", exit: 1, base: BASE, version, reports: true, requireExecution: true });
        expect(r.exit).toBe(1);
        expect(r.summary).toContain("## ❌ invariantly check: 5 problem(s)");
        expect(r.summary).toContain("not covered by a report.\nExecution: required; 3 linked rules not covered by a report.\n");
        expect(r.summary).toContain(`#### Rules not covered by a report\n\n${LIST}`);
        expect(r.log).toContain("  ✖ INV-06: linked but not covered by a report: no supplied report has python tests: tests/test_b.py::test_b");
        expect(r.log).toContain("Execution: required; 3 linked rules not covered by a report.");
      });

      it("[INV-10] passes with the input when every linked rule is covered", () => {
        const stdout = edit(NOT_EXECUTED, (d) => {
          d.ok = true;
          d.notExecuted = [];
          d.ruleFacts = d.ruleFacts.map((f: Record<string, unknown>) => ({ ...f, executed: "yes" }));
          d.notCovered = [];
          d.executionRequired = true;
        });
        const r = render({ stdout, stderr: "", exit: 0, base: BASE, version, reports: true, requireExecution: true });
        expect(r.exit).toBe(0);
        expect(r.summary).toContain("Execution: required; every linked rule covered by a report.");
        expect(r.summary).not.toContain("#### Rules not covered by a report");
      });

      it.each([
        ["executionRequired absent although the input was set", NOT_EXECUTED, true, "executionRequired is not true although require-execution was set"],
        ["a non-boolean executionRequired", "yes", false, "executionRequired is not a boolean"],
        ["notCovered not an array", "object", false, "notCovered is not an array"],
        ["a notCovered entry without reasons", "entry", false, "notCovered[0] is malformed"],
      ])("[INV-10] treats %s as unexpected CLI output", (_name, kind, requireExecution, message) => {
        const stdout = edit(NOT_EXECUTED, (d) => {
          if (kind === "yes") d.executionRequired = "yes";
          if (kind === "object") d.notCovered = {};
          if (kind === "entry") d.notCovered = [{ id: "INV-04", path: "/rules/3" }];
        });
        const r = render({ stdout, stderr: "", exit: 1, base: BASE, version, reports: true, requireExecution: requireExecution as boolean });
        expect(r.exit).toBe(2);
        expect(r.summary).toContain("unexpected CLI output");
        expect(r.summary).toContain(message as string);
      });

      it("[INV-10] renders a document of a CLI before 0.0.15 (no notCovered, no executionRequired) as before", () => {
        const r = withReports(fixture(NOT_EXECUTED), 1);
        expect(r.summary).not.toContain("not covered by a report:");
        expect(r.summary).not.toContain("Execution: required");
      });
    });

    describe("provenance (require-provenance input)", () => {
      const HEAD = "9dbfde515a2aac7d847e3f5c2dc79f6ecd992976";
      const RUN = { provider: "github", id: "102", attempt: "1" };
      const status = (s: string, reasons: string[] = []) => ({ status: s, commit: s === "missing" ? null : HEAD, run: s === "missing" ? null : { ...RUN }, reasons, startTime: null, olderThanCommit: null });
      /** reports-not-executed.json, passing, with provenance fields as a CLI after 0.0.12 prints them. */
      const doc = (required: boolean, statuses: Array<ReturnType<typeof status>>, change: (d: Record<string, any>) => void = () => {}) =>
        edit(NOT_EXECUTED, (d) => {
          d.ok = true;
          d.notExecuted = [];
          d.links = d.links.map((l: Record<string, unknown>) => ({ ...l, execution: "passed" }));
          d.ruleFacts = d.ruleFacts.map((f: Record<string, unknown>) => ({ ...f, executed: "yes" }));
          d.warnings = [];
          d.reports = statuses.map((p, i) => ({ ...d.reports[0], path: `r${i + 1}.json`, provenance: p }));
          d.provenance = { required, commit: HEAD, run: { ...RUN } };
          change(d);
        });
      const strict = (stdout: string, exit: number, stderr = ""): Rendered =>
        render({ stdout, stderr, exit, base: BASE, version, reports: true, requireProvenance: true });
      const REFUSAL = [
        "✖ --require-provenance: 2 of 3 reports refused; nothing was checked",
        "reports/A.json: provenance mismatch: commit c175348 ≠ HEAD 9dbfde5; run 101 ≠ 102",
        "reports/<b>.json: provenance missing: no manifest at reports/<b>.json.provenance.json (run invariantly stamp on it in the job that ran the tests)",
      ].join("\n");

      it("[INV-10] accepted run: one provenance line saying required, how many reports match, the commit and run; each report says match", () => {
        const r = strict(doc(true, [status("match"), status("match")]), 0);
        expect(r.exit).toBe(0);
        expect(r.summary).toContain("- `r1.json` vitest-json, 5 entries, 4 matched; provenance: match\n- `r2.json` vitest-json, 5 entries, 4 matched; provenance: match\n");
        expect(r.summary).toContain("Executed: 5 of 5 linked rules; 0 not executed; 0 not covered by a report.\nProvenance: required; 2 of 2 reports match commit `9dbfde5` and run `102` attempt `1`.\n");
        expect(r.summary.match(/^Provenance:/gm)).toHaveLength(1);
        expect(r.log).toContain("Provenance: required; 2 of 2 reports match commit 9dbfde5 and run 102 attempt 1.");
      });

      it("[INV-10] advisory run: counts mismatches and reports without a manifest, lists their reasons and notes, keeps the exit code", () => {
        const stdout = doc(false, [status("match"), status("mismatch", ["commit", "run"]), status("missing")], (d) => {
          d.warnings = [{ code: "report-provenance-mismatch", path: "r2.json", message: "r2.json: provenance mismatch: commit c175348 ≠ HEAD 9dbfde5; its evidence still counts (use --require-provenance to refuse it)" },
            { code: "report-older-than-commit", path: "r2.json", message: "r2.json: report started 2026-12-14T14:10:10.522Z, before the HEAD commit 9dbfde5 was committed 2026-12-14T14:11:05.000Z; its evidence still counts" }];
        });
        const r = withReports(stdout, 0);
        expect(r.exit).toBe(0);
        expect(r.summary).toContain("- `r2.json` vitest-json, 5 entries, 4 matched; provenance: mismatch (commit, run)\n- `r3.json` vitest-json, 5 entries, 4 matched; provenance: no manifest\n");
        expect(r.summary).toContain("Provenance: not required; 1 of 3 reports match commit `9dbfde5` and run `102` attempt `1`; 1 mismatch; 1 without manifest.");
        expect(r.summary).toContain("#### Notes\n\n- r2.json: provenance mismatch: commit c175348 ≠ HEAD 9dbfde5; its evidence still counts (set require-provenance: true to refuse it)\n- r2.json: report started");
        // The collapsed warnings keep the CLI's own text.
        expect(r.summary).toContain("its evidence still counts (use --require-provenance to refuse it)");
        expect(r.log).toContain("Provenance: not required; 1 of 3 reports match commit 9dbfde5 and run 102 attempt 1; 1 mismatch; 1 without manifest.");
      });

      it("[INV-10] advisory run without a HEAD commit or a CI run, with unchecked and unknown statuses shown as-is", () => {
        const noHead = doc(false, [status("unchecked"), status("future-status"), status("constructor")], (d) => {
          d.provenance.commit = null;
          d.provenance.run = null;
          d.warnings = [{ code: "report-provenance-unchecked", path: "r1.json", message: "r1.json: provenance not checked: no HEAD commit to compare with (not a git repository); its evidence still counts (use --require-provenance to refuse it)" }];
        });
        expect(withReports(noHead, 0).summary).toContain("#### Notes\n\n- r1.json: provenance not checked: no HEAD commit to compare with");
        expect(withReports(noHead, 0).summary).toContain("Provenance: not required; 0 of 3 reports match (no HEAD commit to compare with); 1 not checked; 1 future-status; 1 constructor.");
        expect(withReports(noHead, 0).summary).toContain("- `r1.json` vitest-json, 5 entries, 4 matched; provenance: not checked\n- `r2.json` vitest-json, 5 entries, 4 matched; provenance: future-status\n");
        const local = doc(false, [status("match")], (d) => { d.provenance.run = null; });
        expect(withReports(local, 0).summary).toContain("Provenance: not required; 1 of 1 report matches commit `9dbfde5` (no CI run identity).");
        const partial = doc(false, [status("match")], (d) => { d.reports.push({ ...d.reports[0], path: "old.json", provenance: undefined }); });
        expect(withReports(partial, 0).summary).toContain("Provenance: not required; 1 of 2 reports match commit `9dbfde5` and run `102` attempt `1`; 1 not reported.");
      });

      it("[INV-10] refused run: shows the provenance line and every refused report with its reason from stderr, not 'unexpected CLI output'", () => {
        const r = strict("", 2, `${REFUSAL}\n`);
        expect(r.exit).toBe(2);
        expect(r.summary).toContain(
          "## ⛔ invariantly check: provenance refused\n\n" +
            "Provenance: required; 2 of 3 reports refused; nothing was checked.\n\n" +
            "- `reports/A.json` provenance mismatch: commit c175348 ≠ HEAD 9dbfde5; run 101 ≠ 102\n" +
            "- `reports/<b>.json` provenance missing: no manifest at reports/&lt;b&gt;.json.provenance.json (run invariantly stamp on it in the job that ran the tests)\n\n" +
            "Run `invariantly stamp` on each report right after the tests",
        );
        expect(r.summary).not.toContain("unexpected CLI output");
        expect(r.summary).not.toContain("could not run");
        expect(r.summary).toContain(`@invariantly/cli@${version}`);
        expect(r.log).toBe(`⛔ invariantly check: provenance refused (exit 2)\nProvenance: required; 2 of 3 reports refused; nothing was checked.\n${REFUSAL.split("\n").slice(1).join("\n")}\nRun \`invariantly stamp\` on each report right after the tests, in the job that ran them, and keep each \`<report>.provenance.json\` next to its report.`);
      });

      it("[INV-10] refused run: lists a refused CI run as its own line", () => {
        const r = strict("", 2, "✖ --require-provenance: the CI run to compare with is unknown; nothing was checked\nCI run unknown: GITHUB_ACTIONS is true but GITHUB_RUN_ID is not set; pass --run-id");
        expect(r.summary).toContain("Provenance: required; the CI run to compare with is unknown; nothing was checked.\n\n- CI run unknown: GITHUB\\_ACTIONS is true but GITHUB\\_RUN\\_ID is not set; pass --run-id\n");
      });

      it("[INV-10] other exit-2 errors, and a refusal message without the input, stay under 'could not run'", () => {
        const missing = strict("", 2, "File not found: missing.json");
        expect(missing.summary).toContain("## ⛔ invariantly check could not run");
        expect(missing.summary).not.toContain("provenance refused");
        const without = render({ stdout: "", stderr: REFUSAL, exit: 2, base: BASE, version, reports: true });
        expect(without.summary).toContain("## ⛔ invariantly check could not run");
        expect(without.summary).not.toContain("provenance refused");
      });

      it("[INV-10] exits 2 when the CLI printed a document that does not say provenance was required", () => {
        for (const stdout of [doc(false, [status("match")]), edit(NOT_EXECUTED, () => {})]) {
          const r = strict(stdout, JSON.parse(stdout).ok ? 0 : 1);
          expect(r.exit).toBe(2);
          expect(r.summary).toContain("unexpected CLI output");
          expect(r.summary).toContain("provenance.required is not true although require-provenance was set");
        }
      });

      /**
       * Characterization (.ai/specs/2026-12-17-report-directory-binding.md, step 6): the Provenance line of a document
       * without any directory field, as a registry at the work-tree root and every CLI before 0.0.20 print it. Written
       * on the code before the directory was rendered; it must stay byte for byte.
       */
      describe("Provenance line of a document without a directory", () => {
        const provenanceLines = (r: Rendered) => ({
          summary: r.summary.split("\n").filter((line) => line.startsWith("Provenance:")),
          log: r.log.split("\n").filter((line) => line.startsWith("Provenance:")),
        });
        const TARGET = "commit `9dbfde5` and run `102` attempt `1`";
        const cases: Array<[string, boolean, ReturnType<typeof status>, string]> = [
          ["required, match", true, status("match"), `Provenance: required; 1 of 1 report matches ${TARGET}.`],
          ["required, mismatch", true, status("mismatch", ["commit"]), `Provenance: required; 0 of 1 report matches ${TARGET}; 1 mismatch.`],
          ["required, unchecked", true, status("unchecked"), `Provenance: required; 0 of 1 report matches ${TARGET}; 1 not checked.`],
          ["advisory, match", false, status("match"), `Provenance: not required; 1 of 1 report matches ${TARGET}.`],
          ["advisory, mismatch", false, status("mismatch", ["commit", "run"]), `Provenance: not required; 0 of 1 report matches ${TARGET}; 1 mismatch.`],
          ["advisory, unchecked", false, status("unchecked"), `Provenance: not required; 0 of 1 report matches ${TARGET}; 1 not checked.`],
        ];
        it.each(cases)("[INV-10] %s", (_name, required, report, line) => {
          const stdout = doc(required, [report]);
          expect(JSON.stringify(JSON.parse(stdout))).not.toContain("directory");
          const r = required ? strict(stdout, 0) : withReports(stdout, 0);
          expect(r.exit).toBe(0);
          expect(provenanceLines(r)).toEqual({ summary: [line], log: [line.replaceAll("`", "")] });
        });

        it("[INV-10] without a CI run, without a HEAD commit, and with several reports of mixed statuses", () => {
          const noRun = doc(true, [status("match")], (d) => { d.provenance.run = null; });
          expect(provenanceLines(strict(noRun, 0)).summary).toEqual(["Provenance: required; 1 of 1 report matches commit `9dbfde5` (no CI run identity)."]);
          const noHead = doc(false, [status("unchecked")], (d) => { d.provenance.commit = null; });
          expect(provenanceLines(withReports(noHead, 0)).summary).toEqual(["Provenance: not required; 0 of 1 report matches (no HEAD commit to compare with); 1 not checked."]);
          const mixed = doc(false, [status("match"), status("mismatch", ["commit"]), status("unchecked")]);
          expect(provenanceLines(withReports(mixed, 0))).toEqual({
            summary: [`Provenance: not required; 1 of 3 reports match ${TARGET}; 1 mismatch; 1 not checked.`],
            log: ["Provenance: not required; 1 of 3 reports match commit 9dbfde5 and run 102 attempt 1; 1 mismatch; 1 not checked."],
          });
        });
      });

      /** The report's directory (.ai/specs/2026-12-17-report-directory-binding.md, step 6; CLIs from 0.0.20 on). */
      describe("Provenance line of a registry below the work-tree root", () => {
        const provenanceLines = (r: Rendered) => ({
          summary: r.summary.split("\n").filter((line) => line.startsWith("Provenance:")),
          log: r.log.split("\n").filter((line) => line.startsWith("Provenance:")),
        });
        const inDirectory = (report: ReturnType<typeof status>, directory: unknown) => ({ ...report, directory });
        const withDirectory = (required: boolean, reports: Array<ReturnType<typeof status>>, directory: unknown, change: (d: Record<string, any>) => void = () => {}) =>
          doc(required, reports, (d) => { d.provenance.directory = directory; change(d); });

        it("[INV-10] names the registry's directory between the commit and the run, in the summary and the log", () => {
          const cases: Array<[boolean, Array<ReturnType<typeof status>>, string]> = [
            [true, [inDirectory(status("match"), "packages/a")], "Provenance: required; 1 of 1 report matches commit `9dbfde5`, directory `packages/a` and run `102` attempt `1`."],
            [false, [inDirectory(status("mismatch", ["directory"]), "packages/b")], "Provenance: not required; 0 of 1 report matches commit `9dbfde5`, directory `packages/a` and run `102` attempt `1`; 1 mismatch."],
            [false, [inDirectory(status("unchecked", ["directory-not-recorded"]), null)], "Provenance: not required; 0 of 1 report matches commit `9dbfde5`, directory `packages/a` and run `102` attempt `1`; 1 not checked."],
          ];
          for (const [required, reports, line] of cases) {
            const stdout = withDirectory(required, reports, "packages/a");
            const r = required ? strict(stdout, 0) : withReports(stdout, 0);
            expect(r.exit).toBe(0);
            expect(provenanceLines(r)).toEqual({ summary: [line], log: [line.replaceAll("`", "")] });
          }
          // The reasons the CLI gives (an open set) are listed per report, as before.
          const mismatch = withReports(withDirectory(false, [inDirectory(status("mismatch", ["directory"]), "packages/b")], "packages/a"), 0);
          expect(mismatch.summary).toContain("- `r1.json` vitest-json, 5 entries, 4 matched; provenance: mismatch (directory)\n");
        });

        it("[INV-10] names it without a CI run and without a HEAD commit too", () => {
          const noRun = withDirectory(true, [status("match")], "a", (d) => { d.provenance.run = null; });
          expect(provenanceLines(strict(noRun, 0))).toEqual({
            summary: ["Provenance: required; 1 of 1 report matches commit `9dbfde5` and directory `a` (no CI run identity)."],
            log: ["Provenance: required; 1 of 1 report matches commit 9dbfde5 and directory a (no CI run identity)."],
          });
          const noHead = withDirectory(false, [status("unchecked")], "a", (d) => { d.provenance.commit = null; });
          expect(provenanceLines(withReports(noHead, 0)).summary).toEqual(["Provenance: not required; 0 of 1 report matches (no HEAD commit to compare with; registry directory `a`); 1 not checked."]);
        });

        it("[INV-10] makes a directory's text inert in the summary and keeps it on one line", () => {
          const r = withReports(withDirectory(false, [status("match")], "a`b/<img src=x>/*c*"), 0);
          expect(provenanceLines(r).summary).toEqual(["Provenance: not required; 1 of 1 report matches commit `9dbfde5`, directory ``a`b/<img src=x>/*c*`` and run `102` attempt `1`."]);
        });

        it("[INV-10] a null directory (registry outside the work tree) and a null recorded one render as without the field", () => {
          const reports = [status("match"), status("unchecked")];
          const without = withReports(doc(false, reports), 0);
          const nulls = withReports(withDirectory(false, reports.map((report) => inDirectory(report, null)), null), 0);
          expect(nulls).toEqual(without);
          // A recorded directory alone (registry at the root never has one) does not change the line either.
          const recorded = withReports(doc(false, reports.map((report) => inDirectory(report, "packages/a"))), 0);
          expect(recorded).toEqual(without);
        });

        const malformedDirectory: Array<[string, unknown]> = [["a number", 7], ["an array", ["a"]], ["an object", { path: "a" }], ["a boolean", true]];
        it.each(malformedDirectory)("[INV-10] exits 2 with 'unexpected CLI output' for provenance.directory as %s", (_name, value) => {
          for (const mode of [withReports, strict]) {
            const r = mode(withDirectory(mode === strict, [status("match")], value), 0);
            expect(r.exit).toBe(2);
            expect(r.summary).toContain("## ⛔ invariantly check: unexpected CLI output");
            expect(r.summary).toContain("provenance is malformed");
          }
        });
        it.each(malformedDirectory)("[INV-10] exits 2 with 'unexpected CLI output' for reports[].provenance.directory as %s", (_name, value) => {
          const r = withReports(withDirectory(false, [status("match"), inDirectory(status("mismatch", ["directory"]), value)], "a"), 0);
          expect(r.exit).toBe(2);
          expect(r.summary).toContain("## ⛔ invariantly check: unexpected CLI output");
          expect(r.summary).toContain("reports[1].provenance is malformed");
        });

        /** What the CLI drops from a directory in its text output; a line break of the summary itself is allowed. */
        const UNPRINTABLE = /[\p{Cc}\p{Bidi_Control}\u2028\u2029\ufeff]/u;
        const raw = (text: string) => UNPRINTABLE.test(text.replaceAll("\n", ""));
        const oddDirectory: Array<[string, string, string]> = [
          ["a newline", "a\nb", "ab"], ["an escape character", "e\u001b[31mvil", "e[31mvil"], ["a NUL", "a\u0000", "a"],
          ["a bidirectional control", "a\u202eb", "ab"], ["a line separator", "a\u2028b", "ab"], ["a carriage return and a tab", "a\r\tb", "ab"],
        ];
        it.each(oddDirectory)("[INV-10] a directory with %s: the job result follows the CLI's exit code and the line shows the cleaned name", (_name, value, shown) => {
          const cases: Array<[string, Rendered, number]> = [
            ["advisory", withReports(withDirectory(false, [inDirectory(status("match"), value)], value), 0), 0],
            ["required", strict(withDirectory(true, [inDirectory(status("match"), value)], value), 0), 0],
            ["advisory, failing", withReports(withDirectory(false, [inDirectory(status("match"), value)], value, (d) => {
              d.ok = false;
              d.untested = [{ id: "INV-09", path: "/rules/8", skipped: 0 }];
            }), 1), 1],
          ];
          for (const [mode, r, exit] of cases) {
            expect(r.exit, mode).toBe(exit);
            expect(r.summary).not.toContain("unexpected CLI output");
            const lines = provenanceLines(r);
            expect(lines.summary, mode).toHaveLength(1);
            expect(lines.log, mode).toHaveLength(1);
            expect(lines.summary[0]).toContain(`, directory \`${shown}\` and run`);
            expect(lines.log[0]).toContain(`, directory ${shown} and run`);
            expect(raw(r.summary), mode).toBe(false);
            expect(raw(r.log), mode).toBe(false);
          }
          // A recorded directory with such characters is accepted too; it is not shown.
          const recorded = withReports(withDirectory(false, [inDirectory(status("mismatch", ["directory"]), value)], "a"), 0);
          expect(recorded.exit).toBe(0);
          expect(raw(recorded.summary)).toBe(false);
        });

        /** Documents of the built CLI of this repository: packages `a` and `b`, each with `test_price.py::test_price`. */
        describe("with documents from the built CLI", () => {
          const RUN_ID = ["--run-id", "123"];
          const packages = () => {
            const r = repository({
              "a/invariants.yaml": registry("test_price.py::test_price"), "a/test_price.py": PY_TEST,
              "b/invariants.yaml": registry("test_price.py::test_price"), "b/test_price.py": PY_TEST,
              "invariants.yaml": registry("test_price.py::test_price"), "test_price.py": PY_TEST,
            });
            put(r.dir, { "py.xml": pytestReport() });
            return r;
          };
          const stampIn = (r: ReturnType<typeof repository>, dir: string) => {
            const s = cli(join(r.dir, dir), "stamp", join(r.dir, "py.xml"), ...RUN_ID);
            expect(s.status, s.stderr).toBe(0);
          };
          const checked = (r: ReturnType<typeof repository>, file: string, strictMode: boolean) => {
            const out = cli(r.dir, "check", file, "--report", "py.xml", ...RUN_ID, "--json", ...(strictMode ? ["--require-provenance"] : []));
            const rendered = render({ stdout: out.stdout, stderr: out.stderr, exit: out.status, base: undefined, version, reports: true, requireProvenance: strictMode });
            return { out, rendered };
          };

          it("[INV-10] [INV-35] the package's own report: the line names the directory, required and advisory", () => {
            const r = packages();
            stampIn(r, "a");
            const at = r.head.slice(0, 7);
            for (const strictMode of [true, false]) {
              const { out, rendered } = checked(r, "a/invariants.yaml", strictMode);
              expect(out.status, out.stderr).toBe(0);
              expect(JSON.parse(out.stdout).provenance.directory).toBe("a");
              expect(rendered.exit).toBe(0);
              const line = `Provenance: ${strictMode ? "required" : "not required"}; 1 of 1 report matches commit \`${at}\`, directory \`a\` and run \`123\` attempt \`1\`.`;
              expect(provenanceLines(rendered)).toEqual({ summary: [line], log: [line.replaceAll("`", "")] });
              expect(rendered.summary).toContain("- `py.xml` junit, 1 entries, 1 matched; provenance: match\n");
            }
          }, SLOW);

          it("[INV-10] [INV-35] a sibling's report: advisory names both directories, required is refused with the CLI's reason", () => {
            const r = packages();
            stampIn(r, "b");
            const at = r.head.slice(0, 7);
            const advisory = checked(r, "a/invariants.yaml", false);
            expect(advisory.out.status, advisory.out.stderr).toBe(0);
            const docJson = JSON.parse(advisory.out.stdout);
            expect(docJson.reports[0].provenance).toMatchObject({ status: "mismatch", reasons: ["directory"], directory: "b" });
            expect(advisory.rendered.exit).toBe(0);
            expect(provenanceLines(advisory.rendered).summary).toEqual([`Provenance: not required; 0 of 1 report matches commit \`${at}\`, directory \`a\` and run \`123\` attempt \`1\`; 1 mismatch.`]);
            expect(advisory.rendered.summary).toContain("provenance: mismatch (directory)");
            expect(advisory.rendered.summary).toContain("- py.xml: provenance mismatch: directory b ≠ registry directory a; its evidence still counts (set require-provenance: true to refuse it)\n");
            const required = checked(r, "a/invariants.yaml", true);
            expect(required.out.status).toBe(2);
            expect(required.out.stdout).toBe("");
            expect(required.rendered.exit).toBe(2);
            expect(required.rendered.summary).toContain("## ⛔ invariantly check: provenance refused\n\nProvenance: required; 1 of 1 report refused; nothing was checked.\n\n- `py.xml` provenance mismatch: directory b ≠ registry directory a\n");
          }, SLOW);

          it.runIf(process.platform !== "win32")("[INV-10] [INV-35] a registry in a directory with a control character in its name, advisory: exit 0, one clean line, no raw character", () => {
            const odd = "e\u001b[31mvil";
            // `stamp` cannot record such a directory, so the report is stamped in a sibling, as in report-directory.test.ts.
            const r = repository({
              [`${odd}/invariants.yaml`]: registry("test_price.py::test_price"), [`${odd}/test_price.py`]: PY_TEST,
              "a/invariants.yaml": registry("test_price.py::test_price"), "a/test_price.py": PY_TEST,
            });
            put(r.dir, { "py.xml": pytestReport() });
            stampIn(r, "a");
            const { out, rendered } = checked(r, `${odd}/invariants.yaml`, false);
            expect(out.status, out.stderr).toBe(0);
            expect(JSON.parse(out.stdout).provenance.directory).toBe(odd);
            expect(rendered.exit).toBe(0);
            expect(rendered.summary).not.toContain("unexpected CLI output");
            const line = `Provenance: not required; 0 of 1 report matches commit \`${r.head.slice(0, 7)}\`, directory \`e[31mvil\` and run \`123\` attempt \`1\`; 1 mismatch.`;
            expect(provenanceLines(rendered)).toEqual({ summary: [line], log: [line.replaceAll("`", "")] });
            expect(rendered.summary).not.toContain("\u001b");
            expect(rendered.log).not.toContain("\u001b");
            expect(raw(rendered.summary)).toBe(false);
            expect(raw(rendered.log)).toBe(false);
          }, SLOW);

          it("[INV-10] a registry at the root: the document has no directory, and the line is the one pinned above", () => {
            const r = packages();
            stampIn(r, "b");
            for (const strictMode of [true, false]) {
              const { out, rendered } = checked(r, "invariants.yaml", strictMode);
              expect(out.status, out.stderr).toBe(0);
              expect(out.stdout).not.toContain("directory");
              const line = `Provenance: ${strictMode ? "required" : "not required"}; 1 of 1 report matches commit \`${r.head.slice(0, 7)}\` and run \`123\` attempt \`1\`.`;
              expect(provenanceLines(rendered).summary).toEqual([line]);
            }
          }, SLOW);
        });
      });

      const malformedProvenance: Array<[string, (d: Record<string, any>) => void, string]> = [
        ["provenance an array", (d) => { d.provenance = []; }, "provenance is malformed"],
        ["provenance.required a string", (d) => { d.provenance.required = "true"; }, "provenance is malformed"],
        ["provenance.commit a number", (d) => { d.provenance.commit = 7; }, "provenance is malformed"],
        ["provenance.run without id", (d) => { delete d.provenance.run.id; }, "provenance is malformed"],
        ["a report provenance without status", (d) => { delete d.reports[0].provenance.status; }, "reports[0].provenance is malformed"],
        ["a report provenance whose reasons are not strings", (d) => { d.reports[0].provenance.reasons = [1]; }, "reports[0].provenance is malformed"],
        ["a report provenance that is null", (d) => { d.reports[0].provenance = null; }, "reports[0].provenance is malformed"],
        ["a report provenance whose reasons are a string", (d) => { d.reports[0].provenance.reasons = "commit"; }, "reports[0].provenance is malformed"],
      ];
      it.each(malformedProvenance)("[INV-10] exits 2 with 'unexpected CLI output' for %s", (_name, change, reason) => {
        const r = withReports(doc(false, [status("match")], change), 0);
        expect(r.exit).toBe(2);
        expect(r.summary).toContain("unexpected CLI output");
        expect(r.summary).toContain(reason);
      });
    });
  });

  it("makes repository text inert in the summary", () => {
    const stdout = edit("fail-untested.json", (d) => {
      d.unknownMarkers[0].file = "a`b<script>.test.ts";
      d.warnings[0].message = "<img src=x onerror=alert(1)> **bold**\n## heading";
    });
    const r = show(stdout, 1);
    expect(r.summary).not.toContain("<img");
    expect(r.summary).not.toContain("\n## heading");
    expect(r.summary).toContain("- ``a`b<script>.test.ts:4``");
  });
});

describe("action run.mjs end to end", () => {
  /** A fake `npm` that records its arguments and "installs" the built CLI by linking packages/cli. */
  const fakeNpm = () => {
    const dir = mkdtempSync(join(tmpdir(), "invariantly-npm-"));
    const npm = join(dir, "npm");
    writeFileSync(
      npm,
      `#!/bin/sh
printf '%s\\n' "$@" > "$FAKE_NPM_LOG"
env > "$FAKE_NPM_LOG.env"
if [ -n "$FAKE_NPM_FAIL" ]; then echo "npm ERR! 404 Not Found - @invariantly/cli" >&2; exit 1; fi
prefix=""; prev=""
for a in "$@"; do [ "$prev" = "--prefix" ] && prefix="$a"; prev="$a"; done
mkdir -p "$prefix/node_modules/@invariantly"
ln -sfn "$FAKE_CLI" "$prefix/node_modules/@invariantly/cli"
`,
    );
    chmodSync(npm, 0o755);
    return { dir, log: join(dir, "args.txt") };
  };

  const gitEnv = {
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.invalid",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.invalid",
    // Background maintenance off for every fixture git call (see quiet-git.ts).
    ...QUIET_GIT_ENV,
  };
  const git =(cwd: string, ...args: string[]) => {
    const r = spawnSync("git", args, { cwd, env: { ...process.env, ...gitEnv }, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };

  /** A workspace with a registry, one test, its own package.json, committed to git. */
  const workspace = (tested = true) => {
    const ws = mkdtempSync(join(tmpdir(), "invariantly-ws-"));
    writeFileSync(join(ws, "invariants.yaml"), "version: 0\nrules:\n  - id: INV-01\n    statement: A.\n    source: S\n    rationale: R\n");
    writeFileSync(join(ws, "a.test.ts"), tested ? 'it("[INV-01] a", () => {});\n' : 'it("a", () => {});\n');
    writeFileSync(join(ws, "package.json"), JSON.stringify({ name: "caller", version: "9.9.9", dependencies: { "@invariantly/cli": "9.9.9" } }));
    git(ws, "init", "-q", "-b", "main");
    git(ws, "add", "-A");
    git(ws, "commit", "-qm", "base");
    return ws;
  };

  const runAction = (cwd: string, env: Record<string, string | undefined>, entry?: string) => {
    const npm = fakeNpm();
    const temp = mkdtempSync(join(tmpdir(), "invariantly-runner-"));
    const summary = join(temp, "summary.md");
    const full: Record<string, string | undefined> = {
      ...process.env,
      ...gitEnv,
      PATH: `${npm.dir}${delimiter}${process.env.PATH}`,
      FAKE_NPM_LOG: npm.log,
      FAKE_CLI: cliDir,
      RUNNER_TEMP: temp,
      GITHUB_STEP_SUMMARY: summary,
      INV_FILE: "invariants.yaml",
      INV_EVENT: "pull_request",
      // Not inherited from a CI run of this suite: each test sets the run identity it needs.
      GITHUB_ACTIONS: undefined,
      GITHUB_RUN_ID: undefined,
      GITHUB_RUN_ATTEMPT: undefined,
      INV_REQUIRE_PROVENANCE: undefined,
      INV_REQUIRE_EXECUTION: undefined,
      ...env,
    };
    for (const key of Object.keys(full)) if (full[key] === undefined) delete full[key];
    const r = spawnSync(process.execPath, [entry ?? script], { cwd, env: full as NodeJS.ProcessEnv, encoding: "utf8" });
    const read = (path: string) => { try { return readFileSync(path, "utf8"); } catch { return ""; } };
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, summary: read(summary), npmArgs: read(npm.log).split("\n"), npmEnv: read(`${npm.log}.env`) };
  };

  it("[INV-34] one run per package: `file` selects a package's registry, and a sibling with the same id is judged alone", () => {
    const ws = workspace();
    for (const [name, title] of [["a", "[INV-01] a"], ["b", "untested"]] as const) {
      mkdirSync(join(ws, "packages", name), { recursive: true });
      writeFileSync(join(ws, "packages", name, "invariants.yaml"), readFileSync(join(ws, "invariants.yaml")));
      writeFileSync(join(ws, "packages", name, "x.test.ts"), `it("${title}", () => {});\n`);
    }
    const runs = ["a", "b"].map((name) => runAction(ws, { INV_EVENT: "push", INV_FILE: `packages/${name}/invariants.yaml` }));
    expect(runs.map((r) => r.status)).toEqual([0, 1]);
    expect(runs[1]!.summary).toContain("INV-01");
  });

  it("installs the Action's own CLI version with --ignore-scripts, not the caller's", () => {
    const ws = workspace();
    const r = runAction(ws, { INV_BASE: git(ws, "rev-parse", "HEAD") });
    expect(r.npmArgs).toContain(`@invariantly/cli@${version}`);
    expect(r.npmArgs).toContain("--ignore-scripts");
    expect(r.npmArgs).toContain("--no-save");
    expect(r.npmArgs.join(" ")).not.toContain("9.9.9");
    expect(r.status).toBe(0);
    expect(r.summary).toContain("every rule has an active test");
    expect(r.summary).toContain("No contract change since");
    expect(r.summary).toContain(`@invariantly/cli@${version}`);
  });

  it("runs when started through a symlinked path instead of exiting 0 silently", () => {
    const link = join(mkdtempSync(join(tmpdir(), "invariantly-link-")), "repo");
    symlinkSync(root, link);
    const r = runAction(workspace(false), { INV_EVENT: "push" }, join(link, "action", "run.mjs"));
    expect(r.status).toBe(1);
    expect(r.summary).toContain("`INV-01` no active test");
  });

  it("[INV-10] refuses a file input that looks like a flag", () => {
    const r = runAction(workspace(), { INV_EVENT: "push", INV_FILE: "--help" });
    expect(r.status).toBe(2);
    expect(r.summary).toContain("invalid file input");
    expect(r.npmArgs).toEqual([""]);
  });

  it("keeps CLI output from acting as workflow commands on GitHub", () => {
    const r = runAction(workspace(), { INV_EVENT: "push", GITHUB_ACTIONS: "true" });
    const lines = r.stdout.trim().split("\n");
    const token = lines[0].replace("::stop-commands::", "");
    expect(lines[0]).toMatch(/^::stop-commands::invariantly-/);
    expect(lines.at(-1)).toBe(`::${token}::`);
  });

  it("[INV-10] fails the job with exit 1 for an invalid registry", () => {
    const ws = workspace();
    writeFileSync(join(ws, "invariants.yaml"), "version: 0\nrules:\n  - id: INV-01\n    statement: A.\n");
    const r = runAction(ws, { INV_EVENT: "push" });
    expect(r.status).toBe(1);
    expect(r.summary).toContain("### Invalid registry");
    expect(r.summary).toContain("source");
  });

  it("[INV-10] passes the job when the pull request changes a contract", () => {
    const ws = workspace();
    const base = git(ws, "rev-parse", "HEAD");
    writeFileSync(join(ws, "invariants.yaml"), readFileSync(join(ws, "invariants.yaml"), "utf8").replace("statement: A.", "statement: A, reworded."));
    git(ws, "commit", "-qam", "reword INV-01");
    const r = runAction(ws, { INV_BASE: base });
    expect(r.status).toBe(0);
    expect(r.summary).toContain("### Contract change (advisory — does not fail this job)");
    expect(r.summary).toContain("- `registry` `invariants.yaml` `INV-01`");
  });

  it("[INV-10] passes no credential-looking variable to npm or the CLI", () => {
    const r = runAction(workspace(), {
      INV_EVENT: "push",
      NODE_AUTH_TOKEN: "x1",
      GITHUB_TOKEN: "x2",
      NPM_CONFIG__AUTH: "x3",
      MY_SECRET: "x4",
      ACTIONS_ID_TOKEN_REQUEST_URL: "x5",
    });
    expect(r.status).toBe(0);
    expect(r.npmEnv).toContain("FAKE_CLI=");
    for (const name of ["NODE_AUTH_TOKEN", "GITHUB_TOKEN", "NPM_CONFIG__AUTH", "MY_SECRET", "ACTIONS_ID_TOKEN_REQUEST_URL"]) {
      expect(r.npmEnv).not.toContain(`${name}=`);
    }
  });

  it("[INV-10] fails the job when a rule has no active test", () => {
    const ws = workspace(false);
    const r = runAction(ws, { INV_BASE: git(ws, "rev-parse", "HEAD") });
    expect(r.status).toBe(1);
    expect(r.summary).toContain("`INV-01` no active test");
  });

  it("[INV-10] fails the job and lists the link when a registry link is the only problem", () => {
    const ws = workspace();
    writeFileSync(join(ws, "invariants.yaml"), `${readFileSync(join(ws, "invariants.yaml"), "utf8")}    tests:\n      - a.test.ts::gone\n`);
    const r = runAction(ws, { INV_EVENT: "push" });
    expect(r.status).toBe(1);
    expect(r.summary).toContain("## ❌ invariantly check: 1 problem(s)");
    expect(r.summary).toContain("- `INV-01` `link-not-found` `a.test.ts::gone` `/rules/0/tests/0`");
    expect(r.stdout).toContain("INV-01  link-not-found  a.test.ts::gone  [/rules/0/tests/0]");
  });

  it("[INV-10] exits 2 with 'could not install' when the install fails", () => {
    const r = runAction(workspace(), { INV_BASE: BASE, FAKE_NPM_FAIL: "1" });
    expect(r.status).toBe(2);
    expect(r.stdout).toContain(`could not install @invariantly/cli@${version}`);
    expect(r.stdout).toContain("npm ERR! 404");
    expect(r.summary).toContain("could not install");
  });

  it("[INV-10] exits 2 with the fetch-depth hint for a base commit missing from the checkout", () => {
    const r = runAction(workspace(), { INV_BASE: BASE });
    expect(r.status).toBe(2);
    expect(r.stdout).toContain("base ref not found");
    expect(r.stdout).toContain("fetch-depth: 0");
    expect(r.summary).toContain("set `fetch-depth: 0` on the `actions/checkout` step");
  });

  it("[INV-10] exits 2 when a pull_request event has no base SHA, before installing", () => {
    const r = runAction(workspace(), { INV_BASE: "" });
    expect(r.status).toBe(2);
    expect(r.stdout).toContain("no base commit");
    expect(r.summary).toContain("no base commit");
    expect(r.npmArgs).toEqual([""]);
  });

  it("[INV-10] refuses pull_request_target", () => {
    const r = runAction(workspace(), { INV_EVENT: "pull_request_target", INV_BASE: BASE });
    expect(r.status).toBe(2);
    expect(r.summary).toContain("pull\\_request\\_target is not supported");
  });

  it("runs coverage only on a push event", () => {
    const r = runAction(workspace(), { INV_EVENT: "push", INV_BASE: "" });
    expect(r.status).toBe(0);
    expect(r.summary).toContain("Contract change not evaluated");
  });

  /** A stub CLI that records its argv (one argument per line, JSON-encoded) and environment, and prints a passing report. */
  const stubCli = (extra: Record<string, unknown> = {}) => {
    const fake = mkdtempSync(join(tmpdir(), "invariantly-cli-"));
    mkdirSync(join(fake, "dist"));
    const doc = { schemaVersion: 1, file: "invariants.yaml", ok: true, ruleCount: 0, problems: [], untested: [],
      unknownMarkers: [], links: [], linkProblems: [], reports: [], notExecuted: [], ruleFacts: [], warnings: [], ...extra };
    writeFileSync(
      join(fake, "dist", "index.js"),
      `import { writeFileSync } from "node:fs";
writeFileSync(process.env.FAKE_ARGV, process.argv.slice(2).map((a) => JSON.stringify(a)).join("\\n"));
writeFileSync(process.env.FAKE_ARGV + ".env.json", JSON.stringify(process.env));
console.log(${JSON.stringify(JSON.stringify(doc))});
`,
    );
    writeFileSync(join(fake, "package.json"), '{"type":"module"}');
    return { fake, argv: join(fake, "argv.txt") };
  };
  const argvOf = (argv: string) => readFileSync(argv, "utf8").split("\n").map((line) => JSON.parse(line) as string);
  const REQUIRED = { provenance: { required: true, commit: null, run: null } };

  it("[INV-10] passes each reports and report-roots line to the CLI as one literal --report= / --report-root= argument", () => {
    const { fake, argv } = stubCli();
    const r = runAction(workspace(), {
      INV_EVENT: "push",
      FAKE_CLI: fake,
      FAKE_ARGV: argv,
      INV_REPORTS: "  out/my report $(touch pwned).json  \r\n\n-rf;`id`.xml\n   \n",
      INV_REPORT_ROOTS: "\n /__w/repo/repo \n\npackages/a\n",
    });
    expect(r.status, r.stdout).toBe(0);
    const args = readFileSync(argv, "utf8").split("\n").map((line) => JSON.parse(line) as string);
    expect(args).toEqual([
      "check", "invariants.yaml", "--json",
      "--report=out/my report $(touch pwned).json",
      "--report=-rf;`id`.xml",
      "--report-root=/__w/repo/repo",
      "--report-root=packages/a",
    ]);
    expect(r.summary).toContain("### Execution (from 0 reports)");
  });

  it("[INV-10] adds no report argument for blank inputs and shows 'Execution not checked'", () => {
    const { fake, argv } = stubCli();
    const r = runAction(workspace(), { INV_EVENT: "push", FAKE_CLI: fake, FAKE_ARGV: argv, INV_REPORTS: " \n\n ", INV_REPORT_ROOTS: "" });
    expect(readFileSync(argv, "utf8").split("\n").map((line) => JSON.parse(line) as string)).toEqual(["check", "invariants.yaml", "--json"]);
    // The stub emits report fields; without the reports input they are not rendered.
    expect(r.summary).toContain("Execution not checked (no reports input).");
    expect(r.summary).not.toContain("### Execution");
  });

  it("[INV-10] fails with exit 2 and the CLI's message for a missing report", () => {
    const r = runAction(workspace(), { INV_EVENT: "push", INV_REPORTS: "missing-report.json" });
    expect(r.status).toBe(2);
    expect(r.summary).toContain("## ⛔ invariantly check could not run");
    expect(r.summary).toContain("missing-report.json");
    expect(r.stdout).toContain("missing-report.json");
  });

  it("[INV-10] fails with exit 2 when report-roots is given without reports", () => {
    const r = runAction(workspace(), { INV_EVENT: "push", INV_REPORT_ROOTS: "packages/a" });
    expect(r.status).toBe(2);
    expect(r.summary).toContain("--report-root requires --report");
  });

  describe("require-provenance input", () => {
    it("[INV-10] \"true\" adds --require-provenance after the report arguments", () => {
      const { fake, argv } = stubCli(REQUIRED);
      const r = runAction(workspace(), { INV_EVENT: "push", FAKE_CLI: fake, FAKE_ARGV: argv, INV_REPORTS: "r.json", INV_REQUIRE_PROVENANCE: "true" });
      expect(r.status, r.stdout).toBe(0);
      expect(argvOf(argv)).toEqual(["check", "invariants.yaml", "--json", "--report=r.json", "--require-provenance"]);
      expect(r.summary).toContain("Provenance: required; 0 of 0 reports match (no HEAD commit to compare with).");
    });

    it.each([["false"], [""], [undefined]])("[INV-10] %j adds no flag", (value) => {
      const { fake, argv } = stubCli();
      const r = runAction(workspace(), { INV_EVENT: "push", FAKE_CLI: fake, FAKE_ARGV: argv, INV_REPORTS: "r.json", INV_REQUIRE_PROVENANCE: value });
      expect(r.status, r.stdout).toBe(0);
      expect(argvOf(argv)).toEqual(["check", "invariants.yaml", "--json", "--report=r.json"]);
    });

    it("[INV-10] \"false\" without reports is fine", () => {
      const { fake, argv } = stubCli();
      const r = runAction(workspace(), { INV_EVENT: "push", FAKE_CLI: fake, FAKE_ARGV: argv, INV_REQUIRE_PROVENANCE: "false" });
      expect(r.status, r.stdout).toBe(0);
      expect(argvOf(argv)).toEqual(["check", "invariants.yaml", "--json"]);
    });

    it.each([["yes"], ["True"], [" true"], ["1"], ["--require-provenance"]])("[INV-10] refuses %j with a diagnostic, before installing", (value) => {
      const r = runAction(workspace(), { INV_EVENT: "push", INV_REPORTS: "r.json", INV_REQUIRE_PROVENANCE: value });
      expect(r.status).toBe(2);
      expect(r.summary).toContain("invalid require-provenance input");
      expect(r.summary).toContain(`require-provenance must be "true" or "false": ${value}`);
      expect(r.npmArgs).toEqual([""]);
    });

    it.each([[undefined], [" \n \n"]])("[INV-10] refuses \"true\" without reports (reports %j), before installing", (reports) => {
      const r = runAction(workspace(), { INV_EVENT: "push", INV_REPORTS: reports, INV_REPORT_ROOTS: "packages/a", INV_REQUIRE_PROVENANCE: "true" });
      expect(r.status).toBe(2);
      expect(r.summary).toContain("require-provenance requires reports");
      expect(r.npmArgs).toEqual([""]);
    });

    it("[INV-10] passes GITHUB_ACTIONS, GITHUB_RUN_ID and GITHUB_RUN_ATTEMPT to the CLI, and no credential-looking variable", () => {
      const { fake, argv } = stubCli(REQUIRED);
      const secrets = { NODE_AUTH_TOKEN: "x1", GITHUB_TOKEN: "x2", NPM_CONFIG__AUTH: "x3", MY_SECRET: "x4", ACTIONS_ID_TOKEN_REQUEST_URL: "x5", ACTIONS_RUNTIME_TOKEN: "x6", DB_PASSWORD: "x7", GCP_PRIVATE_KEY: "x8", AWS_CREDENTIALS: "x9", AUTH_HEADER: "x10" };
      const r = runAction(workspace(), {
        INV_EVENT: "push", FAKE_CLI: fake, FAKE_ARGV: argv, INV_REPORTS: "r.json", INV_REQUIRE_PROVENANCE: "true",
        GITHUB_ACTIONS: "true", GITHUB_RUN_ID: "4242", GITHUB_RUN_ATTEMPT: "3", ...secrets,
      });
      expect(r.status, r.stdout).toBe(0);
      const cliEnv = JSON.parse(readFileSync(`${argv}.env.json`, "utf8")) as Record<string, string>;
      expect(cliEnv).toMatchObject({ GITHUB_ACTIONS: "true", GITHUB_RUN_ID: "4242", GITHUB_RUN_ATTEMPT: "3" });
      for (const name of Object.keys(secrets)) {
        expect(cliEnv[name], name).toBeUndefined();
        expect(r.npmEnv).not.toContain(`${name}=`);
      }
      expect(Object.keys(cliEnv).filter((name) => /TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|PRIVATE_KEY|_AUTH|AUTH_/i.test(name))).toEqual([]);
    });

    describe("with the real CLI and a stamped report", () => {
      /** A workspace whose report ran.json executed [INV-01], stamped as run 4242 attempt 1 of GitHub Actions. */
      const stamped = () => {
        const ws = workspace();
        const title = "[INV-01] a";
        writeFileSync(join(ws, "ran.json"), JSON.stringify({ testResults: [{ name: join(ws, "a.test.ts"), assertionResults: [{ ancestorTitles: [], title, fullName: title, status: "passed" }] }] }));
        const s = spawnSync(process.execPath, [join(cliDir, "dist", "index.js"), "stamp", "ran.json"], {
          cwd: ws, encoding: "utf8", env: { ...process.env, ...gitEnv, GITHUB_ACTIONS: "true", GITHUB_RUN_ID: "4242", GITHUB_RUN_ATTEMPT: "1" },
        });
        expect(s.status, s.stderr).toBe(0);
        return { ws, head: git(ws, "rev-parse", "--short=7", "HEAD") };
      };
      const ci = (id: string, attempt: string) => ({ INV_EVENT: "push", INV_REPORTS: "ran.json", GITHUB_ACTIONS: "true", GITHUB_RUN_ID: id, GITHUB_RUN_ATTEMPT: attempt });

      it("[INV-10] accepts the report in the same run (a later attempt too) and says so in one line", () => {
        const { ws, head } = stamped();
        const r = runAction(ws, { ...ci("4242", "2"), INV_REQUIRE_PROVENANCE: "true" });
        expect(r.status, r.stdout).toBe(0);
        expect(r.summary).toContain("- `ran.json` vitest-json, 2 entries, 2 matched; provenance: match\n");
        // The report came from attempt 1 of the run checked in attempt 2: still a match, and the line says so.
        expect(r.summary).toContain(`Provenance: required; 1 of 1 report matches commit \`${head}\` and run \`4242\` attempt \`2\`; 1 from an earlier attempt.`);
        expect(r.stdout).toContain(`Provenance: required; 1 of 1 report matches commit ${head} and run 4242 attempt 2; 1 from an earlier attempt.`);
        // In the attempt that produced it, nothing is added.
        const same = runAction(ws, { ...ci("4242", "1"), INV_REQUIRE_PROVENANCE: "true" });
        expect(same.status, same.stdout).toBe(0);
        expect(same.summary).toContain(`Provenance: required; 1 of 1 report matches commit \`${head}\` and run \`4242\` attempt \`1\`.`);
        expect(same.summary).not.toContain("earlier attempt");
      });

      it("[INV-10] refuses the report of another run with exit 2 and names it and the reason", () => {
        const { ws } = stamped();
        const r = runAction(ws, { ...ci("4243", "1"), INV_REQUIRE_PROVENANCE: "true" });
        expect(r.status, r.stdout).toBe(2);
        expect(r.summary).toContain("## ⛔ invariantly check: provenance refused\n\nProvenance: required; 1 of 1 report refused; nothing was checked.\n\n- `ran.json` provenance mismatch: run 4242 ≠ 4243");
        expect(r.summary).not.toContain("unexpected CLI output");
      });

      it("[INV-10] without require-provenance counts the same report with a note and keeps exit 0", () => {
        const { ws, head } = stamped();
        const r = runAction(ws, { ...ci("4243", "1"), INV_REQUIRE_PROVENANCE: "false" });
        expect(r.status, r.stdout).toBe(0);
        expect(r.summary).toContain("- `ran.json` vitest-json, 2 entries, 2 matched; provenance: mismatch (run)\n");
        expect(r.summary).toContain(`Provenance: not required; 0 of 1 report matches commit \`${head}\` and run \`4243\` attempt \`1\`; 1 mismatch.`);
        expect(r.summary).toContain("#### Notes\n\n- ran.json: provenance mismatch: run 4242 ≠ 4243");
      });
    });
  });

  describe("require-execution input", () => {
    const EXECUTION = { executionRequired: true, notCovered: [] };

    it("[INV-10] \"true\" adds --require-execution after the report arguments, also after --require-provenance", () => {
      const { fake, argv } = stubCli(EXECUTION);
      const r = runAction(workspace(), { INV_EVENT: "push", FAKE_CLI: fake, FAKE_ARGV: argv, INV_REPORTS: "r.json", INV_REQUIRE_EXECUTION: "true" });
      expect(r.status, r.stdout).toBe(0);
      expect(argvOf(argv)).toEqual(["check", "invariants.yaml", "--json", "--report=r.json", "--require-execution"]);
      expect(r.summary).toContain("Execution: required; every linked rule covered by a report.");
      const both = stubCli({ ...EXECUTION, ...REQUIRED });
      const r2 = runAction(workspace(), { INV_EVENT: "push", FAKE_CLI: both.fake, FAKE_ARGV: both.argv, INV_REPORTS: "r.json", INV_REQUIRE_PROVENANCE: "true", INV_REQUIRE_EXECUTION: "true" });
      expect(r2.status, r2.stdout).toBe(0);
      expect(argvOf(both.argv)).toEqual(["check", "invariants.yaml", "--json", "--report=r.json", "--require-provenance", "--require-execution"]);
    }, 30_000);

    it.each([["false"], [""], [undefined]])("[INV-10] %j adds no flag, also without reports", (value) => {
      const { fake, argv } = stubCli();
      const r = runAction(workspace(), { INV_EVENT: "push", FAKE_CLI: fake, FAKE_ARGV: argv, INV_REPORTS: "r.json", INV_REQUIRE_EXECUTION: value });
      expect(r.status, r.stdout).toBe(0);
      expect(argvOf(argv)).toEqual(["check", "invariants.yaml", "--json", "--report=r.json"]);
      expect(r.summary).not.toContain("Execution: required");
      const bare = stubCli();
      const none = runAction(workspace(), { INV_EVENT: "push", FAKE_CLI: bare.fake, FAKE_ARGV: bare.argv, INV_REQUIRE_EXECUTION: value });
      expect(none.status, none.stdout).toBe(0);
      expect(argvOf(bare.argv)).toEqual(["check", "invariants.yaml", "--json"]);
    }, 30_000);

    it.each([["yes"], ["True"], [" true"], ["1"], ["--require-execution"]])("[INV-10] refuses %j with a diagnostic, before installing", (value) => {
      const r = runAction(workspace(), { INV_EVENT: "push", INV_REPORTS: "r.json", INV_REQUIRE_EXECUTION: value });
      expect(r.status).toBe(2);
      expect(r.summary).toContain("invalid require-execution input");
      expect(r.summary).toContain(`require-execution must be "true" or "false": ${value}`);
      expect(r.npmArgs).toEqual([""]);
    });

    it.each([[undefined], [" \n \n"]])("[INV-10] refuses \"true\" without reports (reports %j), before installing", (reports) => {
      const r = runAction(workspace(), { INV_EVENT: "push", INV_REPORTS: reports, INV_REPORT_ROOTS: "packages/a", INV_REQUIRE_EXECUTION: "true" });
      expect(r.status).toBe(2);
      expect(r.summary).toContain("require-execution requires reports");
      expect(r.npmArgs).toEqual([""]);
    });

    it("[INV-10] treats a document without executionRequired: true as unexpected CLI output (exit 2)", () => {
      const { fake, argv } = stubCli();
      const r = runAction(workspace(), { INV_EVENT: "push", FAKE_CLI: fake, FAKE_ARGV: argv, INV_REPORTS: "r.json", INV_REQUIRE_EXECUTION: "true" });
      expect(r.status).toBe(2);
      expect(r.summary).toContain("unexpected CLI output");
      expect(r.summary).toContain("executionRequired is not true although require-execution was set");
    });
  });

  describe("a partial report set (only the vitest report of a run that also has pytest tests)", () => {
    /** INV-01 linked to a vitest test, INV-02 to a pytest test; ran.json reports only the vitest test, stamped as run 4242 attempt 1. */
    const partial = () => {
      const ws = workspace();
      writeFileSync(join(ws, "invariants.yaml"), "version: 0\nrules:\n" + ["INV-01", "INV-02"].map((id) => `  - id: ${id}\n    statement: A.\n    source: S\n    rationale: R\n`).join(""));
      mkdirSync(join(ws, "tests"));
      writeFileSync(join(ws, "tests", "test_b.py"), 'import pytest\n\n@pytest.mark.invariant("INV-02")\ndef test_b():\n    pass\n');
      git(ws, "add", "-A");
      git(ws, "commit", "-qm", "pytest");
      const title = "[INV-01] a";
      writeFileSync(join(ws, "ran.json"), JSON.stringify({ testResults: [{ name: join(ws, "a.test.ts"), assertionResults: [{ ancestorTitles: [], title, fullName: title, status: "passed" }] }] }));
      const s = spawnSync(process.execPath, [join(cliDir, "dist", "index.js"), "stamp", "ran.json"], {
        cwd: ws, encoding: "utf8", env: { ...process.env, ...gitEnv, GITHUB_ACTIONS: "true", GITHUB_RUN_ID: "4242", GITHUB_RUN_ATTEMPT: "1" },
      });
      expect(s.status, s.stderr).toBe(0);
      return ws;
    };
    const ci = { INV_EVENT: "push", INV_REPORTS: "ran.json", GITHUB_ACTIONS: "true", GITHUB_RUN_ID: "4242", GITHUB_RUN_ATTEMPT: "1" };

    it("[INV-10] keeps the job passing and counts the rule as not covered by a report, also with require-provenance", () => {
      const ws = partial();
      for (const strict of ["false", "true"]) {
        const r = runAction(ws, { ...ci, INV_REQUIRE_PROVENANCE: strict });
        expect(r.status, r.stdout).toBe(0);
        expect(r.summary).toContain("## ✅ invariantly check: every rule has an active test");
        expect(r.summary).toContain("Executed: 1 of 2 linked rules; 0 not executed; 1 not covered by a report.\n");
        // Without require-execution the not-covered rule is a note, and no Execution line is added.
        expect(r.summary).toContain("#### Rules not covered by a report: notes (set require-execution: true to fail on them)\n\n- `INV-02` no supplied report has python tests: `tests/test_b.py::test_b`\n");
        expect(r.summary).not.toContain("Execution: required");
        expect(r.stdout).not.toContain("not covered by a report: no supplied");
      }
    }, 30_000);

    it("[INV-10] with require-execution: true fails the job (exit 1) and lists the rule with its reason and test, also with require-provenance", () => {
      const ws = partial();
      for (const strict of ["false", "true"]) {
        const r = runAction(ws, { ...ci, INV_REQUIRE_PROVENANCE: strict, INV_REQUIRE_EXECUTION: "true" });
        expect(r.status, r.stdout).toBe(1);
        expect(r.summary).toContain("## ❌ invariantly check: 1 problem(s)");
        expect(r.summary).toContain("Executed: 1 of 2 linked rules; 0 not executed; 1 not covered by a report.\nExecution: required; 1 linked rule not covered by a report.\n");
        expect(r.summary).toContain("#### Rules not covered by a report\n\n- `INV-02` no supplied report has python tests: `tests/test_b.py::test_b`\n");
        expect(r.stdout).toContain("✖ INV-02: linked but not covered by a report: no supplied report has python tests: tests/test_b.py::test_b");
      }
    }, 30_000);

    it("[INV-10] with both inputs, a refused report wins: exit 2, nothing was checked", () => {
      const ws = partial();
      const r = runAction(ws, { ...ci, GITHUB_RUN_ID: "4243", INV_REQUIRE_PROVENANCE: "true", INV_REQUIRE_EXECUTION: "true" });
      expect(r.status, r.stdout).toBe(2);
      expect(r.summary).toContain("## ⛔ invariantly check: provenance refused\n\nProvenance: required; 1 of 1 report refused; nothing was checked.");
      expect(r.summary).not.toContain("not covered by a report");
    }, 30_000);
  });

  it("[INV-10] checks execution against a real report and fails the job for a linked rule not executed", () => {
    const ws = workspace();
    writeFileSync(join(ws, "a.test.ts"), 'it("[INV-01] a", () => {});\nit("other", () => {});\n');
    const report = (title: string) => JSON.stringify({ testResults: [{ name: join(ws, "a.test.ts"), assertionResults: [{ ancestorTitles: [], title, fullName: title, status: "passed" }] }] });
    writeFileSync(join(ws, "ran.json"), report("[INV-01] a"));
    writeFileSync(join(ws, "other.json"), report("other"));
    const pass = runAction(ws, { INV_EVENT: "push", INV_REPORTS: "ran.json" });
    expect(pass.status, pass.stdout).toBe(0);
    const head = git(ws, "rev-parse", "--short=7", "HEAD");
    expect(pass.summary).toContain(
      "### Execution (from 1 report)\n\n- `ran.json` vitest-json, 2 entries, 2 matched; provenance: no manifest\n\n" +
        `Executed: 1 of 1 linked rules; 0 not executed; 0 not covered by a report.\nProvenance: not required; 0 of 1 report matches commit \`${head}\` (no CI run identity); 1 without manifest.`,
    );
    const fail = runAction(ws, { INV_EVENT: "push", INV_REPORTS: "other.json" });
    expect(fail.status, fail.stdout).toBe(1);
    expect(fail.summary).toContain("## ❌ invariantly check: 1 problem(s)");
    expect(fail.summary).toContain("- `INV-01` `a.test.ts::[INV-01] a` (absent from reports)");
  });

  it("still logs the result without GITHUB_STEP_SUMMARY", () => {
    const r = runAction(workspace(), { INV_EVENT: "push", GITHUB_STEP_SUMMARY: undefined });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("every rule has an active test");
  });

  it("[INV-10] exits 2 when the summary cannot be appended", () => {
    const dir = mkdtempSync(join(tmpdir(), "invariantly-summary-"));
    const r = runAction(workspace(), { INV_EVENT: "push", GITHUB_STEP_SUMMARY: dir });
    expect(r.status).toBe(2);
    expect(r.stdout).toContain("every rule has an active test");
    expect(r.stderr).toContain("cannot write the job summary");
  });

  it("[INV-10] exits 2 when the CLI is terminated by a signal", () => {
    const fake = mkdtempSync(join(tmpdir(), "invariantly-cli-"));
    mkdirSync(join(fake, "dist"));
    writeFileSync(join(fake, "dist", "index.js"), "process.kill(process.pid, 'SIGKILL');\n");
    const r = runAction(workspace(), { INV_EVENT: "push", FAKE_CLI: fake });
    expect(r.status).toBe(2);
    expect(r.stdout).toContain("terminated by SIGKILL");
    expect(r.summary).toContain("terminated by SIGKILL");
  });

  describe("in process", () => {
    afterEach(() => vi.restoreAllMocks());

    it("[INV-10] exits 2 when the CLI cannot be launched", () => {
      const npm = fakeNpm();
      const temp = mkdtempSync(join(tmpdir(), "invariantly-runner-"));
      const summary = join(temp, "summary.md");
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      const env = {
        PATH: `${npm.dir}${delimiter}${process.env.PATH}`,
        FAKE_NPM_LOG: npm.log,
        FAKE_CLI: cliDir,
        RUNNER_TEMP: temp,
        GITHUB_STEP_SUMMARY: summary,
        INV_EVENT: "push",
      };
      const exit = main(env, { node: join(temp, "no-such-node") });
      expect(exit).toBe(2);
      expect(log.mock.calls.join("\n")).toContain("could not run the CLI");
      expect(readFileSync(summary, "utf8")).toContain("could not run the CLI");
    });
  });
});

describe("action.yml static audit", () => {
  const text = readFileSync(join(root, "action.yml"), "utf8");
  const action = parse(text) as {
    inputs: Record<string, { default?: string }>;
    outputs?: unknown;
    runs: { using: string; steps: Array<{ run?: string; uses?: string; env?: Record<string, string> }> };
  };
  const source = readFileSync(script, "utf8");

  it("[INV-10] references no secret or token", () => {
    for (const body of [text, source]) {
      expect(body).not.toMatch(/\bsecrets\b/);
      expect(body).not.toMatch(/github\.token/);
      expect(body).not.toMatch(/GITHUB_TOKEN/);
    }
  });

  it("[INV-10] installs no agent CLI", () => {
    for (const body of [text, source]) {
      expect(body).not.toMatch(/claude|codex|gemini|@anthropic-ai|openai/i);
    }
  });

  it("[INV-10] runs only the Node check, setup-node and run.mjs", () => {
    const steps = action.runs.steps as Array<{ run?: string; uses?: string }>;
    expect(steps).toHaveLength(3);
    expect(steps.filter((s) => s.uses !== undefined).map((s) => s.uses)).toEqual([expect.stringMatching(/^actions\/setup-node@[0-9a-f]{40}$/)]);
    const runs = steps.filter((s) => s.run !== undefined).map((s) => s.run as string);
    expect(runs).toHaveLength(2);
    expect(runs[0]).toContain("process.versions.node");
    expect(runs[0]).not.toMatch(/\b(curl|wget|npm|npx|pip|apt|brew)\b/);
    expect(runs[1].trim()).toBe('node "$GITHUB_ACTION_PATH/action/run.mjs"');
  });

  it("[INV-10] run.mjs starts only npm and node, and never calls fetch", () => {
    expect(source).not.toMatch(/\bfetch\s*\(/);
    expect(source).not.toMatch(/\b(exec|execSync|execFile|execFileSync|spawn|fork)\s*\(/);
    const targets = [...source.matchAll(/spawnSync\(\s*([^,]+),/g)].map((m) => m[1].trim());
    expect(targets).toEqual(['["npm"', '"npm"', "node"]);
  });

  it("is a composite action whose inputs are file, reports, report-roots, require-provenance and require-execution", () => {
    expect(action.runs.using).toBe("composite");
    expect(Object.keys(action.inputs)).toEqual(["file", "reports", "report-roots", "require-provenance", "require-execution"]);
    expect(action.inputs["require-provenance"].default).toBe("false");
    expect(action.inputs["require-execution"].default).toBe("false");
    expect(action.inputs.file.default).toBe("invariants.yaml");
    expect(action.inputs.reports.default).toBe("");
    expect(action.inputs["report-roots"].default).toBe("");
    expect(action.outputs).toBeUndefined();
  });

  it("passes inputs and event data to shells only through env", () => {
    for (const step of action.runs.steps) {
      if (step.run !== undefined) expect(step.run).not.toContain("${{");
    }
    const runner = action.runs.steps.find((s) => s.run?.includes("action/run.mjs"));
    expect(runner?.env).toEqual({
      INV_FILE: "${{ inputs.file }}",
      INV_EVENT: "${{ github.event_name }}",
      INV_BASE: "${{ github.event.pull_request.base.sha }}",
      INV_REPORTS: "${{ inputs.reports }}",
      INV_REPORT_ROOTS: "${{ inputs.report-roots }}",
      INV_REQUIRE_PROVENANCE: "${{ inputs.require-provenance }}",
      INV_REQUIRE_EXECUTION: "${{ inputs.require-execution }}",
    });
  });

  it("[INV-10] passes the reports and report-roots inputs to run.mjs only through env", () => {
    expect(text.match(/inputs\.reports\b/g)).toHaveLength(1);
    expect(text.match(/inputs\.report-roots\b/g)).toHaveLength(1);
    for (const step of action.runs.steps) {
      const { env, ...rest } = step;
      expect(JSON.stringify(rest)).not.toMatch(/inputs\.report/);
      if (env !== undefined && step.run?.includes("action/run.mjs")) {
        expect(env.INV_REPORTS).toBe("${{ inputs.reports }}");
        expect(env.INV_REPORT_ROOTS).toBe("${{ inputs.report-roots }}");
      }
    }
    expect(source).toContain("env.INV_REPORTS");
    expect(source).toContain("env.INV_REPORT_ROOTS");
  });

  it("[INV-10] passes the require-provenance input to run.mjs only through env", () => {
    expect(text.match(/inputs\.require-provenance\b/g)).toHaveLength(1);
    for (const step of action.runs.steps) {
      const { env, ...rest } = step;
      expect(JSON.stringify(rest)).not.toMatch(/require-provenance/);
      if (env !== undefined) {
        const holders = Object.entries(env).filter(([, value]) => value.includes("require-provenance")).map(([name]) => name);
        expect(holders).toEqual(step.run?.includes("action/run.mjs") ? ["INV_REQUIRE_PROVENANCE"] : []);
      }
    }
    expect(source).toContain("env.INV_REQUIRE_PROVENANCE");
    // run.mjs reads the value from its environment, never from an expression.
    expect(source).not.toMatch(/inputs\./);
  });

  it("[INV-10] passes the require-execution input to run.mjs only through env", () => {
    expect(text.match(/inputs\.require-execution\b/g)).toHaveLength(1);
    for (const step of action.runs.steps) {
      const { env, ...rest } = step;
      expect(JSON.stringify(rest)).not.toMatch(/require-execution/);
      if (env !== undefined) {
        const holders = Object.entries(env).filter(([, value]) => value.includes("require-execution")).map(([name]) => name);
        expect(holders).toEqual(step.run?.includes("action/run.mjs") ? ["INV_REQUIRE_EXECUTION"] : []);
      }
    }
    expect(source).toContain("env.INV_REQUIRE_EXECUTION");
    expect(source).not.toMatch(/inputs\./);
  });

  it("[INV-10] gives setup-node no token", () => {
    const setup = action.runs.steps.find((s) => s.uses?.startsWith("actions/setup-node@")) as { with?: Record<string, unknown> } | undefined;
    expect(setup?.with?.token).toBe("");
  });

  it("pins every third-party action by commit SHA", () => {
    for (const step of action.runs.steps) {
      if (step.uses !== undefined) expect(step.uses).toMatch(/@[0-9a-f]{40}$/);
    }
  });

  it("[INV-10] run.mjs imports only Node built-ins without network or AI modules", () => {
    const imports = [...source.matchAll(/^import\s[^;]*?from\s+"([^"]+)"/gm)].map((m) => m[1]);
    expect(imports.length).toBeGreaterThan(0);
    for (const name of imports) expect(["node:fs", "node:path", "node:process", "node:os", "node:child_process"]).toContain(name);
    expect(source).not.toMatch(/\bimport\s*\(/);
    expect(source).not.toMatch(/\brequire\s*\(/);
  });
});
