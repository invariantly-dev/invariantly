import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { REAL_RECORD_FS, recordProbe, type RecordFs } from "../src/probe.js";
import {
  CART_TEST, CART_TESTS, CASE_1, cli, FAILED, HELPER, PRICE, PRICE_TEST, PRICE_TESTS, PROBE, PROBES, put, PY_CART_TEST, PY_CASE_1,
  PY_PRICE_TEST, PY_PRICE_VIOLATION, pytestReport, REPORT_ROOT, repository, SLOW, vitestReport, type Outcome, type Output, type Repository,
  NEVER,
} from "./probe-fixture.js";

// `invariantly probe record` through the built CLI (.ai/specs/2026-12-18-recorded-violation-probe.md, phase 1b,
// step 7): the acceptance probe of the Phasing table, cases 1 to 12 of the minimal example replayed as fixtures, and
// the preconditions, exit codes and the one file it writes. Each case is its own commit in a throw-away repository,
// its report written by hand in Vitest's (or pytest's) shape and stamped with the built CLI; no runner is started.

/** Every output of this file, for the vocabulary test at the end. */
export const seen: string[] = [];

type Changes = Record<string, string | null>;

interface Case {
  /** Changes to case 1's tree for the correct commit, and on top of that for the planted commit. */
  correct?: Changes;
  violation: Changes;
  reports: { correct: [Outcome, Outcome]; violation: [Outcome, Outcome] };
  /** The probe file's extra keys. */
  probe?: string;
  /** Changes to the work tree after the correct commit is checked out (not committed). */
  work?: Changes;
}

interface Recorded { r: Repository; commits: { correct: string; planted: string }; output: Output; text: Output; record?: unknown; ok: string; bad: string }

/** Commits the correct and the planted tree, stamps a report of each, checks the correct commit out, records. */
function replay(c: Case, existing?: Repository): Recorded {
  const r = existing ?? repository({ ...CASE_1, "invariants.probes.yaml": PROBES(c.probe) });
  if (existing && c.probe !== undefined) put(r.dir, { "invariants.probes.yaml": PROBES(c.probe) });
  if (existing) r.git("checkout", "-q", "--detach", "HEAD");
  const correct = r.commit({ ...c.correct }, "correct");
  const ok = r.report(`ok-${correct.slice(0, 7)}.json`, vitestReport(...c.reports.correct));
  expect(cli(r.dir, "stamp", ok).status).toBe(0);
  const planted = r.commit({ ...c.violation }, `probe ${PROBE} (planted, to be reverted)`);
  const bad = r.report(`planted-${planted.slice(0, 7)}.json`, vitestReport(...c.reports.violation));
  expect(cli(r.dir, "stamp", bad, "--probe", PROBE).status).toBe(0);
  r.tree(correct);
  if (c.work) put(r.dir, c.work);
  const output = cli(r.dir, "probe", "record", PROBE, "--correct", ok, "--violation", bad, ...REPORT_ROOT);
  const commits = { correct, planted };
  const text = { status: output.status, stdout: r.clean(output.stdout, commits), stderr: r.clean(output.stderr, commits) };
  seen.push(output.stdout, output.stderr);
  const path = join(r.dir, "invariants.probes.record.json");
  return { r, commits, output, text, ok, bad, ...(existsSync(path) ? { record: JSON.parse(readFileSync(path, "utf8")) } : {}) };
}

const outcomes = (record: unknown) => (record as { entries: { test: string; outcome: string; assertion?: string }[] } | undefined)?.entries
  .map((e) => `${e.outcome}${e.assertion ? ` (${e.assertion})` : ""}: ${e.test}`) ?? [];

const VIOLATION = { "src/price.ts": PRICE.violation };
const BOTH_FAIL: [Outcome, Outcome] = [FAILED.price, FAILED.cart];
const BOTH_PASS: [Outcome, Outcome] = ["passed", "passed"];
const EXPECT_BOTH = `    expect:
      "${PRICE_TEST}": "expected -4 to be +0"
      "${CART_TEST}": "expected 0 to be 1"
`;

