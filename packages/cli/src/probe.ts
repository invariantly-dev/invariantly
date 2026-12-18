import { createHash } from "node:crypto";
import {
  constants, lstat as realLstat, open as realOpen, readFile as realReadFile, realpath, rename as realRename, unlink as realUnlink,
} from "node:fs/promises";
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { Ajv2020, type ErrorObject } from "ajv/dist/2020.js";
import { parseDocument } from "yaml";
import { checkRegistryText, UnmappedReportError, type TestLink, type TestScan } from "./check.js";
import { diffTrees, GitError, openRepo, readBlob, readCommit, type Repo } from "./git.js";
import {
  PROBE_ID, readReportFacts, readSidecar, ReportError, SIDECAR_SUFFIX, usableDirectory, withinDirectory,
  type Manifest, type ReportEntry, type RunnerReport,
} from "./report.js";
import { validateText } from "./validate.js";

// Recorded violation probes (.ai/specs/2026-12-18-recorded-violation-probe.md, phase 1b; owner decision D44).
//
// The probe file `invariants.probes.yaml` (hand-written) names deliberate, hand-applied violations of the rules of
// the registry beside it. `invariantly probe record <id> --correct <report>... --violation <report>...` judges, per
// active linked test of the probe's rule, whether it detected the planted violation, from two sets of stamped
// reports, and writes the result to `invariants.probes.record.json` beside the registry: through one exclusive
// create of `.invariants.probes.record.json.tmp` and a `rename`, only while the record is still the file it read.
//
// It reads the registry, the probe file, the record file, the test files `check` scans, the named reports and their
// sidecars, the files the probe lists in `depends`, and `.git` through git.ts (no `git` process). It never opens a
// probe's `patch` or a path named inside a report, starts no process, opens no network connection, reads no
// environment variable and no credential, and makes no AI call. A probe shows detection of one named violation,
// never that a test is sufficient.
//
// The reader of both files and the fingerprint are shared with `check` (phase 1c), so the state `check` shows and
// the fingerprint written here cannot drift apart. In phase 1b `check` reads neither file.

export const PROBE_FILE = "invariants.probes.yaml";
export const RECORD_FILE = "invariants.probes.record.json";
export const RECORD_TEMP = ".invariants.probes.record.json.tmp";
export const PROBE_FILE_VERSION = 0;
export const RECORD_VERSION = 1;
/** Size limits, as `check` will read the files (phase 1c): probe file, record file, each fingerprinted file. */
export const PROBE_FILE_LIMIT = 64 * 1024;
export const RECORD_LIMIT = 1024 * 1024;
export const FINGERPRINT_LIMIT = 64 * 1024 * 1024;
/** At most this many reports per side. */
export const MAX_REPORTS = 32;

// ---------------------------------------------------------------------------------------------
// The probe file
// ---------------------------------------------------------------------------------------------

export interface Probe {
  id: string;
  rule: string;
  violation: string;
  revert: string;
  patch?: string;
  touches?: string[];
  depends?: string[];
  /** Per linked test identifier (`<file>::<name>`), a text its failure message must contain. */
  expect?: Record<string, string>;
}

export interface ProbeFile {
  version: typeof PROBE_FILE_VERSION;
  probes: Probe[];
}

/** One problem of a probe file: a location (`/probes/0/rule`, empty for the whole file) and a message. */
export interface ProbeProblem { path: string; message: string }

export type ProbeFileResult = { ok: true; file: ProbeFile } | { ok: false; problems: ProbeProblem[] };

/**
 * Parses and checks probe file text: YAML, the schema (`schema/invariants-probes.v0.schema.json`), unique probe ids,
 * and that every probe names a rule in `ruleIds`. Reports every problem in one pass. Pure: no file is opened.
 */
