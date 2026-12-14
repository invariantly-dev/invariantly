import { constants } from "node:fs";
import { open, stat } from "node:fs/promises";

export const REPORT_LIMIT = 64 * 1024 * 1024;
export type ReportStatus = "passed" | "failed" | "skipped" | "error";
export type ReportEntry =
  | {
    kind: "json"; file: string; title?: string; status?: ReportStatus;
    /** `ancestorTitles` and `title`, separately: the joined `title` cannot tell a ` > ` inside a title from a level. */
    titles?: string[];
    /** The file record the entry came from: the index of its `testResults` item. */
    record?: number;
  }
  | {
    kind: "junit"; file?: string; classname: string; title: string; status: ReportStatus;
    /** The file record the entry came from: a number per `<testsuite>`, the nearest one enclosing the testcase. */
    record?: number;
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
  /** Exactly the bytes read and parsed; `stamp` hashes them. */
  bytes: Buffer;
  /**
   * The report's own start time as an ISO 8601 UTC string, or null: vitest/Jest JSON `startTime` (epoch ms);
   * JUnit the earliest `testsuite` `timestamp`, null when any suite's timestamp has no time zone or cannot be read.
   */
  startTime: string | null;
}

export async function readReport(path: string): Promise<RunnerReport> {
  return (await load(path)).report;
}

/** `readReport` with the same limits and format detection, plus the facts `stamp` records. */
export async function readReportFacts(path: string): Promise<ReportFacts> {
  return load(path);
}

async function load(path: string): Promise<ReportFacts> {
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
    const parsed = first === "{" ? { format: "vitest-json" as const, ...parseJson(source, fail) }
      : first === "<" ? { format: "junit" as const, ...parseJunit(source, fail) }
      : fail("unrecognised report format");
    return {
      report: { path, format: parsed.format, entries: parsed.entries },
      bytes,
      startTime: parsed.startTime,
    };
  } catch (error) {
    if (error instanceof ReportError) throw error;
    return fail(error instanceof Error ? error.message : String(error));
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

function parseJson(source: string, fail: Fail): Parsed {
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
      const { ancestorTitles, title, status } = object(assertion);
      if (!Array.isArray(ancestorTitles) || !ancestorTitles.every((part) => typeof part === "string")
          || typeof title !== "string" || typeof status !== "string") {
        return fail(`${location}.assertionResults[${assertionIndex}]: expected ancestorTitles strings, title and status`);
      }
      entries.push({
        kind: "json", file: name, title: [...ancestorTitles, title].join(" > "), titles: [...ancestorTitles, title],
        status: status === "passed" || status === "failed" ? status : "skipped", record: fileIndex,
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

function parseJunit(source: string, fail: Fail): Parsed {
  if (XML_INVALID_CHAR.test(source)) return fail("invalid XML character");
  type Frame = { name: string; suite: boolean; record?: number; testcase?: Extract<ReportEntry, { kind: "junit" }> };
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
      decodeXml(text, fail);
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
      until("]]>");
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
      if (!name || source[index] !== ">" || stack.pop()?.name !== name) malformed();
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
