import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CART_TEST, CASE_1, cli, FAILED, NEVER, PRICE, PRICE_TEST, PROBE, PROBES, REGISTRY, REPORT_ROOT, repository, vitestReport,
  type Output, type Repository,
} from "./probe-fixture.js";

// Owner decision D46 (2026-12-18): `probe record` judges a run only against the rule's statement it ran under. It
// reads the registry at the correct and at the planted commit, through .git, and compares the probe's rule's statement
// there with the statement now, as the criteria compare it (the parsed value `statementHash` takes). A run made under
// another statement, or at a commit whose registry lacks the rule or cannot be read or parsed, makes every linked test
// inconclusive: nothing is written for the probe, and `check` keeps saying *needs re-confirmation*.
// Through the built CLI on our own minimal example (probe-fixture.ts); reports are written by hand in Vitest's shape
// and stamped with the built CLI; no test runner is started. Every temporary directory is removed after its test.

/** Tests here start many CLI processes. */
const MANY = 180_000;

const STATEMENT = "A discount never makes a price negative.";
const NEW_STATEMENT = "A discount never makes a price fall below zero.";
const RECORD = "invariants.probes.record.json";
const EXPECT_PRICE = `    expect:\n      "${PRICE_TEST}": "expected -4 to be +0"\n`;

/** A repository of case 1 with a probe file; the record file is kept out of the commits. */
function setup(): Repository {
  const r = repository({ ...CASE_1, "invariants.probes.yaml": PROBES(EXPECT_PRICE) });
  mkdirSync(join(r.dir, ".git", "info"), { recursive: true });
  appendFileSync(join(r.dir, ".git", "info", "exclude"), `${RECORD}\n`);
  return r;
}

interface Sides { ok: string; bad: string; correct: string; planted: string }

/**
 * Stamped reports of one probe run from HEAD (both tests detect): the correct report at HEAD, then a planted commit
 * (the violation, plus `plantedExtra`), its report, and the work tree back on the correct commit.
 */
function run(r: Repository, name: string, plantedExtra: Record<string, string | null> = {}): Sides {
  const correct = r.git("rev-parse", "HEAD");
  const stamp = (file: string, planted: boolean) => {
    const path = r.report(file, planted ? vitestReport(FAILED.price, FAILED.cart) : vitestReport("passed", "passed"));
    const out = cli(r.dir, "stamp", path, ...(planted ? ["--probe", PROBE] : []));
    expect(out.status, out.stderr).toBe(0);
    return path;
  };
  const ok = stamp(`${name}-ok.json`, false);
  const planted = r.commit({ "src/price.ts": PRICE.violation, ...plantedExtra }, `${name}: probe (planted)`);
  const bad = stamp(`${name}-planted.json`, true);
  r.commit({ "src/price.ts": PRICE.correct, ...Object.fromEntries(Object.keys(plantedExtra).map((k) => [k, readAt(r, correct, k)])) }, `${name}: revert`);
  return { ok, bad, correct, planted };
}

/** A file's text at a commit, or null when absent. */
function readAt(r: Repository, commit: string, path: string): string | null {
  try {
    return `${r.git("show", `${commit}:${path}`)}\n`;
  } catch {
    return null;
  }
}

const record = (r: Repository, sides: { ok: string; bad: string }): Output =>
  cli(r.dir, "probe", "record", PROBE, "--correct", sides.ok, "--violation", sides.bad, ...REPORT_ROOT);

const recordBytes = (r: Repository): Buffer | undefined => (existsSync(join(r.dir, RECORD)) ? readFileSync(join(r.dir, RECORD)) : undefined);

interface ProbeTest { test: string; state: string; reason: string; changed: string[]; criteriaChanged?: string[] }

function probeTests(r: Repository): ProbeTest[] {
  const out = cli(r.dir, "check", "--json");
  return (JSON.parse(out.stdout) as { probes: { tests: ProbeTest[] } }).probes.tests;
}

const short = (id: string) => id.slice(0, 7);

/** The inconclusive line `probe record` prints for every linked test when the statement differs at one or both commits. */
const reasonLine = (test: string, parts: string[], kept: boolean) =>
  `  inconclusive  ${test}: not judged against the rule's current statement: ${parts.join("; ")}; run the probe again on commits that carry the current statement${kept ? "; its earlier entry is kept" : ""}`;