export function parseProbeFile(text: string, schema: object, ruleIds: ReadonlySet<string>): ProbeFileResult {
  const doc = parseDocument(text, { uniqueKeys: true });
  if (doc.errors.length) {
    return { ok: false, problems: doc.errors.map((e) => ({ path: "", message: `YAML: ${(e.message.split("\n")[0] ?? e.message).replace(/:\s*$/, "")}` })) };
  }
  const data: unknown = doc.toJS();
  const record = (value: unknown): Record<string, unknown> | undefined =>
    typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  const version = record(data)?.version;
  if (record(data) && version !== undefined && version !== PROBE_FILE_VERSION) {
    return { ok: false, problems: [{ path: "/version", message: `version ${JSON.stringify(version)?.slice(0, 40)} is not understood (expected ${PROBE_FILE_VERSION})` }] };
  }
  const check = new Ajv2020({ allErrors: true, strict: false }).compile(schema);
  const problems: ProbeProblem[] = check(data) ? [] : (check.errors ?? []).map(describe);
  const probes = Array.isArray(record(data)?.probes) ? record(data)!.probes as unknown[] : [];
  const first = new Map<string, number>();
  probes.forEach((value, index) => {
    const probe = record(value);
    if (typeof probe?.id === "string") {
      const earlier = first.get(probe.id);
      if (earlier === undefined) first.set(probe.id, index);
      else problems.push({ path: `/probes/${index}/id`, message: `duplicate probe id ${probe.id} (first used at /probes/${earlier}/id)` });
    }
    if (typeof probe?.rule === "string" && /^INV-[0-9]{2,}$/.test(probe.rule) && !ruleIds.has(probe.rule)) {
      problems.push({ path: `/probes/${index}/rule`, message: `names ${probe.rule}, which is not a rule of the registry beside it` });
    }
  });
  if (problems.length) return { ok: false, problems };
  return { ok: true, file: data as ProbeFile };
}

function describe(error: ErrorObject): ProbeProblem {
  const path = error.instancePath;
  switch (error.keyword) {
    case "required": return { path, message: `missing required field "${String(error.params.missingProperty)}"` };
    case "additionalProperties": return { path, message: `unknown field "${String(error.params.additionalProperty)}"` };
    case "const": return { path, message: `must be ${JSON.stringify(error.params.allowedValue)}` };
    case "pattern":
      if (/\/id$/.test(path)) return { path, message: "a probe id is 1 to 64 characters, letters, digits, '.', '_' and '-', starting with a letter or a digit" };
      if (/\/rule$/.test(path)) return { path, message: "must look like INV-01" };
      return { path, message: "must be a path relative to the probe file's directory, using / (no leading /, no empty or . segment, no backslash or drive letter)" };
    case "uniqueItems": return { path, message: `must not repeat an entry (items ${String(error.params.i)} and ${String(error.params.j)} are the same)` };
    case "maxItems": return { path, message: `must have at most ${String(error.params.limit)} entries` };
    case "minItems": return { path, message: `must have at least ${String(error.params.limit)} entry` };
    case "minLength": return { path, message: "must not be empty" };
    case "maxLength": return { path, message: `must be at most ${String(error.params.limit)} characters` };
    default: return { path, message: error.message ?? "is invalid" };
  }
}

// ---------------------------------------------------------------------------------------------
// The record file
// ---------------------------------------------------------------------------------------------

export type RecordedOutcome = "detected" | "not detected";

export interface RecordEntry {
  probe: string;
  rule: string;
  /** The linked test's identifier, `<file>::<name>`, as `check` prints it. */
  test: string;
  outcome: RecordedOutcome;
  /** For `detected` only: whether its failure message was compared with the probe's `expect` text. */
  assertion?: "compared" | "not compared";
  /** SHA-256 (bytes after CRLF → LF) of the test file and each `depends` file, by path from the registry's directory; null: absent. */
  fingerprint: Record<string, string | null>;
  correct: { commit: string; reports: string[] };
  violation: { commit: string; reports: string[] };
  /** The outcome and violation commit of the entry this one replaced; absent when it replaced none. */
  previous?: { outcome: RecordedOutcome; violationCommit: string };
  recordedAt: string;
  tool: string;
}

