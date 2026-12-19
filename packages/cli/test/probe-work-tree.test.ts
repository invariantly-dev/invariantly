import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { workTreeFinding, workTreeRefusal } from "../src/probe.js";
import {
  bin, CART, CART_TEST, CASE_1, cli, FAILED, NEVER, PRICE, PRICE_TEST, PROBE, PROBES, put, REPORT_ROOT, repository, SLOW, vitestReport,
  type Outcome, type Output, type Repository,
} from "./probe-fixture.js";

// The work tree check of `probe record` (.ai/specs/2026-12-19-probe-record-work-tree-guard.md; owner decision D48,
// answers Q1 (a) and Q2 (a)) and the `Record:` line, through the built CLI on the probe spec's minimal example.
// Before any linked test is judged, every file that differs between the correct and the planted commit must equal
// its version in the correct commit in the work tree; otherwise nothing is written, the paths are named on stderr,
// stdout stays empty and the exit code is 2. The index and HEAD are not read. Each case is its own throw-away
// repository; the reports are written by hand and stamped with the built CLI; no test runner is started.

/** Every output of this file, for the vocabulary test at the end. */
const seen: string[] = [];

type Changes = Record<string, string | null>;
const BOTH_PASS: [Outcome, Outcome] = ["passed", "passed"];
const BOTH_FAIL: [Outcome, Outcome] = [FAILED.price, FAILED.cart];
const RECORD = "invariants.probes.record.json";
const TEMP = ".invariants.probes.record.json.tmp";

interface Planted {
  r: Repository;
  correct: string;
  planted: string;
  ok: string;
  bad: string;
  /** Runs `probe record` from the main work tree as it is now. */
  record(): Output;
  /** `record()` with the temporary directory and the two commits replaced. */
  cleaned(out: Output): Output;
}

/**
 * Case 1 (plus `base`) committed and stamped as the correct commit; `violation` committed on top of it in the main
 * work tree and stamped with --probe as the planted commit. The work tree is left at the planted commit (HEAD too):
 * each test then puts it into the state it needs.
 */
function plant(violation: Changes, options: { base?: Changes; probe?: string; reports?: [Outcome, Outcome] } = {}): Planted {
  const r = repository({ ...CASE_1, "invariants.probes.yaml": PROBES(options.probe), ...(options.base as Record<string, string> | undefined) });
  const correct = r.git("rev-parse", "HEAD");
  const ok = r.report("ok.json", vitestReport(...BOTH_PASS));
  expect(cli(r.dir, "stamp", ok).status).toBe(0);
  const planted = r.commit(violation, `probe ${PROBE} (planted, never merged)`);
  const bad = r.report("planted.json", vitestReport(...(options.reports ?? BOTH_FAIL)));
  expect(cli(r.dir, "stamp", bad, "--probe", PROBE).status).toBe(0);
  return wrap(r, correct, planted, ok, bad);
}

function wrap(r: Repository, correct: string, planted: string, ok: string, bad: string): Planted {
  const commits = { correct, planted };
  return {
    r, correct, planted, ok, bad,
    record: () => {
      const out = cli(r.dir, "probe", "record", PROBE, "--correct", ok, "--violation", bad, ...REPORT_ROOT);
      seen.push(out.stdout, out.stderr);
      return out;
    },
    cleaned: (out) => ({ status: out.status, stdout: r.clean(out.stdout, commits), stderr: r.clean(out.stderr, commits) }),
  };
}

/** Asserts a refusal: exit 2, stdout empty, no record and no temporary file (or the record unchanged byte for byte). */
function refusedBy(p: Planted, out: Output, before?: Buffer): string {
  expect(out.status, out.stderr).toBe(2);
  expect(out.stdout).toBe("");
  const record = join(p.r.dir, RECORD);
  if (before === undefined) expect(existsSync(record)).toBe(false);
  else expect(readFileSync(record).equals(before)).toBe(true);
  expect(existsSync(join(p.r.dir, TEMP))).toBe(false);
  // A refusal judges no test: no outcome line, no header.
  expect(out.stderr).not.toMatch(/^ {2}(detected|not detected|inconclusive) /m);
  expect(out.stderr).not.toContain(`probe ${PROBE} (planted violation of`);
  return p.cleaned(out).stderr;
}

