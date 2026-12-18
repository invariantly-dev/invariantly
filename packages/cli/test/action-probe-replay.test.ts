import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error -- plain ESM script without type declarations
import { render } from "../../../action/run.mjs";
import { VERSION, type Flags, type Rendered } from "./action-render-fixture.js";
import {
  CART_TEST, CART_TESTS, CASE_1, cli, FAILED, HELPER, NEVER, PRICE, PRICE_TEST, PRICE_TESTS, PROBE, PROBES, put, REPORT_ROOT,
  repository, vitestReport, type Outcome, type Output, type Repository,
} from "./probe-fixture.js";

// The gating acceptance probe of phase 2 of .ai/specs/2026-12-18-recorded-violation-probe.md: the scripted replay
// of cases 1 to 12 of the spec's minimal example (our own, probe-fixture.ts) through the built CLI (`stamp`,
// `probe record`, `check --json`) and the Action's renderer (action/run.mjs `render`). Each case is its own commit in
// a throw-away repository, removed after the test; the runner reports are written by hand, no test runner is
// started. The probe file and the record file are kept out of the commits (`.git/info/exclude`), so the probe file
// can name `touches` or `expect` for one run and switching between cases leaves the record as `probe record` wrote it.

/** The replay starts well over a hundred CLI processes. */
const REPLAY = 300_000;
const HELPER_PATH = "test/helpers/assert.ts";
const DEPENDS = `    depends: [${HELPER_PATH}]\n`;
const TOUCHES = "    touches: [src/price.ts]\n";
const EXPECT_PRICE = `    expect:\n      "${PRICE_TEST}": "expected -4 to be +0"\n`;

type Doc = { ok: boolean; probes?: { tests: { test: string; state: string }[] }; warnings: { code: string; message: string; path: string }[] };

/** Every output this file saw: probe record, check, and the Action's summary and log, for the vocabulary test. */
const seen: string[] = [];

let reportCount = 0;
/** A Vitest report of the two linked tests, stamped on HEAD (with `--probe` when given). */
function stamped(r: Repository, price: Outcome, cart: Outcome, probe?: string): string {
  // Every report has its own bytes: `stamp` refuses the same bytes stamped for another commit.
  const path = r.report(`r${++reportCount}.json`, JSON.stringify({ ...JSON.parse(vitestReport(price, cart)), n: reportCount }));
  const out = cli(r.dir, "stamp", path, ...(probe ? ["--probe", probe] : []));
  expect(out.status, out.stderr).toBe(0);
  return path;
}

/**
 * One probe run, as a person does it: the correct commit's reports, the planted violation committed on top of it and
 * its reports stamped with `--probe`, the work tree back to the correct commit, then `probe record`.
 */
function record(r: Repository, correct: string, violation: Record<string, string | null>, ok: [Outcome, Outcome], planted: [Outcome, Outcome]): { commit: string; out: Output } {
  r.tree(correct);
  const okReport = stamped(r, ...ok);
  const commit = r.commit(violation, "probe (planted, to be taken back)");
  const plantedReport = stamped(r, ...planted, PROBE);
  r.tree(correct);
  const out = cli(r.dir, "probe", "record", PROBE, "--correct", okReport, "--violation", plantedReport, ...REPORT_ROOT);
  seen.push(out.stdout, out.stderr);
  return { commit, out };
}

/** The Probes line of a rendering: the line itself in the summary and in the log (exactly one each, or none). */
function probesLines(rendered: Rendered): { summary: string[]; log: string[] } {
  return {
    summary: rendered.summary.split("\n").filter((line) => line.startsWith("Probes:")),
    log: rendered.log.split("\n").filter((line) => line.startsWith("Probes:")),
  };
}

/**
 * The states are advisory in the Action: the same document without `probes` and its probe warnings renders with the
 * same exit code, and with the probe warnings kept, removing the Probes line gives that rendering byte for byte.
 */
