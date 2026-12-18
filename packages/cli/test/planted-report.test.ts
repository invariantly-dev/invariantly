import { appendFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cli, put, readManifest, repository, sidecar, SLOW, type Output, type Repository } from "./report-directory-fixture.js";
import { checks, FILES, manifestText, pytestRun, reportArgs, REPORTS, RUN, vitestRun } from "./planted-report-fixture.js";

// A report of a planted violation given to `check --report` (.ai/specs/2026-12-18-recorded-violation-probe.md,
// phase 1a, step 3; owner decision D44, Q7). A report whose manifest names a probe (`stamp --probe`) gets the
// status `planted`, decided before anything is compared; its entries are dropped before matching, so it is never
// counted as evidence and its failing tests give no `linked test failed in a report` warning; one `report-planted`
// warning names it; `--require-provenance` refuses it with exit 2. Reports stamped without `--probe` keep the output
// of 0.0.20 byte for byte: planted-report-golden.test.ts.

const PROBE = "INV-01-no-clamp";

/** The spec's vocabulary table: words never used for a probe run, an edited test or a later probe run. */
const NEVER = [/\bregression/i, /\bfault/i, /\bbugs?\b/i, /failure of the product/i, /\bverified\b/i, /\battest/i, /\bcertifi/i,
  /\bproven\b/i, /\bweakened\b/i, /protection lost/i, /\bbroken\b/i, /violation reproduced/i];

const KINDS = [
  { name: "pytest JUnit", reports: ["reports/violation.xml"], roots: [] as string[] },
  { name: "Vitest JSON", reports: ["reports/violation.json"], roots: ["--report-root", "/w"] },
  { name: "pytest JUnit and Vitest JSON", reports: ["reports/violation.json", "reports/violation.xml"], roots: ["--report-root", "/w"] },
];

/** A repository with the violation run's reports stamped with `--probe`. */
function planted(reports: string[]): Repository {
  const r = repository(FILES);
  put(r.dir, REPORTS("violation"));
  const run = cli(r.dir, "stamp", ...reports, ...RUN, "--probe", PROBE);
  expect(run.status, run.stderr).toBe(0);
  return r;
}

const args = (reports: string[], roots: string[]) => [...reports.flatMap((report) => ["--report", report]), ...roots];
const json = (output: Output) => JSON.parse(output.stdout) as {
  ok: boolean; warnings: { code: string; message: string; path?: string }[];
  reports: { path: string; entries: number; matched: number; families: string[]; provenance: Record<string, unknown> }[];
  ruleFacts: { id: string; executed: string | null }[]; notCovered: { id: string; reasons: string[] }[];
};
const lines = (text: string, pattern: RegExp) => text.split("\n").filter((line) => pattern.test(line));

