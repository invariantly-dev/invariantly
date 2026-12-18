import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { openRepo, readCommitTime, resolveRef } from "./git.js";

export const REPORT_LIMIT = 64 * 1024 * 1024;
export type ReportStatus = "passed" | "failed" | "skipped" | "error";
export type ReportEntry =
  | {
    kind: "json"; file: string; title?: string; status?: ReportStatus;
    /** `ancestorTitles` and `title`, separately: the joined `title` cannot tell a ` > ` inside a title from a level. */
    titles?: string[];
    /** The file record the entry came from: the index of its `testResults` item. */
    record?: number;
    /** Only when asked for (`probe record`): `failureMessages` joined by newlines, at most 64 KiB. */
    message?: string;
  }
  | {
    kind: "junit"; file?: string; classname: string; title: string; status: ReportStatus;
    /** The file record the entry came from: a number per `<testsuite>`, the nearest one enclosing the testcase. */
    record?: number;
    /** Only when asked for (`probe record`): each `<failure>` / `<error>` `message` and text, by newlines, at most 64 KiB. */
    message?: string;
  };

export interface RunnerReport {
  path: string;
  format: "vitest-json" | "junit";
  entries: ReportEntry[];
}

export class ReportError extends Error {
  constructor(public readonly path: string, reason: string) {
    super(`${path}: ${reason}`);
    this.name = "ReportError";
  }
}

/** What `invariantly stamp` records about a report besides its entries: the bytes read and its own start time. */
export interface ReportFacts {
  report: RunnerReport;
  /** Exactly the bytes read and parsed. */
  bytes: Buffer;
  /** The SHA-256 of `bytes`, lower-case hex: what a provenance manifest records and `check --report` compares. */
  sha256: string;
  /**
   * The report's own start time as an ISO 8601 UTC string, or null: vitest/Jest JSON `startTime` (epoch ms);
   * JUnit the earliest `testsuite` `timestamp`, null when any suite's timestamp has no time zone or cannot be read.
   */
  startTime: string | null;
}

export async function readReport(path: string): Promise<RunnerReport> {
  return (await load(path)).report;
}

/** A failure message kept for `probe record` is cut to this many UTF-16 code units. Never printed in full. */
export const MESSAGE_LIMIT = 64 * 1024;

export interface ReadOptions {
  /**
   * Also keep each entry's failure message (`message`): Vitest/Jest `failureMessages`, JUnit `<failure>` / `<error>`
   * `message` attribute and text. Only `probe record` asks for it; without it the entries are as they always were.
   */
  messages?: boolean;
}

/** `readReport` with the same limits and format detection, plus the facts `stamp` records and `check --report` compares. */
export async function readReportFacts(path: string, options: ReadOptions = {}): Promise<ReportFacts> {
  return load(path, options.messages === true);
}

const cut = (text: string): string => (text.length > MESSAGE_LIMIT ? text.slice(0, MESSAGE_LIMIT) : text);

async function load(path: string, messages = false): Promise<ReportFacts> {
  const fail = (message: string): never => { throw new ReportError(path, message); };
  const checkFile = (info: Awaited<ReturnType<typeof stat>>): void => {
    if (!info.isFile()) fail("report is not a regular file");
    if (info.size > REPORT_LIMIT) fail("report exceeds 64 MiB");
  };
  try {
    checkFile(await stat(path));
    // Recheck the descriptor after opening. A replacement FIFO must never block the CLI.
    const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    let bytes: Buffer;
    try {
      checkFile(await handle.stat());
      const chunks: Buffer[] = [];
      let size = 0;
      while (size <= REPORT_LIMIT) {
        const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, REPORT_LIMIT + 1 - size));
        const { bytesRead } = await handle.read(chunk);
        if (!bytesRead) break;
        chunks.push(chunk.subarray(0, bytesRead));
        size += bytesRead;
      }
      if (size > REPORT_LIMIT) fail("report exceeds 64 MiB");
      bytes = Buffer.concat(chunks, size);
    } finally {
      await handle.close();
    }
    let source: string;
    try {
      source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return fail("report is not valid UTF-8");
    }
    const first = source.trimStart()[0];
    const parsed = first === "{" ? { format: "vitest-json" as const, ...parseJson(source, fail, messages) }
      : first === "<" ? { format: "junit" as const, ...parseJunit(source, fail, messages) }
      : fail("unrecognised report format");
    return {
      report: { path, format: parsed.format, entries: parsed.entries },
      bytes,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      startTime: parsed.startTime,
    };
  } catch (error) {
    if (error instanceof ReportError) throw error;
    return fail(error instanceof Error ? error.message : String(error));
  }
}