export interface ProbeRecord {
  invariantlyProbeRecord: typeof RECORD_VERSION;
  entries: RecordEntry[];
}

export type RecordFileResult = { ok: true; record: ProbeRecord } | { ok: false; problem: string };

const HEX40 = /^[0-9a-f]{40}$/;
const HEX64 = /^[0-9a-f]{64}$/;

/** Parses record file text. Every entry must be complete; unknown keys are kept as they are. Pure. */
export function parseRecord(text: string): RecordFileResult {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, problem: "is not valid JSON" };
  }
  const obj = (v: unknown): Record<string, unknown> | undefined =>
    typeof v === "object" && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : undefined;
  const root = obj(value);
  if (!root) return { ok: false, problem: "is not a JSON object" };
  if (root.invariantlyProbeRecord !== RECORD_VERSION) {
    return { ok: false, problem: root.invariantlyProbeRecord === undefined ? "has no invariantlyProbeRecord" : `version ${JSON.stringify(root.invariantlyProbeRecord)?.slice(0, 40)} is not understood (expected ${RECORD_VERSION})` };
  }
  if (!Array.isArray(root.entries)) return { ok: false, problem: "has no entries array" };
  const side = (v: unknown): boolean => {
    const s = obj(v);
    return s !== undefined && typeof s.commit === "string" && HEX40.test(s.commit) && Array.isArray(s.reports)
      && s.reports.every((r) => typeof r === "string" && HEX64.test(r));
  };
  for (const [index, raw] of root.entries.entries()) {
    const e = obj(raw);
    const bad = (what: string): RecordFileResult => ({ ok: false, problem: `entries[${index}]: ${what}` });
    if (!e) return bad("not an object");
    if (typeof e.probe !== "string" || !PROBE_ID.test(e.probe)) return bad("probe is not a probe id");
    if (typeof e.rule !== "string" || typeof e.test !== "string" || !e.test) return bad("rule or test missing");
    if (e.outcome !== "detected" && e.outcome !== "not detected") return bad("outcome is neither detected nor not detected");
    if (e.assertion !== undefined && e.assertion !== "compared" && e.assertion !== "not compared") return bad("assertion is neither compared nor not compared");
    const fingerprint = obj(e.fingerprint);
    if (!fingerprint || !Object.values(fingerprint).every((h) => h === null || (typeof h === "string" && HEX64.test(h)))) return bad("fingerprint is not a map of SHA-256 values");
    if (!side(e.correct) || !side(e.violation)) return bad("correct or violation is not { commit, reports }");
    if (e.previous !== undefined) {
      const p = obj(e.previous);
      if (!p || (p.outcome !== "detected" && p.outcome !== "not detected") || typeof p.violationCommit !== "string" || !HEX40.test(p.violationCommit)) {
        return bad("previous is not { outcome, violationCommit }");
      }
    }
    if (typeof e.recordedAt !== "string" || typeof e.tool !== "string") return bad("recordedAt or tool missing");
  }
  return { ok: true, record: root as unknown as ProbeRecord };
}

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

/** SHA-256, lower-case hex, of `bytes` with every CRLF turned into LF. Pure. */
export function fingerprint(bytes: Uint8Array): string {
  const out = Buffer.allocUnsafe(bytes.length);
  let size = 0;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0x0d && bytes[i + 1] === 0x0a) continue;
    out[size++] = bytes[i]!;
  }
  return createHash("sha256").update(out.subarray(0, size)).digest("hex");
}

/** A fingerprinted file in one place (a commit or the work tree): its fingerprint, absent, or unreadable and why. */
export type FileState = { kind: "hash"; sha256: string } | { kind: "absent" } | { kind: "unreadable"; why: string };

