import {
  constants, lstat, open as realOpen, readFile as realReadFile, realpath, rename as realRename, unlink as realUnlink,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseDocument } from "yaml";
import { checkRegistryText, UnmappedReportError, type TestLink, type TestScan } from "./check.js";
import { diffTrees, GitError, openRepo, readBlob, readCommit, type Repo } from "./git.js";
import {
  PROBE_ID, readReportFacts, readSidecar, ReportError, SIDECAR_SUFFIX, usableDirectory, withinDirectory,
  type Manifest, type ReportEntry, type RunnerReport,
} from "./report.js";
import { validateText } from "./validate.js";
import {
  entryKey, FINGERPRINT_LIMIT, fingerprintFiles, linkedTests, PROBE_FILE, RECORD_FILE, readProbeFile, readRecordFile, readSmall, RECORD_LIMIT, RECORD_VERSION,
  sameState, statementHash, stateOf, workTreePath, workTreeState, type FileState, type Linked, type RecordEntry, type RecordedOutcome,
} from "./probe-read.js";

// The reader, the fingerprint and the linked tests live in probe-read.ts (read-only, shared with `check`).
export * from "./probe-read.js";

// Recorded violation probes (.ai/specs/2026-12-18-recorded-violation-probe.md, phase 1b; owner decision D44).
//
// The probe file `invariants.probes.yaml` (hand-written) names deliberate, hand-applied violations of the rules of
// the registry beside it. `invariantly probe record <id> --correct <report>... --violation <report>...` judges, per
// active linked test of the probe's rule, whether it detected the planted violation, from two sets of stamped
// reports, and writes the result to `invariants.probes.record.json` beside the registry: through one exclusive
// create of `.invariants.probes.record.json.tmp` and a `rename`, only while the record is still the file it read.
//
// It reads the registry, the probe file, the record file, the test files `check` scans, the named reports and their
// sidecars, the files the probe lists in `depends`, the files that differ between the correct and the planted commit
// (in the work tree and in both commits: the work tree check, owner decision D48), and `.git` through git.ts (no
// `git` process). It never opens a probe's `patch` or a path named inside a report, starts no process, opens no
// network connection, reads no environment variable and no credential, and makes no AI call. A probe shows detection
// of one named violation, never that a test is sufficient.
//
// The work tree check (.ai/specs/2026-12-19-probe-record-work-tree-guard.md, D48): before any test is judged, every
// file whose bytes differ between the two commits must equal its version in the correct commit in the work tree;
// otherwise nothing is written and the paths are named. It reads neither the index nor HEAD, and changes, restores or
// deletes no file of the user's.
//
// The reader of both files, the set of linked tests, the fingerprinted files and the fingerprint are shared with
// `check` (phase 1c: `probeStates` in check.ts), so the state `check` shows and the fingerprint written here cannot
// drift apart.

export const RECORD_TEMP = ".invariants.probes.record.json.tmp";
/** At most this many reports per side. */
export const MAX_REPORTS = 32;

// ---------------------------------------------------------------------------------------------
// The probe file
// ---------------------------------------------------------------------------------------------

// ---------------------------------------------------------------------------------------------
// The record file
// ---------------------------------------------------------------------------------------------

