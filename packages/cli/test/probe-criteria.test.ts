import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CART_TEST, CASE_1, cli, FAILED, PRICE, PRICE_TEST, PROBE, PROBES, put, PY_CART_TEST, PY_CASE_1, PY_PRICE_TEST, PY_PRICE_VIOLATION,
  REGISTRY, REPORT_ROOT, repository, SLOW, vitestReport, type Outcome, type Output, type Repository,
} from "./probe-fixture.js";

// Owner decision D45 (2026-12-18), amending .ai/specs/2026-12-18-recorded-violation-probe.md (*Amendment D45*,
// phase 1d): what *confirmed* means. Through the built CLI on our own minimal example (probe-fixture.ts); every
// report is written by hand in pytest's or Vitest's shape and stamped with the built CLI; no test runner is started.
// Every temporary directory is removed after its test (probe-fixture.ts).

/** Tests here start many CLI processes. */
const MANY = 180_000;

// ---------------------------------------------------------------------------------------------
// A: an error is not a detection (`probe record`, pytest JUnit)
// ---------------------------------------------------------------------------------------------

/** How one Python test came out in a pytest JUnit report. */
type Junit = "passed" | { failure: string } | { error: string } | { failure: string; error: string };

const SETUP_ERROR = 'failed on setup with "RuntimeError: price service not ready"';

/** A pytest JUnit report of the two Python tests, in the shape pytest writes for each outcome. */
function junit(price: Junit, cart: Junit): string {
  const esc = (text: string) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const testcase = (module: string, name: string, outcome: Junit) => {
    const open = `  <testcase classname="tests.${module}" name="${name}" time="0.001"`;
    if (outcome === "passed") return `${open}/>`;
    const children = [
      "failure" in outcome ? `<failure message="${esc(outcome.failure)}">def ${name}():\n&gt;       ${esc(outcome.failure)}\nE       AssertionError</failure>` : "",
      "error" in outcome ? `<error message="${esc(outcome.error)}">@pytest.fixture\n    def service():\n&gt;       raise RuntimeError("price service not ready")\nE       RuntimeError: price service not ready\n\ntests/conftest.py:5: RuntimeError</error>` : "",
    ].join("");
    return `${open}>${children}</testcase>`;
  };
  const count = (key: "failure" | "error") => [price, cart].filter((o) => o !== "passed" && key in o).length;
  return `<?xml version="1.0" encoding="utf-8"?>
<testsuites><testsuite name="pytest" errors="${count("error")}" failures="${count("failure")}" skipped="0" tests="2" time="0.01" timestamp="2026-12-17T11:00:00.000000+00:00" hostname="h">
${testcase("test_price", "test_discount_never_below_zero", price)}
${testcase("test_cart", "test_cart_total_non_negative", cart)}
</testsuite></testsuites>
`;
}

const PRICE_ASSERT = "assert -4 == 0";
const CART_ASSERT = "assert 0 == 1";

interface PyRun { output: Output; record?: { entries: { test: string; outcome: string; assertion?: string; criteria?: unknown }[] } }

/** One pytest probe run: correct reports from `correct`, planted reports from `planted`, the probe file's extra keys. */
function pyRecord(correct: [Junit, Junit], planted: [Junit, Junit], extra = ""): PyRun {
  const r = repository({ ...PY_CASE_1, "invariants.probes.yaml": PROBES(extra) });
  const c = r.git("rev-parse", "HEAD");
  const ok = r.report("ok.xml", junit(...correct));
  expect(cli(r.dir, "stamp", ok).status).toBe(0);
  r.commit(PY_PRICE_VIOLATION, "probe (planted)");
  const bad = r.report("planted.xml", junit(...planted));
  expect(cli(r.dir, "stamp", bad, "--probe", PROBE).status).toBe(0);
  r.tree(c);
  const output = cli(r.dir, "probe", "record", PROBE, "--correct", ok, "--violation", bad);
  const path = join(r.dir, "invariants.probes.record.json");
  return { output, ...(existsSync(path) ? { record: JSON.parse(readFileSync(path, "utf8")) } : {}) };
}