// ---------------------------------------------------------------------------------------------
// Report provenance (.ai/specs/2026-12-14-report-provenance.md): the manifest format `stamp` writes, and
// what `check --report` reads to compare with it. A consistency check against mistakes, not a proof of origin.
// ---------------------------------------------------------------------------------------------

/** Version of the sidecar format. */
export const MANIFEST_VERSION = 1;
export const SIDECAR_SUFFIX = ".provenance.json";
/** A sidecar larger than this is not read. */
export const SIDECAR_LIMIT = 64 * 1024;

export interface RunIdentity {
  provider: "github" | "cli";
  id: string;
  attempt: string;
}

export interface Manifest {
  invariantlyProvenance: typeof MANIFEST_VERSION;
  commit: string;
  run: RunIdentity | null;
  /**
   * The directory the tests belong to, from the work-tree root with `/` separators; `.` is the root. As read:
   * absent when the manifest has none (0.0.13 to 0.0.19), null when its value is not such a path.
   */
  directory?: string | null;
  /**
   * The probe whose planted violation the report ran with (`stamp --probe <id>`,
   * .ai/specs/2026-12-18-recorded-violation-probe.md). Absent for every other report; then the manifest is byte
   * for byte as on 0.0.20.
   */
  probe?: string;
  report: { sha256: string; bytes: number; startTime: string | null };
  stampedAt: string;
  tool: string;
}

/** The first release whose `stamp` records a directory. */
export const DIRECTORY_SINCE = "0.0.20";

// Control characters, bidirectional controls and line separators, as `--scope` refuses them.
const UNPRINTABLE = /[\p{Cc}\p{Bidi_Control}\u2028\u2029\ufeff]/u;
const WINDOWS_ABSOLUTE = /^(?:[A-Za-z]:[\\/]|\\\\)/;

/** Whether `value` is a directory `stamp` may record: `.`, or a clean path below the work-tree root. Only compared, never opened. */
export function usableDirectory(value: unknown): value is string {
  return value === "." || (typeof value === "string" && !UNPRINTABLE.test(value) && !WINDOWS_ABSOLUTE.test(value)
    && value.split("/").every((segment) => segment !== "" && segment !== "." && segment !== ".."));
}

/** Whether `directory` is `parent` or lies below it, by path segments, after Unicode NFC normalization. Both are usable. */
export function withinDirectory(directory: string, parent: string): boolean {
  const [inner, outer] = [directory.normalize("NFC"), parent.normalize("NFC")];
  return outer === "." || inner === outer || inner.startsWith(`${outer}/`);
}

/** A directory as printed: without control characters, shortened. */
export function shownDirectory(directory: string): string {
  const chars = Array.from(directory.replace(new RegExp(UNPRINTABLE, "gu"), ""));
  return chars.length > 500 ? `${chars.slice(0, 499).join("")}…` : chars.join("");
}

const RUN_ID = /^[\x21-\x7e]{1,128}$/;

/** The syntax of a probe id (`stamp --probe <id>`): 1 to 64 characters, letters, digits, `.`, `_` and `-`. */
export const PROBE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** Why `value` is not a probe id, for `stamp --probe`; undefined for a usable one. Only the syntax is checked. */
export const probeIdProblem = (value: string): string | undefined => PROBE_ID.test(value) ? undefined
  : "--probe: a probe id is 1 to 64 characters, letters, digits, '.', '_' and '-', starting with a letter or a digit";