describe("check --report with a report of a planted violation", () => {
  it.each(KINDS)("[INV-36] acceptance with $name: not covered, one report-planted warning each, no linked test failed; strict exit 2 naming the probe", ({ reports, roots }) => {
    const r = planted(reports);
    const base = ["check", ...args(reports, roots), ...RUN];

    const required = cli(r.dir, ...base, "--require-execution");
    expect(required.status, required.stderr).toBe(1);
    expect(required.stderr).toContain("✖ INV-01: linked but not covered by a report: ");
    expect(lines(required.stderr, /report-planted|report of planted violation/)).toEqual(reports.map((report) =>
      `⚠ ${report}: report of planted violation ${PROBE} (stamped with --probe); not counted as evidence; its failing tests are expected`));
    expect(required.stderr + required.stdout).not.toContain("linked test failed");
    expect(required.stderr).toContain("Executed: 0 of 1 linked rules; 0 not executed; 1 not covered by a report");

    const doc = json(cli(r.dir, ...base, "--require-execution", "--json"));
    expect(doc.ok).toBe(false);
    expect(doc.notCovered).toEqual([{ id: "INV-01", path: "/rules/0", reasons: ["no-report-for-family"] }]);
    expect(doc.ruleFacts).toEqual([{ id: "INV-01", path: "/rules/0", linked: true, executed: "unknown" }]);
    expect(doc.warnings.filter((w) => w.code === "report-planted").map((w) => w.path)).toEqual(reports);
    expect(doc.warnings.map((w) => w.code)).not.toContain("report-test-failed");
    for (const report of doc.reports) {
      expect(report.provenance).toMatchObject({ status: "planted", probe: PROBE, commit: r.head, reasons: [], olderThanCommit: null });
      expect(report).toMatchObject({ families: [], matched: 0, ambiguous: 0 });
    }

    // Strict: refused before anything is checked, naming the probe; nothing on stdout, no --json document.
    for (const extra of [[], ["--json"], ["--require-execution"]]) {
      const strict = cli(r.dir, ...base, "--require-provenance", ...extra);
      expect(strict.status).toBe(2);
      expect(strict.stdout).toBe("");
      expect(strict.stderr.trim().split("\n")).toEqual([
        `✖ --require-provenance: ${reports.length} of ${reports.length} ${reports.length === 1 ? "report" : "reports"} refused; nothing was checked`,
        ...reports.map((report) => `${report}: planted violation ${PROBE}: a probe report is not evidence for this commit`),
      ]);
    }
  }, SLOW);

  it.each(KINDS)("[INV-36] advisory with $name: the exit code is that of a check without the report", ({ reports, roots }) => {
    const r = planted(reports);
    const without = cli(r.dir, "check");
    const advisory = cli(r.dir, "check", ...args(reports, roots), ...RUN);
    expect(advisory.status).toBe(without.status);
    expect(advisory.status).toBe(0);
    expect(advisory.stderr).not.toContain("linked test failed");
    expect(advisory.stdout).toContain(`Provenance: 0 of ${reports.length} reports match this commit (${r.head.slice(0, 7)}) and run (123 attempt 1); ${reports.length} ${reports.length === 1 ? "report" : "reports"} of a planted violation, not counted`);
  }, SLOW);

  it("[INV-36] the full output of a planted run (pytest JUnit and Vitest JSON; advisory and strict, text and --json)", () => {
    const r = planted(["reports/violation.json", "reports/violation.xml"]);
    expect({
      manifest: manifestText(r, "reports/violation.json"),
      checks: checks(r, reportArgs("violation")),
    }).toMatchSnapshot();
  }, SLOW);

  it("[INV-36] a correct run's report next to a planted one: only the correct run counts", () => {
    const r = planted(["reports/violation.json", "reports/violation.xml"]);
    put(r.dir, REPORTS("ok"));
    expect(cli(r.dir, "stamp", "reports/ok.json", "reports/ok.xml", ...RUN).status).toBe(0);
    const both = ["check", ...args(["reports/ok.json", "reports/ok.xml", "reports/violation.json", "reports/violation.xml"], ["--report-root", "/w"]), ...RUN, "--require-execution"];
    const advisory = cli(r.dir, ...both);
    expect(advisory.status, advisory.stderr).toBe(0);
    expect(advisory.stderr).not.toContain("linked test failed");
    expect(lines(advisory.stderr, /report of planted violation/)).toHaveLength(2);
    expect(advisory.stdout).toContain("Executed: 1 of 1 linked rules; 0 not executed; 0 not covered by a report (4 reports, 12 entries, 6 matched)");
    // The correct run alone gives the same evidence.
    const alone = json(cli(r.dir, "check", ...reportArgs("ok"), ...RUN, "--require-execution", "--json"));
    expect(json(cli(r.dir, ...both, "--json")).ruleFacts).toEqual(alone.ruleFacts);
    // Strict refuses the planted reports and so the whole run.
    expect(cli(r.dir, ...both, "--require-provenance").status).toBe(2);
  }, SLOW);

  it("[INV-36] planted is decided first: another HEAD, another run, a changed report and another directory are not compared", () => {
    const r = planted(["reports/violation.json"]);
    // After the revert, HEAD is another commit; the report was also regenerated and the run differs.
    r.git("commit", "-q", "--allow-empty", "-m", "revert the probe");
    appendFileSync(`${r.dir}/reports/violation.json`, "\n");
    const manifest = readManifest(r.dir, "reports/violation.json");
    writeFileSync(sidecar(r.dir, "reports/violation.json"), `${JSON.stringify({ ...manifest, directory: "elsewhere" }, null, 2)}\n`);
    const doc = json(cli(r.dir, "check", "--report", "reports/violation.json", "--report-root", "/w", "--run-id", "999", "--json"));
    expect(doc.reports[0]!.provenance).toMatchObject({ status: "planted", probe: PROBE, reasons: [], olderThanCommit: null });
    expect(doc.warnings.map((w) => w.code)).toEqual(["report-planted"]);
    const strict = cli(r.dir, "check", "--report", "reports/violation.json", "--report-root", "/w", "--require-provenance");
    expect(strict.status).toBe(2);
    expect(strict.stderr).toContain(`reports/violation.json: planted violation ${PROBE}: a probe report is not evidence for this commit`);
    expect(strict.stderr).not.toMatch(/mismatch|≠/);
  }, SLOW);

  it("[INV-36] a planted report is dropped before matching: no exit 2 for unmapped entries, no report-empty, no runs-differ", () => {
    const r = planted(["reports/violation.json"]);
    // Without --report-root, no entry of the Vitest report maps to a scanned test file: exit 2 for an ordinary report.
    put(r.dir, { "reports/plain.json": vitestRun(true) });
    expect(cli(r.dir, "stamp", "reports/plain.json", "--run-id", "7").status).toBe(0);
    expect(cli(r.dir, "check", "--report", "reports/plain.json").status).toBe(2);
    const unmapped = cli(r.dir, "check", "--report", "reports/violation.json");
    expect(unmapped.status, unmapped.stderr).toBe(0);
    expect(unmapped.stderr).not.toContain("none maps to a scanned test file");
    // An empty planted report: no `report-empty` warning.
    put(r.dir, { "reports/empty.xml": '<?xml version="1.0" encoding="utf-8"?>\n<testsuites><testsuite name="pytest" tests="0" timestamp="2026-12-17T11:00:00.000000+00:00"/></testsuites>\n' });
    expect(cli(r.dir, "stamp", "reports/empty.xml", "--run-id", "8", "--probe", PROBE).status).toBe(0);
    const codes = json(cli(r.dir, "check", "--report", "reports/empty.xml", "--report", "reports/violation.json", "--report-root", "/w", "--json"))
      .warnings.map((w) => w.code);
    // Two planted reports stamped in different runs (123 and 8) are no evidence, so their runs are not compared.
    expect(codes).toEqual(["report-planted", "report-planted"]);
  }, SLOW);

  it("[INV-36] an empty planted report with an invalid registry: no report-empty (an empty unplanted report keeps it)", () => {
    const EMPTY = '<?xml version="1.0" encoding="utf-8"?>\n<testsuites><testsuite name="pytest" tests="0" timestamp="2026-12-17T11:00:00.000000+00:00"/></testsuites>\n';
    // A rule without its required statement, source and rationale: the registry is invalid.
    const invalid = { ...FILES, "invariants.yaml": "version: 0\nrules:\n  - id: INV-01\n" };
    const codes = (probe: string[]) => {
      const r = repository(invalid);
      put(r.dir, { "reports/empty.xml": EMPTY });
      const stamp = cli(r.dir, "stamp", "reports/empty.xml", ...probe);
      expect(stamp.status, stamp.stderr).toBe(0);
      const check = cli(r.dir, "check", "--report", "reports/empty.xml", "--json");
      expect(check.status, check.stderr).toBe(1);
      const doc = json(check);
      expect(doc.ok).toBe(false);
      return doc.warnings.filter((w) => w.path === "reports/empty.xml").map((w) => w.code);
    };
    expect(codes(["--probe", PROBE])).not.toContain("report-empty");
    // Control: the same empty report stamped without --probe.
    expect(codes([])).toContain("report-empty");
  }, SLOW);

  it("[INV-36] a planted-only report with no run identity: the Provenance line has no `run not compared` (an unplanted one has)", () => {
    const provenance = (probe: string[]) => {
      const r = repository(FILES);
      put(r.dir, REPORTS("violation"));
      const stamp = cli(r.dir, "stamp", "reports/violation.xml", ...probe);
      expect(stamp.status, stamp.stderr).toBe(0);
      const line = lines(cli(r.dir, "check", "--report", "reports/violation.xml").stdout, /^Provenance: /);
      expect(line).toHaveLength(1);
      return line[0]!;
    };
    const plantedLine = provenance(["--probe", PROBE]);
    expect(plantedLine).toContain("1 report of a planted violation, not counted");
    expect(plantedLine).not.toContain("run not compared");
    // Control: the same report stamped without --probe and without a run identity.
    expect(provenance([])).toMatch(/; run not compared$/);
  }, SLOW);

  it("[INV-36] a manifest whose probe is not a probe id is malformed: a mismatch, as for any unusable manifest", () => {
    const r = repository(FILES);
    put(r.dir, REPORTS("violation"));
    expect(cli(r.dir, "stamp", "reports/violation.xml", ...RUN).status).toBe(0);
    const manifest = readManifest(r.dir, "reports/violation.xml");
    for (const probe of [null, 7, "", "a/b", "x".repeat(65)]) {
      writeFileSync(sidecar(r.dir, "reports/violation.xml"), `${JSON.stringify({ ...manifest, probe }, null, 2)}\n`);
      const doc = json(cli(r.dir, "check", "--report", "reports/violation.xml", ...RUN, "--json"));
      expect(doc.reports[0]!.provenance, JSON.stringify(probe)).toMatchObject({ status: "mismatch", reasons: ["malformed manifest"] });
      expect(doc.warnings.find((w) => w.code === "report-provenance-mismatch")?.message).toContain("probe is not a probe id");
      expect(cli(r.dir, "check", "--report", "reports/violation.xml", ...RUN, "--require-provenance").status).toBe(2);
    }
  }, SLOW);

  it("[INV-36] uses only the spec's vocabulary: no never-used word in any output, and no planted or probe for an ordinary report", () => {
    const outputs: string[] = [];
    const keep = (output: Output) => { outputs.push(output.stdout, output.stderr); return output; };
    const r = repository(FILES);
    put(r.dir, { ...REPORTS("violation"), "reports/again.xml": pytestRun(true) });
    keep(cli(r.dir, "stamp", "reports/violation.json", "reports/violation.xml", ...RUN, "--probe", PROBE));
    keep(cli(r.dir, "stamp", "reports/violation.xml", "--probe", "other"));
    keep(cli(r.dir, "stamp", "reports/violation.xml"));
    keep(cli(r.dir, "stamp", "reports/again.xml", "--probe", "bad/id"));
    // Of the help, the stamp entry and its exit codes (the rest of the help is not this phase's).
    const help = cli(r.dir, "--help").stdout;
    outputs.push(help.slice(help.indexOf("  invariantly stamp"), help.indexOf("  invariantly --version")),
      help.slice(help.indexOf("  stamp     0"), help.indexOf("--json documents carry")));
    for (const output of Object.values(checks(r, reportArgs("violation")))) keep(output);
    outputs.push(manifestText(r, "reports/violation.json"));
    for (const text of outputs) for (const word of NEVER) expect(text, String(word)).not.toMatch(word);

    // A real failing test in a real report: the existing `linked test failed in a report`, never planted or probe.
    const plain = repository(FILES);
    put(plain.dir, REPORTS("violation"));
    const ordinary = [cli(plain.dir, "stamp", "reports/violation.json", "reports/violation.xml", ...RUN)];
    ordinary.push(...Object.values(checks(plain, reportArgs("violation"))));
    for (const output of ordinary) {
      expect(output.stdout + output.stderr).not.toMatch(/planted|probe/i);
      for (const word of NEVER) expect(output.stdout + output.stderr).not.toMatch(word);
    }
    expect(ordinary[1]!.stderr).toContain("linked test failed in a report");
  }, SLOW);
});