const outcomeOf = (run: PyRun, test: string) => {
  const e = run.record?.entries.find((x) => x.test === test);
  return e ? `${e.outcome}${e.assertion ? ` (${e.assertion})` : ""}` : "no entry";
};
const lineOf = (run: PyRun, test: string) => run.output.stdout.split("\n").find((line) => line.includes(test))?.trim()
  ?? run.output.stderr.split("\n").find((line) => line.includes(test))?.trim();

describe("A: a JUnit <error> is not a detection (probe record, pytest)", () => {
  it("[INV-37] [INV-38] a linked test with only a setup <error> in the violation run, without expect: inconclusive, nothing written for it", () => {
    const run = pyRecord(["passed", "passed"], [{ error: SETUP_ERROR }, { failure: CART_ASSERT }]);
    expect(run.output.status, run.output.stderr).toBe(1);
    expect(outcomeOf(run, PY_PRICE_TEST)).toBe("no entry");
    expect(lineOf(run, PY_PRICE_TEST)).toBe(`inconclusive  ${PY_PRICE_TEST}: it ended with an error, not a failed assertion (a JUnit <error> and no <failure> in the violation run); give expect for this test to compare its message`);
    expect(outcomeOf(run, PY_CART_TEST)).toBe("detected (not compared)");
    expect(run.record!.entries.map((e) => e.test)).toEqual([PY_CART_TEST]);
    expect(run.output.stdout).toContain("Planted violation INV-01-no-clamp: detected by 1 of 2 linked tests of INV-01; 1 inconclusive\n");
  }, SLOW);

  it("[INV-37] [INV-38] the same with an expect the error message contains: detected, assertion compared", () => {
    const run = pyRecord(["passed", "passed"], [{ error: SETUP_ERROR }, { failure: CART_ASSERT }],
      `    expect:\n      "${PY_PRICE_TEST}": "price service not ready"\n`);
    expect(run.output.status, run.output.stderr).toBe(0);
    expect(outcomeOf(run, PY_PRICE_TEST)).toBe("detected (compared)");
    expect(lineOf(run, PY_PRICE_TEST)).toBe(`detected      ${PY_PRICE_TEST} (assertion compared)`);
  }, SLOW);

  it("[INV-37] [INV-38] the same with an expect the error message does not contain: inconclusive, failed for another reason", () => {
    const run = pyRecord(["passed", "passed"], [{ error: SETUP_ERROR }, { failure: CART_ASSERT }],
      `    expect:\n      "${PY_PRICE_TEST}": "${PRICE_ASSERT}"\n`);
    expect(run.output.status, run.output.stderr).toBe(1);
    expect(outcomeOf(run, PY_PRICE_TEST)).toBe("no entry");
    expect(lineOf(run, PY_PRICE_TEST)).toBe(`inconclusive  ${PY_PRICE_TEST}: failed for another reason: its failure message does not contain "${PRICE_ASSERT}"`);
  }, SLOW);

  it("[INV-37] [INV-38] a <failure> and an <error> in one testcase, or a <failure> alone: judged as before (detected)", () => {
    const run = pyRecord(["passed", "passed"], [{ failure: PRICE_ASSERT, error: SETUP_ERROR }, { failure: CART_ASSERT }]);
    expect(run.output.status, run.output.stderr).toBe(0);
    expect([outcomeOf(run, PY_PRICE_TEST), outcomeOf(run, PY_CART_TEST)]).toEqual(["detected (not compared)", "detected (not compared)"]);
  }, SLOW);

  it("[INV-37] [INV-38] every linked test ends with an error only: nothing written, exit 2", () => {
    const run = pyRecord(["passed", "passed"], [{ error: SETUP_ERROR }, { error: SETUP_ERROR }]);
    expect(run.output.status).toBe(2);
    expect(run.output.stdout).toBe("");
    expect(run.record).toBeUndefined();
    expect(run.output.stderr).toContain("\nRecord: not written; invariants.probes.record.json does not exist\nPlanted violation INV-01-no-clamp: no linked test of INV-01 could be judged (2 inconclusive)\n");
    expect(lineOf(run, PY_CART_TEST)).toMatch(/: it ended with an error, not a failed assertion /);
  }, SLOW);

  it("[INV-37] [INV-38] an <error> in the correct run is still not green", () => {
    const run = pyRecord([{ error: SETUP_ERROR }, "passed"], [{ failure: PRICE_ASSERT }, { failure: CART_ASSERT }]);
    expect(run.output.status, run.output.stderr).toBe(1);
    expect(outcomeOf(run, PY_PRICE_TEST)).toBe("no entry");
    expect(lineOf(run, PY_PRICE_TEST)).toBe(`inconclusive  ${PY_PRICE_TEST}: the correct run was not green for this test (it failed there)`);
  }, SLOW);
});