const written = (p: Planted, out: Output, status: 0 | 1): void => {
  expect(out.status, out.stderr).toBe(status);
  expect(out.stderr).toBe("");
  expect(existsSync(join(p.r.dir, RECORD))).toBe(true);
};

const VIOLATION = { "src/price.ts": PRICE.violation };
const END = (lines: string) => `Record: not written; ${RECORD} does not exist\nPlanted violation ${PROBE}: no test judged; record again when every listed file equals its version in the correct commit <correct7>\n${lines}`;

describe("the four states of the acceptance probe (D48), through the built CLI", () => {
  it("[INV-37] [INV-38] state 1: planted only in a separate worktree, recorded from the main one: written, exit 0", () => {
    const r = repository({ ...CASE_1, "invariants.probes.yaml": PROBES() });
    const correct = r.git("rev-parse", "HEAD");
    const ok = r.report("ok.json", vitestReport(...BOTH_PASS));
    expect(cli(r.dir, "stamp", ok).status).toBe(0);
    // The documented procedure: a separate worktree, the planted commit made and stamped there.
    const wt = join(r.root, "probe-wt");
    r.git("worktree", "add", "-q", "--detach", wt, "HEAD");
    put(wt, VIOLATION);
    const inWt = (...args: string[]) => {
      const run = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], {
        cwd: wt, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_DATE: "2026-12-17T10:00:00Z", GIT_COMMITTER_DATE: "2026-12-17T10:00:00Z" },
      });
      expect(run.status, run.stderr).toBe(0);
      return run.stdout.trim();
    };
    inWt("commit", "-q", "-am", `probe ${PROBE} (planted, never merged)`);
    const planted = inWt("rev-parse", "HEAD");
    const bad = r.report("planted.json", vitestReport(...BOTH_FAIL));
    expect(cli(wt, "stamp", bad, "--probe", PROBE).status).toBe(0);
    // The main work tree: HEAD, index and files at the correct commit.
    expect(r.git("rev-parse", "HEAD")).toBe(correct);
    expect(r.git("status", "--porcelain")).toBe("");
    const p = wrap(r, correct, planted, ok, bad);
    const out = p.record();
    written(p, out, 0);
    expect(p.cleaned(out).stdout.split("\n").slice(-3)).toEqual([
      `Record: written; ${RECORD}, 2 entries`,
      `Planted violation ${PROBE}: detected by 2 of 2 linked tests of INV-01`,
      "",
    ]);
    // Nothing in the separate worktree was touched.
    expect(readFileSync(join(wt, "src/price.ts"), "utf8")).toBe(PRICE.violation);
  }, SLOW);

  it("[INV-37] [INV-38] state 2: one planted file left in the work tree: refused, the path named, exit 2", () => {
    const p = plant(VIOLATION);
    p.r.tree(p.correct);
    put(p.r.dir, VIOLATION);
    const stderr = refusedBy(p, p.record());
    expect(stderr).toBe([
      `✖ planted violation ${PROBE} is still in the work tree:`,
      "  src/price.ts: equal to its version in the planted commit <planted7>",
      END(""),
    ].join("\n"));
    // The tool changes no file of the user's.
    expect(readFileSync(join(p.r.dir, "src/price.ts"), "utf8")).toBe(PRICE.violation);
  }, SLOW);

  it("[INV-37] [INV-38] state 3: the planted version only in the index, the file on disk correct: written (the index is not read)", () => {
    const p = plant(VIOLATION);
    p.r.tree(p.correct);
    put(p.r.dir, VIOLATION);
    p.r.git("add", "src/price.ts");
    put(p.r.dir, { "src/price.ts": PRICE.correct });
    expect(p.r.git("status", "--porcelain")).toBe("MM src/price.ts");
    written(p, p.record(), 0);
    // The index is left as it was.
    expect(p.r.git("status", "--porcelain").split("\n")).toEqual(["MM src/price.ts", `?? ${RECORD}`]);
  }, SLOW);

  it("[INV-37] [INV-38] state 4: the planted change plus a comment: a third version, refused with the reason, exit 2", () => {
    const p = plant(VIOLATION);
    p.r.tree(p.correct);
    put(p.r.dir, { "src/price.ts": `// TODO take this back\n${PRICE.violation}` });
    const stderr = refusedBy(p, p.record());
    expect(stderr).toBe([
      `✖ cannot confirm that the work tree no longer holds planted violation ${PROBE}:`,
      "  src/price.ts: equal neither to the correct commit <correct7> nor to the planted commit <planted7>",
      END(""),
    ].join("\n"));
    // Nothing says or implies that the planted violation is gone.
    expect(stderr).not.toMatch(/\b(reverted|restored|clean|safe|gone|taken back|removed)\b/i);
  }, SLOW);
});

