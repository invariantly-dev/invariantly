import { createHash } from "node:crypto";
import { constants, lstat, open, realpath } from "node:fs/promises";
import { dirname, join, posix, relative, resolve, sep } from "node:path";
import { Ajv2020, type ErrorObject } from "ajv/dist/2020.js";
import { parseDocument } from "yaml";
import type { TestLink } from "./check.js";
import { PROBE_ID } from "./report.js";

// The read-only half of recorded violation probes (.ai/specs/2026-12-18-recorded-violation-probe.md; owner decision
// D44): the reader of the probe file `invariants.probes.yaml` and of the record file `invariants.probes.record.json`,
// the set of linked tests a probe judges, the fingerprinted files and the fingerprint. `probe record` (probe.ts)
// writes with them and `check` (check.ts, phase 1c) shows probe states with them, so the state `check` shows and the
// fingerprint `probe record` writes cannot drift apart.
//
// This module only reads: it opens files read-only and never through a final symbolic link, writes, moves or deletes
// nothing, starts no process, opens no network connection and reads no environment variable. It never opens a
// probe's `patch`.

export const PROBE_FILE = "invariants.probes.yaml";
export const RECORD_FILE = "invariants.probes.record.json";
export const PROBE_FILE_VERSION = 0;
export const RECORD_VERSION = 1;
/** Size limits, as `check` will read the files (phase 1c): probe file, record file, each fingerprinted file. */
export const PROBE_FILE_LIMIT = 64 * 1024;
export const RECORD_LIMIT = 1024 * 1024;
export const FINGERPRINT_LIMIT = 64 * 1024 * 1024;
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
  /**
   * The criteria the run was judged against (owner decision D45): `statement`, the SHA-256 of the rule's statement as
   * the registry gave it (`statementHash`); `expect`, the probe's `expect` text for this test, or null when it gave
   * none. Absent in an entry written by 0.0.21; `check` then asks for re-confirmation.
   */
  criteria?: Criteria;
  /** The outcome and violation commit of the entry this one replaced; absent when it replaced none. */
  previous?: { outcome: RecordedOutcome; violationCommit: string };
  recordedAt: string;
  tool: string;
}

/** What a probe run was judged against (D45): not `touches`, not the `violation` text. */
export interface Criteria {
  statement: string;
  expect: string | null;
}

/** SHA-256, lower-case hex, of the UTF-8 bytes of a rule's statement as the registry gives it (YAML-parsed). Pure. */
export function statementHash(statement: string): string {
  return createHash("sha256").update(Buffer.from(statement, "utf8")).digest("hex");
}

/**
 * What of an entry's criteria differs from the criteria now, in the order `statement`, `expect`. Pure.
 * `undefined` when the entry has no criteria (recorded before criteria were kept).
 */
export function criteriaChanges(recorded: Criteria | undefined, now: Criteria): ("statement" | "expect")[] | undefined {
  if (recorded === undefined) return undefined;
  const changed: ("statement" | "expect")[] = [];
  if (recorded.statement !== now.statement) changed.push("statement");
  if (recorded.expect !== now.expect) changed.push("expect");
  return changed;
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
    if (e.criteria !== undefined) {
      const c = obj(e.criteria);
      if (!c || typeof c.statement !== "string" || !HEX64.test(c.statement) || (c.expect !== null && typeof c.expect !== "string")) {
        return bad("criteria is not { statement, expect }");
      }
    }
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

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

// ---------------------------------------------------------------------------------------------
// Fingerprints and linked tests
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

/**
 * The files fingerprinted for one linked test: its own file, then the probe's `depends` (paths from the registry's
 * directory), each once. Shared by `probe record` (what it writes) and `check` (what it compares). Pure.
 */
export function fingerprintFiles(testFile: string, depends: readonly string[]): string[] {
  return [testFile, ...depends.filter((d) => d !== testFile)];
}

/**
 * The active linked tests of `rule`, each once (a test linked by a marker and a registry link counts once), sorted by
 * the identifier `check` prints. Shared by `probe record` and `check`, so both judge the same set of tests. Pure.
 */
export function linkedTests(links: readonly TestLink[], rule: string): Linked[] {
  const seen = new Set<string>();
  const linked: Linked[] = [];
  for (const link of links) {
    if (link.id !== rule || !link.active) continue;
    const key = `${link.file}\0${link.line}\0${link.test}`;
    if (seen.has(key)) continue;
    seen.add(key);
    linked.push({ name: link.ref ?? `${link.file}:${link.line}`, link });
  }
  return linked.sort((a, b) => compare(a.name, b.name));
}

/** The key of a record entry: the probe and the test identifier (NFC). */
export const entryKey = (probe: string, test: string): string => `${probe}\0${test.normalize("NFC")}`;

/**
 * A fingerprinted file in the work tree, by its path from the registry's directory `prefix` (relative to the work-tree
 * `root`): outside the work tree it is unreadable; otherwise as `workTreeState` reads it.
 */
export async function workTreeFileState(root: string, prefix: string, path: string): Promise<FileState> {
  const inside = workTreePath(prefix, path);
  return inside === undefined ? { kind: "unreadable", why: "outside the work tree" } : workTreeState(root, inside);
}

/**
 * Compares a recorded fingerprint with the files now: the paths whose state differs, in the order of `now` then of the
 * recorded keys. A path recorded but no longer fingerprinted (or the reverse) differs; an unreadable file never
 * equals a fingerprint. Pure.
 */
export function fingerprintChanges(recorded: Readonly<Record<string, string | null>>, now: ReadonlyMap<string, FileState>): { path: string; why?: string }[] {
  const changed: { path: string; why?: string }[] = [];
  for (const [path, state] of now) {
    const was = Object.hasOwn(recorded, path) ? recorded[path] : undefined;
    if (state.kind === "unreadable") changed.push({ path, why: state.why });
    else if (was === undefined || (state.kind === "absent" ? was !== null : was !== state.sha256)) changed.push({ path });
  }
  for (const path of Object.keys(recorded)) if (!now.has(path)) changed.push({ path });
  return changed;
}

/** One linked test of the probe's rule, as `check` links it in the work tree. */
export interface Linked {
  /** The identifier `check` prints: `<file>::<name>`, or `<file>:<line>` when it has none. */
  name: string;
  link: TestLink;
}

// ---------------------------------------------------------------------------------------------
// Reading files beside the registry and in the work tree
// ---------------------------------------------------------------------------------------------

const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException | undefined)?.code ?? "EIO";