/** The record as written: entries sorted by probe, then test; two-space JSON and a final newline. */
export function serializeRecord(entries: readonly RecordEntry[]): string {
  const sorted = [...entries].sort((a, b) => compare(a.probe, b.probe) || compare(a.test, b.test));
  return `${JSON.stringify({ invariantlyProbeRecord: RECORD_VERSION, entries: sorted }, null, 2)}\n`;
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The record after one probe run: each new entry replaces the entry of the same probe and test (keeping the replaced
 * one's outcome and violation commit as `previous`); every other entry stays as it was. Pure.
 */
export function mergeRecord(old: readonly RecordEntry[], added: readonly RecordEntry[]): { entries: RecordEntry[]; replaced: Map<string, RecordEntry> } {
  const key = (e: Pick<RecordEntry, "probe" | "test">) => `${e.probe}\0${e.test.normalize("NFC")}`;
  const replaced = new Map<string, RecordEntry>();
  const keys = new Set(added.map(key));
  const kept = old.filter((e) => {
    if (!keys.has(key(e))) return true;
    replaced.set(key(e), e);
    return false;
  });
  const entries = [...kept, ...added.map((e): RecordEntry => {
    const before = replaced.get(key(e));
    const { previous: _drop, ...rest } = e;
    return before ? { ...rest, previous: { outcome: before.outcome, violationCommit: before.violation.commit } } : rest;
  })];
  return { entries, replaced };
}

// ---------------------------------------------------------------------------------------------
// Fingerprints
// ---------------------------------------------------------------------------------------------

// ---------------------------------------------------------------------------------------------
// Outcomes
// ---------------------------------------------------------------------------------------------

/**
 * How one linked test came out in one set of reports. `message`: its failure messages, for a failed test;
 * `errorOnly`: every non-passing entry was a JUnit `<error>`, none a `<failure>` (owner decision D45).
 */
export type TestRun =
  | { status: "passed" }
  | { status: "failed"; message: string; errorOnly: boolean }
  | { status: "not executed"; why: "absent" | "skipped" | "ambiguous" };

/**
 * How one linked test came out in a set of reports, from the entries matched to it. Entries matched ambiguously, an
 * identifier several tests share, or no identifier at all count as not executed: a planted run is never judged on a
 * guess. One failed (or JUnit `<error>`) entry makes the test failed, also when others passed (owner answer of
 * 2026-12-18 to the phase-1b open points: any failure counts); with no executed entry it was not executed. A failed
 * test whose non-passing entries are all JUnit `<error>` entries is marked `errorOnly` (D45); Vitest and Jest JSON
 * have no `<error>`, so their failed tests never are. Pure.
 */
export function runOf(entries: readonly ReportEntry[], ambiguous: boolean): TestRun {
  if (ambiguous) return { status: "not executed", why: "ambiguous" };
  const ran = entries.filter((e) => e.status === "passed" || e.status === "failed" || e.status === "error");
  if (!ran.length) return { status: "not executed", why: entries.length ? "skipped" : "absent" };
  const failed = ran.filter((e) => e.status !== "passed");
  if (!failed.length) return { status: "passed" };
  return {
    status: "failed",
    message: failed.map((e) => e.message ?? "").filter(Boolean).join("\n"),
    errorOnly: failed.every((e) => e.status === "error"),
  };
}

/**
 * Why the registry at one of the two stamped commits does not carry the rule's current statement (owner decision
 * D46): its statement differs from the one in the registry now, the rule is not in it, or the registry cannot be
 * read or parsed there. `side`: which commit; `path`: the registry's path from the work-tree root.
 */
export interface StatementAt {
  side: "correct" | "planted";
  commit: string;
  path: string;
  rule: string;
  why: { kind: "differs" } | { kind: "no rule" } | { kind: "absent" } | { kind: "unreadable"; detail: string };
}

export type Inconclusive =
  | { reason: "statement differs"; at: StatementAt[] }
  | { reason: "unreadable"; files: { path: string; why: string }[] }
  | { reason: "tests differ"; files: string[] }
  | { reason: "correct not green"; failed: boolean }
  | { reason: "not applied"; touches?: string[] }
  | { reason: "not executed" }
  | { reason: "error only" }
  | { reason: "other reason"; expected: string };

export type Judgement =
  | { outcome: "detected"; assertion: "compared" | "not compared" }
  | { outcome: "not detected" }
  | { outcome: "inconclusive"; why: Inconclusive };

export interface JudgeInput {
  /**
   * The stamped commits whose registry does not carry the rule's current statement (D46); empty or absent when both
   * do. Applies to every linked test of the probe alike.
   */
  statement?: StatementAt[];
  /** Fingerprinted files (the test file and `depends`) that cannot be read in one of the three places. */
  unreadable: { path: string; why: string }[];
  /** Fingerprinted files that differ between the correct commit, the planted commit and the work tree. */
  changed: string[];
  correct: TestRun;
  /** Whether the violation reached the planted commit: undefined when it did, else why not. */
  notApplied?: { touches?: string[] };
  violation: TestRun;
  /** The probe's `expect` text for this test, if any. */
  expect?: string;
}

/** The outcome of one linked test, by the outcome table of the spec, in its order. Pure. */
export function judge(input: JudgeInput): Judgement {
  const inconclusive = (why: Inconclusive): Judgement => ({ outcome: "inconclusive", why });
  if (input.statement?.length) return inconclusive({ reason: "statement differs", at: input.statement });
  if (input.unreadable.length) return inconclusive({ reason: "unreadable", files: input.unreadable });
  if (input.changed.length) return inconclusive({ reason: "tests differ", files: input.changed });
  if (input.correct.status !== "passed") return inconclusive({ reason: "correct not green", failed: input.correct.status === "failed" });
  if (input.notApplied) return inconclusive({ reason: "not applied", ...input.notApplied });
  if (input.violation.status === "not executed") return inconclusive({ reason: "not executed" });
  if (input.violation.status === "passed") return { outcome: "not detected" };
  // D45 A: without `expect`, a test that ended with JUnit `<error>` entries only (a setup error, say) is no detection.
  if (input.expect === undefined) {
    return input.violation.errorOnly ? inconclusive({ reason: "error only" }) : { outcome: "detected", assertion: "not compared" };
  }
  return input.violation.message.includes(input.expect)
    ? { outcome: "detected", assertion: "compared" }
    : inconclusive({ reason: "other reason", expected: input.expect });
}

/**
 * Whether the planted violation reached the planted commit: `paths` differ between the two commits (from the
 * work-tree root). Undefined when it did; otherwise why not: nothing but `excluded` (the linked test files and
 * `depends`) differs, or none of `touches` differs. Pure.
 */
export function notApplied(paths: readonly string[], excluded: ReadonlySet<string>, touches?: readonly string[]): { touches?: string[] } | undefined {
  if (!paths.some((path) => !excluded.has(path))) return {};
  if (touches && !touches.some((path) => paths.includes(path))) return { touches: [...touches] };
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// Wording (the spec's *Vocabulary* table: planted violation, probe, detected, not detected, inconclusive)
// ---------------------------------------------------------------------------------------------

const short = (id: string): string => id.slice(0, 7);

function statementAtText(at: StatementAt): string {
  const where = `at the ${at.side} commit ${short(at.commit)}`;
  switch (at.why.kind) {
    case "differs": return `${where} the statement of ${at.rule} in ${at.path} differs from the one in the registry now`;
    case "no rule": return `${where} ${at.path} has no rule ${at.rule}`;
    case "absent": return `${where} ${at.path} does not exist`;
    case "unreadable": return `${where} ${at.path} cannot be read or parsed (${at.why.detail})`;
  }
}

export function inconclusiveText(why: Inconclusive): string {
  switch (why.reason) {
    case "statement differs": return `not judged against the rule's current statement: ${why.at.map(statementAtText).join("; ")}; run the probe again on commits that carry the current statement`;
    case "unreadable": return `a fingerprinted file cannot be read: ${why.files.map((f) => `${f.path} (${f.why})`).join(", ")}`;
    case "tests differ": return `tests differ between the runs: ${why.files.join(", ")} differs between the correct commit, the planted commit and the work tree`;
    case "correct not green": return `the correct run was not green for this test (${why.failed ? "it failed there" : "it did not run there"})`;
    case "not applied": return why.touches
      ? `violation not applied: none of ${why.touches.join(", ")} (touches) differs between the two commits`
      : "violation not applied: no file but the linked tests and depends differs between the two commits";
    case "not executed": return "not executed in the violation run (environment or build failure?)";
    case "error only": return "it ended with an error, not a failed assertion (a JUnit <error> and no <failure> in the violation run); give expect for this test to compare its message";
    case "other reason": return `failed for another reason: its failure message does not contain ${JSON.stringify(why.expected)}`;
  }
}

/** One line per linked test, as `probe record` prints them. */
export function outcomeLine(test: string, judgement: Judgement, probe: string, replaced?: RecordEntry): string {
  if (judgement.outcome === "detected") {
    return `  detected      ${test} (${judgement.assertion === "compared" ? "assertion compared" : "failure not compared; add expect to tell an assertion from a crash"})`;
  }
  if (judgement.outcome === "not detected") {
    const before = replaced?.outcome === "detected" ? `; no longer detects planted violation ${probe} (detected it at ${short(replaced.violation.commit)})` : "";
    return `  not detected  ${test}: it passed with the planted violation; either it does not detect this violation, or the change did not reach the code it runs${before}`;
  }
  return `  inconclusive  ${test}: ${inconclusiveText(judgement.why)}${replaced ? "; its earlier entry is kept" : ""}`;
}

// ---------------------------------------------------------------------------------------------
// The work tree check (owner decision D48)
// ---------------------------------------------------------------------------------------------

/**
 * What the work tree holds for one file that differs between the correct and the planted commit: `planted`, its
 * version in the planted commit (for a file the planted commit deleted: absent); `third`, neither version; `unreadable`,
 * one of the three versions cannot be read (`where`: which). A file equal to its version in the correct commit is not
 * listed.
 */
export type WorkTreeFinding =
  | { path: string; kind: "planted"; absent: boolean }
  | { path: string; kind: "third" }
  | { path: string; kind: "unreadable"; where: "work tree" | "correct" | "planted"; why: string };

/**
 * One file of the work tree check, from its three versions: the correct commit's `c`, the planted commit's `p` and
 * the work tree's `work`. Undefined when the file does not count (equal in both commits) or is allowed (`w` equals `c`).
 * A version that cannot be read makes the file unreadable, whatever the others are. Pure.
 */
export function workTreeFinding(path: string, c: FileState, p: FileState, work: FileState): WorkTreeFinding | undefined {
  if (c.kind === "unreadable") return { path, kind: "unreadable", where: "correct", why: c.why };
  if (p.kind === "unreadable") return { path, kind: "unreadable", where: "planted", why: p.why };
  if (sameState(c, p)) return undefined;
  if (work.kind === "unreadable") return { path, kind: "unreadable", where: "work tree", why: work.why };
  if (sameState(work, c)) return undefined;
  if (sameState(work, p)) return { path, kind: "planted", absent: work.kind === "absent" };
  return { path, kind: "third" };
}

/** The refusal of the work tree check, as `probe record` prints it on stderr (before the `Record:` line). Pure. */
export function workTreeRefusal(findings: readonly WorkTreeFinding[], probe: string, commits: { correct: string; planted: string }): string[] {
  const c = short(commits.correct);
  const p = short(commits.planted);
  const sorted = [...findings].sort((a, b) => compare(a.path, b.path));
  const planted = sorted.filter((f) => f.kind === "planted");
  const unsure = sorted.filter((f) => f.kind !== "planted");
  const lines: string[] = [];
  if (planted.length) {
    lines.push(`✖ planted violation ${probe} is still in the work tree:`);
    for (const f of planted) {
      lines.push(f.kind === "planted" && f.absent
        ? `  ${f.path}: absent, as the planted commit ${p} left it (it is in the correct commit ${c})`
        : `  ${f.path}: equal to its version in the planted commit ${p}`);
    }
  }
  if (unsure.length) {
    lines.push(`✖ cannot confirm that the work tree no longer holds planted violation ${probe}:`);
    for (const f of unsure) {
      if (f.kind === "third") lines.push(`  ${f.path}: equal neither to the correct commit ${c} nor to the planted commit ${p}`);
      else if (f.kind === "unreadable") {
        // `workTreeState` says "cannot inspect (EACCES)" or "cannot read (EIO)" itself; other reasons are wrapped.
        const why = /^cannot /.test(f.why) ? f.why : `cannot be read (${f.why})`;
        lines.push(f.where === "work tree"
          ? `  ${f.path}: ${why}`
          : `  ${f.path}: cannot be read in the ${f.where} commit ${f.where === "correct" ? c : p} (${f.why})`);
      }
    }
  }
  return lines;
}

// ---------------------------------------------------------------------------------------------
// `invariantly probe record`
// ---------------------------------------------------------------------------------------------

export interface RecordOptions {
  probe: string;
  correct: string[];
  violation: string[];
  /** `--report-root`, as for `check --report`. */
  roots: string[];
  /** The registry; the probe file and the record file are beside it. */
  file: string;
  /** The registry schema and the probe file schema, both shipped with the package. */
  schema: object;
  probeSchema: object;
  /** `@invariantly/cli@<version>`. */
  tool: string;
  now?: () => Date;
}

export interface RecordResult {
  exitCode: 0 | 1 | 2;
  stdout: string[];
  stderr: string[];
}

/** File-system seams for the write. Tests replace single calls to simulate a concurrent change or a failing rename. */
export interface RecordFs {
  open(path: string, flags: number, mode: number): Promise<{
    write(buffer: Buffer, offset: number, length: number): Promise<{ bytesWritten: number }>;
    sync(): Promise<void>;
    close(): Promise<void>;
  }>;
  rename(from: string, to: string): Promise<void>;
  unlink(path: string): Promise<void>;
  /** Reads the record again right before the rename. */
  reread(path: string): Promise<Buffer | undefined>;
}

const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException | undefined)?.code ?? "EIO";

/** One exclusive create; never follows a symbolic link where the platform allows it. */
const WRITE_FLAGS = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);

/**
 * The real file system. `reread` reads the record with the rules of the first read; a record it cannot read (now a
 * symbolic link, not a regular file, over 1 MiB, or not inspectable or readable) throws, so the caller counts it as
 * changed: it is never mistaken for a record that is still absent. Exported for the tests of the write.
 */
export const REAL_RECORD_FS: RecordFs = {
  open: (path, flags, mode) => realOpen(path, flags, mode),
  rename: (from, to) => realRename(from, to),
  unlink: (path) => realUnlink(path),
  reread: async (path) => {
    const read = await readSmall(path, RECORD_LIMIT);
    if (read.problem !== undefined) throw new Error(`${path}: ${read.problem}`);
    return read.bytes;
  },
};
const realFs = REAL_RECORD_FS;

/**
 * The statement of `rule` in the registry text `text`, as `statementHash` takes it (the YAML-parsed value), or why
 * there is none. Pure. Only the probe's rule is looked at: other rules, and the rest of the file, may differ.
 */
export function statementIn(text: string, rule: string): { statement: string } | { kind: "no rule" } | { kind: "unreadable"; detail: string } {
  const doc = parseDocument(text);
  if (doc.errors.length) return { kind: "unreadable", detail: `not valid YAML: ${doc.errors[0]!.message.split("\n")[0]}` };
  let value: unknown;
  try {
    value = doc.toJS();
  } catch (error) {
    return { kind: "unreadable", detail: `not valid YAML: ${(error as Error).message.split("\n")[0]}` };
  }
  const rules = (value as { rules?: unknown } | null)?.rules;
  if (!Array.isArray(rules)) return { kind: "unreadable", detail: "no list of rules" };
  const found = rules.find((r) => (r as { id?: unknown } | null)?.id === rule) as { statement?: unknown } | undefined;
  if (!found) return { kind: "no rule" };
  if (typeof found.statement !== "string") return { kind: "unreadable", detail: `the statement of ${rule} is not a text` };
  return { statement: found.statement };
}

/** A fingerprinted file at a commit (its tree). A blob over 64 MiB is unreadable. */
async function commitState(repo: Repo, tree: string, path: string): Promise<FileState> {
  return stateOf(await readBlob(repo, tree, path));
}

interface ReadSide {
  commit: string;
  reports: RunnerReport[];
  sha256: string[];
}

/** The linked test's run in one set of reports: from the entries `check`'s matching gave it. */
function testRun(linked: Linked, scan: TestScan | undefined, reports: readonly RunnerReport[]): TestRun {
  const { link } = linked;
  if (link.ref === undefined || !scan?.evidence) return runOf([], true);
  const tests = scan.index.tests(link.ref);
  const test = tests.find((t) => t.file === link.file && t.line === link.line);
  if (!test || tests.length > 1) return runOf([], true);
  const entries = reports.flatMap((report) => report.entries.filter((entry) => scan.evidence!.entryTests.get(entry) === test));
  return runOf(entries, scan.evidence.ambiguous.has(test));
}

/**
 * `invariantly probe record <id> --correct <report>... --violation <report>... [--report-root <dir>]... [file]`.
 * Exit 0: an entry written for every linked test, each detected; 1: the record written and at least one linked test
 * not detected or inconclusive; 2: a usage, file, report or provenance error, a refusal of the work tree check, or
 * every linked test inconclusive (nothing written). On exit 2 nothing is printed on stdout. Every run ends with the
 * `Record:` line (written or not), apart from the line about what the linked tests detected.
 */
export async function recordProbe(options: RecordOptions, fs: RecordFs = realFs): Promise<RecordResult> {
  const { file, probe: id } = options;
  const directory = dirname(file);
  const probePath = join(directory, PROBE_FILE);
  const recordPath = join(directory, RECORD_FILE);
  const tempPath = join(directory, RECORD_TEMP);
  // Every exit 2 ends with the `Record:` line (D48 4), then, when tests were concerned, the line about them. Whether
  // the record file exists is looked up with `lstat` only, as it is when the run ends.
  const failed = async (lines: string[], tests?: string): Promise<RecordResult> => {
    const absent = await lstat(recordPath).then(() => false, (error: unknown) => codeOf(error) === "ENOENT" || codeOf(error) === "ENOTDIR");
    const record = `Record: not written; ${recordPath} ${absent ? "does not exist" : "is unchanged"}`;
    return { exitCode: 2, stdout: [], stderr: [...lines, record, ...(tests === undefined ? [] : [tests])] };
  };

  // The registry.
  let text: string;
  try {
    text = await realReadFile(file, "utf8");
  } catch (error) {
    return failed([codeOf(error) === "ENOENT" ? `File not found: ${file}` : `Cannot read ${file}: ${(error as Error).message}`]);
  }
  const registry = validateText(text, options.schema, file);
  if (!registry.ok) return failed([`✖ ${file}: invalid registry (${registry.problems.length} problem(s)); run invariantly validate`]);
  const rules = (parseDocument(text).toJS() as { rules: { id: string; statement: string }[] }).rules;
  const ruleIds = new Set(rules.map((rule) => rule.id));

  // The probe file and the probe.
  const probeRead = await readProbeFile(probePath, options.probeSchema, ruleIds);
  if (probeRead.kind === "unreadable") return failed([`${probePath}: ${probeRead.problem}`]);
  if (probeRead.kind === "absent") return failed([`no probe file: ${probePath} does not exist (write it beside the registry; see docs/commands.md, Record a probe)`]);
  if (probeRead.kind === "invalid") return failed([`✖ ${probePath}: ${probeRead.problems.length} problem(s)`, ...probeRead.problems.map((p) => `  ${p.path || "(file)"}  ${p.message}`)]);
  const probe = probeRead.file.probes.find((p) => p.id === id);
  if (!probe) return failed([`probe ${id} is not in ${probePath}`]);

  // The record file as read now: what is written must replace exactly these bytes.
  const recordRead = await readRecordFile(recordPath);
  if (recordRead.kind === "unreadable") return failed([`${recordPath}: ${recordRead.problem}`]);
  if (recordRead.kind === "invalid") return failed([`${recordPath}: ${recordRead.problem} (fix or remove it by hand)`]);
  const oldEntries: RecordEntry[] = recordRead.kind === "record" ? recordRead.record.entries : [];

  // The repository and the registry's directory in it.
  let repo: Repo;
  let prefix: string;
  try {
    repo = await openRepo(resolve(directory));
    const real = (path: string) => realpath(path).catch(() => resolve(path));
    const rel = relative(await real(repo.root), await real(directory));
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return failed([`${file}: the registry's directory is outside the git work tree`]);
    prefix = rel.split(sep).join("/");
  } catch (error) {
    if (error instanceof GitError) return failed([`cannot read the git repository: ${error.message}`]);
    throw error;
  }

  // The reports and their sidecars: every problem in one run.
  const problems: string[] = [];
  const readSide = async (paths: readonly string[], flag: string, wantProbe: boolean): Promise<ReadSide | undefined> => {
    const commits = new Set<string>();
    const reports: RunnerReport[] = [];
    const sha256: string[] = [];
    const before = problems.length;
    for (const path of [...new Set(paths)]) {
      let facts;
      try {
        facts = await readReportFacts(path, { messages: true });
      } catch (error) {
        if (!(error instanceof ReportError)) throw error;
        problems.push(error.message);
        continue;
      }
      const sidecar = await readSidecar(path + SIDECAR_SUFFIX);
      if (sidecar.kind === "absent") {
        problems.push(`${path}: no provenance manifest at ${path}${SIDECAR_SUFFIX} (stamp the report${wantProbe ? ` with --probe ${id}` : ""} on the commit it ran on)`);
        continue;
      }
      if (sidecar.kind === "invalid") {
        problems.push(`${path}: ${sidecar.reason}: ${path}${SIDECAR_SUFFIX} ${sidecar.detail}`);
        continue;
      }
      const manifest: Manifest = sidecar.manifest;
      if (manifest.report.sha256 !== facts.sha256 || manifest.report.bytes !== facts.bytes.length) {
        problems.push(`${path}: report changed after stamping (sha256 ${short(manifest.report.sha256)} ≠ ${short(facts.sha256)})`);
        continue;
      }
      if (prefix !== "") {
        const recorded = manifest.directory;
        if (recorded === undefined) {
          problems.push(`${path}: its manifest records no directory, and the registry is in ${prefix} (stamp it again with this release)`);
          continue;
        }
        if (recorded === null || !usableDirectory(recorded) || !withinDirectory(recorded, prefix)) {
          problems.push(`${path}: its manifest records the directory ${recorded ?? "(unusable)"}, not the registry's directory ${prefix} or one below it`);
          continue;
        }
      }
      if (wantProbe && manifest.probe !== id) {
        problems.push(manifest.probe === undefined
          ? `${path}: ${flag} needs a report stamped with --probe ${id}; its manifest names no probe`
          : `${path}: ${flag} needs a report stamped with --probe ${id}; its manifest names planted violation ${manifest.probe}`);
        continue;
      }
      if (!wantProbe && manifest.probe !== undefined) {
        problems.push(`${path}: ${flag} needs a report of the correct code; its manifest names planted violation ${manifest.probe}`);
        continue;
      }
      commits.add(manifest.commit);
      reports.push(facts.report);
      sha256.push(facts.sha256);
    }
    if (problems.length > before) return undefined;
    if (commits.size > 1) {
      problems.push(`${flag}: the reports were stamped on ${commits.size} different commits (${[...commits].map(short).join(", ")}); give the reports of one commit`);
      return undefined;
    }
    return { commit: [...commits][0]!, reports, sha256 };
  };
  const correct = await readSide(options.correct, "--correct", false);
  const violation = await readSide(options.violation, "--violation", true);
  if (correct && violation && correct.commit === violation.commit) {
    problems.push(`--correct and --violation: both were stamped on commit ${short(correct.commit)}; the planted violation must be its own commit`);
  }
  if (problems.length || !correct || !violation) return failed(problems);

  // Both commits, from .git.
  let trees: { correct: string; violation: string };
  let diff: string[];
  try {
    trees = { correct: (await readCommit(repo, correct.commit)).tree, violation: (await readCommit(repo, violation.commit)).tree };
    diff = await diffTrees(repo, trees.correct, trees.violation);
  } catch (error) {
    if (error instanceof GitError) return failed([`cannot read the stamped commits: ${error.message}`]);
    throw error;
  }

  // The work tree check (D48), before any test is judged: every path whose bytes differ between the two commits,
  // compared with the work tree. The probe file, the record file and every `patch` path of the probe file are exempt
  // by path and never opened; `touches` does not narrow the set. The index and HEAD are not read.
  const exempt = new Set([PROBE_FILE, RECORD_FILE, ...probeRead.file.probes.flatMap((p) => (p.patch === undefined ? [] : [p.patch]))]
    .map((path) => workTreePath(prefix, path)).filter((path): path is string => path !== undefined));
  const findings: WorkTreeFinding[] = [];
  for (const path of diff) {
    if (exempt.has(path)) continue;
    const at = async (tree: string): Promise<FileState> => {
      try {
        return await commitState(repo, tree, path);
      } catch (error) {
        if (!(error instanceof GitError)) throw error;
        return { kind: "unreadable", why: error.message };
      }
    };
    const c = await at(trees.correct);
    const p = await at(trees.violation);
    if (c.kind !== "unreadable" && p.kind !== "unreadable" && sameState(c, p)) continue;
    const found = workTreeFinding(path, c, p, await workTreeState(repo.root, path));
    if (found) findings.push(found);
  }
  if (findings.length) {
    return failed(
      workTreeRefusal(findings, id, { correct: correct.commit, planted: violation.commit }),
      `Planted violation ${id}: no test judged; record again when every listed file equals its version in the correct commit ${short(correct.commit)}`,
    );
  }

  // D46: the rule's statement in the registry at both stamped commits, compared with the statement now, as the
  // criteria compare it (the parsed value `statementHash` takes). A run judged under another statement is not
  // recorded under this one: every linked test is inconclusive, and nothing is written for this probe.
  const statement = rules.find((rule) => rule.id === probe.rule)!.statement;
  const registryPath = workTreePath(prefix, basename(file))!;
  const statementAt: StatementAt[] = [];
  for (const [side, commit, tree] of [["correct", correct.commit, trees.correct], ["planted", violation.commit, trees.violation]] as const) {
    let bytes: Buffer | undefined;
    let why: StatementAt["why"] | undefined;
    try {
      bytes = await readBlob(repo, tree, registryPath);
    } catch (error) {
      if (!(error instanceof GitError)) throw error;
      why = { kind: "unreadable", detail: error.message };
    }
    if (!why && bytes === undefined) why = { kind: "absent" };
    else if (!why && bytes!.length > FINGERPRINT_LIMIT) why = { kind: "unreadable", detail: "larger than 64 MiB" };
    else if (!why) {
      const found = statementIn(bytes!.toString("utf8"), probe.rule);
      if (!("statement" in found)) why = found;
      else if (statementHash(found.statement) !== statementHash(statement)) why = { kind: "differs" };
    }
    if (why) statementAt.push({ side, commit, path: registryPath, rule: probe.rule, why });
  }

  // The linked tests in the work tree, and their runs: `check`'s own scan and matching, once per side.
  let scans: { correct?: TestScan; violation?: TestScan };
  let links: TestLink[];
  try {
    const first = await checkRegistryText(text, file, options.schema, { runnerReports: { reports: correct.reports, roots: options.roots } });
    const second = await checkRegistryText(text, file, options.schema, { runnerReports: { reports: violation.reports, roots: options.roots } });
    scans = { correct: first.scan, violation: second.scan };
    links = first.result.links;
  } catch (error) {
    if (error instanceof UnmappedReportError) return failed([error.message]);
    const err = error as NodeJS.ErrnoException;
    return failed([`Cannot read ${err.path ?? file}: ${err.message}`]);
  }
  const linked = linkedTests(links, probe.rule);
  if (!linked.length) return failed([`${probe.rule} has no active linked test in the work tree; nothing to record`]);
  const expected = new Map(Object.entries(probe.expect ?? {}).map(([test, value]) => [test.normalize("NFC"), value]));
  const unknown = [...expected.keys()].filter((test) => !linked.some((l) => l.name.normalize("NFC") === test));
  if (unknown.length) {
    return failed([
      `✖ ${probePath}: probe ${id}: expect names ${unknown.length === 1 ? "a test that is" : "tests that are"} not an active linked test of ${probe.rule}: ${unknown.join(", ")}`,
    ]);
  }

  // Paths from the work-tree root: the linked test files and `depends`, which do not count as the violation.
  const depends = probe.depends ?? [];
  const toRoot = (path: string) => workTreePath(prefix, path);
  const excluded = new Set([...linked.map((l) => toRoot(l.link.file)), ...depends.map(toRoot)].filter((p): p is string => p !== undefined));
  const touches = probe.touches?.map((path) => toRoot(path) ?? `\0outside:${path}`);
  const applied = notApplied(diff, excluded, touches);

  // Per linked test: the fingerprinted files in the three places, the two runs, the outcome.
  const states = new Map<string, { correct: FileState; violation: FileState; work: FileState }>();
  const stateFor = async (path: string) => {
    let found = states.get(path);
    if (!found) {
      const root = toRoot(path);
      const outside: FileState = { kind: "unreadable", why: "outside the work tree" };
      found = root === undefined
        ? { correct: outside, violation: outside, work: outside }
        : {
          correct: await commitState(repo, trees.correct, root),
          violation: await commitState(repo, trees.violation, root),
          work: await workTreeState(repo.root, root),
        };
      states.set(path, found);
    }
    return found;
  };
  const recordedAt = (options.now?.() ?? new Date()).toISOString();
  const results: { name: string; judgement: Judgement; entry?: RecordEntry }[] = [];
  for (const test of linked) {
    const files = fingerprintFiles(test.link.file, depends);
    const unreadable: { path: string; why: string }[] = [];
    const changed: string[] = [];
    const print: Record<string, string | null> = {};
    for (const path of files) {
      const s = await stateFor(path);
      const bad = [s.correct, s.violation, s.work].find((x) => x.kind === "unreadable") as Extract<FileState, { kind: "unreadable" }> | undefined;
      if (bad) unreadable.push({ path, why: bad.why });
      else if (!sameState(s.correct, s.violation) || !sameState(s.violation, s.work)) changed.push(path);
      else print[path] = s.work.kind === "hash" ? s.work.sha256 : null;
    }
    const judgement = judge({
      statement: statementAt, unreadable, changed,
      correct: testRun(test, scans.correct, correct.reports),
      ...(applied ? { notApplied: applied.touches ? { touches: probe.touches! } : {} } : {}),
      violation: testRun(test, scans.violation, violation.reports),
      ...(expected.has(test.name.normalize("NFC")) ? { expect: expected.get(test.name.normalize("NFC"))! } : {}),
    });
    const entry: RecordEntry | undefined = judgement.outcome === "inconclusive" ? undefined : {
      probe: id, rule: probe.rule, test: test.name, outcome: judgement.outcome,
      ...(judgement.outcome === "detected" ? { assertion: judgement.assertion } : {}),
      fingerprint: Object.fromEntries(Object.keys(print).sort(compare).map((k) => [k, print[k]!])),
      correct: { commit: correct.commit, reports: correct.sha256 },
      violation: { commit: violation.commit, reports: violation.sha256 },
      // D45 C: the criteria this test was judged against; `touches` and the `violation` text are not among them.
      criteria: { statement: statementHash(statement), expect: expected.get(test.name.normalize("NFC")) ?? null },
      recordedAt, tool: options.tool,
    };
    results.push({ name: test.name, judgement, ...(entry ? { entry } : {}) });
  }

  const earlier = new Map(oldEntries.map((e) => [entryKey(e.probe, e.test), e]));
  const header = `probe ${id} (planted violation of ${probe.rule}), correct ${short(correct.commit)}, planted ${short(violation.commit)}:`;
  const lines = results.map((r) => outcomeLine(r.name, r.judgement, id, earlier.get(entryKey(id, r.name))));
  const added = results.flatMap((r) => (r.entry ? [r.entry] : []));
  const inconclusive = results.length - added.length;
  if (!added.length) {
    return failed([header, ...lines], `Planted violation ${id}: no linked test of ${probe.rule} could be judged (${inconclusive} inconclusive)`);
  }

  // The write: one exclusive create of the temporary file, the record re-read, one rename.
  const bytes = Buffer.from(serializeRecord(mergeRecord(oldEntries, added).entries), "utf8");
  let handle: Awaited<ReturnType<RecordFs["open"]>>;
  try {
    handle = await fs.open(tempPath, WRITE_FLAGS, 0o666);
  } catch (error) {
    return failed([codeOf(error) === "EEXIST"
      ? `${tempPath}: a leftover temporary file is in the way; remove it, then record again`
      : `${tempPath}: cannot create (${codeOf(error)})`]);
  }
  const discard = () => fs.unlink(tempPath).catch(() => {});
  try {
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesWritten } = await handle.write(bytes, offset, bytes.length - offset);
      if (bytesWritten <= 0) throw Object.assign(new Error("short write"), { code: "EIO" });
      offset += bytesWritten;
    }
    await handle.sync();
    await handle.close();
  } catch (error) {
    await handle.close().catch(() => {});
    await discard();
    return failed([`${tempPath}: cannot write (${codeOf(error)})`]);
  }
  let now: Buffer | undefined;
  try {
    now = await fs.reread(recordPath);
  } catch {
    // A record that cannot be read now has changed, whatever it was before; never read as still absent.
    now = Buffer.from("\0unreadable");
  }
  const unchanged = recordRead.kind === "record" ? now !== undefined && now.equals(recordRead.bytes) : now === undefined;
  if (!unchanged) {
    await discard();
    return failed([`${recordPath}: changed while probe record ran (record again)`]);
  }
  try {
    await fs.rename(tempPath, recordPath);
  } catch (error) {
    await discard();
    return failed([`${recordPath}: cannot replace (${codeOf(error)})`]);
  }

  const detected = results.filter((r) => r.judgement.outcome === "detected").length;
  const total = results.length;
  const summary = detected === 0 && inconclusive === 0
    ? `Planted violation ${id}: not detected by any linked test of ${probe.rule}`
    : `Planted violation ${id}: detected by ${detected} of ${total} linked ${total === 1 ? "test" : "tests"} of ${probe.rule}${inconclusive ? `; ${inconclusive} inconclusive` : ""}`;
  const skipped = inconclusive === 0 ? ""
    : inconclusive === 1 ? "; no entry for 1 inconclusive test (its earlier entry, if any, is kept)"
    : `; no entry for ${inconclusive} inconclusive tests (their earlier entries, if any, are kept)`;
  const written = `Record: written; ${recordPath}, ${added.length} ${added.length === 1 ? "entry" : "entries"}${skipped}`;
  const stdout = [header, ...lines, written, summary];
  return { exitCode: detected === total ? 0 : 1, stdout, stderr: [] };
}