describe("the work tree check: which files, and what it finds", () => {
  it("[INV-37] [INV-38] partial revert: three files planted, two taken back: refused, only the third named", () => {
    const p = plant({ ...VIOLATION, "src/cart.ts": `${CART}// planted\n`, "src/round.ts": "export const round = Math.round;\n" });
    p.r.tree(p.correct);
    put(p.r.dir, { "src/cart.ts": `${CART}// planted\n` });
    expect(refusedBy(p, p.record())).toBe([
      `✖ planted violation ${PROBE} is still in the work tree:`,
      "  src/cart.ts: equal to its version in the planted commit <planted7>",
      END(""),
    ].join("\n"));
  }, SLOW);

  it("[INV-37] [INV-38] a run interrupted before record (the planted commit still checked out): refused, every planted file named", () => {
    const p = plant({ ...VIOLATION, "src/cart.ts": `${CART}// planted\n`, "src/round.ts": "export const round = Math.round;\n" });
    // HEAD and the work tree are the planted commit.
    expect(refusedBy(p, p.record())).toBe([
      `✖ planted violation ${PROBE} is still in the work tree:`,
      "  src/cart.ts: equal to its version in the planted commit <planted7>",
      "  src/price.ts: equal to its version in the planted commit <planted7>",
      "  src/round.ts: equal to its version in the planted commit <planted7>",
      END(""),
    ].join("\n"));
  }, SLOW);

  it("[INV-37] [INV-38] not detected with every planted file taken back: written, exit 1, as before", () => {
    const p = plant(VIOLATION, { reports: BOTH_PASS });
    p.r.tree(p.correct);
    const out = p.record();
    written(p, out, 1);
    expect(p.cleaned(out).stdout.split("\n").slice(-3)).toEqual([
      `Record: written; ${RECORD}, 2 entries`,
      `Planted violation ${PROBE}: not detected by any linked test of INV-01`,
      "",
    ]);
  }, SLOW);

  it("[INV-37] [INV-38] an added and a deleted file, each left planted and each taken back", () => {
    const p = plant({ ...VIOLATION, "src/new.ts": "export const added = 1;\n", "src/old.ts": null }, { base: { "src/old.ts": "export const old = 1;\n" } });
    p.r.tree(p.correct);
    // Both taken back: the added file absent, the deleted file present with the correct content.
    const out = p.record();
    written(p, out, 0);
    rmSync(join(p.r.dir, RECORD));
    // Both left planted.
    put(p.r.dir, { "src/new.ts": "export const added = 1;\n", "src/old.ts": null });
    expect(refusedBy(p, p.record())).toBe([
      `✖ planted violation ${PROBE} is still in the work tree:`,
      "  src/new.ts: equal to its version in the planted commit <planted7>",
      "  src/old.ts: absent, as the planted commit <planted7> left it (it is in the correct commit <correct7>)",
      END(""),
    ].join("\n"));
    // Each as a third version.
    put(p.r.dir, { "src/new.ts": "export const added = 2;\n", "src/old.ts": "export const old = 2;\n" });
    expect(refusedBy(p, p.record())).toBe([
      `✖ cannot confirm that the work tree no longer holds planted violation ${PROBE}:`,
      "  src/new.ts: equal neither to the correct commit <correct7> nor to the planted commit <planted7>",
      "  src/old.ts: equal neither to the correct commit <correct7> nor to the planted commit <planted7>",
      END(""),
    ].join("\n"));
    // The added file left alone, the deleted one taken back.
    put(p.r.dir, { "src/new.ts": "export const added = 1;\n", "src/old.ts": "export const old = 1;\n" });
    expect(refusedBy(p, p.record())).toContain("  src/new.ts: equal to its version in the planted commit <planted7>\nRecord:");
  }, SLOW);

  it("[INV-37] [INV-38] an unreadable file (a symbolic link, a directory, over 64 MiB, no permission): refused, the reason named, exit 2", () => {
    const p = plant({ ...VIOLATION, "src/cart.ts": `${CART}// planted\n`, "src/big.bin": "small\n", "src/locked.ts": "export const locked = 2;\n" },
      { base: { "src/big.bin": "tiny\n", "src/locked.ts": "export const locked = 1;\n" } });
    p.r.tree(p.correct);
    rmSync(join(p.r.dir, "src/price.ts"));
    symlinkSync(join(p.r.dir, "src/cart.ts"), join(p.r.dir, "src/price.ts"));
    rmSync(join(p.r.dir, "src/cart.ts"));
    mkdirSync(join(p.r.dir, "src/cart.ts"));
    writeFileSync(join(p.r.dir, "src/big.bin"), "");
    truncateSync(join(p.r.dir, "src/big.bin"), 64 * 1024 * 1024 + 1);
    const root = process.getuid?.() === 0;
    if (!root) chmodSync(join(p.r.dir, "src/locked.ts"), 0o000);
    try {
      const stderr = refusedBy(p, p.record());
      expect(stderr).toBe([
        `✖ cannot confirm that the work tree no longer holds planted violation ${PROBE}:`,
        "  src/big.bin: cannot be read (larger than 64 MiB)",
        "  src/cart.ts: cannot be read (not a regular file)",
        ...(root ? [] : ["  src/locked.ts: cannot read (EACCES)"]),
        "  src/price.ts: cannot be read (a symbolic link)",
        END(""),
      ].join("\n"));
    } finally {
      if (!root) chmodSync(join(p.r.dir, "src/locked.ts"), 0o644);
    }
  }, SLOW);

  it("[INV-37] [INV-38] a mode-only change never refuses, in either mode in the work tree", () => {
    const r = repository({ ...CASE_1, "invariants.probes.yaml": PROBES() });
    const correct = r.git("rev-parse", "HEAD");
    const ok = r.report("ok.json", vitestReport(...BOTH_PASS));
    expect(cli(r.dir, "stamp", ok).status).toBe(0);
    put(r.dir, VIOLATION);
    chmodSync(join(r.dir, "src/cart.ts"), 0o755);
    const planted = r.commit({}, "probe");
    expect(r.git("diff", "--name-only", correct, planted).split("\n")).toEqual(["src/cart.ts", "src/price.ts"]);
    const bad = r.report("planted.json", vitestReport(...BOTH_FAIL));
    expect(cli(r.dir, "stamp", bad, "--probe", PROBE).status).toBe(0);
    const p = wrap(r, correct, planted, ok, bad);
    r.tree(correct);
    written(p, p.record(), 0);
    rmSync(join(r.dir, RECORD));
    chmodSync(join(r.dir, "src/cart.ts"), 0o755);
    written(p, p.record(), 0);
  }, SLOW);

  it("[INV-37] [INV-38] touches does not narrow the set: a planted file outside touches is checked too", () => {
    const p = plant({ ...VIOLATION, "src/cart.ts": `${CART}// planted\n` }, { probe: "    touches: [src/price.ts]\n" });
    p.r.tree(p.correct);
    put(p.r.dir, { "src/cart.ts": `${CART}// planted\n` });
    expect(refusedBy(p, p.record())).toContain("  src/cart.ts: equal to its version in the planted commit <planted7>\n");
  }, SLOW);

  it("[INV-37] [INV-38] the registry, a linked test file and a depends file are compared like any file", () => {
    const registry = `${CASE_1["invariants.yaml"]}  - id: INV-02\n    statement: Another rule.\n    source: Example\n    rationale: Planted.\n    status: proposed\n`;
    const helper = "export const helper = 1;\n";
    const p = plant({ ...VIOLATION, "invariants.yaml": registry, "test/price.test.ts": `${CASE_1["test/price.test.ts"]}// planted\n`, "test/helper.ts": `${helper}// planted\n` },
      { base: { "test/helper.ts": helper }, probe: "    depends: [test/helper.ts]\n" });
    p.r.tree(p.correct);
    put(p.r.dir, { "invariants.yaml": registry, "test/price.test.ts": `${CASE_1["test/price.test.ts"]}// planted\n`, "test/helper.ts": `${helper}// planted\n` });
    expect(refusedBy(p, p.record())).toBe([
      `✖ planted violation ${PROBE} is still in the work tree:`,
      "  invariants.yaml: equal to its version in the planted commit <planted7>",
      "  test/helper.ts: equal to its version in the planted commit <planted7>",
      "  test/price.test.ts: equal to its version in the planted commit <planted7>",
      END(""),
    ].join("\n"));
  }, SLOW);
});