const RUN_ATTEMPT = /^[1-9][0-9]{0,8}$/;

/**
 * The run identity (Q6 of the spec): `runId` / `runAttempt`, else GitHub's variables when GITHUB_ACTIONS=true,
 * else null; a string says why the given identity is unusable. Reads GITHUB_ACTIONS, GITHUB_RUN_ID and
 * GITHUB_RUN_ATTEMPT from `env` and nothing else.
 */
export function runIdentity(options: {
  runId?: string; runAttempt?: string; env: Readonly<Record<string, string | undefined>>;
}): RunIdentity | null | string {
  const check = (id: string, attempt: string, from: string): string | undefined =>
    !RUN_ID.test(id) ? `${from}: run id must be 1 to 128 printable ASCII characters without spaces`
      : !RUN_ATTEMPT.test(attempt) ? `${from}: run attempt must be a positive whole number`
      : undefined;
  if (options.runAttempt !== undefined && options.runId === undefined) return "--run-attempt requires --run-id";
  if (options.runId !== undefined) {
    const attempt = options.runAttempt ?? "1";
    return check(options.runId, attempt, "--run-id/--run-attempt") ?? { provider: "cli", id: options.runId, attempt };
  }
  if (options.env.GITHUB_ACTIONS !== "true") return null;
  const id = options.env.GITHUB_RUN_ID;
  if (!id) return "GITHUB_ACTIONS is true but GITHUB_RUN_ID is not set; pass --run-id";
  const attempt = options.env.GITHUB_RUN_ATTEMPT || "1";
  return check(id, attempt, "GITHUB_RUN_ID/GITHUB_RUN_ATTEMPT") ?? { provider: "github", id, attempt };
}

/**
 * A sidecar as `check --report` sees it: none at the path, one that cannot be used (`malformed manifest` or
 * `unsupported manifest version`, with a detail for people), or a version-1 manifest.
 */
export type Sidecar =
  | { kind: "absent" }
  | { kind: "invalid"; reason: "malformed manifest" | "unsupported manifest version"; detail: string }
  | { kind: "manifest"; manifest: Manifest };

const HEX40 = /^[0-9a-f]{40}$/;
const HEX64 = /^[0-9a-f]{64}$/;

/**
 * A parsed sidecar's value as a version-1 manifest. Unknown keys are ignored; `stampedAt` and `tool` are not needed.
 * An unusable `directory` does not make the manifest unusable: it matters only where the directory is compared.
 */
export function parseManifest(value: unknown): Sidecar {
  const malformed = (detail: string): Sidecar => ({ kind: "invalid", reason: "malformed manifest", detail });
  if (typeof value !== "object" || value === null || Array.isArray(value)) return malformed("not a JSON object");
  const { invariantlyProvenance: version, commit, run, directory, probe, report, stampedAt, tool } = value as Record<string, unknown>;
  if (version === undefined) return malformed("no invariantlyProvenance");
  if (version !== MANIFEST_VERSION) {
    return { kind: "invalid", reason: "unsupported manifest version", detail: `version ${JSON.stringify(version)?.slice(0, 40)}` };
  }
  if (typeof commit !== "string" || !HEX40.test(commit)) return malformed("commit is not a 40-character hex id");
  let identity: RunIdentity | null = null;
  if (run !== null) {
    const { provider, id, attempt } = (typeof run === "object" && run !== undefined && !Array.isArray(run) ? run : {}) as Record<string, unknown>;
    if ((provider !== "github" && provider !== "cli") || typeof id !== "string" || !RUN_ID.test(id)
        || typeof attempt !== "string" || !RUN_ATTEMPT.test(attempt)) {
      return malformed("run is neither null nor { provider, id, attempt }");
    }
    identity = { provider, id, attempt };
  }
  const { sha256, bytes, startTime } = (typeof report === "object" && report !== null && !Array.isArray(report) ? report : {}) as Record<string, unknown>;
  if (typeof sha256 !== "string" || !HEX64.test(sha256)) return malformed("report.sha256 is not a lower-case SHA-256");
  if (typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes < 0) return malformed("report.bytes is not a size");
  if (startTime !== null && typeof startTime !== "string") return malformed("report.startTime is neither a string nor null");
  // A `probe` key marks a report of a planted violation; one that is not a probe id makes the manifest unusable.
  if (probe !== undefined && (typeof probe !== "string" || !PROBE_ID.test(probe))) return malformed("probe is not a probe id");
  return {
    kind: "manifest",
    manifest: {
      invariantlyProvenance: MANIFEST_VERSION, commit, run: identity,
      ...(directory === undefined ? {} : { directory: usableDirectory(directory) ? directory : null }),
      ...(probe === undefined ? {} : { probe }),
      report: { sha256, bytes, startTime },
      stampedAt: typeof stampedAt === "string" ? stampedAt : "", tool: typeof tool === "string" ? tool : "",
    },
  };
}