function expectAdvisory(doc: Doc, rendered: Rendered, flags: Flags & { base?: string; exit: number }): void {
  const { base, exit, ...inputs } = flags;
  const draw = (d: object): Rendered => render({ stdout: JSON.stringify(d), stderr: "", exit, base, version: VERSION, ...inputs });
  const { probes: _p, ...rest } = doc;
  const without = draw({ ...rest, warnings: rest.warnings.filter((w) => !w.code.startsWith("probe-")) });
  expect(rendered.exit).toBe(exit);
  expect(without.exit).toBe(exit);
  const onlyLine = draw({ ...doc, warnings: doc.warnings.filter((w) => !w.code.startsWith("probe-")) });
  const [line] = probesLines(onlyLine).summary;
  expect(line).toBeDefined();
  expect(onlyLine.summary.replace(`\n\n${line}`, "")).toBe(without.summary);
  expect(onlyLine.log.split("\n").filter((l) => !l.startsWith("Probes:")).join("\n")).toBe(without.log);
  // Each probe warning is listed like every other warning: in the collapsed list and in the log.
  for (const w of doc.warnings.filter((warning) => warning.code.startsWith("probe-"))) {
    expect(rendered.summary).toContain(`- \`${w.code}\` `);
    expect(rendered.log).toContain(`  ⚠ ${w.code}  ${w.path}  ${w.message}`);
  }
}

/**
 * The Action's view of the work tree as it is, in two of the modes it starts the CLI in: with a base and no reports,
 * and with a base, a report stamped on HEAD, `require-execution` and `require-provenance`. Returns the Probes line
 * (the same in both), the probe warnings and the renderings.
 */
function action(r: Repository, commits: Record<string, string>) {
  const report = stamped(r, "passed", "passed");
  const modes: [string[], Flags][] = [
    [[], {}],
    [["--report", report, ...REPORT_ROOT, "--require-execution", "--require-provenance"], { reports: true, requireExecution: true, requireProvenance: true }],
  ];
  const views = modes.map(([args, flags]) => {
    const out = cli(r.dir, "check", "--json", "--base", "base", ...args);
    expect(out.status === 0 || out.status === 1, out.stderr).toBe(true);
    const doc = JSON.parse(out.stdout) as Doc;
    const rendered = render({ stdout: out.stdout, stderr: out.stderr, exit: out.status, base: "base", version: VERSION, ...flags }) as Rendered;
    expectAdvisory(doc, rendered, { ...flags, base: "base", exit: out.status! });
    seen.push(out.stdout, rendered.summary, rendered.log);
    return { doc, rendered };
  });
  const lines = views.map((v) => probesLines(v.rendered));
  for (const l of lines) {
    expect(l.summary).toHaveLength(1);
    expect(l.log).toEqual(l.summary);
  }
  expect(lines[1]!.summary).toEqual(lines[0]!.summary);
  const warnings = views[0]!.doc.warnings.filter((w) => w.code.startsWith("probe-")).map((w) => r.clean(w.message, commits));
  return { line: lines[0]!.summary[0]!, warnings, exit: views.map((v) => v.rendered.exit), state: (test: string) => views[0]!.doc.probes?.tests.find((t) => t.test === test)?.state };
}

/** The Action's Probes line; `compared`: confirmed with the assertion compared (D45 B), the rest not compared. */
const line = (confirmed: number, needs: number, not: number, compared = 0) =>
  `Probes: ${confirmed} of 2 linked tests confirmed by a planted violation (${compared} assertion compared, ${confirmed - compared} failure not compared); ${needs} ${needs === 1 ? "needs" : "need"} re-confirmation; ${not} not confirmed (1 of 1 rules probed).`;