// ---------------------------------------------------------------------------------------------
// B and C: what `check` shows (Vitest)
// ---------------------------------------------------------------------------------------------

const EXPECT_PRICE = `    expect:\n      "${PRICE_TEST}": "expected -4 to be +0"\n`;

interface Doc {
  ok: boolean;
  probes?: { summary: Record<string, number>; tests: { test: string; state: string; reason: string; changed: string[]; criteriaChanged?: string[] }[] };
  warnings: { code: string; message: string; path: string }[];
}

interface Checked { text: Output; json: Output; doc: Doc }

/** A repository of case 1 with the probe file `extra`, the record file kept out of the commits. */
function setup(extra = EXPECT_PRICE): Repository {
  const r = repository({ ...CASE_1, "invariants.probes.yaml": PROBES(extra) });
  mkdirSync(join(r.dir, ".git", "info"), { recursive: true });
  appendFileSync(join(r.dir, ".git", "info", "exclude"), "invariants.probes.record.json\n");
  return r;
}

/** Stamped reports of cases 1 and 2 (both tests detect); the work tree back on case 1. */
function reports(r: Repository): { ok: string; bad: string; planted: string } {
  const correct = r.git("rev-parse", "HEAD");
  const stamp = (name: string, price: Outcome, cart: Outcome, probe?: string) => {
    const path = r.report(name, vitestReport(price, cart));
    const out = cli(r.dir, "stamp", path, ...(probe ? ["--probe", probe] : []));
    expect(out.status, out.stderr).toBe(0);
    return path;
  };
  const ok = stamp("ok.json", "passed", "passed");
  const planted = r.commit({ "src/price.ts": PRICE.violation }, "probe (planted)");
  const bad = stamp("planted.json", FAILED.price, FAILED.cart, PROBE);
  r.tree(correct);
  return { ok, bad, planted };
}

const record = (r: Repository, sides: { ok: string; bad: string }) =>
  cli(r.dir, "probe", "record", PROBE, "--correct", sides.ok, "--violation", sides.bad, ...REPORT_ROOT);

function check(r: Repository): Checked {
  const json = cli(r.dir, "check", "--json");
  const text = cli(r.dir, "check");
  return { text, json, doc: JSON.parse(json.stdout) as Doc };
}

const states = (c: Checked) => c.doc.probes!.tests.map((t) => `${t.state} (${t.reason}): ${t.test}`);
const probeLines = (c: Checked) => (c.text.stdout + c.text.stderr).split("\n").filter((line) => line.startsWith("Probes: ") || line.startsWith("⚠ INV-01: "));

/** Without the probe file: the same exit codes as with it; returns both outputs for comparison. */
function exitCodesUnchanged(r: Repository, c: Checked): void {
  const aside = join(r.root, "probes-aside.yaml");
  renameSync(join(r.dir, "invariants.probes.yaml"), aside);
  try {
    const without = check(r);
    expect(c.text.status).toBe(without.text.status);
    expect(c.json.status).toBe(without.json.status);
    expect(c.doc.ok).toBe(without.doc.ok);
  } finally {
    renameSync(aside, join(r.dir, "invariants.probes.yaml"));
  }
}

describe("B: the Probes line and probes.summary say how strong the evidence is", () => {
  it("[INV-39] one test confirmed with the assertion compared, one with the failure not compared", () => {
    const r = setup();
    expect(record(r, reports(r)).status).toBe(0);
    const c = check(r);
    expect(c.text.status).toBe(0);
    expect(states(c)).toEqual([
      `confirmed (failure not compared): ${CART_TEST}`, `confirmed (assertion compared): ${PRICE_TEST}`,
    ]);
    expect(c.doc.probes!.summary).toEqual({
      confirmed: 2, needsReconfirmation: 0, notConfirmed: 0, rulesProbed: 1, staleEntries: 0, confirmedAssertionCompared: 1, confirmedFailureNotCompared: 1,
    });
    expect(probeLines(c)).toEqual([
      "Probes: 2 of 2 linked tests confirmed by a planted violation (1 assertion compared, 1 failure not compared); 0 need re-confirmation; 0 not confirmed (1 probe, 1 of 1 rules probed)",
    ]);
    exitCodesUnchanged(r, c);
  }, MANY);
});