/**
 * Reads the sidecar at `path` (`<report path as given>.provenance.json`) with the rules for untrusted files:
 * not followed when it is a symbolic link, only a regular file of at most 64 KiB, UTF-8, JSON. Never throws for
 * the sidecar's own state: anything that cannot be used is `invalid`, and nothing further is read.
 */
export async function readSidecar(path: string): Promise<Sidecar> {
  const malformed = (detail: string): Sidecar => ({ kind: "invalid", reason: "malformed manifest", detail });
  const code = (error: unknown): string => (error as NodeJS.ErrnoException | undefined)?.code ?? "EIO";
  let info;
  try {
    info = await lstat(path);
  } catch (error) {
    return code(error) === "ENOENT" ? { kind: "absent" } : malformed(`cannot inspect (${code(error)})`);
  }
  if (info.isSymbolicLink()) return malformed("is a symbolic link");
  if (!info.isFile()) return malformed("is not a regular file");
  if (info.size > SIDECAR_LIMIT) return malformed("exceeds 64 KiB");
  let bytes: Buffer;
  try {
    // O_NOFOLLOW and the descriptor recheck: a file swapped for a link, a FIFO or a larger file is not read.
    const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
    try {
      const now = await handle.stat();
      if (!now.isFile()) return malformed("is not a regular file");
      const buffer = Buffer.alloc(SIDECAR_LIMIT + 1);
      let size = 0;
      while (size <= SIDECAR_LIMIT) {
        const { bytesRead } = await handle.read(buffer, size, SIDECAR_LIMIT + 1 - size, null);
        if (!bytesRead) break;
        size += bytesRead;
      }
      if (size > SIDECAR_LIMIT) return malformed("exceeds 64 KiB");
      bytes = buffer.subarray(0, size);
    } finally {
      await handle.close();
    }
  } catch (error) {
    return malformed(code(error) === "ELOOP" ? "is a symbolic link" : `cannot read (${code(error)})`);
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return malformed("is not valid UTF-8 JSON");
  }
  return parseManifest(value);
}

/** What `check --report` compares sidecars with: HEAD of the registry's repository and the CI run, when known. */
export interface ExpectedIdentity {
  /** HEAD's full id, or null outside a repository, with an unborn HEAD or a repository git.ts cannot read. */
  commit: string | null;
  /** HEAD's committer time, ISO 8601 UTC; null with no commit or no committer time. */
  committedAt: string | null;
  /** Why `commit` is null. */
  commitProblem?: string;
  run: RunIdentity | null;
  /**
   * Why `run` is null although `GITHUB_ACTIONS` is `true` (GITHUB_RUN_ID not set or not usable, and no `--run-id`).
   * Advisory mode ignores it; `--require-provenance` refuses the run (exit 2).
   */
  runProblem?: string;
  /**
   * The registry's directory from the work-tree root, when it lies below it; null when it lies outside the work
   * tree (reached through a symbolic link). Absent for a registry at the root, where no recorded directory is
   * looked at, and without a repository.
   */
  directory?: string | null;
}