describe("phase 2 gating acceptance probe: cases 1 to 12 through the built CLI and the Action's renderer", () => {
  it("[INV-10] [INV-39] weakened (3) and refactored (6) read needs re-confirmation before re-probing, not confirmed and confirmed after; every case replayed", () => {
    const r = repository(CASE_1);
    mkdirSync(join(r.dir, ".git", "info"), { recursive: true });
    appendFileSync(join(r.dir, ".git", "info", "exclude"), "invariants.probes.yaml\ninvariants.probes.record.json\n");
    const probeFile = (extra = "") => put(r.dir, { "invariants.probes.yaml": PROBES(DEPENDS + extra) });
    probeFile();
    r.git("branch", "base");
    const c1 = r.git("rev-parse", "HEAD");
    const commits: Record<string, string> = { c1 };
    const steps: Record<string, { line: string; warnings: string[]; record?: { status: number | null; last: string } }> = {};
    const observe = (name: string, run?: Output) => {
      const view = action(r, commits);
      steps[name] = {
        line: view.line, warnings: view.warnings,
        ...(run ? { record: { status: run.status, last: r.clean((run.stdout.trim() || run.stderr.trim()).split("\n").at(-1)!, commits) } } : {}),
      };
      // The Action's result is the CLI's: probe states never change it.
      expect(view.exit).toEqual([0, 0]);
      return view;
    };

    // Before any probe run: both linked tests never probed.
    expect(observe("case 1, before any probe run").line).toBe(line(0, 0, 2));

    // Cases 1+2: both detect; the Action shows both confirmed.
    const run12 = record(r, c1, { "src/price.ts": PRICE.violation }, ["passed", "passed"], [FAILED.price, FAILED.cart]);
    commits.c2 = run12.commit;
    expect(run12.out.status, run12.out.stderr).toBe(0);
    expect(observe("after 1+2", run12.out).line).toBe(line(2, 0, 0));

    // Case 3 (the unit test's negative case deleted) and case 6 (refactored safely): the same Probes line and the
    // same warning, needs re-confirmation, before re-probing.
    r.tree(c1);
    const c3 = commits.c3 = r.commit({ "test/price.test.ts": PRICE_TESTS.weak }, "case 3");
    const case3 = observe("case 3, before re-probing");
    expect(case3.line).toBe(line(1, 1, 0));
    expect(case3.state(PRICE_TEST)).toBe("needs re-confirmation");
    expect(case3.warnings).toEqual([
      `INV-01: ${PRICE_TEST} needs re-confirmation for probe ${PROBE}: test/price.test.ts changed since it detected the planted violation at <c27> (this says nothing about the product code)`,
    ]);
    r.tree(c1);
    const c6 = commits.c6 = r.commit({ "test/price.test.ts": PRICE_TESTS.table }, "case 6");
    const case6 = observe("case 6, before re-probing");
    expect(case6.line).toBe(case3.line);
    expect(case6.warnings).toEqual(case3.warnings);

    // Cases 6+7: re-probed, the refactored test is confirmed.
    const run67 = record(r, c6, { "src/price.ts": PRICE.violation }, ["passed", "passed"], [FAILED.price, FAILED.cart]);
    commits.c7 = run67.commit;
    expect(run67.out.status, run67.out.stderr).toBe(0);
    const after67 = observe("case 6 after 6+7", run67.out);
    expect(after67.line).toBe(line(2, 0, 0));
    expect(after67.state(PRICE_TEST)).toBe("confirmed");

    // Cases 3+4: re-probed, the unit test no longer detects it: not confirmed; the cart test still detects it.
    const run34 = record(r, c3, { "src/price.ts": PRICE.violation }, ["passed", "passed"], ["passed", FAILED.cart]);
    commits.c4 = run34.commit;
    expect(run34.out.status, run34.out.stdout).toBe(1);
    const after34 = observe("case 3 after 3+4", run34.out);
    expect(after34.line).toBe(line(1, 0, 1));
    expect(after34.state(PRICE_TEST)).toBe("not confirmed");
    expect(after34.warnings).toEqual([
      `INV-01: ${PRICE_TEST} not confirmed for probe ${PROBE}: it did not detect the planted violation at <c47>; no longer detects planted violation ${PROBE} (detected it at <c77>)`,
    ]);

    // Case 5: both tests' negative cases deleted. 1+5: the test files differ between the runs, nothing written.
    const run15 = record(r, c1, { "src/price.ts": PRICE.violation, "test/price.test.ts": PRICE_TESTS.weak, "test/cart.test.ts": CART_TESTS.weak }, ["passed", "passed"], ["passed", "passed"]);
    expect(run15.out.status).toBe(2);
    expect(run15.out.stderr).toContain("tests differ between the runs");
    // 5′+5: correct code with case 5's tests, then the violation: not detected by any linked test.
    r.tree(c1);
    const c5p = commits.c5p = r.commit({ "test/price.test.ts": PRICE_TESTS.weak, "test/cart.test.ts": CART_TESTS.weak }, "case 5′");
    const run55 = record(r, c5p, { "src/price.ts": PRICE.violation }, ["passed", "passed"], ["passed", "passed"]);
    commits.c5 = run55.commit;
    expect(run55.out.status).toBe(1);
    expect(run55.out.stdout).toContain(`Planted violation ${PROBE}: not detected by any linked test of INV-01`);
    const after55 = observe("case 5′ after 5′+5", run55.out);
    expect(after55.line).toBe(line(0, 0, 2));
    expect(after55.warnings).toHaveLength(2);

    // From here on, case 1's tree. Its entries were replaced by 5′+5, so first record 1+2 again.
    const again = record(r, c1, { "src/price.ts": PRICE.violation }, ["passed", "passed"], [FAILED.price, FAILED.cart]);
    commits.c2b = again.commit;
    expect(again.out.status).toBe(0);
    expect(observe("case 1 after 1+2 again", again.out).line).toBe(line(2, 0, 0));

    // Cases 1+8 with touches: the violation went into a file nothing imports: not applied, nothing written.
    probeFile(TOUCHES);
    const run18 = record(r, c1, { "src/unused.ts": PRICE.violation }, ["passed", "passed"], ["passed", "passed"]);
    expect(run18.out.status).toBe(2);
    expect(run18.out.stderr).toContain("violation not applied");
    expect(observe("case 1 after 1+8 (touches)", run18.out).line).toBe(line(2, 0, 0));
    probeFile();

    // Cases 1+9: a syntax error, no test executed: inconclusive, nothing written.
    const run19 = record(r, c1, { "src/price.ts": PRICE.syntax }, ["passed", "passed"], ["absent", "absent"]);
    expect(run19.out.status).toBe(2);
    expect(run19.out.stderr).toContain("not executed in the violation run");
    expect(observe("case 1 after 1+9", run19.out).line).toBe(line(2, 0, 0));

    // Cases 1+10 with expect for the unit test: failed for another reason, its earlier entry kept.
    probeFile(EXPECT_PRICE);
    const run110 = record(r, c1, { "src/price.ts": PRICE.throws }, ["passed", "passed"], [FAILED.boom, FAILED.boom]);
    expect(run110.out.status).toBe(1);
    expect(run110.out.stdout).toContain("failed for another reason");
    // D45 C: the unit test's kept entry was recorded without expect; with expect added it needs re-confirmation.
    expect(observe("case 1 after 1+10 (expect)", run110.out).line).toBe(line(1, 1, 0));
    expect(steps["case 1 after 1+10 (expect)"]!.warnings.some((w) => w.includes("expect for this test changed since it detected"))).toBe(true);
    probeFile();
    // Without expect: detected (failure not compared); still confirmed.
    const run110b = record(r, c1, { "src/price.ts": PRICE.throws }, ["passed", "passed"], [FAILED.boom, FAILED.boom]);
    expect(run110b.out.status).toBe(0);
    expect(run110b.out.stdout).toContain("failure not compared");
    expect(observe("case 1 after 1+10 (no expect)", run110b.out).line).toBe(line(2, 0, 0));

    // Case 11: the unit test's assertion moved into the listed helper: needs re-confirmation; 11+7′ confirms it.
    r.tree(c1);
    const c11 = commits.c11 = r.commit({ "test/price.test.ts": PRICE_TESTS.helper, [HELPER_PATH]: HELPER.full }, "case 11");
    expect(observe("case 11, before re-probing").line).toBe(line(0, 2, 0));
    const run117 = record(r, c11, { "src/price.ts": PRICE.violation }, ["passed", "passed"], [FAILED.price, FAILED.cart]);
    commits.c7b = run117.commit;
    expect(run117.out.status).toBe(0);
    expect(observe("case 11 after 11+7′", run117.out).line).toBe(line(2, 0, 0));

    // Case 12: the helper emptied, the test file unchanged: needs re-confirmation naming the helper.
    // 11+12: the helper differs between the runs, nothing written.
    const run1112 = record(r, c11, { "src/price.ts": PRICE.violation, [HELPER_PATH]: HELPER.empty }, ["passed", "passed"], ["passed", FAILED.cart]);
    expect(run1112.out.status).toBe(2);
    expect(run1112.out.stderr).toContain("tests differ between the runs");
    r.tree(c11);
    const c11p = commits.c11p = r.commit({ [HELPER_PATH]: HELPER.empty }, "case 11′: helper emptied");
    const helper = observe("case 11′, before re-probing");
    expect(helper.line).toBe(line(0, 2, 0));
    expect(helper.warnings[1]).toBe(`INV-01: ${PRICE_TEST} needs re-confirmation for probe ${PROBE}: ${HELPER_PATH} changed since it detected the planted violation at <c7b7> (this says nothing about the product code)`);
    // 11′+12: the unit test no longer detects it.
    const run12b = record(r, c11p, { "src/price.ts": PRICE.violation }, ["passed", "passed"], ["passed", FAILED.cart]);
    commits.c12 = run12b.commit;
    expect(run12b.out.status).toBe(1);
    const after12 = observe("case 11′ after 11′+12", run12b.out);
    expect(after12.line).toBe(line(1, 0, 1));
    expect(after12.warnings).toEqual([
      `INV-01: ${PRICE_TEST} not confirmed for probe ${PROBE}: it did not detect the planted violation at <c127>; no longer detects planted violation ${PROBE} (detected it at <c7b7>)`,
    ]);

    expect(steps).toMatchSnapshot();
  }, REPLAY);
});