describe("C: a confirmation belongs to the criteria it was recorded under", () => {
  const STATEMENT = "A discount never makes a price negative.";
  /** The label, the change, what changed, and the test whose criteria it changes. */
  const cases: [string, (r: Repository) => void, string[], string?][] = [
    ["expect added", (r) => put(r.dir, { "invariants.probes.yaml": PROBES(`${EXPECT_PRICE}      "${CART_TEST}": "expected 0 to be 1"\n`) }), ["expect"], CART_TEST],
    ["expect changed", (r) => put(r.dir, { "invariants.probes.yaml": PROBES(EXPECT_PRICE.replace("expected -4 to be +0", "to be +0")) }), ["expect"], PRICE_TEST],
    ["expect removed", (r) => put(r.dir, { "invariants.probes.yaml": PROBES() }), ["expect"], PRICE_TEST],
    ["the rule's statement changed", (r) => put(r.dir, { "invariants.yaml": REGISTRY.replace(STATEMENT, "A discount never makes a price fall below zero.") }), ["statement"]],
  ];
  for (const [label, change, what, only] of cases) {
    // D46: after a change of `expect` the same reports may be recorded again; after a change of the rule's statement
    // they are refused (probe-statement.test.ts), and only a new run on commits that carry it confirms again.
    const reuse = what[0] !== "statement";
    it(`[INV-39] ${label}: needs re-confirmation naming the cause; ${reuse ? "recording the same reports again returns it to confirmed" : "the same reports are refused (D46) and the state is kept"}`, () => {
      const r = setup();
      const sides = reports(r);
      expect(record(r, sides).status).toBe(0);
      expect(check(r).doc.probes!.summary.confirmed).toBe(2);
      change(r);
      const after = check(r);
      expect(after.text.status, label).toBe(0);
      const affected = only ? [only] : [CART_TEST, PRICE_TEST];
      for (const t of after.doc.probes!.tests) {
        if (affected.includes(t.test)) expect(t, label).toMatchObject({ state: "needs re-confirmation", reason: "changed", changed: [], criteriaChanged: what });
        else expect(t.state, label).toBe("confirmed");
      }
      const cause = what[0] === "statement" ? "the rule's statement" : "expect for this test";
      expect(after.doc.warnings.filter((w) => w.code.startsWith("probe-")), label).toEqual(affected.map((test) => ({
        code: "probe-needs-reconfirmation", path: what[0] === "statement" ? "invariants.yaml" : "invariants.probes.yaml",
        message: `INV-01: ${test} needs re-confirmation for probe ${PROBE}: ${cause} changed since it detected the planted violation at ${sides.planted.slice(0, 7)} (this says nothing about the product code)`,
      })));
      expect(after.text.stderr, label).toContain(`⚠ INV-01: ${affected[0]} needs re-confirmation for probe ${PROBE}: ${cause} changed since it detected`);
      exitCodesUnchanged(r, after);
      const again = record(r, sides);
      if (!reuse) {
        expect(again.status, label).toBe(2);
        expect(again.stderr, label).toContain("not judged against the rule's current statement");
        expect(check(r).doc.probes, label).toEqual(after.doc.probes);
        return;
      }
      expect(again.status, again.stderr).toBe(0);
      const confirmed = check(r);
      expect(confirmed.doc.probes!.tests.map((t) => t.state), label).toEqual(["confirmed", "confirmed"]);
      expect(confirmed.doc.warnings.filter((w) => w.code.startsWith("probe-")), label).toEqual([]);
    }, MANY);
  }

  it("[INV-39] changing touches or the violation text alone leaves the state unchanged (the documented limit)", () => {
    const r = setup();
    expect(record(r, reports(r)).status).toBe(0);
    const before = check(r);
    put(r.dir, { "invariants.probes.yaml": PROBES(`${EXPECT_PRICE}    touches: [src/price.ts]\n`) });
    const touches = check(r);
    put(r.dir, { "invariants.probes.yaml": PROBES(EXPECT_PRICE).replace("Nothing else changes.", "Nothing else changes; also drop the rounding.") });
    const violation = check(r);
    for (const c of [touches, violation]) {
      expect(c.doc.probes).toEqual(before.doc.probes);
      expect(probeLines(c)).toEqual(probeLines(before));
      expect(c.text.status).toBe(0);
    }
  }, MANY);

  it("[INV-39] a record written by 0.0.21 (no criteria key) is read without error and gives needs re-confirmation", () => {
    const r = setup();
    // A record in the shape 0.0.21 writes it: every key of an entry but `criteria`.
    // The fingerprint of probe-read.ts: SHA-256 of the bytes with CRLF turned into LF (the fixtures have none).
    const fingerprint = (path: string) => createHash("sha256").update(readFileSync(join(r.dir, path))).digest("hex");
    const entry = (test: string, file: string, assertion: string) => ({
      probe: PROBE, rule: "INV-01", test, outcome: "detected", assertion,
      fingerprint: { [file]: fingerprint(file) },
      correct: { commit: "a".repeat(40), reports: ["b".repeat(64)] }, violation: { commit: "c".repeat(40), reports: ["d".repeat(64)] },
      recordedAt: "2026-12-18T10:00:00.000Z", tool: "@invariantly/cli@0.0.21",
    });
    put(r.dir, {
      "invariants.probes.record.json": `${JSON.stringify({ invariantlyProbeRecord: 1, entries: [
        entry(CART_TEST, "test/cart.test.ts", "not compared"), entry(PRICE_TEST, "test/price.test.ts", "compared"),
      ] }, null, 2)}\n`,
    });
    const c = check(r);
    expect(c.text.status).toBe(0);
    expect(c.doc.warnings.filter((w) => w.code === "probe-record-invalid")).toEqual([]);
    expect(states(c)).toEqual([
      `needs re-confirmation (recorded before criteria were kept): ${CART_TEST}`, `needs re-confirmation (recorded before criteria were kept): ${PRICE_TEST}`,
    ]);
    expect(c.doc.probes!.tests.map((t) => [t.changed, t.criteriaChanged])).toEqual([[[], []], [[], []]]);
    expect(c.doc.warnings.filter((w) => w.code.startsWith("probe-"))).toEqual([CART_TEST, PRICE_TEST].map((test) => ({
      code: "probe-needs-reconfirmation", path: "invariants.probes.record.json",
      message: `INV-01: ${test} needs re-confirmation for probe ${PROBE}: its entry was recorded before criteria were kept (the rule's statement and expect); record the probe again (this says nothing about the product code)`,
    })));
    expect(probeLines(c).find((line) => line.startsWith("Probes: "))).toBe("Probes: 0 of 2 linked tests confirmed by a planted violation (0 assertion compared, 0 failure not compared); 2 need re-confirmation; 0 not confirmed (1 probe, 1 of 1 rules probed)");
    exitCodesUnchanged(r, c);
    // With a changed test file as well: both clauses in one warning.
    put(r.dir, { "test/price.test.ts": `${CASE_1["test/price.test.ts"]}// edited\n` });
    expect(check(r).doc.warnings.find((w) => w.message.includes(PRICE_TEST))!.message).toBe(
      `INV-01: ${PRICE_TEST} needs re-confirmation for probe ${PROBE}: test/price.test.ts changed since it detected the planted violation at ccccccc; its entry was recorded before criteria were kept (the rule's statement and expect); record the probe again (this says nothing about the product code)`,
    );
  }, MANY);

  it("[INV-37] probe record writes the criteria of the run with each entry", () => {
    const r = setup();
    expect(record(r, reports(r)).status).toBe(0);
    const entries = (JSON.parse(readFileSync(join(r.dir, "invariants.probes.record.json"), "utf8")) as { entries: { test: string; criteria: unknown }[] }).entries;
    const statement = createHash("sha256").update("A discount never makes a price negative.", "utf8").digest("hex");
    expect(entries.map((e) => [e.test, e.criteria])).toEqual([
      [CART_TEST, { statement, expect: null }],
      [PRICE_TEST, { statement, expect: "expected -4 to be +0" }],
    ]);
  }, MANY);
});