describe("the 1b acceptance probe: cases of the minimal example through the built CLI", () => {
  it("[INV-38] cases 1+2: two detected, exit 0", () => {
    const { text, record } = replay({ violation: VIOLATION, reports: { correct: BOTH_PASS, violation: BOTH_FAIL } });
    expect(text.status).toBe(0);
    expect(outcomes(record)).toEqual([`detected (not compared): ${CART_TEST}`, `detected (not compared): ${PRICE_TEST}`]);
    expect(text).toMatchSnapshot();
  }, SLOW);

  it("[INV-38] cases 1+2 with expect for both: two detected, assertion compared, exit 0", () => {
    const { text, record } = replay({ probe: EXPECT_BOTH, violation: VIOLATION, reports: { correct: BOTH_PASS, violation: BOTH_FAIL } });
    expect(text.status).toBe(0);
    expect(outcomes(record)).toEqual([`detected (compared): ${CART_TEST}`, `detected (compared): ${PRICE_TEST}`]);
    expect(text).toMatchSnapshot();
  }, SLOW);

  it("[INV-38] cases 3+4: the unit test not detected, the cart test detected, exit 1", () => {
    const { text, record } = replay({
      correct: { "test/price.test.ts": PRICE_TESTS.weak }, violation: VIOLATION, reports: { correct: BOTH_PASS, violation: ["passed", FAILED.cart] },
    });
    expect(text.status).toBe(1);
    expect(outcomes(record)).toEqual([`detected (not compared): ${CART_TEST}`, `not detected: ${PRICE_TEST}`]);
    expect(text.stdout).toContain("Planted violation INV-01-no-clamp: detected by 1 of 2 linked tests of INV-01");
    expect(text).toMatchSnapshot();
  }, SLOW);

  it("[INV-38] cases 5′+5 (both tests weakened on the correct and on the planted commit): not detected by any linked test, exit 1", () => {
    const weak = { "test/price.test.ts": PRICE_TESTS.weak, "test/cart.test.ts": CART_TESTS.weak };
    const { text, record } = replay({ correct: weak, violation: VIOLATION, reports: { correct: BOTH_PASS, violation: BOTH_PASS } });
    expect(text.status).toBe(1);
    expect(outcomes(record)).toEqual([`not detected: ${CART_TEST}`, `not detected: ${PRICE_TEST}`]);
    expect(text.stdout).toContain("Planted violation INV-01-no-clamp: not detected by any linked test of INV-01");
    expect(text).toMatchSnapshot();
  }, SLOW);

  it("[INV-38] cases 1+5 as listed (case 5's tests differ from case 1's): every test inconclusive, tests differ, exit 2", () => {
    const { text, record } = replay({
      violation: { ...VIOLATION, "test/price.test.ts": PRICE_TESTS.weak, "test/cart.test.ts": CART_TESTS.weak },
      reports: { correct: BOTH_PASS, violation: BOTH_PASS },
    });
    expect(text.status).toBe(2);
    expect(text.stdout).toBe("");
    expect(record).toBeUndefined();
    expect(text).toMatchSnapshot();
  }, SLOW);

  it("[INV-38] cases 1+8 with touches: violation not applied, nothing written, exit 2; without touches both read not detected", () => {
    const unused = { "src/unused.ts": PRICE.violation };
    const touched = replay({ probe: "    touches: [src/price.ts]\n", violation: unused, reports: { correct: BOTH_PASS, violation: BOTH_PASS } });
    expect(touched.text.status).toBe(2);
    expect(touched.text.stderr).toContain("violation not applied: none of src/price.ts (touches) differs between the two commits");
    expect(touched.record).toBeUndefined();
    const untouched = replay({ violation: unused, reports: { correct: BOTH_PASS, violation: BOTH_PASS } });
    expect(untouched.text.status).toBe(1);
    expect(outcomes(untouched.record)).toEqual([`not detected: ${CART_TEST}`, `not detected: ${PRICE_TEST}`]);
    expect({ touched: touched.text, untouched: untouched.text }).toMatchSnapshot();
  }, SLOW);

  it("[INV-38] cases 1+9 (a build failure): not executed, nothing written, exit 2", () => {
    const { text, record } = replay({ violation: { "src/price.ts": PRICE.syntax }, reports: { correct: BOTH_PASS, violation: ["absent", "absent"] } });
    expect(text.status).toBe(2);
    expect(text.stderr).toContain("not executed in the violation run (environment or build failure?)");
    expect(record).toBeUndefined();
    expect(text).toMatchSnapshot();
  }, SLOW);

  it("[INV-38] cases 1+10 with expect: failed for another reason, the earlier entries kept byte for byte, exit 2", () => {
    const first = replay({ probe: EXPECT_BOTH, violation: VIOLATION, reports: { correct: BOTH_PASS, violation: BOTH_FAIL } });
    expect(first.text.status).toBe(0);
    const before = readFileSync(join(first.r.dir, "invariants.probes.record.json"));
    const { text } = replay({ violation: { "src/price.ts": PRICE.throws }, reports: { correct: BOTH_PASS, violation: [FAILED.boom, FAILED.boom] } }, first.r);
    expect(text.status).toBe(2);
    expect(text.stderr).toContain('failed for another reason: its failure message does not contain "expected -4 to be +0"; its earlier entry is kept');
    expect(readFileSync(join(first.r.dir, "invariants.probes.record.json")).equals(before)).toBe(true);
    expect(text).toMatchSnapshot();
  }, SLOW);

  it("[INV-38] cases 1+10 without expect: detected (failure not compared), exit 0", () => {
    const { text, record } = replay({ violation: { "src/price.ts": PRICE.throws }, reports: { correct: BOTH_PASS, violation: [FAILED.boom, FAILED.boom] } });
    expect(text.status).toBe(0);
    expect(text.stdout).toContain("(failure not compared; add expect to tell an assertion from a crash)");
    expect(outcomes(record)).toEqual([`detected (not compared): ${CART_TEST}`, `detected (not compared): ${PRICE_TEST}`]);
    expect(text).toMatchSnapshot();
  }, SLOW);

  it("[INV-38] cases 11+12 with the helper in depends: tests differ between the runs (the helper changed), exit 2", () => {
    const { text, record } = replay({
      probe: "    depends: [test/helpers/assert.ts]\n",
      correct: { "test/price.test.ts": PRICE_TESTS.helper, "test/helpers/assert.ts": HELPER.full },
      violation: { ...VIOLATION, "test/helpers/assert.ts": HELPER.empty },
      reports: { correct: BOTH_PASS, violation: ["passed", FAILED.cart] },
    });
    expect(text.status).toBe(2);
    expect(text.stderr).toContain("tests differ between the runs: test/helpers/assert.ts differs between the correct commit, the planted commit and the work tree");
    expect(record).toBeUndefined();
    expect(text).toMatchSnapshot();
  }, SLOW);

  it("[INV-38] cases 11′+12 (the helper emptied on the correct commit too): the unit test not detected, exit 1", () => {
    const { text, record } = replay({
      probe: "    depends: [test/helpers/assert.ts]\n",
      correct: { "test/price.test.ts": PRICE_TESTS.helper, "test/helpers/assert.ts": HELPER.empty },
      violation: VIOLATION,
      reports: { correct: BOTH_PASS, violation: ["passed", FAILED.cart] },
    });
    expect(text.status).toBe(1);
    expect(outcomes(record)).toEqual([`detected (not compared): ${CART_TEST}`, `not detected: ${PRICE_TEST}`]);
    const entries = (record as { entries: { fingerprint: Record<string, string | null> }[] }).entries;
    expect(entries.map((e) => Object.keys(e.fingerprint))).toEqual([["test/cart.test.ts", "test/helpers/assert.ts"], ["test/helpers/assert.ts", "test/price.test.ts"]]);
    expect(text).toMatchSnapshot();
  }, SLOW);

  it("[INV-38] a pytest JUnit pair of cases 1+2: two detected, exit 0", () => {
    const r = repository({ ...PY_CASE_1, "invariants.probes.yaml": PROBES() });
    const correct = r.git("rev-parse", "HEAD");
    const ok = r.report("ok.xml", pytestReport(false));
    expect(cli(r.dir, "stamp", ok).status).toBe(0);
    const planted = r.commit(PY_PRICE_VIOLATION, "probe");
    const bad = r.report("planted.xml", pytestReport(true));
    expect(cli(r.dir, "stamp", bad, "--probe", PROBE).status).toBe(0);
    r.tree(correct);
    const output = cli(r.dir, "probe", "record", PROBE, "--correct", ok, "--violation", bad);
    seen.push(output.stdout, output.stderr);
    expect(output.status, output.stderr).toBe(0);
    const record = JSON.parse(readFileSync(join(r.dir, "invariants.probes.record.json"), "utf8"));
    expect(outcomes(record)).toEqual([`detected (not compared): ${PY_CART_TEST}`, `detected (not compared): ${PY_PRICE_TEST}`]);
    expect({ status: output.status, stdout: r.clean(output.stdout, { correct, planted }), stderr: output.stderr }).toMatchSnapshot();
  }, SLOW);
});