describe("a refusal writes nothing", () => {
  it("[INV-37] [INV-38] an existing record is kept byte for byte, no temporary file is created, a leftover one is not touched", () => {
    const p = plant(VIOLATION);
    p.r.tree(p.correct);
    written(p, p.record(), 0);
    const before = readFileSync(join(p.r.dir, RECORD));
    put(p.r.dir, VIOLATION);
    const stderr = refusedBy(p, p.record(), before);
    expect(stderr.split("\n").slice(-3)).toEqual([
      `Record: not written; ${RECORD} is unchanged`,
      `Planted violation ${PROBE}: no test judged; record again when every listed file equals its version in the correct commit <correct7>`,
      "",
    ]);
    // A leftover temporary file: the check runs before it is looked at; it stays as it was.
    writeFileSync(join(p.r.dir, TEMP), "left over\n");
    const again = p.record();
    expect(again.status).toBe(2);
    expect(again.stdout).toBe("");
    expect(again.stderr).toContain(`✖ planted violation ${PROBE} is still in the work tree:`);
    expect(readFileSync(join(p.r.dir, TEMP), "utf8")).toBe("left over\n");
    expect(readFileSync(join(p.r.dir, RECORD)).equals(before)).toBe(true);
  }, SLOW);
});

describe("exempt paths (Q2 (a)): the probe file, the record file and every patch path", () => {
  it("[INV-37] [INV-38] left as in the planted commit they do not refuse, and none of them is opened for the check; no write but the record, no process", () => {
    const patch = "probes/INV-01-no-clamp.patch";
    const other = "probes/other.patch";
    const probes = `${PROBES(`    patch: ${patch}\n`)}  - id: INV-01-other\n    rule: INV-01\n    violation: Another.\n    revert: Revert it.\n    patch: ${other}\n`;
    const plantedRecord = '{\n  "invariantlyProbeRecord": 1,\n  "entries": []\n}\n';
    const p = plant({ ...VIOLATION, "invariants.probes.yaml": probes, [patch]: "--- a/src/price.ts\n", [other]: "--- b\n", [RECORD]: plantedRecord });
    p.r.tree(p.correct);
    // The probe file, the record file and both patches as the planted commit has them; src/price.ts taken back.
    put(p.r.dir, { "invariants.probes.yaml": probes, [patch]: "--- a/src/price.ts\n", [other]: "--- b\n", [RECORD]: plantedRecord });
    const fsPreload = fileURLToPath(new URL("./fixtures/fs-trace.mjs", import.meta.url));
    const trace = join(p.r.root, "fs.jsonl");
    writeFileSync(trace, "");
    const { GITHUB_ACTIONS: _a, GITHUB_RUN_ID: _b, GITHUB_RUN_ATTEMPT: _c, CI: _d, ...env } = process.env;
    const run = spawnSync(process.execPath, ["--import", fsPreload, bin, "probe", "record", PROBE, "--correct", p.ok, "--violation", p.bad, ...REPORT_ROOT], {
      cwd: p.r.dir, encoding: "utf8", timeout: 20_000, env: { ...env, INVARIANTLY_FS_TRACE: trace },
    });
    seen.push(run.stdout, run.stderr);
    expect(run.status, run.stderr).toBe(0);
    expect(run.stderr).toBe("");
    const entries = readFileSync(trace, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { kind: string; call: string; path: string; flags?: number });
    const inRepo = (name: string) => join(p.r.dir, name);
    // No patch is opened, read or inspected.
    expect(entries.filter(({ path }) => path.endsWith(".patch"))).toEqual([]);
    // The probe file and the record file are each read once, as before (to read the probes and the record), and
    // the record once more right before the rename; the check does not open them.
    const opens = (name: string) => entries.filter(({ kind, path }) => kind === "open" && path === inRepo(name)).length;
    expect(opens("invariants.probes.yaml")).toBe(1);
    expect(opens(RECORD)).toBe(2);
    // The one file written is the temporary file, renamed over the record; no process is started.
    expect(entries.filter(({ kind }) => kind === "write").map(({ call, path }) => `${call} ${path.slice(p.r.dir.length + 1)}`)).toEqual([`rename ${TEMP}`]);
    for (const entry of entries.filter((e) => e.kind === "open" && e.path !== inRepo(TEMP))) expect((entry.flags ?? 0) & 3, entry.path).toBe(0);
    expect(entries.filter(({ kind }) => kind === "spawn")).toEqual([]);
    // The work tree check read src/price.ts (the one compared file) without writing it.
    expect(entries.some(({ kind, path }) => kind === "open" && path === inRepo("src/price.ts"))).toBe(true);
  }, SLOW);

  it("[INV-37] [INV-38] without the exemption the same files would be compared: a non-exempt file beside them still refuses", () => {
    const patch = "probes/INV-01-no-clamp.patch";
    const p = plant({ ...VIOLATION, "invariants.probes.yaml": PROBES(`    patch: ${patch}\n`), [patch]: "--- a\n", "probes/notes.md": "planted notes\n" });
    p.r.tree(p.correct);
    put(p.r.dir, { "invariants.probes.yaml": PROBES(`    patch: ${patch}\n`), [patch]: "--- a\n", "probes/notes.md": "planted notes\n" });
    expect(refusedBy(p, p.record())).toBe([
      `✖ planted violation ${PROBE} is still in the work tree:`,
      "  probes/notes.md: equal to its version in the planted commit <planted7>",
      END(""),
    ].join("\n"));
  }, SLOW);

  it("[INV-37] [INV-38] a registry in a package: the exempt paths are beside it, and a planted file outside the package is checked too", () => {
    const inPackage = Object.fromEntries(Object.entries({ ...CASE_1, "invariants.probes.yaml": PROBES("    patch: no-clamp.patch\n") }).map(([name, text]) => [`packages/a/${name}`, text]));
    const r = repository({ ...inPackage, "README.md": "Root.\n" });
    const correct = r.git("rev-parse", "HEAD");
    const ok = r.report("ok.json", vitestReport(...BOTH_PASS));
    expect(cli(r.dir, "stamp", ok, "--scope", "packages/a").status).toBe(0);
    const planted = r.commit({ "packages/a/src/price.ts": PRICE.violation, "packages/a/no-clamp.patch": "--- a\n", "README.md": "Root, planted.\n" }, "probe");
    const bad = r.report("planted.json", vitestReport(...BOTH_FAIL));
    expect(cli(r.dir, "stamp", bad, "--scope", "packages/a", "--probe", PROBE).status).toBe(0);
    r.tree(correct);
    put(r.dir, { "packages/a/no-clamp.patch": "--- a\n", "README.md": "Root, planted.\n" });
    const record = () => cli(r.dir, "probe", "record", PROBE, "--correct", ok, "--violation", bad, ...REPORT_ROOT, "packages/a/invariants.yaml");
    const out = record();
    seen.push(out.stdout, out.stderr);
    expect(out.status).toBe(2);
    expect(out.stdout).toBe("");
    expect(r.clean(out.stderr, { correct, planted })).toBe([
      `✖ planted violation ${PROBE} is still in the work tree:`,
      "  README.md: equal to its version in the planted commit <planted7>",
      `Record: not written; packages/a/${RECORD} does not exist`,
      `Planted violation ${PROBE}: no test judged; record again when every listed file equals its version in the correct commit <correct7>`,
      "",
    ].join("\n"));
    put(r.dir, { "README.md": "Root.\n" });
    const again = record();
    seen.push(again.stdout, again.stderr);
    expect(again.status, again.stderr).toBe(0);
  }, SLOW);
});