/** Asserts exit 2, nothing on stdout, the record unchanged, and the reason for both linked tests. */
function refused(out: Output, r: Repository, before: Buffer | undefined, parts: string[]): void {
  expect(out.status, out.stderr).toBe(2);
  expect(out.stdout).toBe("");
  const after = recordBytes(r);
  if (before === undefined) expect(after).toBeUndefined();
  else expect(after!.equals(before)).toBe(true);
  const lines = out.stderr.split("\n");
  for (const test of [CART_TEST, PRICE_TEST]) expect(lines).toContain(reasonLine(test, parts, before !== undefined));
  expect(out.stderr).toContain(`\nRecord: not written; invariants.probes.record.json ${before === undefined ? "does not exist" : "is unchanged"}\nPlanted violation ${PROBE}: no linked test of INV-01 could be judged (2 inconclusive)\n`);
  for (const word of NEVER) expect(out.stderr).not.toMatch(word);
}

describe("D46: probe record judges a run only against the statement it ran under", () => {
  it("[INV-37] [INV-38] (a) unchanged statement, a record without criteria (as 0.0.21 writes it): the existing reports are recorded again, with criteria, confirmed", () => {
    const r = setup();
    const sides = run(r, "first");
    expect(record(r, sides).status).toBe(0);
    // The same record in the shape 0.0.21 writes it: every key of an entry but `criteria`.
    const old = JSON.parse(readFileSync(join(r.dir, RECORD), "utf8")) as { invariantlyProbeRecord: number; entries: Record<string, unknown>[] };
    writeFileSync(join(r.dir, RECORD), `${JSON.stringify({ ...old, entries: old.entries.map(({ criteria: _c, ...rest }) => rest) }, null, 2)}\n`);
    expect(probeTests(r).map((t) => t.reason)).toEqual(["recorded before criteria were kept", "recorded before criteria were kept"]);
    const again = record(r, sides);
    expect(again.status, again.stderr).toBe(0);
    const entries = (JSON.parse(readFileSync(join(r.dir, RECORD), "utf8")) as { entries: { criteria?: { statement: string } }[] }).entries;
    expect(entries.every((e) => e.criteria !== undefined)).toBe(true);
    expect(probeTests(r).map((t) => t.state)).toEqual(["confirmed", "confirmed"]);
  }, MANY);

  it("[INV-37] [INV-38] [INV-39] (b) the statement changed after recording: the old reports are refused, exit 2, nothing written, needs re-confirmation kept", () => {
    const r = setup();
    const sides = run(r, "first");
    expect(record(r, sides).status).toBe(0);
    r.commit({ "invariants.yaml": REGISTRY.replace(STATEMENT, NEW_STATEMENT) }, "reword INV-01");
    const shown = probeTests(r);
    expect(shown.map((t) => [t.state, t.criteriaChanged])).toEqual([["needs re-confirmation", ["statement"]], ["needs re-confirmation", ["statement"]]]);
    const before = recordBytes(r)!;
    refused(record(r, sides), r, before, [
      `at the correct commit ${short(sides.correct)} the statement of INV-01 in invariants.yaml differs from the one in the registry now`,
      `at the planted commit ${short(sides.planted)} the statement of INV-01 in invariants.yaml differs from the one in the registry now`,
    ]);
    expect(probeTests(r)).toEqual(shown);
    // The same with the reworded statement only in the work tree, not committed.
    r.git("reset", "-q", "--hard", "HEAD~1");
    writeFileSync(join(r.dir, "invariants.yaml"), REGISTRY.replace(STATEMENT, NEW_STATEMENT));
    expect(record(r, sides).status).toBe(2);
    expect(recordBytes(r)!.equals(before)).toBe(true);
  }, MANY);

  it("[INV-37] [INV-38] (b) the statement differs at one commit only: refused as well, naming that commit", () => {
    const r = setup();
    const sides = run(r, "first", { "invariants.yaml": REGISTRY.replace(STATEMENT, NEW_STATEMENT) });
    refused(record(r, sides), r, undefined, [
      `at the planted commit ${short(sides.planted)} the statement of INV-01 in invariants.yaml differs from the one in the registry now`,
    ]);
  }, MANY);

  it("[INV-37] [INV-38] (c) only another rule changed, or the YAML re-wrapped with the same parsed statement: the old reports are still accepted", () => {
    const changes: [string, string][] = [
      ["another rule added, INV-01's rationale changed", `${REGISTRY.replace("Customers would be paid to buy.", "Customers must never be paid to buy.")}  - id: INV-02
    statement: A cart never holds a negative quantity.
    source: Example
    rationale: Stock would be created from nothing.
    status: approved
`],
      ["statement folded over two lines", REGISTRY.replace(`statement: ${STATEMENT}`, "statement: >-\n      A discount never makes\n      a price negative.")],
      ["statement double-quoted", REGISTRY.replace(`statement: ${STATEMENT}`, `statement: "${STATEMENT}"`)],
    ];
    for (const [label, registry] of changes) {
      const r = setup();
      const sides = run(r, "first");
      r.commit({ "invariants.yaml": registry }, label);
      const out = record(r, sides);
      expect(out.status, `${label}: ${out.stderr}`).toBe(0);
      expect(probeTests(r).map((t) => t.state), label).toEqual(["confirmed", "confirmed"]);
    }
  }, MANY);

  it("[INV-37] [INV-38] [INV-39] (d) the statement changed, a new run on commits that carry it: confirmed again", () => {
    const r = setup();
    expect(record(r, run(r, "first")).status).toBe(0);
    r.commit({ "invariants.yaml": REGISTRY.replace(STATEMENT, NEW_STATEMENT) }, "reword INV-01");
    expect(probeTests(r).map((t) => t.state)).toEqual(["needs re-confirmation", "needs re-confirmation"]);
    const out = record(r, run(r, "second"));
    expect(out.status, out.stderr).toBe(0);
    expect(probeTests(r).map((t) => t.state)).toEqual(["confirmed", "confirmed"]);
  }, MANY);

  it("[INV-37] [INV-38] (e) the rule is absent from the registry at one of the commits: inconclusive, nothing written", () => {
    const r = setup();
    const first = run(r, "first");
    expect(record(r, first).status).toBe(0);
    const before = recordBytes(r)!;
    const sides = run(r, "second", { "invariants.yaml": REGISTRY.replace("id: INV-01", "id: INV-09") });
    refused(record(r, sides), r, before, [`at the planted commit ${short(sides.planted)} invariants.yaml has no rule INV-01`]);
    expect(probeTests(r).map((t) => t.state)).toEqual(["confirmed", "confirmed"]);
  }, MANY);

  it("[INV-37] [INV-38] (f) the registry cannot be read or parsed at one of the commits: inconclusive, nothing written", () => {
    const cases: [string, string | null, (commit: string) => string][] = [
      ["not valid YAML", "version: 0\nrules: [\n  - id: INV-01\n", (c) => `at the planted commit ${short(c)} invariants.yaml cannot be read or parsed (not valid YAML: `],
      ["no list of rules", "version: 0\nrules: none\n", (c) => `at the planted commit ${short(c)} invariants.yaml cannot be read or parsed (no list of rules)`],
      ["removed", null, (c) => `at the planted commit ${short(c)} invariants.yaml does not exist`],
    ];
    for (const [label, registry, part] of cases) {
      const r = setup();
      expect(record(r, run(r, "first")).status).toBe(0);
      const before = recordBytes(r)!;
      const sides = run(r, "second", { "invariants.yaml": registry });
      const out = record(r, sides);
      expect(out.status, label).toBe(2);
      expect(out.stdout, label).toBe("");
      expect(recordBytes(r)!.equals(before), label).toBe(true);
      for (const test of [CART_TEST, PRICE_TEST]) {
        const line = out.stderr.split("\n").find((l) => l.includes(test));
        expect(line, label).toContain(`inconclusive  ${test}: not judged against the rule's current statement: ${part(sides.planted)}`);
        expect(line, label).toMatch(/; run the probe again on commits that carry the current statement; its earlier entry is kept$/);
      }
      expect(probeTests(r).map((t) => t.state), label).toEqual(["confirmed", "confirmed"]);
    }
  }, MANY);
});

