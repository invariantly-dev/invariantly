import {
  appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { fingerprint, statementHash } from "../src/probe.js";
import {
  bin, CART_TEST, CASE_1, cli, FAILED, HELPER, NEVER, PRICE, PRICE_TEST, PRICE_TESTS, PROBE, PROBES, put, REGISTRY, REPORT_ROOT, repository,
  SLOW, vitestReport, type Outcome, type Output, type Repository,
} from "./probe-fixture.js";

// Phase 1c of .ai/specs/2026-12-18-recorded-violation-probe.md: probe states in `check`, replayed through the built
// CLI on our own minimal example (probe-fixture.ts). Each case is its own commit in a throw-away repository; the
// runner reports are written by hand and stamped with the built CLI; no test runner is started. The record file is
// kept out of the commits (`.git/info/exclude`), so switching between cases leaves it as `probe record` wrote it.

/** The replay starts many CLI processes. */
const REPLAY = 240_000;
const HELPER_PATH = "test/helpers/assert.ts";
const PROBE_FILE = PROBES(`    depends: [${HELPER_PATH}]\n`);

interface Doc {
  probes?: {
    file: string; recordFile: string;
    summary: {
      confirmed: number; needsReconfirmation: number; notConfirmed: number; rulesProbed: number; staleEntries: number;
      confirmedAssertionCompared: number; confirmedFailureNotCompared: number;
    };
    tests: { probe: string; rule: string; test: string; state: string; reason: string; changed: string[]; criteriaChanged: string[]; violationCommit: string | null }[];
  };
  warnings: { code: string; message: string; path: string }[];
}

function setup(files: Record<string, string> = {}): Repository {
  const r = repository({ ...CASE_1, "invariants.probes.yaml": PROBE_FILE, ...files });
  mkdirSync(join(r.dir, ".git", "info"), { recursive: true });
  appendFileSync(join(r.dir, ".git", "info", "exclude"), "invariants.probes.record.json\n");
  r.git("branch", "base");
  return r;
}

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
 * One probe run: `correct` is the correct commit; the violation is committed on top of it; the reports are stamped
 * on each; the work tree goes back to `correct`; then `probe record`. Returns the planted commit and the output.
 */
function record(r: Repository, correct: string, ok: [Outcome, Outcome], planted: [Outcome, Outcome]): { violation: string; out: Output } {
  r.tree(correct);
  const okReport = stamped(r, ...ok);
  const violation = r.commit({ "src/price.ts": PRICE.violation }, "probe (planted)");
  const plantedReport = stamped(r, ...planted, PROBE);
  r.tree(correct);
  return { violation, out: cli(r.dir, "probe", "record", PROBE, "--correct", okReport, "--violation", plantedReport, ...REPORT_ROOT) };
}

/** Every output of `check` these tests saw, for the vocabulary test at the end of this file. */
const outputs: string[] = [];

/** `check` in text and `--json` on the work tree as it is. */
function check(r: Repository, ...args: string[]): { text: Output; json: Output; doc: Doc } {
  const json = cli(r.dir, "check", ...args, "--json");
  const text = cli(r.dir, "check", ...args);
  outputs.push(text.stdout, text.stderr, json.stdout, json.stderr);
  return { text, json, doc: JSON.parse(json.stdout) as Doc };
}

const stateOf = (doc: Doc, test: string) => doc.probes?.tests.find((t) => t.test === test);
const probeWarnings = (doc: Doc) => doc.warnings.filter((w) => w.code.startsWith("probe-"));

/**
 * The states are advisory (Q6): in every mode, `check` with the probe file gives the exit code it gives without it,
 * and every line, field and warning that is not about probes is the same. HEAD must be the work tree's commit.
 */
function expectAdvisoryOnly(r: Repository): void {
  const report = stamped(r, "passed", "passed");
  const modes = [
    [], ["--base", "base"], ["--report", report, ...REPORT_ROOT], ["--report", report, ...REPORT_ROOT, "--require-execution"],
    ["--report", report, ...REPORT_ROOT, "--require-provenance"],
    ["--report", report, ...REPORT_ROOT, "--require-execution", "--require-provenance", "--base", "base"],
  ];
  const run = () => modes.map((args) => check(r, ...args));
  const withFile = run();
  const aside = join(r.root, "probes-aside.yaml");
  renameSync(join(r.dir, "invariants.probes.yaml"), aside);
  try {
    const without = run();
    withFile.forEach((w, index) => {
      const o = without[index]!;
      const label = modes[index]!.join(" ") || "(plain)";
      expect(w.text.status, label).toBe(o.text.status);
      expect(w.json.status, label).toBe(o.json.status);
      // Text: the probe lines removed, everything else byte for byte.
      const probeLines = new Set(probeWarnings(w.doc).map((warning) => `⚠ ${warning.message}`));
      const strip = (text: string) => text.split("\n").filter((line) => !probeLines.has(line) && !line.startsWith("Probes: ")).join("\n");
      expect(strip(w.text.stdout), label).toBe(o.text.stdout);
      expect(strip(w.text.stderr), label).toBe(o.text.stderr);
      // --json: the probes object and the probe warnings removed, everything else the same.
      expect(w.doc.probes, label).toBeDefined();
      expect(o.doc.probes, label).toBeUndefined();
      const { probes: _p, ...rest } = w.doc;
      expect({ ...rest, warnings: rest.warnings.filter((warning) => !warning.code.startsWith("probe-")) }, label).toEqual(o.doc);
      expect(w.json.stderr, label).toBe(o.json.stderr);
    });
  } finally {
    renameSync(aside, join(r.dir, "invariants.probes.yaml"));
  }
}

/** The declaration of a linked test in a test file's text: from its `it(` call to the end of the call. */
function declaration(text: string, test: string): string {
  const title = test.split("::")[1]!;
  const start = text.indexOf(`it("${title}"`);
  return start < 0 ? "" : text.slice(start, text.indexOf("\n});", start) + 4);
}

describe("probe states in check (phase 1c acceptance probe)", () => {
  it("[INV-39] [INV-23] the replay of the Phasing row: confirmed, needs re-confirmation, not confirmed, and the noise measure", () => {
    const r = setup();
    const c1 = r.git("rev-parse", "HEAD");
    const commits: Record<string, string> = { c1 };
    const view = (result: { text: Output; doc: Doc }) => ({
      status: result.text.status,
      stdout: r.clean(result.text.stdout, commits),
      stderr: r.clean(result.text.stderr, commits),
      probes: JSON.parse(r.clean(JSON.stringify(result.doc.probes ?? null), commits)),
      warnings: JSON.parse(r.clean(JSON.stringify(probeWarnings(result.doc)), commits)),
    });
    const seen: Record<string, unknown> = {};
    // The noise measure: every needs-re-confirmation state, by observation.
    const noise: { at: string; test: string; real: boolean }[] = [];
    const observe = (at: string) => {
      const result = check(r);
      seen[at] = view(result);
      expectAdvisoryOnly(r);
      const entries = readRecord(r);
      for (const t of result.doc.probes?.tests ?? []) {
        if (t.state !== "needs re-confirmation") continue;
        const entry = entries.find((e) => e.probe === t.probe && e.test === t.test)!;
        const file = t.test.split("::")[0]!;
        const then = r.git("show", `${entry.correct.commit}:${file}`);
        const now = r.git("show", `HEAD:${file}`);
        noise.push({ at, test: t.test, real: t.changed.includes(HELPER_PATH) || declaration(then, t.test) !== declaration(now, t.test) });
      }
      return result;
    };

    // Before any probe run: both linked tests never probed.
    let result = observe("before any probe run");
    expect(result.doc.probes!.tests.map((t) => [t.test, t.state, t.reason])).toEqual([
      [CART_TEST, "not confirmed", "never probed"], [PRICE_TEST, "not confirmed", "never probed"],
    ]);
    expect(probeWarnings(result.doc)).toEqual([]);

    // 1+2 recorded: both detected; then the tree as it is is confirmed for both.
    const run12 = record(r, c1, ["passed", "passed"], [FAILED.price, FAILED.cart]);
    commits.c2 = run12.violation;
    expect(run12.out.status, run12.out.stderr).toBe(0);
    result = observe("after 1+2");
    expect(result.doc.probes!.summary).toEqual({
      confirmed: 2, needsReconfirmation: 0, notConfirmed: 0, rulesProbed: 1, staleEntries: 0, confirmedAssertionCompared: 0, confirmedFailureNotCompared: 2,
    });
    expect(result.text.stdout).toContain("Probes: 2 of 2 linked tests confirmed by a planted violation (0 assertion compared, 2 failure not compared); 0 need re-confirmation; 0 not confirmed (1 probe, 1 of 1 rules probed)\n");
    expect(probeWarnings(result.doc)).toEqual([]);

    // Noise fixture: a neighbouring test added to test/price.test.ts; the linked declaration is untouched.
    r.tree(c1);
    commits.neighbour = r.commit({
      "test/price.test.ts": `${PRICE_TESTS.full}\nit("formats a price", () => {\n  expect(String(discounted(10, 3))).toBe("7");\n});\n`,
    }, "neighbouring test");
    result = observe("neighbouring test");
    expect(stateOf(result.doc, PRICE_TEST)).toMatchObject({ state: "needs re-confirmation", changed: ["test/price.test.ts"] });
    expect(stateOf(result.doc, CART_TEST)?.state).toBe("confirmed");

    // Case 3's tree (unit test weakened): needs re-confirmation for the unit test; exit unchanged.
    r.tree(c1);
    const c3 = commits.c3 = r.commit({ "test/price.test.ts": PRICE_TESTS.weak }, "case 3");
    const case3 = observe("case 3");
    expect(case3.text.status).toBe(0);
    const weakWarning = case3.text.stderr.split("\n").filter((line) => line.startsWith("⚠ INV-01"));
    expect(weakWarning).toEqual([
      `⚠ INV-01: ${PRICE_TEST} needs re-confirmation for probe ${PROBE}: test/price.test.ts changed since it detected the planted violation at ${commits.c2!.slice(0, 7)} (this says nothing about the product code)`,
    ]);
    expect(stateOf(case3.doc, CART_TEST)?.state).toBe("confirmed");

    // Case 6's tree (unit test refactored safely): the same text.
    r.tree(c1);
    const c6 = commits.c6 = r.commit({ "test/price.test.ts": PRICE_TESTS.table }, "case 6");
    const case6 = observe("case 6");
    expect(case6.text.stderr.split("\n").filter((line) => line.startsWith("⚠ INV-01"))).toEqual(weakWarning);
    expect(case6.text.stdout).toBe(case3.text.stdout);
    expect(case6.doc.probes).toEqual(case3.doc.probes);

    // Recording 6+7: confirmed.
    const run67 = record(r, c6, ["passed", "passed"], [FAILED.price, FAILED.cart]);
    commits.c7 = run67.violation;
    expect(run67.out.status, run67.out.stderr).toBe(0);
    result = observe("after 6+7");
    expect(result.doc.probes!.summary).toMatchObject({ confirmed: 2, needsReconfirmation: 0, notConfirmed: 0 });

    // Recording 3+4: the unit test is not confirmed (not detected); the cart test confirmed.
    const run34 = record(r, c3, ["passed", "passed"], ["passed", FAILED.cart]);
    commits.c4 = run34.violation;
    expect(run34.out.status, run34.out.stdout).toBe(1);
    result = observe("after 3+4");
    expect(stateOf(result.doc, PRICE_TEST)).toMatchObject({
      state: "not confirmed",
      reason: `not detected by probe ${PROBE}; no longer detects planted violation ${PROBE} (detected it at ${commits.c7!.slice(0, 7)})`,
      violationCommit: commits.c4,
    });
    expect(stateOf(result.doc, CART_TEST)?.state).toBe("confirmed");
    expect(probeWarnings(result.doc).map((w) => w.code)).toEqual(["probe-not-detected"]);
    expect(result.text.status).toBe(0);

    // Case 11 (the unit test's assertion moved into the listed helper), recorded with 7′ (case 11's tree with the
    // violation) as detected.
    r.tree(c1);
    const c11 = commits.c11 = r.commit({ "test/price.test.ts": PRICE_TESTS.helper, [HELPER_PATH]: HELPER.full }, "case 11");
    const run117 = record(r, c11, ["passed", "passed"], [FAILED.price, FAILED.cart]);
    commits.c7b = run117.violation;
    expect(run117.out.status, run117.out.stderr).toBe(0);
    result = observe("after 11+7′");
    expect(result.doc.probes!.summary).toMatchObject({ confirmed: 2, needsReconfirmation: 0, notConfirmed: 0 });

    // Emptying the listed helper: needs re-confirmation naming the helper (for every linked test: depends is
    // fingerprinted with each).
    r.tree(c11);
    const c11b = commits.c11b = r.commit({ [HELPER_PATH]: HELPER.empty }, "case 11′: helper emptied");
    result = observe("helper emptied");
    expect(stateOf(result.doc, PRICE_TEST)).toMatchObject({ state: "needs re-confirmation", changed: [HELPER_PATH] });
    expect(result.text.stderr).toContain(`⚠ INV-01: ${PRICE_TEST} needs re-confirmation for probe ${PROBE}: ${HELPER_PATH} changed since it detected the planted violation at ${commits.c7b!.slice(0, 7)} (this says nothing about the product code)`);

    // Recording 11′+12: not confirmed, with "no longer detects planted violation".
    const run1112 = record(r, c11b, ["passed", "passed"], ["passed", FAILED.cart]);
    commits.c12 = run1112.violation;
    expect(run1112.out.status, run1112.out.stdout).toBe(1);
    result = observe("after 11′+12");
    expect(stateOf(result.doc, PRICE_TEST)?.state).toBe("not confirmed");
    expect(result.text.stderr).toContain(`⚠ INV-01: ${PRICE_TEST} not confirmed for probe ${PROBE}: it did not detect the planted violation at ${commits.c12!.slice(0, 7)}; no longer detects planted violation ${PROBE} (detected it at ${commits.c7b!.slice(0, 7)})\n`);

    // The noise measure (spec, Risks: Over-reporting): needs-re-confirmation states for a linked test whose own
    // declaration did not change, against real changes (the declaration or a listed depends file changed).
    const unchanged = noise.filter((n) => !n.real);
    const real = noise.filter((n) => n.real);
    expect(unchanged.map((n) => n.at)).toEqual(["neighbouring test"]);
    // Real changes: cases 3 and 6 and the helper (3 changes); the helper's change gives a state for each of the two
    // linked tests, as `depends` is fingerprinted with every linked test of the rule (4 states).
    expect([...new Set(real.map((n) => n.at))]).toEqual(["case 3", "case 6", "helper emptied"]);
    expect(real).toHaveLength(4);
    expect(seen).toMatchSnapshot();
  }, REPLAY);
});

/** The record file's entries as `probe record` wrote them (none before the first run). */
function readRecord(r: Repository): { probe: string; test: string; correct: { commit: string } }[] {
  const path = join(r.dir, "invariants.probes.record.json");
  if (!existsSync(path)) return [];
  return (JSON.parse(readFileSync(path, "utf8")) as { entries: { probe: string; test: string; correct: { commit: string } }[] }).entries;
}

// ---------------------------------------------------------------------------------------------
// Edge cases (spec, Edge Cases & Failure Scenarios): never a crash, never another exit code.
// ---------------------------------------------------------------------------------------------

const sha = (text: string) => fingerprint(Buffer.from(text));
/** The criteria of a run against REGISTRY's INV-01 with no `expect` (owner decision D45). */
const CRITERIA = { statement: statementHash(REGISTRY.split("statement: ")[1]!.split("\n")[0]!), expect: null };

/** A record entry written by hand for the current tree: `detected` with the given fingerprint and today's criteria. */
function entry(test: string, print: Record<string, string | null>, extra: object = {}) {
  return {
    probe: PROBE, rule: "INV-01", test, outcome: "detected", assertion: "not compared", fingerprint: print,
    correct: { commit: "a".repeat(40), reports: ["b".repeat(64)] }, violation: { commit: "c".repeat(40), reports: ["d".repeat(64)] },
    criteria: CRITERIA, recordedAt: "2026-12-18T10:00:00.000Z", tool: "@invariantly/cli@0.0.0", ...extra,
  };
}
const recordText = (entries: object[]) => `${JSON.stringify({ invariantlyProbeRecord: 1, entries }, null, 2)}\n`;
const confirmedRecord = () => recordText([
  entry(CART_TEST, { "test/cart.test.ts": sha(CASE_1["test/cart.test.ts"]), [HELPER_PATH]: null }),
  entry(PRICE_TEST, { [HELPER_PATH]: null, "test/price.test.ts": sha(CASE_1["test/price.test.ts"]) }),
]);

describe("probe states in check: edge cases", () => {
  it("[INV-39] a hand-written record equal to the work tree is confirmed; no record file: never probed, no warning", () => {
    const r = setup();
    let { doc, text } = check(r);
    expect(doc.probes!.tests.map((t) => t.reason)).toEqual(["never probed", "never probed"]);
    expect(probeWarnings(doc)).toEqual([]);
    expect(text.stdout).toContain("Probes: 0 of 2 linked tests confirmed by a planted violation (0 assertion compared, 0 failure not compared); 0 need re-confirmation; 2 not confirmed (1 probe, 1 of 1 rules probed)\n");
    put(r.dir, { "invariants.probes.record.json": confirmedRecord() });
    ({ doc } = check(r));
    expect(doc.probes!.summary).toEqual({
      confirmed: 2, needsReconfirmation: 0, notConfirmed: 0, rulesProbed: 1, staleEntries: 0, confirmedAssertionCompared: 0, confirmedFailureNotCompared: 2,
    });
    expect(doc.probes!.file).toBe("invariants.probes.yaml");
    expect(doc.probes!.recordFile).toBe("invariants.probes.record.json");
    // CRLF line endings only: no change (on purpose).
    put(r.dir, { "test/price.test.ts": CASE_1["test/price.test.ts"].replaceAll("\n", "\r\n") });
    ({ doc } = check(r));
    expect(doc.probes!.summary.confirmed).toBe(2);
  }, SLOW);

  it("[INV-39] an invalid or unreadable probe file: one probe-file-invalid warning, no state, exit code unchanged", () => {
    const r = setup();
    put(r.dir, { "invariants.probes.record.json": confirmedRecord() });
    const cases: [string, () => void, RegExp][] = [
      ["malformed YAML", () => put(r.dir, { "invariants.probes.yaml": "version: 0\nprobes: [x\n" }), /YAML: /],
      ["another version", () => put(r.dir, { "invariants.probes.yaml": PROBE_FILE.replace("version: 0", "version: 1") }), /\/version version 1 is not understood \(expected 0\)$/],
      ["an unknown rule and an unknown key", () => put(r.dir, { "invariants.probes.yaml": PROBE_FILE.replace("rule: INV-01", "rule: INV-07").replace("revert:", "colour: red\n    revert:") }),
        /\/probes\/0 unknown field "colour"; \/probes\/0\/rule names INV-07, which is not a rule of the registry beside it$/],
      ["larger than 64 KiB", () => put(r.dir, { "invariants.probes.yaml": `${PROBE_FILE}#${"x".repeat(64 * 1024)}\n` }), /: exceeds 64 KiB$/],
      ["not UTF-8", () => writeFileSync(join(r.dir, "invariants.probes.yaml"), Buffer.from([0x76, 0xff, 0x0a])), /: is not valid UTF-8$/],
      ["a symbolic link", () => {
        put(r.dir, { "elsewhere.yaml": PROBE_FILE, "invariants.probes.yaml": null });
        symlinkSync("elsewhere.yaml", join(r.dir, "invariants.probes.yaml"));
      }, /: is a symbolic link$/],
      ["a directory", () => {
        put(r.dir, { "invariants.probes.yaml": null });
        mkdirSync(join(r.dir, "invariants.probes.yaml"));
      }, /: is not a regular file$/],
    ];
    for (const [label, make, problem] of cases) {
      rmSync(join(r.dir, "invariants.probes.yaml"), { recursive: true, force: true });
      make();
      const { doc, text } = check(r);
      const warnings = probeWarnings(doc);
      expect(warnings.map((w) => w.code), label).toEqual(["probe-file-invalid"]);
      expect(warnings[0]!.message, label).toMatch(/^invariants\.probes\.yaml: not understood, no probe states shown: /);
      expect(warnings[0]!.message, label).toMatch(problem);
      expect(doc.probes!.tests, label).toEqual([]);
      expect(text.stdout + text.stderr, label).not.toContain("Probes:");
      expect(text.stderr, label).toContain(`⚠ ${warnings[0]!.message}\n`);
      expectAdvisoryOnly(r);
    }
  }, REPLAY);

  it("[INV-39] an invalid or unreadable record file: one probe-record-invalid warning, every test not confirmed: never probed", () => {
    const r = setup();
    const cases: [string, () => void, string][] = [
      ["malformed JSON", () => put(r.dir, { "invariants.probes.record.json": "{ not json" }), "is not valid JSON"],
      ["another version", () => put(r.dir, { "invariants.probes.record.json": confirmedRecord().replace('"invariantlyProbeRecord": 1', '"invariantlyProbeRecord": 2') }), "version 2 is not understood (expected 1)"],
      ["an incomplete entry", () => put(r.dir, { "invariants.probes.record.json": confirmedRecord().replace('"outcome": "detected"', '"outcome": "maybe"') }), "entries[0]: outcome is neither detected nor not detected"],
      ["larger than 1 MiB", () => put(r.dir, { "invariants.probes.record.json": `${confirmedRecord()}${" ".repeat(1024 * 1024)}` }), "exceeds 1 MiB"],
      ["a symbolic link", () => {
        put(r.dir, { "record-elsewhere.json": confirmedRecord(), "invariants.probes.record.json": null });
        symlinkSync("record-elsewhere.json", join(r.dir, "invariants.probes.record.json"));
      }, "is a symbolic link"],
    ];
    for (const [label, make, problem] of cases) {
      rmSync(join(r.dir, "invariants.probes.record.json"), { force: true });
      make();
      const { doc, text } = check(r);
      expect(probeWarnings(doc), label).toEqual([{
        code: "probe-record-invalid", path: "invariants.probes.record.json",
        message: `invariants.probes.record.json: ${problem}; every linked test is shown as not confirmed: never probed`,
      }]);
      expect(doc.probes!.tests.map((t) => [t.state, t.reason]), label).toEqual([["not confirmed", "never probed"], ["not confirmed", "never probed"]]);
      expect(doc.probes!.summary.staleEntries, label).toBe(0);
      expect(text.stdout, label).toContain("Probes: 0 of 2 linked tests confirmed by a planted violation (0 assertion compared, 0 failure not compared); 0 need re-confirmation; 2 not confirmed");
      expectAdvisoryOnly(r);
    }
  }, REPLAY);

  it("[INV-39] a depends file that is a symbolic link, outside the work tree, larger than 64 MiB, created or newly listed: needs re-confirmation with the reason", () => {
    const r = setup();
    put(r.dir, { "invariants.probes.record.json": confirmedRecord() });
    const reasons = (label: string) => {
      const { doc } = check(r);
      const price = stateOf(doc, PRICE_TEST)!;
      expect(price.state, label).toBe("needs re-confirmation");
      return { changed: price.changed, message: probeWarnings(doc).find((w) => w.message.includes(PRICE_TEST))!.message };
    };
    // Created (recorded as absent).
    put(r.dir, { [HELPER_PATH]: HELPER.full });
    expect(reasons("created")).toMatchObject({ changed: [HELPER_PATH] });
    // A symbolic link to an equal file.
    put(r.dir, { [HELPER_PATH]: null, "test/helpers/real.ts": HELPER.full });
    symlinkSync("real.ts", join(r.dir, HELPER_PATH));
    expect(reasons("symbolic link").message).toContain(`${HELPER_PATH} (a symbolic link) changed since it detected`);
    rmSync(join(r.dir, HELPER_PATH));
    // A directory on the way that is a symbolic link.
    renameSync(join(r.dir, "test", "helpers"), join(r.dir, "helpers-real"));
    symlinkSync("../helpers-real", join(r.dir, "test", "helpers"));
    expect(reasons("linked directory").message).toContain(`${HELPER_PATH} (a symbolic link)`);
    rmSync(join(r.dir, "test", "helpers"));
    // Larger than 64 MiB (a sparse file: never read).
    mkdirSync(join(r.dir, "test", "helpers"));
    writeFileSync(join(r.dir, HELPER_PATH), "");
    truncateSync(join(r.dir, HELPER_PATH), 64 * 1024 * 1024 + 1);
    expect(reasons("large").message).toContain(`${HELPER_PATH} (larger than 64 MiB)`);
    rmSync(join(r.dir, HELPER_PATH));
    // Outside the work tree, newly listed in depends: never opened.
    put(r.root, { "outside.ts": "secret\n" });
    put(r.dir, { "invariants.probes.yaml": PROBES(`    depends: [${HELPER_PATH}, ../outside.ts]\n`) });
    const outside = reasons("outside");
    expect(outside.changed).toEqual(["../outside.ts"]);
    expect(outside.message).toContain("../outside.ts (outside the work tree) changed since it detected");
    // Removed from depends: the recorded key no longer fingerprinted is a change too.
    put(r.dir, { "invariants.probes.yaml": PROBES() });
    expect(reasons("unlisted")).toMatchObject({ changed: [HELPER_PATH] });
    expectAdvisoryOnly(r);
  }, REPLAY);

  it("[INV-39] stale entries: a probe gone from the probe file, a test no longer linked; a test renamed is never probed", () => {
    const r = setup();
    put(r.dir, {
      "invariants.probes.record.json": recordText([
        JSON.parse(confirmedRecord()).entries[0],
        entry("test/price.test.ts::[INV-01] an old name", { "test/price.test.ts": sha("x") }),
        { ...entry(PRICE_TEST, {}), probe: "INV-01-gone" },
      ]),
    });
    const { doc } = check(r);
    expect(doc.probes!.summary).toEqual({
      confirmed: 1, needsReconfirmation: 0, notConfirmed: 1, rulesProbed: 1, staleEntries: 2, confirmedAssertionCompared: 0, confirmedFailureNotCompared: 1,
    });
    expect(stateOf(doc, PRICE_TEST)).toMatchObject({ state: "not confirmed", reason: "never probed", violationCommit: null });
  }, SLOW);

  it("[INV-39] a not-detected entry whose test changed needs re-confirmation; two probes of one rule each get their states", () => {
    const r = setup({
      "invariants.probes.yaml": `${PROBE_FILE}  - id: INV-01-throws\n    rule: INV-01\n    violation: Make discounted throw.\n    revert: Revert the probe commit.\n`,
    });
    put(r.dir, {
      "invariants.probes.record.json": recordText([
        entry(PRICE_TEST, { [HELPER_PATH]: null, "test/price.test.ts": sha("an older file\n") }, { outcome: "not detected", assertion: undefined }),
      ]),
    });
    const { doc, text } = check(r);
    expect(doc.probes!.tests.map((t) => [t.probe, t.test, t.state])).toEqual([
      [PROBE, CART_TEST, "not confirmed"], [PROBE, PRICE_TEST, "needs re-confirmation"],
      ["INV-01-throws", CART_TEST, "not confirmed"], ["INV-01-throws", PRICE_TEST, "not confirmed"],
    ]);
    expect(text.stderr).toContain(`⚠ INV-01: ${PRICE_TEST} needs re-confirmation for probe ${PROBE}: test/price.test.ts changed since it did not detect the planted violation at ccccccc (this says nothing about the product code)\n`);
    expect(text.stdout).toContain("Probes: 0 of 4 linked tests confirmed by a planted violation (0 assertion compared, 0 failure not compared); 1 needs re-confirmation; 3 not confirmed (2 probes, 1 of 1 rules probed)\n");
  }, SLOW);

  it("[INV-39] no state for an invalid registry; the probe file does not change its output or exit code", () => {
    const r = setup({ "invariants.yaml": "version: 0\nrules:\n  - id: INV-01\n" });
    const withFile = [check(r), check(r, "--json")].map((c) => c.text);
    rmSync(join(r.dir, "invariants.probes.yaml"));
    expect([check(r), check(r, "--json")].map((c) => c.text)).toEqual(withFile);
    expect(withFile[0]!.status).toBe(1);
  }, SLOW);

  it("[INV-39] [INV-23] a registry below the work-tree root: depends may leave its directory inside the work tree", () => {
    const pkg = Object.fromEntries(Object.entries(CASE_1).map(([path, text]) => [`pkg/${path}`, text]));
    const r = repository({ ...pkg, "shared/config.ts": "export {};\n", "pkg/invariants.probes.yaml": PROBES("    depends: [../shared/config.ts]\n") });
    const dir = join(r.dir, "pkg");
    put(dir, {
      "invariants.probes.record.json": recordText([
        entry(CART_TEST, { "../shared/config.ts": sha("export {};\n"), "test/cart.test.ts": sha(CASE_1["test/cart.test.ts"]) }),
        entry(PRICE_TEST, { "../shared/config.ts": sha("export {};\n"), "test/price.test.ts": sha(CASE_1["test/price.test.ts"]) }),
      ]),
    });
    const run = () => JSON.parse(cli(dir, "check", "--json").stdout) as Doc;
    expect(run().probes!.summary.confirmed).toBe(2);
    put(r.dir, { "shared/config.ts": "export const x = 1;\n" });
    expect(run().probes!.tests.map((t) => t.changed)).toEqual([["../shared/config.ts"], ["../shared/config.ts"]]);
  }, SLOW);
});

describe("probe states in check: what it opens", () => {
  it("[INV-39] [INV-23] [INV-05] check opens only the probe file, the record file and the fingerprinted files beyond its scan; never patch, no write, no process, no network", () => {
    const r = setup({
      "invariants.probes.yaml": PROBES(`    patch: probes/INV-01-no-clamp.patch\n    depends: [${HELPER_PATH}]\n`),
      "probes/INV-01-no-clamp.patch": "--- a/src/price.ts\n+++ b/src/price.ts\n",
      [HELPER_PATH]: HELPER.full,
    });
    put(r.dir, { "invariants.probes.record.json": confirmedRecord() });
    const fsPreload = fileURLToPath(new URL("./fixtures/fs-trace.mjs", import.meta.url));
    const importPreload = fileURLToPath(new URL("./fixtures/import-trace.mjs", import.meta.url));
    const trace = join(r.root, "fs.jsonl");
    const imports = join(r.root, "imports.jsonl");
    writeFileSync(trace, "");
    writeFileSync(imports, "");
    const { GITHUB_ACTIONS: _a, GITHUB_RUN_ID: _b, GITHUB_RUN_ATTEMPT: _c, CI: _d, ...env } = process.env;
    const run = spawnSync(process.execPath, ["--import", importPreload, "--import", fsPreload, bin, "check", "--json"], {
      cwd: r.dir, encoding: "utf8", timeout: 20_000, env: { ...env, INVARIANTLY_FS_TRACE: trace, INVARIANTLY_IMPORT_TRACE: imports },
    });
    expect(run.status, run.stderr).toBe(0);
    const doc = JSON.parse(run.stdout) as Doc;
    expect(doc.probes!.tests.map((t) => t.state)).toEqual(["needs re-confirmation", "needs re-confirmation"]);
    const entries = readFileSync(trace, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { kind: string; call: string; path: string; flags?: number });
    const pkg = fileURLToPath(new URL("..", import.meta.url));
    const modules = fileURLToPath(new URL("../../../node_modules/", import.meta.url));
    const inside = (path: string) => path === r.dir || path.startsWith(`${r.dir}/`);
    // Outside the repository: only the package, its dependencies and the import trace.
    expect(entries.filter(({ path }) => !inside(path) && !path.startsWith(pkg) && !path.startsWith(modules) && path !== imports).map(({ path }) => path)).toEqual([]);
    // Inside it, files are opened or read only from the scan (registry, test files) and the three probe sources.
    const opened = new Set(entries.filter(({ kind, call, path }) => (kind === "open" || call === "readFile") && inside(path)).map(({ path }) => path.slice(r.dir.length + 1)));
    expect([...opened].sort()).toEqual(["invariants.probes.record.json", "invariants.probes.yaml", "invariants.yaml", HELPER_PATH, "test/cart.test.ts", "test/price.test.ts"].sort());
    // `.git` is only looked up (lstat), never opened or read.
    expect(entries.filter(({ path }) => path.includes("/.git")).map(({ call }) => call)).toEqual(["lstat"]);
    // The patch is never opened, read or inspected.
    expect(entries.filter(({ path, call }) => path.endsWith(".patch") && call !== "readdir")).toEqual([]);
    // Read-only, no process, no network module.
    expect(entries.every(({ kind }) => ["read", "open", "stat"].includes(kind))).toBe(true);
    for (const { flags, path } of entries.filter(({ kind }) => kind === "open")) expect((flags ?? 0) & 3, path).toBe(0);
    expect(entries.filter(({ kind }) => kind === "spawn")).toEqual([]);
    // Modules the fs-trace preload itself imports (node:child_process, to trace spawns) are not the CLI's.
    const urls = readFileSync(imports, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { url: string; parent: string | null })
      .filter(({ parent }) => !parent?.endsWith("/fs-trace.mjs")).map(({ url }) => url);
    expect(urls.filter((url) => /^node:(child_process|net|http|https|http2|tls|dgram|dns|cluster|worker_threads|inspector)(\/|$)/.test(url))).toEqual([]);
  }, SLOW);
});

describe("vocabulary", () => {
  it("[INV-39] no output of check about probes uses a never-used word (spec, Vocabulary)", () => {
    // Runs after the tests above in this file: every state, every warning and both invalid-file warnings were seen.
    const text = outputs.join("\n");
    for (const needle of ["needs re-confirmation for probe", "not confirmed for probe", "no longer detects planted violation", "Probes: ", "probe-file-invalid", "probe-record-invalid", "\"confirmed\""]) {
      expect(text, needle).toContain(needle);
    }
    for (const word of NEVER) expect(text, String(word)).not.toMatch(word);
  });
});