export const sameState = (a: FileState, b: FileState): boolean =>
  a.kind === "hash" ? b.kind === "hash" && a.sha256 === b.sha256 : a.kind === "absent" && b.kind === "absent";

/** The state of bytes read from a commit or the work tree. */
export function stateOf(bytes: Uint8Array | undefined): FileState {
  if (bytes === undefined) return { kind: "absent" };
  if (bytes.length > FINGERPRINT_LIMIT) return { kind: "unreadable", why: "larger than 64 MiB" };
  return { kind: "hash", sha256: fingerprint(bytes) };
}

/**
 * The path from the work-tree root of `path` (relative to the registry's directory `prefix`, itself relative to the
 * root, `""` for the root), or undefined when it leaves the work tree. Lexical only. Pure.
 */
export function workTreePath(prefix: string, path: string): string | undefined {
  const joined = posix.normalize(prefix ? `${prefix}/${path}` : path);
  return joined === ".." || joined.startsWith("../") || joined === "." || posix.isAbsolute(joined) ? undefined : joined;
}

// ---------------------------------------------------------------------------------------------
// Outcomes
// ---------------------------------------------------------------------------------------------

/** How one linked test came out in one set of reports. `message`: its failure messages, for a failed test. */
export type TestRun =
  | { status: "passed" }
  | { status: "failed"; message: string }
  | { status: "not executed"; why: "absent" | "skipped" | "ambiguous" };

/**
 * How one linked test came out in a set of reports, from the entries matched to it. Entries matched ambiguously, an
 * identifier several tests share, or no identifier at all count as not executed: a planted run is never judged on a
 * guess. One failed (or JUnit `<error>`) entry makes the test failed, also when others passed (owner answer of
 * 2026-12-18 to the phase-1b open points: any failure counts); with no executed entry it was not executed. Pure.
 */
export function runOf(entries: readonly ReportEntry[], ambiguous: boolean): TestRun {
  if (ambiguous) return { status: "not executed", why: "ambiguous" };
  const ran = entries.filter((e) => e.status === "passed" || e.status === "failed" || e.status === "error");
  if (!ran.length) return { status: "not executed", why: entries.length ? "skipped" : "absent" };
  const failed = ran.filter((e) => e.status !== "passed");
  if (!failed.length) return { status: "passed" };
  return { status: "failed", message: failed.map((e) => e.message ?? "").filter(Boolean).join("\n") };
}

export type Inconclusive =
  | { reason: "unreadable"; files: { path: string; why: string }[] }
  | { reason: "tests differ"; files: string[] }
  | { reason: "correct not green"; failed: boolean }
  | { reason: "not applied"; touches?: string[] }
  | { reason: "not executed" }
  | { reason: "other reason"; expected: string };

export type Judgement =
  | { outcome: "detected"; assertion: "compared" | "not compared" }
  | { outcome: "not detected" }
  | { outcome: "inconclusive"; why: Inconclusive };