describe("the per-file table, without a repository", () => {
  const hash = (s: string) => ({ kind: "hash" as const, sha256: s.padEnd(64, "0") });
  const absent = { kind: "absent" as const };
  const C = hash("c");
  const P = hash("p");
  const W = hash("w");

  it("[INV-37] equal to C allowed, equal to P planted, neither a third version, unreadable anywhere cannot be confirmed", () => {
    expect(workTreeFinding("f", C, P, C)).toBeUndefined();
    expect(workTreeFinding("f", C, P, P)).toEqual({ path: "f", kind: "planted", absent: false });
    expect(workTreeFinding("f", C, P, W)).toEqual({ path: "f", kind: "third" });
    expect(workTreeFinding("f", C, P, absent)).toEqual({ path: "f", kind: "third" });
    expect(workTreeFinding("f", C, P, { kind: "unreadable", why: "a symbolic link" })).toEqual({ path: "f", kind: "unreadable", where: "work tree", why: "a symbolic link" });
    expect(workTreeFinding("f", { kind: "unreadable", why: "larger than 64 MiB" }, P, C)).toEqual({ path: "f", kind: "unreadable", where: "correct", why: "larger than 64 MiB" });
    expect(workTreeFinding("f", C, { kind: "unreadable", why: "larger than 64 MiB" }, C)).toEqual({ path: "f", kind: "unreadable", where: "planted", why: "larger than 64 MiB" });
  });

  it("[INV-37] added and deleted files, with absent as a version; equal in both commits never counts", () => {
    // Added by the planted commit.
    expect(workTreeFinding("f", absent, P, absent)).toBeUndefined();
    expect(workTreeFinding("f", absent, P, P)).toEqual({ path: "f", kind: "planted", absent: false });
    expect(workTreeFinding("f", absent, P, W)).toEqual({ path: "f", kind: "third" });
    // Deleted by the planted commit.
    expect(workTreeFinding("f", C, absent, absent)).toEqual({ path: "f", kind: "planted", absent: true });
    expect(workTreeFinding("f", C, absent, C)).toBeUndefined();
    expect(workTreeFinding("f", C, absent, W)).toEqual({ path: "f", kind: "third" });
    // Equal in both commits (a mode-only change, a gitlink read as absent twice): never counts, whatever the work tree holds.
    expect(workTreeFinding("f", C, C, W)).toBeUndefined();
    expect(workTreeFinding("f", absent, absent, { kind: "unreadable", why: "not a regular file" })).toBeUndefined();
  });

  it("[INV-38] the refusal names every path in path order, the planted ones first, with the commit for an unreadable commit version", () => {
    const lines = workTreeRefusal([
      { path: "z.ts", kind: "third" },
      { path: "b.ts", kind: "unreadable", where: "planted", why: "larger than 64 MiB" },
      { path: "m.ts", kind: "planted", absent: true },
      { path: "a.ts", kind: "planted", absent: false },
      { path: "c.ts", kind: "unreadable", where: "correct", why: "corrupt tree" },
    ], PROBE, { correct: "82b2eab".padEnd(40, "0"), planted: "ecdfde6".padEnd(40, "0") });
    expect(lines).toEqual([
      `✖ planted violation ${PROBE} is still in the work tree:`,
      "  a.ts: equal to its version in the planted commit ecdfde6",
      "  m.ts: absent, as the planted commit ecdfde6 left it (it is in the correct commit 82b2eab)",
      `✖ cannot confirm that the work tree no longer holds planted violation ${PROBE}:`,
      "  b.ts: cannot be read in the planted commit ecdfde6 (larger than 64 MiB)",
      "  c.ts: cannot be read in the correct commit 82b2eab (corrupt tree)",
      "  z.ts: equal neither to the correct commit 82b2eab nor to the planted commit ecdfde6",
    ]);
  });
});

describe("vocabulary", () => {
  it("[INV-38] no output of the work tree check uses a never-used word, nor reverted, restored, clean or safe", () => {
    const text = seen.join("\n");
    for (const needle of ["is still in the work tree", "cannot confirm that the work tree", "equal neither", "Record: not written", "Record: written", "no test judged"]) {
      expect(text, needle).toContain(needle);
    }
    for (const word of [...NEVER, /\breverted\b/i, /\brestored\b/i, /\bclean/i, /\bsafe/i]) expect(text, String(word)).not.toMatch(word);
  });
});