/**
 * A small file beside the registry, not followed when it is a symbolic link: its bytes, undefined when absent, or why
 * it cannot be read.
 */
export async function readSmall(path: string, limit: number): Promise<{ bytes?: Buffer; problem?: string }> {
  let info;
  try {
    info = await lstat(path);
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

const decodeUtf8 = (bytes: Uint8Array): string | undefined => {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
};

/** The probe file as read: absent, unreadable (why), invalid (every problem), or parsed. */
export type ProbeFileRead =
  | { kind: "absent" }
  | { kind: "unreadable"; problem: string }
  | { kind: "invalid"; problems: ProbeProblem[] }
  | { kind: "probes"; file: ProbeFile };

/**
 * Reads the probe file beside the registry: not followed when it is a symbolic link, at most 64 KiB, UTF-8, then
 * `parseProbeFile`. The one reader `probe record` and `check` share.
 */
export async function readProbeFile(path: string, schema: object | (() => object), ruleIds: ReadonlySet<string>): Promise<ProbeFileRead> {
  const read = await readSmall(path, PROBE_FILE_LIMIT);
  if (read.problem !== undefined) return { kind: "unreadable", problem: read.problem };
  if (!read.bytes) return { kind: "absent" };
  const text = decodeUtf8(read.bytes);
  if (text === undefined) return { kind: "unreadable", problem: "is not valid UTF-8" };
  // The schema is loaded only for a probe file that exists (`check` without one opens nothing else).
  const parsed = parseProbeFile(text, typeof schema === "function" ? schema() : schema, ruleIds);
  return parsed.ok ? { kind: "probes", file: parsed.file } : { kind: "invalid", problems: parsed.problems };
}

/** The record file as read: absent, unreadable (why), invalid (why), or parsed with its bytes. */
export type RecordFileRead =
  | { kind: "absent" }
  | { kind: "unreadable"; problem: string }
  | { kind: "invalid"; problem: string }
  | { kind: "record"; record: ProbeRecord; bytes: Buffer };

/**
 * Reads the record file beside the registry: not followed when it is a symbolic link, at most 1 MiB, UTF-8, then
 * `parseRecord`. The one reader `probe record` and `check` share.
 */
export async function readRecordFile(path: string): Promise<RecordFileRead> {
  const read = await readSmall(path, RECORD_LIMIT);
  if (read.problem !== undefined) return { kind: "unreadable", problem: read.problem };
  if (!read.bytes) return { kind: "absent" };
  const text = decodeUtf8(read.bytes);
  if (text === undefined) return { kind: "unreadable", problem: "is not valid UTF-8" };
  const parsed = parseRecord(text);
  return parsed.ok ? { kind: "record", record: parsed.record, bytes: read.bytes } : { kind: "invalid", problem: parsed.problem };
}

/**
 * The work-tree root for `check`: the registry's directory or the nearest directory above it that holds a `.git`
 * entry, looked up with `lstat` only (nothing under `.git` is opened); undefined when there is none.
 */
export async function findWorkTreeRoot(directory: string): Promise<string | undefined> {
  let dir = resolve(directory);
  for (;;) {
    try {
      await lstat(join(dir, ".git"));
      return dir;
    } catch {
      // not here
    }
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** Reads a regular file of at most `limit` bytes without following a final symbolic link; undefined if it is not one. */
async function readRegular(path: string, limit: number): Promise<Buffer | undefined> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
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
export async function workTreeState(root: string, path: string): Promise<FileState> {
  const parts = path.split("/");
  let current = root;
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    let info;
    try {
      info = await lstat(current);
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


/**
 * Where the registry's directory sits in its work tree, for `check`: the root (found with `lstat` only) and the
 * registry's directory relative to it, with `/` (`""` at the root). Without a `.git` at or above it, the registry's
 * directory stands in for the root, so a fingerprinted path that leaves it counts as outside the work tree.
 */
export async function workTreeOf(directory: string): Promise<{ root: string; prefix: string }> {
  const root = await findWorkTreeRoot(directory);
  if (root === undefined) return { root: resolve(directory), prefix: "" };
  const real = (path: string) => realpath(path).catch(() => resolve(path));
  return { root, prefix: relative(await real(root), await real(directory)).split(sep).join("/") };
}