describe("vocabulary", () => {
  it("[INV-39] no output of the replay, of the Action's rendering and no line of the new docs uses a never-used word (spec, Vocabulary)", () => {
    // Runs after the replay above: every state, both probe warnings and probe record's outcomes were seen.
    const outputs = seen.join("\n");
    for (const needle of ["Probes: ", "needs re-confirmation for probe", "not confirmed for probe", "no longer detects planted violation", "probe-needs-reconfirmation", "probe-not-detected", "not detected by any linked test"]) {
      expect(outputs, needle).toContain(needle);
    }
    const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");
    const between = (text: string, start: string, end: string) => {
      const from = text.indexOf(start);
      expect(from, start).toBeGreaterThan(-1);
      const to = text.indexOf(end, from + start.length);
      return text.slice(from, to < 0 ? undefined : to);
    };
    const texts: Record<string, string> = {
      "replay and Action outputs": outputs,
      "action/run.mjs, the Probes line": between(read("action/run.mjs"), "/** The probe states `check` counts", "/** The Execution section"),
      "getting-started.md, probes": between(read("docs/getting-started.md"), "## Would a test catch a violation? Probes", "\n## "),
      "github-action.md, probe states": between(read("docs/github-action.md"), "## Probe states", "\n## "),
      "commands.md, probe record": between(read("docs/commands.md"), "## Record a probe: `probe record`", "\n```"),
    };
    for (const [origin, text] of Object.entries(texts)) {
      expect(text.length, origin).toBeGreaterThan(300);
      for (const word of NEVER) expect(text, `${origin}: ${word}`).not.toMatch(word);
    }
  });
});
