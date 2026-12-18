import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error -- plain ESM script without type declarations
import { render } from "../../../action/run.mjs";

// The wording of the `report-test-conflict` warning (amendment A1; owner decision D42) on the built CLI, in text
// and `--json`, and as the GitHub Action renders it. Minimal examples only: one parameterised test linked to one
// rule, its cases spread over one or more reports.
const bin = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const version = (JSON.parse(readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8")) as { version: string }).version;
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const REGISTRY = "version: 0\nrules:\n  - id: INV-01\n    statement: A value is capped.\n    source: Example\n    rationale: Keeps values small.\n";

const PYTEST = {
  file: "test_cap.py",
  source: 'import pytest\n\n@pytest.mark.invariant("INV-01")\n@pytest.mark.parametrize("value", [4, 2, 1])\ndef test_cap(value):\n    assert value < 3\n',
  ref: "test_cap.py::test_cap",
  line: 5,
  ext: "xml",
  /** A JUnit report with one `<testcase>` per case: `failed` cases carry a `<failure>`. */
  report: (cases: [string, "passed" | "failed"][]) =>
    '<?xml version="1.0"?><testsuites><testsuite name="pytest">' +
    cases.map(([value, status]) =>
      `<testcase classname="test_cap" name="test_cap[${value}]">${status === "failed" ? '<failure message="assert"/>' : ""}</testcase>`).join("") +
    "</testsuite></testsuites>",
};

const VITEST = {
  file: "cap.test.ts",
  source: 'import { expect, it } from "vitest";\n\nit.each([4, 2, 1])("[INV-01] caps %i", (value) => {\n  expect(value).toBeLessThan(3);\n});\n',
  ref: "cap.test.ts::[INV-01] caps %i",
  line: 3,
  ext: "json",
  /** A Vitest/Jest JSON report with one assertion result per case. */
  report: (cases: [string, "passed" | "failed"][]) => JSON.stringify({
    testResults: [{
      name: "cap.test.ts",
      assertionResults: cases.map(([value, status]) => ({ ancestorTitles: [], title: `[INV-01] caps ${value}`, status })),
    }],
  }),
};

type Form = typeof PYTEST | typeof VITEST;
const forms = [["pytest JUnit", PYTEST], ["Vitest/Jest JSON (.each)", VITEST]] as const;

/** A repository with the registry, the form's test file and the named reports; runs `check` on the built CLI. */
function setup(form: Form, reports: Record<string, [string, "passed" | "failed"][]>) {
  const root = mkdtempSync(join(tmpdir(), "invariantly-conflict-"));
  directories.push(root);
  writeFileSync(join(root, "invariants.yaml"), REGISTRY);
  writeFileSync(join(root, form.file), form.source);
  const names = Object.keys(reports).map((name) => `${name}.${form.ext}`);
  for (const [name, cases] of Object.entries(reports)) writeFileSync(join(root, `${name}.${form.ext}`), form.report(cases));
  const args = [...names.flatMap((name) => ["--report", name]), "--require-execution"];
  const run = (...extra: string[]) => spawnSync(process.execPath, [bin, "check", ...args, ...extra], { cwd: root, encoding: "utf8", timeout: 10_000 });
  return { names, text: run(), json: run("--json") };
}

/** Every `report-test-conflict` warning of a `--json` run. */
const conflicts = (stdout: string) =>
  (JSON.parse(stdout) as { warnings: { code: string; message: string }[] }).warnings.filter(({ code }) => code === "report-test-conflict");

describe("report-test-conflict across reports (unchanged wording)", () => {
  it.each(forms)("[INV-07] [INV-08] names the passing report and the failing report (%s)", (_label, form) => {
    const { names: [failing, passing], text, json } = setup(form, { a: [["4", "failed"]], b: [["2", "passed"]] });
    const message = `INV-01: linked test passed in ${passing} but failed in ${failing}: ${form.ref}`;
    expect(text.status, text.stderr).toBe(0);
    expect(text.stderr).toContain(`⚠ ${message}\n`);
    expect(text.stdout).toContain("Executed: 1 of 1 linked rules; 0 not executed; 0 not covered by a report (2 reports, ");
    expect(text.stdout).toContain("Execution: required; every linked rule covered by a report\n");
    expect(text.stdout).toContain("Provenance: not checked for 2 reports (no manifest; see invariantly stamp)\n");
    expect(json.status, json.stderr).toBe(0);
    expect(conflicts(json.stdout)).toEqual([{ code: "report-test-conflict", message, path: form.file, line: form.line }]);
    const action = render({ stdout: json.stdout, stderr: "", exit: 0, base: undefined, version });
    expect(action.exit).toBe(0);
    expect(action.summary).toContain(`- \`report-test-conflict\` \`${form.file}:${form.line}\` INV-01: linked test passed in ${passing} but failed in ${failing}: `);
    expect(action.log).toContain(`  ⚠ report-test-conflict  ${form.file}:${form.line}  ${message}`);
  });
});