describe("the record file", () => {
  it("[INV-37] one entry per probe and test, sorted, with the fingerprint, the report hashes and one step of history", () => {
    const first = replay({ violation: VIOLATION, reports: { correct: BOTH_PASS, violation: BOTH_FAIL } });
    const second = replay({
      correct: { "test/price.test.ts": PRICE_TESTS.weak }, violation: VIOLATION, reports: { correct: BOTH_PASS, violation: ["passed", FAILED.cart] },
    }, first.r);
    expect(second.text.status).toBe(1);
    expect(second.text.stdout).toContain(`no longer detects planted violation ${PROBE} (detected it at ${first.commits.planted.slice(0, 7)})`);
    const sha = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
    const [cart, price] = (second.record as { entries: Record<string, unknown>[] }).entries;
    expect(price).toEqual({
      probe: PROBE, rule: "INV-01", test: PRICE_TEST, outcome: "not detected",
      fingerprint: { "test/price.test.ts": sha(join(first.r.dir, "test/price.test.ts")) },
      correct: { commit: second.commits.correct, reports: [sha(second.ok)] },
      violation: { commit: second.commits.planted, reports: [sha(second.bad)] },
      // D45 C: the criteria of the run, the rule's statement as hashed and no expect for this test.
      criteria: { statement: createHash("sha256").update("A discount never makes a price negative.", "utf8").digest("hex"), expect: null },
      previous: { outcome: "detected", violationCommit: first.commits.planted },
      recordedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/), tool: expect.stringMatching(/^@invariantly\/cli@/),
    });
    expect(cart).toMatchObject({ outcome: "detected", previous: { outcome: "detected", violationCommit: first.commits.planted } });
    expect(readFileSync(join(first.r.dir, "invariants.probes.record.json"), "utf8")).toMatch(/^\{\n {2}"invariantlyProbeRecord": 1,\n {2}"entries": \[\n/);
  }, SLOW);

  it("[INV-37] [INV-38] the work tree is compared too: a linked test edited only there is inconclusive, the other is still written", () => {
    const edited = PRICE_TESTS.full.replace("expect(discounted(1, 5)).toBe(0);", "expect(discounted(1, 5)).toBeGreaterThanOrEqual(0);");
    const { text, record } = replay({ violation: VIOLATION, reports: { correct: BOTH_PASS, violation: BOTH_FAIL }, work: { "test/price.test.ts": edited } });
    expect(text.status).toBe(1);
    expect(text.stdout).toContain(`inconclusive  ${PRICE_TEST}: tests differ between the runs: test/price.test.ts differs between the correct commit, the planted commit and the work tree`);
    expect(outcomes(record)).toEqual([`detected (not compared): ${CART_TEST}`]);
    expect(text.stdout).toContain("Planted violation INV-01-no-clamp: detected by 1 of 2 linked tests of INV-01; 1 inconclusive");
  }, SLOW);

  it("[INV-37] writes no file but the record, starts no process, and leaves .git as it was", () => {
    const r = repository({ ...CASE_1, "invariants.probes.yaml": PROBES() });
    const correct = r.git("rev-parse", "HEAD");
    const ok = r.report("ok.json", vitestReport(...BOTH_PASS));
    expect(cli(r.dir, "stamp", ok).status).toBe(0);
    r.commit(VIOLATION, "probe");
    const bad = r.report("planted.json", vitestReport(...BOTH_FAIL));
    expect(cli(r.dir, "stamp", bad, "--probe", PROBE).status).toBe(0);
    r.tree(correct);
    const snapshot = () => {
      const files = new Map<string, string>();
      const walk = (dir: string) => {
        for (const name of readdirSync(dir)) {
          const path = join(dir, name);
          if (statSync(path).isDirectory()) walk(path);
          else files.set(relative(r.root, path), createHash("sha256").update(readFileSync(path)).digest("hex"));
        }
      };
      walk(r.root);
      return files;
    };
    const before = snapshot();
    const output = cli(r.dir, "probe", "record", PROBE, "--correct", ok, "--violation", bad, ...REPORT_ROOT);
    expect(output.status, output.stderr).toBe(0);
    const after = snapshot();
    const changed = [...new Set([...before.keys(), ...after.keys()])].filter((path) => before.get(path) !== after.get(path));
    expect(changed).toEqual(["repo/invariants.probes.record.json"]);
  }, SLOW);

  it("[INV-37] [INV-38] refuses to overwrite a record it cannot read, a leftover temporary file, or a symbolic link", () => {
    const r = repository({ ...CASE_1, "invariants.probes.yaml": PROBES() });
    const correct = r.git("rev-parse", "HEAD");
    const ok = r.report("ok.json", vitestReport(...BOTH_PASS));
    expect(cli(r.dir, "stamp", ok).status).toBe(0);
    r.commit(VIOLATION, "probe");
    const bad = r.report("planted.json", vitestReport(...BOTH_FAIL));
    expect(cli(r.dir, "stamp", bad, "--probe", PROBE).status).toBe(0);
    r.tree(correct);
    const record = () => cli(r.dir, "probe", "record", PROBE, "--correct", ok, "--violation", bad, ...REPORT_ROOT);
    const path = join(r.dir, "invariants.probes.record.json");
    const outputs: Record<string, Output> = {};
    writeFileSync(path, '{"invariantlyProbeRecord": 2, "entries": []}');
    outputs.version = record();
    expect(readFileSync(path, "utf8")).toBe('{"invariantlyProbeRecord": 2, "entries": []}');
    writeFileSync(path, "{ not json");
    outputs.malformed = record();
    expect(readFileSync(path, "utf8")).toBe("{ not json");
    put(r.dir, { "invariants.probes.record.json": null, ".invariants.probes.record.json.tmp": "left over" });
    outputs.leftover = record();
    expect(existsSync(path)).toBe(false);
    put(r.dir, { ".invariants.probes.record.json.tmp": null });
    symlinkSync(join(r.root, "elsewhere.json"), path);
    outputs.symlink = record();
    expect(existsSync(join(r.root, "elsewhere.json"))).toBe(false);
    for (const output of Object.values(outputs)) {
      expect(output.status).toBe(2);
      expect(output.stdout).toBe("");
      seen.push(output.stderr);
    }
    expect(Object.fromEntries(Object.entries(outputs).map(([k, o]) => [k, r.clean(o.stderr)]))).toMatchSnapshot();
  }, SLOW);
});

describe("the write: one exclusive create, the record re-read, one rename", () => {
  const schema = JSON.parse(readFileSync(new URL("../../../schema/invariants.v0.schema.json", import.meta.url), "utf8")) as object;
  const probeSchema = JSON.parse(readFileSync(new URL("../../../schema/invariants-probes.v0.schema.json", import.meta.url), "utf8")) as object;
  const real: RecordFs = {
    open: async (path, flags, mode) => (await import("node:fs/promises")).open(path, flags, mode),
    rename: async (from, to) => (await import("node:fs/promises")).rename(from, to),
    unlink: async (path) => (await import("node:fs/promises")).unlink(path),
    reread: async (path) => (existsSync(path) ? readFileSync(path) : undefined),
  };
  function ready() {
    const r = repository({ ...CASE_1, "invariants.probes.yaml": PROBES() });
    const correct = r.git("rev-parse", "HEAD");
    const ok = r.report("ok.json", vitestReport(...BOTH_PASS));
    expect(cli(r.dir, "stamp", ok).status).toBe(0);
    r.commit(VIOLATION, "probe");
    const bad = r.report("planted.json", vitestReport(...BOTH_FAIL));
    expect(cli(r.dir, "stamp", bad, "--probe", PROBE).status).toBe(0);
    r.tree(correct);
    const options = {
      probe: PROBE, correct: [ok], violation: [bad], roots: ["/w"], file: join(r.dir, "invariants.yaml"), schema, probeSchema, tool: "@invariantly/cli@test",
    };
    return { r, options };
  }

  it("[INV-37] [INV-38] a record changed while probe record ran is not overwritten; the temporary file is removed", async () => {
    const { r, options } = ready();
    const result = await recordProbe(options, { ...real, reread: async () => Buffer.from("{}") });
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toEqual([]);
    expect(result.stderr.join("\n")).toMatch(/changed while probe record ran \(record again\)\nRecord: not written; .*invariants\.probes\.record\.json (does not exist|is unchanged)$/);
    expect(readdirSync(r.dir).filter((name) => name.includes("record"))).toEqual([]);
  }, SLOW);

  /** The real file system, with `plant` run right after the temporary file is created: the real re-read follows. */
  const appearing = (plant: () => void): RecordFs => ({
    ...REAL_RECORD_FS,
    open: async (path, flags, mode) => {
      const handle = await REAL_RECORD_FS.open(path, flags, mode);
      plant();
      return handle;
    },
  });

  it("[INV-37] a record absent at the start that appears as a symbolic link before the rename is not replaced", async () => {
    const { r, options } = ready();
    const record = join(r.dir, "invariants.probes.record.json");
    const outside = join(r.root, "outside.json");
    writeFileSync(outside, "outside the repository\n");
    const result = await recordProbe(options, appearing(() => symlinkSync(outside, record)));
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toEqual([]);
    expect(result.stderr.join("\n")).toMatch(/changed while probe record ran \(record again\)\nRecord: not written; .*invariants\.probes\.record\.json (does not exist|is unchanged)$/);
    expect(lstatSync(record).isSymbolicLink()).toBe(true);
    expect(readlinkSync(record)).toBe(outside);
    expect(readFileSync(outside, "utf8")).toBe("outside the repository\n");
    expect(existsSync(join(r.dir, ".invariants.probes.record.json.tmp"))).toBe(false);
  }, SLOW);

  it("[INV-37] a record absent at the start that appears as a regular file over 1 MiB before the rename is not replaced", async () => {
    const { r, options } = ready();
    const record = join(r.dir, "invariants.probes.record.json");
    const large = Buffer.alloc(1024 * 1024 + 1, 0x7b);
    const result = await recordProbe(options, appearing(() => writeFileSync(record, large)));
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toEqual([]);
    expect(result.stderr.join("\n")).toMatch(/changed while probe record ran \(record again\)\nRecord: not written; .*invariants\.probes\.record\.json (does not exist|is unchanged)$/);
    expect(readFileSync(record).equals(large)).toBe(true);
    expect(existsSync(join(r.dir, ".invariants.probes.record.json.tmp"))).toBe(false);
  }, SLOW);

  it("[INV-37] [INV-38] a failing rename leaves no record and no temporary file", async () => {
    const { r, options } = ready();
    const result = await recordProbe(options, { ...real, rename: async () => { throw Object.assign(new Error("no"), { code: "EXDEV" }); } });
    expect(result).toMatchObject({ exitCode: 2, stdout: [] });
    expect(result.stderr.join("\n")).toMatch(/cannot replace \(EXDEV\)\nRecord: not written; .*invariants\.probes\.record\.json does not exist$/);
    expect(readdirSync(r.dir).filter((name) => name.includes("record"))).toEqual([]);
  }, SLOW);

  it("[INV-37] writes through .invariants.probes.record.json.tmp and one rename, with an exclusive, non-following create", async () => {
    const { options } = ready();
    const calls: string[] = [];
    const { constants } = await import("node:fs");
    const result = await recordProbe(options, {
      ...real,
      open: (path, flags, mode) => {
        calls.push(`open ${relative(options.file.replace(/invariants\.yaml$/, ""), path)} excl=${(flags & constants.O_EXCL) !== 0} nofollow=${(flags & (constants.O_NOFOLLOW ?? 0)) === (constants.O_NOFOLLOW ?? 0)}`);
        return real.open(path, flags, mode);
      },
      rename: (from, to) => {
        calls.push(`rename ${relative(options.file.replace(/invariants\.yaml$/, ""), from)} ${relative(options.file.replace(/invariants\.yaml$/, ""), to)}`);
        return real.rename(from, to);
      },
    });
    expect(result.exitCode).toBe(0);
    expect(calls).toEqual([
      "open .invariants.probes.record.json.tmp excl=true nofollow=true",
      "rename .invariants.probes.record.json.tmp invariants.probes.record.json",
    ]);
  }, SLOW);
});

describe("preconditions: each failure exits 2, prints nothing on stdout and writes nothing", () => {
  /** A repository with case 1 committed and stamped, and the planted commit, not yet stamped. */
  function setup(probe = "") {
    const r = repository({ ...CASE_1, "invariants.probes.yaml": PROBES(probe) });
    const correct = r.git("rev-parse", "HEAD");
    const ok = r.report("ok.json", vitestReport(...BOTH_PASS));
    expect(cli(r.dir, "stamp", ok).status).toBe(0);
    const planted = r.commit(VIOLATION, "probe");
    const bad = r.report("planted.json", vitestReport(...BOTH_FAIL));
    return { r, correct, planted, ok, bad };
  }
  const refused = (r: Repository, output: Output, commits: Record<string, string> = {}) => {
    seen.push(output.stdout, output.stderr);
    expect(output.status, output.stderr).toBe(2);
    expect(output.stdout).toBe("");
    expect(existsSync(join(r.dir, "invariants.probes.record.json"))).toBe(false);
    expect(existsSync(join(r.dir, ".invariants.probes.record.json.tmp"))).toBe(false);
    return r.clean(output.stderr, commits);
  };

  it("[INV-38] reports without a sidecar, without the probe mark, marked on the correct side, or changed after stamping", () => {
    const { r, correct, planted, ok, bad } = setup();
    const record = (c = ok, v = bad) => cli(r.dir, "probe", "record", PROBE, "--correct", c, "--violation", v, ...REPORT_ROOT);
    const commits = { correct, planted };
    const out: Record<string, string> = {};
    out["no sidecar"] = refused(r, record());
    expect(cli(r.dir, "stamp", bad).status).toBe(0);
    out["no probe mark"] = refused(r, record());
    out["wrong probe"] = (() => {
      put(r.root, { "reports/planted.json.provenance.json": null });
      expect(cli(r.dir, "stamp", bad, "--probe", "INV-01-other").status).toBe(0);
      return refused(r, record(), commits);
    })();
    put(r.root, { "reports/planted.json.provenance.json": null });
    expect(cli(r.dir, "stamp", bad, "--probe", PROBE).status).toBe(0);
    out["planted on the correct side"] = refused(r, record(bad, bad), commits);
    writeFileSync(bad, `${readFileSync(bad, "utf8")} `);
    out["changed after stamping"] = refused(r, record(), commits);
    expect(out).toMatchSnapshot();
  }, SLOW);

  it("[INV-38] both sides on one commit, two commits on one side, a probe or rule unknown, no probe file, an expect key naming no linked test", () => {
    const { r, correct, planted, ok, bad } = setup(`    expect:\n      "test/price.test.ts::no such test": "x"\n`);
    expect(cli(r.dir, "stamp", bad, "--probe", PROBE).status).toBe(0);
    const sameCommit = r.report("planted-too.json", vitestReport(...BOTH_FAIL));
    // Stamped on the planted commit, so --correct ok and --violation both on different commits; then one correct
    // report from the planted commit.
    const lateOk = r.report("late-ok.json", vitestReport(...BOTH_PASS));
    expect(cli(r.dir, "stamp", lateOk).status).toBe(0);
    expect(cli(r.dir, "stamp", sameCommit, "--probe", PROBE).status).toBe(0);
    r.tree(correct);
    const commits = { correct, planted };
    const record = (...args: string[]) => cli(r.dir, "probe", "record", ...args, ...REPORT_ROOT);
    const out = {
      "one commit": refused(r, record(PROBE, "--correct", lateOk, "--violation", bad), commits),
      "two commits on one side": refused(r, record(PROBE, "--correct", ok, "--correct", lateOk, "--violation", bad), commits),
      "unknown probe": refused(r, record("INV-01-other", "--correct", ok, "--violation", bad), commits),
      "expect names no linked test": refused(r, record(PROBE, "--correct", ok, "--violation", bad), commits),
      "unknown rule": (() => {
        put(r.dir, { "invariants.probes.yaml": PROBES().replace("rule: INV-01", "rule: INV-07") });
        return refused(r, record(PROBE, "--correct", ok, "--violation", bad), commits);
      })(),
      "no probe file": (() => {
        put(r.dir, { "invariants.probes.yaml": null });
        return refused(r, record(PROBE, "--correct", ok, "--violation", bad), commits);
      })(),
    };
    expect(out).toMatchSnapshot();
  }, SLOW);

  it("[INV-38] a registry in a package: a report stamped for a sibling directory or with no directory is refused, one for the package accepted", () => {
    const inPackage = Object.fromEntries(Object.entries({ ...CASE_1, "invariants.probes.yaml": PROBES() }).map(([name, text]) => [`packages/a/${name}`, text]));
    const r = repository({ ...inPackage, "packages/b/README.md": "Another package.\n" });
    const correct = r.git("rev-parse", "HEAD");
    const ok = r.report("ok.json", vitestReport(...BOTH_PASS));
    expect(cli(r.dir, "stamp", ok, "--scope", "packages/a").status).toBe(0);
    const planted = r.commit({ "packages/a/src/price.ts": PRICE.violation }, "probe");
    const bad = r.report("planted.json", vitestReport(...BOTH_FAIL));
    expect(cli(r.dir, "stamp", bad, "--scope", "packages/b", "--probe", PROBE).status).toBe(0);
    r.tree(correct);
    const commits = { correct, planted };
    const record = () => cli(r.dir, "probe", "record", PROBE, "--correct", ok, "--violation", bad, ...REPORT_ROOT, "packages/a/invariants.yaml");
    const written = join(r.dir, "packages/a/invariants.probes.record.json");
    const out: Record<string, string> = {};
    // Refused: refused() checks the root; the record would be written in packages/a.
    const sibling = record();
    expect(existsSync(written)).toBe(false);
    out.sibling = refused(r, sibling, commits);
    expect(out.sibling).toContain(`its manifest records the directory packages/b, not the registry's directory packages/a or one below it`);
    // Stamped again for the registry's directory: accepted.
    put(r.root, { "reports/planted.json.provenance.json": null });
    r.tree(planted);
    expect(cli(r.dir, "stamp", bad, "--scope", "packages/a", "--probe", PROBE).status).toBe(0);
    r.tree(correct);
    const accepted = record();
    seen.push(accepted.stdout, accepted.stderr);
    expect(accepted.status, accepted.stderr).toBe(0);
    expect(existsSync(written)).toBe(true);
    put(r.dir, { "packages/a/invariants.probes.record.json": null });
    // A manifest that records no directory (0.0.13 to 0.0.19) under a package registry: refused.
    const sidecar = `${ok}.provenance.json`;
    const { directory: _d, ...manifest } = JSON.parse(readFileSync(sidecar, "utf8")) as Record<string, unknown>;
    writeFileSync(sidecar, `${JSON.stringify(manifest, null, 2)}\n`);
    const none = record();
    expect(existsSync(written)).toBe(false);
    out["no directory"] = refused(r, none, commits);
    expect(out["no directory"]).toContain("its manifest records no directory, and the registry is in packages/a");
    expect(out).toMatchSnapshot();
  }, SLOW);

  it("[INV-38] usage errors", () => {
    const { r, ok, bad } = setup();
    const calls: string[][] = [
      ["probe"], ["probe", "list"], ["probe", "record"], ["probe", "record", "bad id"], ["probe", "record", PROBE, "--correct", ok],
      ["probe", "record", PROBE, "--violation", bad], ["probe", "record", PROBE, "--correct", ok, "--violation", bad, "a.yaml", "b.yaml"],
      ["probe", "record", PROBE, "--correct", ok, "--violation", bad, "--json"], ["probe", "record", PROBE, "--correct", "", "--violation", bad],
      ["probe", "record", PROBE, "--correct", ok, "--violation", bad, "--report-root", "../w"],
      ["probe", "record", PROBE, ...Array.from({ length: 33 }, () => ["--correct", ok]).flat(), "--violation", bad],
      ["probe", "record", PROBE, "--correct", ok, "--violation", bad, "missing.yaml"],
    ];
    const out = Object.fromEntries(calls.map((args) => [args.slice(0, 12).join(" ").replaceAll(r.root, "<tmp>"), r.clean(refused(r, cli(r.dir, ...args)))]));
    expect(out).toMatchSnapshot();
  }, SLOW);
});


describe("vocabulary", () => {
  it("[INV-38] no output of probe record, no probe record help text and no line of the docs section uses a never-used word", () => {
    const help = cli(process.cwd(), "--help").stdout;
    const entry = help.slice(help.indexOf("  invariantly probe record"), help.indexOf("  invariantly --version"));
    const exit = help.slice(help.indexOf("  probe     "), help.indexOf("--json documents carry"));
    const docs = readFileSync(new URL("../../../docs/commands.md", import.meta.url), "utf8");
    const section = docs.slice(docs.indexOf("## Record a probe"), docs.indexOf("\n## ", docs.indexOf("## Record a probe") + 1));
    const schemaText = readFileSync(new URL("../../../schema/invariants-probes.v0.schema.json", import.meta.url), "utf8");
    expect(entry.length).toBeGreaterThan(100);
    expect(exit.length).toBeGreaterThan(100);
    expect(section.length).toBeGreaterThan(1000);
    expect(seen.join("").length).toBeGreaterThan(1000);
    for (const [origin, text] of Object.entries({ outputs: seen.join("\n"), help: entry + exit, docs: section, schema: schemaText })) {
      for (const word of NEVER) expect(text, `${origin}: ${word}`).not.toMatch(word);
    }
  });

  it("[INV-39] no doc text about probe states in check uses a never-used word (phase 1c: commands, green check, status, security)", () => {
    const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");
    const between = (text: string, start: string, end: string) => {
      const from = text.indexOf(start);
      expect(from, start).toBeGreaterThan(-1);
      const to = text.indexOf(end, from + start.length);
      return text.slice(from, to < 0 ? undefined : to);
    };
    const commands = read("docs/commands.md");
    const texts = {
      "commands.md, What check shows": between(commands, "### What `check` shows: probe states", "\n## "),
      "commands.md, check": between(commands, "A passing `check` means every rule has an active marked or linked test", "\n"),
      "green-check.md, Would the linked test catch a violation?": between(read("docs/green-check.md"), "## Would the linked test catch a violation?", "\n## "),
      "status.md, Probes": between(read("docs/status.md"), "- Probes:", "\n"),
      "SECURITY.md, probe states": between(read("SECURITY.md"), "- `invariantly check` (probe states", "\n"),
      "CHANGELOG.md, probe states": between(read("CHANGELOG.md"), "- **`check` shows, per probe and linked test", "\n"),
    };
    for (const [origin, text] of Object.entries(texts)) {
      expect(text.length, origin).toBeGreaterThan(100);
      for (const word of NEVER) expect(text, `${origin}: ${word}`).not.toMatch(word);
    }
  });
});