/** `ExpectedIdentity.directory`, from real paths; a file system that resolves none is compared by the paths as given. */
async function registryDirectory(root: string, registryDir: string): Promise<{ directory?: string | null }> {
  const real = (path: string) => realpath(path).catch(() => resolve(path));
  const rel = relative(await real(root), await real(registryDir));
  if (rel === "") return {};
  return { directory: rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel) ? null : rel.split(sep).join("/") };
}

/**
 * The expected identity for a registry in `registryDir`: HEAD read from `.git` through git.ts (no `git` process)
 * and the run from `--run-id` / `--run-attempt` (`cli`, validated by the caller with `runIdentity`) or else
 * GITHUB_ACTIONS / GITHUB_RUN_ID / GITHUB_RUN_ATTEMPT, with the precedence `stamp` uses. Never throws: a
 * repository that cannot be read leaves `commit` null, and an unusable run identity leaves `run` null and says
 * why in `runProblem`. `registryDir` is taken as given, so `link/..` is the directory the OS reaches.
 */
export async function expectedIdentity(
  registryDir: string, env: Readonly<Record<string, string | undefined>>, cli: { runId?: string; runAttempt?: string } = {},
): Promise<ExpectedIdentity> {
  const found = runIdentity({ ...cli, env });
  const run = typeof found === "string" ? null : found;
  const problem = typeof found === "string" ? { runProblem: found } : {};
  let directory: { directory?: string | null } = {};
  try {
    const repo = await openRepo(resolve(registryDir));
    directory = await registryDirectory(repo.root, registryDir);
    const commit = await resolveRef(repo, "HEAD");
    const seconds = await readCommitTime(repo, commit);
    return { commit, committedAt: seconds > 0 ? new Date(seconds * 1000).toISOString() : null, run, ...problem, ...directory };
  } catch (error) {
    return { commit: null, committedAt: null, commitProblem: error instanceof Error ? error.message : String(error), run, ...problem, ...directory };
  }
}

type Fail = (message: string) => never;

function object(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

interface Parsed {
  entries: ReportEntry[];
  startTime: string | null;
}

/** Epoch milliseconds as an ISO 8601 UTC string, or null when not a usable time. */
function isoTime(ms: unknown): string | null {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return null;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

const ZONED_TIMESTAMP = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})(?:[.,](\d+))?(Z|[+-]\d{2}:?\d{2})$/;

/** An ISO 8601 date-time with a time zone (`Z` or an offset) as epoch milliseconds; undefined without a zone or when invalid. */
export function zonedTime(text: string): number | undefined {
  const m = ZONED_TIMESTAMP.exec(text.trim());
  if (!m) return undefined;
  const fraction = (m[3] ?? "").padEnd(3, "0").slice(0, 3);
  const zone = m[4] === "Z" ? "Z" : m[4]!.includes(":") ? m[4]! : `${m[4]!.slice(0, 3)}:${m[4]!.slice(3)}`;
  const ms = Date.parse(`${m[1]}T${m[2]}.${fraction}${zone}`);
  return Number.isFinite(ms) ? ms : undefined;
}

function parseJson(source: string, fail: Fail, messages = false): Parsed {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    return fail("malformed JSON report");
  }
  const { testResults, startTime } = object(parsed);
  if (!Array.isArray(testResults)) return fail("unrecognised JSON report: no testResults array");
  const entries: ReportEntry[] = [];
  for (const [fileIndex, value] of testResults.entries()) {
    const { name, assertionResults } = object(value);
    const location = `testResults[${fileIndex}]`;
    if (typeof name !== "string" || !Array.isArray(assertionResults)) {
      return fail(`${location}: expected string name and assertionResults array`);
    }
    entries.push({ kind: "json", file: name, record: fileIndex });
    for (const [assertionIndex, assertion] of assertionResults.entries()) {
      const { ancestorTitles, title, status, failureMessages } = object(assertion);
      if (!Array.isArray(ancestorTitles) || !ancestorTitles.every((part) => typeof part === "string")
          || typeof title !== "string" || typeof status !== "string") {
        return fail(`${location}.assertionResults[${assertionIndex}]: expected ancestorTitles strings, title and status`);
      }
      entries.push({
        kind: "json", file: name, title: [...ancestorTitles, title].join(" > "), titles: [...ancestorTitles, title],
        status: status === "passed" || status === "failed" ? status : "skipped", record: fileIndex,
        ...(messages && Array.isArray(failureMessages) && failureMessages.length
          ? { message: cut(failureMessages.map((part) => (typeof part === "string" ? part : "")).join("\n")) } : {}),
      });
    }
  }
  return { entries, startTime: isoTime(startTime) };
}