describe("D46: gaps found by mutation at the approved head", () => {
  it("[INV-37] [INV-38] a registry in a subdirectory: the registry is read at its path from the work-tree root, and a changed statement refuses the old reports, naming that path", () => {
    const sub = "packages/a";
    const r = repository({
      ...Object.fromEntries(Object.entries(CASE_1).map(([k, v]) => [`${sub}/${k}`, v])),
      [`${sub}/invariants.probes.yaml`]: PROBES(EXPECT_PRICE),
    });
    mkdirSync(join(r.dir, ".git", "info"), { recursive: true });
    appendFileSync(join(r.dir, ".git", "info", "exclude"), `${sub}/${RECORD}\n`);
    const cwd = join(r.dir, sub);
    const stamp = (file: string, planted: boolean) => {
      const path = r.report(file, planted ? vitestReport(FAILED.price, FAILED.cart) : vitestReport("passed", "passed"));
      const out = cli(cwd, "stamp", path, ...(planted ? ["--probe", PROBE] : []));
      expect(out.status, out.stderr).toBe(0);
      return path;
    };
    const correct = r.git("rev-parse", "HEAD");
    const ok = stamp("ok.json", false);
    const planted = r.commit({ [`${sub}/src/price.ts`]: PRICE.violation }, "probe (planted)");
    const bad = stamp("planted.json", true);
    r.commit({ [`${sub}/src/price.ts`]: PRICE.correct }, "revert");
    const rec = () => cli(cwd, "probe", "record", PROBE, "--correct", ok, "--violation", bad, ...REPORT_ROOT);
    const bytes = () => readFileSync(join(cwd, RECORD));

    // Unchanged statement: the registry at both commits is found below the root, so the reports are accepted.
    const first = rec();
    expect(first.status, first.stderr).toBe(0);
    const before = bytes();

    // Changed statement: refused, and the reason names the registry by its path from the work-tree root.
    r.commit({ [`${sub}/invariants.yaml`]: REGISTRY.replace(STATEMENT, NEW_STATEMENT) }, "reword INV-01");
    const out = rec();
    expect(out.status, out.stderr).toBe(2);
    expect(out.stdout).toBe("");
    expect(bytes().equals(before)).toBe(true);
    const lines = out.stderr.split("\n");
    for (const test of [CART_TEST, PRICE_TEST]) {
      expect(lines).toContain(reasonLine(test, [
        `at the correct commit ${short(correct)} the statement of INV-01 in ${sub}/invariants.yaml differs from the one in the registry now`,
        `at the planted commit ${short(planted)} the statement of INV-01 in ${sub}/invariants.yaml differs from the one in the registry now`,
      ], true));
    }
  }, MANY);

  it("[INV-37] [INV-38] a statement that is not a text at the planted commit: inconclusive, cannot be read or parsed, nothing written", () => {
    // A one-item list whose item is the current statement converts to the same text; a number does not.
    const cases: [string, string][] = [
      ["a list holding the current statement", `statement:\n      - ${STATEMENT}`],
      ["a number", "statement: 42"],
    ];
    for (const [label, replacement] of cases) {
      const r = setup();
      expect(record(r, run(r, "first")).status, label).toBe(0);
      const before = recordBytes(r)!;
      const sides = run(r, "second", { "invariants.yaml": REGISTRY.replace(`statement: ${STATEMENT}`, replacement) });
      const out = record(r, sides);
      expect(out.status, `${label}: ${out.stderr}`).toBe(2);
      expect(out.stdout, label).toBe("");
      expect(recordBytes(r)!.equals(before), label).toBe(true);
      const lines = out.stderr.split("\n");
      for (const test of [CART_TEST, PRICE_TEST]) {
        expect(lines, label).toContain(reasonLine(test, [
          `at the planted commit ${short(sides.planted)} invariants.yaml cannot be read or parsed (the statement of INV-01 is not a text)`,
        ], true));
      }
      expect(probeTests(r).map((t) => t.state), label).toEqual(["confirmed", "confirmed"]);
    }
  }, MANY);
});