export interface JudgeInput {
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
  if (input.unreadable.length) return inconclusive({ reason: "unreadable", files: input.unreadable });
  if (input.changed.length) return inconclusive({ reason: "tests differ", files: input.changed });
  if (input.correct.status !== "passed") return inconclusive({ reason: "correct not green", failed: input.correct.status === "failed" });
  if (input.notApplied) return inconclusive({ reason: "not applied", ...input.notApplied });
  if (input.violation.status === "not executed") return inconclusive({ reason: "not executed" });
  if (input.violation.status === "passed") return { outcome: "not detected" };
  if (input.expect === undefined) return { outcome: "detected", assertion: "not compared" };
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

export function inconclusiveText(why: Inconclusive): string {
  switch (why.reason) {
    case "unreadable": return `a fingerprinted file cannot be read: ${why.files.map((f) => `${f.path} (${f.why})`).join(", ")}`;
    case "tests differ": return `tests differ between the runs: ${why.files.join(", ")} differs between the correct commit, the planted commit and the work tree`;
    case "correct not green": return `the correct run was not green for this test (${why.failed ? "it failed there" : "it did not run there"})`;
    case "not applied": return why.touches
      ? `violation not applied: none of ${why.touches.join(", ")} (touches) differs between the two commits`
      : "violation not applied: no file but the linked tests and depends differs between the two commits";
    case "not executed": return "not executed in the violation run (environment or build failure?)";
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
 * A small file beside the registry, not followed when it is a symbolic link: its bytes, undefined when absent, or why
 * it cannot be read.
 */
async function readSmall(path: string, limit: number): Promise<{ bytes?: Buffer; problem?: string }> {
  let info;
  try {
    info = await realLstat(path);
  } catch (error) {
    return codeOf(error) === "ENOENT" ? {} : { problem: `cannot inspect (${codeOf(error)})` };
  }
  if (info.isSymbolicLink()) return { problem: "is a symbolic link" };
  if (!info.isFile()) return { problem: "is not a regular file" };
  if (info.size > limit) return { problem: `exceeds ${limit / 1024 >= 1024 ? `${limit / 1024 / 1024} MiB` : `${limit / 1024} KiB`}` };
  try {
    const bytes = await readRegular(path, limit);
    return bytes === undefined ? { problem: "changed while it was read" } : { bytes };
  } catch (error) {
    return { problem: codeOf(error) === "ELOOP" ? "is a symbolic link" : `cannot read (${codeOf(error)})` };
  }
}

/** Reads a regular file of at most `limit` bytes without following a final symbolic link; undefined if it is not one. */
async function readRegular(path: string, limit: number): Promise<Buffer | undefined> {
  const handle = await realOpen(path, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
  try {
    const now = await handle.stat();
    if (!now.isFile() || now.size > limit) return undefined;
    const chunks: Buffer[] = [];
    let size = 0;
    while (size <= limit) {
      const chunk = Buffer.allocUnsafe(Math.min(1024 * 1024, limit + 1 - size));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
      if (!bytesRead) break;
      chunks.push(chunk.subarray(0, bytesRead));
      size += bytesRead;
    }
    return size > limit ? undefined : Buffer.concat(chunks, size);
  } finally {
    await handle.close();
  }
}

/** A fingerprinted file in the work tree: no component may be a symbolic link; only a regular file of at most 64 MiB is read. */
async function workTreeState(root: string, path: string): Promise<FileState> {
  const parts = path.split("/");
  let current = root;
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    let info;
    try {
      info = await realLstat(current);
    } catch (error) {
      if (codeOf(error) === "ENOENT" || codeOf(error) === "ENOTDIR") return { kind: "absent" };
      return { kind: "unreadable", why: `cannot inspect (${codeOf(error)})` };
    }
    if (info.isSymbolicLink()) return { kind: "unreadable", why: "a symbolic link" };
    if (index < parts.length - 1 ? !info.isDirectory() : !info.isFile()) {
      return index < parts.length - 1 ? { kind: "absent" } : { kind: "unreadable", why: "not a regular file" };
    }
    if (index === parts.length - 1 && info.size > FINGERPRINT_LIMIT) return { kind: "unreadable", why: "larger than 64 MiB" };
  }
  try {
    const bytes = await readRegular(current, FINGERPRINT_LIMIT);
    return bytes === undefined ? { kind: "unreadable", why: "changed while it was read" } : stateOf(bytes);
  } catch (error) {
    return { kind: "unreadable", why: codeOf(error) === "ELOOP" ? "a symbolic link" : `cannot read (${codeOf(error)})` };
  }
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

/** One linked test of the probe's rule, as `check` links it in the work tree. */
interface Linked {
  /** The identifier `check` prints: `<file>::<name>`, or `<file>:<line>` when it has none. */
  name: string;
  link: TestLink;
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
 * not detected or inconclusive; 2: a usage, file, report or provenance error, or every linked test inconclusive
 * (nothing written). On exit 2 nothing is printed on stdout.
 */
export async function recordProbe(options: RecordOptions, fs: RecordFs = realFs): Promise<RecordResult> {
  const failed = (lines: string[]): RecordResult => ({ exitCode: 2, stdout: [], stderr: lines });
  const { file, probe: id } = options;
  const directory = dirname(file);
  const probePath = join(directory, PROBE_FILE);
  const recordPath = join(directory, RECORD_FILE);
  const tempPath = join(directory, RECORD_TEMP);

  // The registry.
  let text: string;
  try {
    text = await realReadFile(file, "utf8");
  } catch (error) {
    return failed([codeOf(error) === "ENOENT" ? `File not found: ${file}` : `Cannot read ${file}: ${(error as Error).message}`]);
  }
  const registry = validateText(text, options.schema, file);
  if (!registry.ok) return failed([`✖ ${file}: invalid registry (${registry.problems.length} problem(s)); run invariantly validate`]);
  const rules = (parseDocument(text).toJS() as { rules: { id: string }[] }).rules;
  const ruleIds = new Set(rules.map((rule) => rule.id));

  // The probe file and the probe.
  const probeRead = await readSmall(probePath, PROBE_FILE_LIMIT);
  if (probeRead.problem) return failed([`${probePath}: ${probeRead.problem}`]);
  if (!probeRead.bytes) return failed([`no probe file: ${probePath} does not exist (write it beside the registry; see docs/commands.md, Record a probe)`]);
  let probeText: string;
  try {
    probeText = new TextDecoder("utf-8", { fatal: true }).decode(probeRead.bytes);
  } catch {
    return failed([`${probePath}: is not valid UTF-8`]);
  }
  const parsed = parseProbeFile(probeText, options.probeSchema, ruleIds);
  if (!parsed.ok) return failed([`✖ ${probePath}: ${parsed.problems.length} problem(s)`, ...parsed.problems.map((p) => `  ${p.path || "(file)"}  ${p.message}`)]);
  const probe = parsed.file.probes.find((p) => p.id === id);
  if (!probe) return failed([`probe ${id} is not in ${probePath}`]);

  // The record file as read now: what is written must replace exactly these bytes.
  const recordRead = await readSmall(recordPath, RECORD_LIMIT);
  if (recordRead.problem) return failed([`${recordPath}: ${recordRead.problem}; nothing written`]);
  let oldEntries: RecordEntry[] = [];
  if (recordRead.bytes) {
    let recordText: string | undefined;
    try {
      recordText = new TextDecoder("utf-8", { fatal: true }).decode(recordRead.bytes);
    } catch {
      return failed([`${recordPath}: is not valid UTF-8; nothing written`]);
    }
    const record = parseRecord(recordText);
    if (!record.ok) return failed([`${recordPath}: ${record.problem}; nothing written (fix or remove it by hand)`]);
    oldEntries = record.record.entries;
  }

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
  if (problems.length || !correct || !violation) return failed([...problems, "nothing written"]);

  // Both commits, from .git.
  let trees: { correct: string; violation: string };
  let diff: string[];
  try {
    trees = { correct: (await readCommit(repo, correct.commit)).tree, violation: (await readCommit(repo, violation.commit)).tree };
    diff = await diffTrees(repo, trees.correct, trees.violation);
  } catch (error) {
    if (error instanceof GitError) return failed([`cannot read the stamped commits: ${error.message}`, "nothing written"]);
    throw error;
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
    if (error instanceof UnmappedReportError) return failed([error.message, "nothing written"]);
    const err = error as NodeJS.ErrnoException;
    return failed([`Cannot read ${err.path ?? file}: ${err.message}`, "nothing written"]);
  }
  const seen = new Set<string>();
  const linked: Linked[] = [];
  for (const link of links) {
    if (link.id !== probe.rule || !link.active) continue;
    const key = `${link.file}\0${link.line}\0${link.test}`;
    if (seen.has(key)) continue;
    seen.add(key);
    linked.push({ name: link.ref ?? `${link.file}:${link.line}`, link });
  }
  linked.sort((a, b) => compare(a.name, b.name));
  if (!linked.length) return failed([`${probe.rule} has no active linked test in the work tree; nothing to record`]);
  const expected = new Map(Object.entries(probe.expect ?? {}).map(([test, value]) => [test.normalize("NFC"), value]));
  const unknown = [...expected.keys()].filter((test) => !linked.some((l) => l.name.normalize("NFC") === test));
  if (unknown.length) {
    return failed([
      `✖ ${probePath}: probe ${id}: expect names ${unknown.length === 1 ? "a test that is" : "tests that are"} not an active linked test of ${probe.rule}: ${unknown.join(", ")}`,
      "nothing written",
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
    const files = [test.link.file, ...depends.filter((d) => d !== test.link.file)];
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
      unreadable, changed,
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
      recordedAt, tool: options.tool,
    };
    results.push({ name: test.name, judgement, ...(entry ? { entry } : {}) });
  }

  const key = (probeId: string, test: string) => `${probeId}\0${test.normalize("NFC")}`;
  const earlier = new Map(oldEntries.map((e) => [key(e.probe, e.test), e]));
  const header = `probe ${id} (planted violation of ${probe.rule}), correct ${short(correct.commit)}, planted ${short(violation.commit)}:`;
  const lines = results.map((r) => outcomeLine(r.name, r.judgement, id, earlier.get(key(id, r.name))));
  const added = results.flatMap((r) => (r.entry ? [r.entry] : []));
  const inconclusive = results.length - added.length;
  if (!added.length) return failed([header, ...lines, `nothing written: every linked test of ${probe.rule} is inconclusive for planted violation ${id}`]);

  // The write: one exclusive create of the temporary file, the record re-read, one rename.
  const bytes = Buffer.from(serializeRecord(mergeRecord(oldEntries, added).entries), "utf8");
  let handle: Awaited<ReturnType<RecordFs["open"]>>;
  try {
    handle = await fs.open(tempPath, WRITE_FLAGS, 0o666);
  } catch (error) {
    return failed([codeOf(error) === "EEXIST"
      ? `${tempPath}: a leftover temporary file is in the way; remove it, then record again`
      : `${tempPath}: cannot create (${codeOf(error)})`, "nothing written"]);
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
    return failed([`${tempPath}: cannot write (${codeOf(error)})`, "nothing written"]);
  }
  let now: Buffer | undefined;
  try {
    now = await fs.reread(recordPath);
  } catch {
    // A record that cannot be read now has changed, whatever it was before; never read as still absent.
    now = Buffer.from("\0unreadable");
  }
  const unchanged = recordRead.bytes ? now !== undefined && now.equals(recordRead.bytes) : now === undefined;
  if (!unchanged) {
    await discard();
    return failed([`${recordPath}: changed while probe record ran; nothing written (record again)`]);
  }
  try {
    await fs.rename(tempPath, recordPath);
  } catch (error) {
    await discard();
    return failed([`${recordPath}: cannot replace (${codeOf(error)}); nothing written`]);
  }

  const detected = results.filter((r) => r.judgement.outcome === "detected").length;
  const total = results.length;
  const summary = detected === 0 && inconclusive === 0
    ? `Planted violation ${id}: not detected by any linked test of ${probe.rule}`
    : `Planted violation ${id}: detected by ${detected} of ${total} linked ${total === 1 ? "test" : "tests"} of ${probe.rule}${inconclusive ? `; ${inconclusive} inconclusive` : ""}`;
  const stdout = [header, ...lines, `✔ ${recordPath}: ${added.length} ${added.length === 1 ? "entry" : "entries"} written`, summary];
  return { exitCode: detected === total ? 0 : 1, stdout, stderr: [] };
}