const XML_WHITESPACE = /[\t\n\r ]*/y;
const XML_DECLARATION = /^[\t\n\r ]+version[\t\n\r ]*=[\t\n\r ]*(?:"1\.0"|'1\.0')(?:[\t\n\r ]+encoding[\t\n\r ]*=[\t\n\r ]*(?:"[Uu][Tt][Ff]-8"|'[Uu][Tt][Ff]-8'))?(?:[\t\n\r ]+standalone[\t\n\r ]*=[\t\n\r ]*(?:"(?:yes|no)"|'(?:yes|no)'))?[\t\n\r ]*$/;
const XML_NAME = /[:_\p{L}][:_\p{L}\p{N}\p{M}.\-]*/uy;
const XML_INVALID_CHAR = /[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/u;
const ENTITIES = new Map([["amp", "&"], ["lt", "<"], ["gt", ">"], ["apos", "'"], ["quot", '"']]);

function decodeXml(text: string, fail: Fail): string {
  return text.replace(/&(?:([#\w][\w#]*);)?/g, (_, entity: string | undefined) => {
    const known = entity && ENTITIES.get(entity);
    if (known) return known;
    if (entity && /^(?:#\d+|#x[0-9a-fA-F]+)$/.test(entity)) {
      const code = entity.startsWith("#x") ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
      if (code <= 0x10ffff) {
        const value = String.fromCodePoint(code);
        if (!XML_INVALID_CHAR.test(value)) return value;
      }
    }
    return fail("invalid or undefined XML entity");
  });
}

function parseJunit(source: string, fail: Fail, messages = false): Parsed {
  if (XML_INVALID_CHAR.test(source)) return fail("invalid XML character");
  type Junit = Extract<ReportEntry, { kind: "junit" }>;
  /** `failure`: with `messages`, the `<failure>` / `<error>` element whose text is collected, for its testcase. */
  type Frame = { name: string; suite: boolean; record?: number; testcase?: Junit; failure?: { of: Junit; parts: string[] } };
  const addMessage = (to: Junit, text: string): void => {
    if (!text) return;
    to.message = cut(to.message === undefined ? text : `${to.message}\n${text}`);
  };
  const stack: Frame[] = [];
  const entries: ReportEntry[] = [];
  let root = false;
  let index = 0;
  let suites = 0;
  // The earliest suite timestamp with a time zone; one suite timestamp without a zone makes the start time unknown.
  let earliest: number | undefined;
  let unzoned = false;
  const malformed = (): never => fail(`malformed XML near character ${index + 1}`);
  const take = (regex: RegExp): string => {
    regex.lastIndex = index;
    const value = regex.exec(source)?.[0] ?? "";
    index += value.length;
    return value;
  };
  const until = (end: string): string => {
    const next = source.indexOf(end, index);
    if (next < 0) return malformed();
    const value = source.slice(index, next);
    index = next + end.length;
    return value;
  };

  while (index < source.length) {
    if (source[index] !== "<") {
      const end = source.indexOf("<", index);
      const text = source.slice(index, end < 0 ? undefined : end);
      if ((!stack.length && /[^\t\n\r ]/.test(text)) || text.includes("]]>")) malformed();
      const decoded = decodeXml(text, fail);
      stack.at(-1)?.failure?.parts.push(decoded);
      index += text.length;
      continue;
    }
    index++;
    if (source.startsWith("!DOCTYPE", index)) return fail("XML document types are forbidden (DOCTYPE)");
    if (source.startsWith("!--", index)) {
      index += 3;
      const comment = until("-->");
      if (comment.includes("--") || comment.endsWith("-")) malformed();
      continue;
    }
    if (source.startsWith("![CDATA[", index)) {
      if (!stack.length) malformed();
      index += 8;
      const data = until("]]>");
      stack.at(-1)?.failure?.parts.push(data);
      continue;
    }
    if (source[index] === "?") {
      const start = index++;
      const target = take(XML_NAME);
      if (!target || (target.toLowerCase() === "xml" && (target !== "xml" || start !== 1))) malformed();
      const data = until("?>");
      if (target === "xml") {
        if (!XML_DECLARATION.test(data)) fail("malformed XML declaration (expected XML 1.0 and UTF-8)");
      } else if (data && !/^[\t\n\r ]/.test(data)) {
        malformed();
      }
      continue;
    }
    if (source[index] === "/") {
      index++;
      const name = take(XML_NAME);
      take(XML_WHITESPACE);
      const closed = stack.pop();
      if (!name || source[index] !== ">" || closed?.name !== name) malformed();
      if (closed?.failure) addMessage(closed.failure.of, closed.failure.parts.join("").trim());
      index++;
      continue;
    }

    const name = take(XML_NAME);
    if (!name) malformed();
    const attributes = new Map<string, string>();
    let selfClosing = false;
    while (true) {
      const space = take(XML_WHITESPACE);
      selfClosing = source.startsWith("/>", index);
      if (selfClosing || source[index] === ">") {
        index += selfClosing ? 2 : 1;
        break;
      }
      const key = take(XML_NAME);
      if (!space || !key || attributes.has(key)) malformed();
      take(XML_WHITESPACE);
      if (source[index++] !== "=") malformed();
      take(XML_WHITESPACE);
      const quote = source[index++];
      if (quote !== '"' && quote !== "'") return malformed();
      const raw = until(quote);
      if (raw.includes("<")) malformed();
      attributes.set(key, decodeXml(raw.replace(/[\t\n\r]/g, " "), fail));
    }
    if (!stack.length) {
      if (root) malformed();
      if (name !== "testsuites" && name !== "testsuite") return fail("unrecognised XML report: expected testsuites or testsuite");
      root = true;
    }
    if (stack.length === 64) return fail("XML nesting exceeds 64 elements");
    const parent = stack.at(-1)?.testcase;
    if (parent) {
      if (name === "skipped") parent.status = "skipped";
      if (name === "failure" && parent.status !== "skipped") parent.status = "failed";
      if (name === "error" && parent.status === "passed") parent.status = "error";
    }

    const suite = name === "testsuite" && (
      stack.length === 0 || stack.at(-1)?.suite === true || (stack.length === 1 && stack[0]?.name === "testsuites")
    );
    const frame: Frame = { name, suite, ...(suite ? { record: suites++ } : {}) };
    if (messages && parent && (name === "failure" || name === "error")) {
      addMessage(parent, attributes.get("message") ?? "");
      if (!selfClosing) frame.failure = { of: parent, parts: [] };
    }
    const timestamp = suite ? attributes.get("timestamp") : undefined;
    if (timestamp !== undefined) {
      const time = zonedTime(timestamp);
      if (time === undefined) unzoned = true;
      else earliest = earliest === undefined ? time : Math.min(earliest, time);
    }
    if (name === "testcase") {
      if (!stack.at(-1)?.suite) fail(`testcase ${entries.length + 1}: expected a testsuite parent`);
      const title = attributes.get("name");
      if (title === undefined) return fail(`testcase ${entries.length + 1}: missing name`);
      const file = attributes.get("file");
      frame.testcase = {
        kind: "junit", classname: attributes.get("classname") ?? "", title,
        ...(file === undefined ? {} : { file }), status: "passed", record: stack.at(-1)!.record!,
      };
      entries.push(frame.testcase);
    }
    if (!selfClosing) stack.push(frame);
  }
  if (!root || stack.length) malformed();
  return { entries, startTime: unzoned ? null : isoTime(earliest) };
}
