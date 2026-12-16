import { constants } from "node:fs";
import { lstat as realLstat, open as realOpen, readdir as realReaddir } from "node:fs/promises";
import { join, posix } from "node:path";

// The `local` runner's three read-only tools (.ai/specs/2026-12-15-local-runner.md, *The three
// tools*): read_file, search, list_files. invariantly executes every call itself, confined to the
// work tree. Tool arguments are model output and treated as untrusted data.
// Promises: INV-31 (only regular, non-binary files inside the work tree, never under `.git` in any
// letter case, never through a symbolic link, within fixed caps; no write, no process; results are
// data), INV-13 (read-only tools only).
// File-system use: `lstat`, `open` (read-only, O_NOFOLLOW, O_DIRECTORY for directories) and
// `readdir`, all through the one `ToolFs` seam. Nothing is written, moved or deleted.
// With `--passes` (.ai/specs/2026-12-16-local-runner-directed-passes.md, *Scope enforcement*) a
// call may carry the pass's scope, its exact set of files: a path outside it is refused by a lookup
// in that set, before any file-system call (INV-33). Without a scope the tools are unchanged.

export const TOOL_NAMES = ["read_file", "search", "list_files"] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

export const READ_MAX_LINES = 400;
export const READ_MAX_BYTES = 16 * 1024;
/** How far into one file read_file scans for `start_line`. */
export const READ_MAX_SCAN_BYTES = 8 * 1024 * 1024;
export const SEARCH_MAX_MATCHES = 50;
export const SEARCH_LINE_CHARS = 200;
export const SEARCH_MAX_SCAN_BYTES = 2 * 1024 * 1024;
export const WALK_MAX_ENTRIES = 4_000;
export const LIST_MAX_ENTRIES = 300;
export const LIST_MAX_DEPTH = 4;
export const BINARY_SNIFF_BYTES = 8 * 1024;
/** The directories `check` skips, plus Python's, skipped by search and list_files. */
export const SKIPPED_DIRS: ReadonlySet<string> = new Set(["node_modules", "dist", "build", "coverage", "venv", "site-packages"]);

/** The tool definitions sent with every exploration request (well under 2 KiB as JSON). */
export const TOOL_DEFINITIONS = Object.freeze([
  {
    type: "function",
    function: {
      name: "read_file",
      description: "Read a text file of the repository. Lines come numbered.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Path relative to the repository root" },
          start_line: { type: "integer", minimum: 1 },
          max_lines: { type: "integer", minimum: 1, maximum: READ_MAX_LINES },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search",
      description: "Find literal text (not a regular expression) in the repository's text files.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", minLength: 2, maxLength: 200 },
          path: { type: "string", description: "Directory relative to the repository root; default the root" },
          case_sensitive: { type: "boolean" },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_files",
      description: "List files and directories of the repository.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Directory relative to the repository root; default the root" },
          depth: { type: "integer", minimum: 1, maximum: LIST_MAX_DEPTH },
        },
      },
    },
  },
]);

/** The stats the tools use; `dev` and `ino` pin what was checked to what is opened. */
export interface ToolStats {
  dev: number;
  ino: number;
  isFile(): boolean;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
}
export interface ToolHandle {
  stat(): Promise<ToolStats>;
  read(buffer: Buffer, offset: number, length: number, position: number): Promise<{ bytesRead: number }>;
  close(): Promise<void>;
}
/** The one file-system seam; the defaults are the real calls. Nothing in it can write. */
export interface ToolFs {
  lstat(path: string): Promise<ToolStats>;
  open(path: string, flags: number): Promise<ToolHandle>;
  readdir(path: string): Promise<string[]>;
}

export const realToolFs = (): ToolFs => ({
  lstat: (path) => realLstat(path),
  open: (path, flags) => realOpen(path, flags),
  readdir: (path) => realReaddir(path),
});

const O_NOFOLLOW = constants.O_NOFOLLOW ?? 0;
const O_DIRECTORY = constants.O_DIRECTORY ?? 0;
const FILE_FLAGS = constants.O_RDONLY | O_NOFOLLOW;
const DIR_FLAGS = constants.O_RDONLY | O_NOFOLLOW | O_DIRECTORY;

/** The rules a refused call names; a refused call returns nothing from the file system. */
export const REFUSAL = {
  outside: "outside the work tree",
  symlink: "symbolic link",
  git: "under .git",
  binary: "binary file",
  arguments: "invalid arguments",
  unknownTool: "unknown tool",
} as const;
export type Refusal = (typeof REFUSAL)[keyof typeof REFUSAL];

/** A tool's answer. `refused` counts toward the runner's cap of refused calls; `outOfScope` (passes mode only) does not. */
export type ToolOutcome = { refused: false; text: string; outOfScope?: true } | { refused: true; reason: Refusal; text: string };

/** The error result of a path outside the current pass's files: nothing was looked up or opened. */
export const OUT_OF_SCOPE = "error: outside this pass's scope";

/** One pass's scope: its exact files, and the directories that lead to one (`""` is the root). */
export interface ToolScope {
  files: ReadonlySet<string>;
  dirs: ReadonlySet<string>;
}

/** The scope of a pass from its planned files (relative paths joined with `/`). */
export function makeScope(files: Iterable<string>): ToolScope {
  const set = new Set(files);
  const dirs = new Set<string>();
  for (const file of set) {
    const parts = file.split("/");
    for (let i = 0; i < parts.length; i++) dirs.add(parts.slice(0, i).join("/"));
  }
  return { files: set, dirs };
}

class OutOfScope extends Error {}

class Refused extends Error {
  constructor(readonly reason: Refusal) {
    super(reason);
  }
}
/** A plain error result (not found, not a directory): not a refused call. */
class Plain extends Error {}

const CONTROL = /[\x00-\x1f\x7f-\x9f]/;
const isGit = (segment: string) => segment.toLowerCase() === ".git";

/** Textual checks, before any file-system call: the segments of a path inside the root, or a refusal. */
export function pathSegments(path: string): string[] {
  if (CONTROL.test(path) || path.includes("\\")) throw new Refused(REFUSAL.outside);
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path)) throw new Refused(REFUSAL.outside);
  const normal = posix.normalize(path === "" ? "." : path);
  if (normal === ".." || normal.startsWith("../")) throw new Refused(REFUSAL.outside);
  const segments = normal.split("/").filter((s) => s !== "" && s !== ".");
  if (segments.some(isGit)) throw new Refused(REFUSAL.git);
  return segments;
}

const errno = (error: unknown) => (error as NodeJS.ErrnoException).code;

/** A directory checked on the way to a path, re-checked after every open. */
type Checked = { path: string; dev: number; ino: number };

/** `lstat` of every segment from the root down: no symbolic link anywhere, directories on the way. */
async function walkSegments(fs: ToolFs, root: string, segments: string[]): Promise<{ path: string; stats: ToolStats; chain: Checked[] }> {
  let current = root;
  let stats = await fs.lstat(root);
  const chain: Checked[] = [{ path: root, dev: stats.dev, ino: stats.ino }];
  for (const [i, segment] of segments.entries()) {
    if (i > 0) chain.push({ path: current, dev: stats.dev, ino: stats.ino });
    current = join(current, segment);
    try {
      stats = await fs.lstat(current);
    } catch (error) {
      const code = errno(error);
      if (error instanceof Refused) throw error;
      if (code === "ENOENT" || code === "ENOTDIR") throw new Plain(`not found: ${segments.slice(0, i + 1).join("/")}`);
      throw new Plain(`cannot read ${segments.slice(0, i + 1).join("/")}`);
    }
    if (stats.isSymbolicLink()) throw new Refused(REFUSAL.symlink);
    if (i < segments.length - 1 && !stats.isDirectory()) throw new Plain(`not a directory: ${segments.slice(0, i + 1).join("/")}`);
  }
  return { path: current, stats, chain };
}

/**
 * O_NOFOLLOW guards only the last segment: a parent directory swapped for a link after its check
 * would be followed by the open. So after every open, every directory on the way is checked again
 * (no link, same device and inode as when it was checked); any change refuses the call.
 */
async function recheckChain(fs: ToolFs, chain: readonly Checked[]): Promise<void> {
  for (const dir of chain) {
    let now: ToolStats;
    try {
      now = await fs.lstat(dir.path);
    } catch {
      throw new Refused(REFUSAL.symlink);
    }
    if (now.isSymbolicLink() || now.dev !== dir.dev || now.ino !== dir.ino) throw new Refused(REFUSAL.symlink);
  }
}

/**
 * Opens what was checked, read-only with O_NOFOLLOW, and refuses it unless the handle's device and
 * inode are the ones `lstat` saw: a path swapped for a link between the check and the open is refused.
 */
async function openChecked(fs: ToolFs, path: string, expected: ToolStats, kind: "file" | "dir", chain: readonly Checked[]): Promise<ToolHandle> {
  let handle: ToolHandle;
  try {
    handle = await fs.open(path, kind === "dir" ? DIR_FLAGS : FILE_FLAGS);
  } catch (error) {
    const code = errno(error);
    if (code === "ELOOP" || code === "EMLINK" || code === "ENOTDIR") throw new Refused(REFUSAL.symlink);
    throw new Plain("cannot open the file");
  }
  try {
    const actual = await handle.stat();
    if (actual.dev !== expected.dev || actual.ino !== expected.ino) throw new Refused(REFUSAL.symlink);
    if (kind === "file" ? !actual.isFile() : !actual.isDirectory()) throw new Plain(kind === "file" ? "not a regular file" : "not a directory");
    await recheckChain(fs, chain);
    return handle;
  } catch (error) {
    await handle.close().catch(() => {});
    throw error;
  }
}

/** A directory's entry names, read only after its handle matched what `lstat` saw, re-checked afterwards. */
async function listDirectory(fs: ToolFs, path: string, expected: ToolStats, chain: readonly Checked[]): Promise<string[]> {
  const handle = await openChecked(fs, path, expected, "dir", chain);
  try {
    const names = await fs.readdir(path);
    await recheckChain(fs, [...chain, { path, dev: expected.dev, ino: expected.ino }]);
    return names.sort();
  } finally {
    await handle.close().catch(() => {});
  }
}

/** Reads from an open handle; at most `limit` bytes from `position`. */
async function readBytes(handle: ToolHandle, position: number, limit: number): Promise<Buffer> {
  const buffer = Buffer.alloc(limit);
  let filled = 0;
  while (filled < limit) {
    const { bytesRead } = await handle.read(buffer, filled, limit - filled, position + filled);
    if (bytesRead === 0) break;
    filled += bytesRead;
  }
  return buffer.subarray(0, filled);
}

/** Binary: the first 8 KiB contain a NUL byte or are not valid UTF-8 (a sequence cut at the end is fine). */
export function looksBinary(head: Buffer): boolean {
  if (head.includes(0)) return true;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(head, { stream: true });
    return false;
  } catch {
    return true;
  }
}

/** Reads up to `limit` bytes of a checked regular file as text, or refuses it as binary. */
async function readText(fs: ToolFs, path: string, stats: ToolStats, limit: number, chain: readonly Checked[]): Promise<{ text: string; complete: boolean }> {
  const handle = await openChecked(fs, path, stats, "file", chain);
  try {
    const head = await readBytes(handle, 0, Math.min(BINARY_SNIFF_BYTES, limit));
    if (looksBinary(head)) throw new Refused(REFUSAL.binary);
    const rest = head.length < Math.min(BINARY_SNIFF_BYTES, limit) ? Buffer.alloc(0) : await readBytes(handle, head.length, limit - head.length);
    const bytes = Buffer.concat([head, rest]);
    const complete = bytes.length < limit || (await readBytes(handle, bytes.length, 1)).length === 0;
    return { text: new TextDecoder("utf-8").decode(bytes), complete };
  } finally {
    await handle.close().catch(() => {});
  }
}

type Args = Record<string, unknown>;

function parseArgs(raw: string): Args {
  let value: unknown;
  try {
    value = JSON.parse(raw === "" ? "{}" : raw);
  } catch {
    throw new Refused(REFUSAL.arguments);
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Refused(REFUSAL.arguments);
  return value as Args;
}

function optionalInt(args: Args, key: string, min: number, max: number, fallback: number): number {
  const value = args[key];
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) throw new Refused(REFUSAL.arguments);
  return value;
}
function optionalPath(args: Args): string {
  const value = args.path;
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw new Refused(REFUSAL.arguments);
  return value;
}

async function readFileTool(fs: ToolFs, root: string, args: Args, scope: ToolScope | undefined): Promise<string> {
  if (typeof args.path !== "string" || args.path === "") throw new Refused(REFUSAL.arguments);
  const start = optionalInt(args, "start_line", 1, Number.MAX_SAFE_INTEGER, 1);
  const maxLines = optionalInt(args, "max_lines", 1, READ_MAX_LINES, READ_MAX_LINES);
  const segments = pathSegments(args.path);
  // Passes mode: a lookup in the pass's files, before any `lstat` or `open`.
  if (scope !== undefined && !scope.files.has(segments.join("/"))) throw new OutOfScope();
  if (segments.length === 0) throw new Plain("not a regular file");
  const { path, stats, chain } = await walkSegments(fs, root, segments);
  if (!stats.isFile()) throw new Plain("not a regular file");
  const { text, complete } = await readText(fs, path, stats, READ_MAX_SCAN_BYTES, chain);
  const lines = text.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "" && complete) lines.pop();
  if (start > lines.length) return lines.length === 0 ? "(empty file)" : `(the file has ${lines.length} lines; start_line ${start} is past the end)`;
  const out: string[] = [];
  let size = 0;
  let line = start;
  for (; line <= lines.length && out.length < maxLines; line++) {
    let entry = `${line}: ${lines[line - 1]!}`;
    const room = READ_MAX_BYTES - size;
    if (Buffer.byteLength(entry, "utf8") + 1 > room) {
      if (out.length > 0) break;
      entry = `${cutBytes(entry, room - 4)}…`;
    }
    out.push(entry);
    size += Buffer.byteLength(entry, "utf8") + 1;
  }
  const more = line <= lines.length || !complete;
  if (more) out.push(`[the file continues; next start_line: ${line}]`);
  return out.join("\n");
}

/** Passes mode: a `path` argument must be a directory leading to at least one file of the pass. */
function checkDirectoryScope(segments: readonly string[], scope: ToolScope | undefined): void {
  if (scope !== undefined && !scope.dirs.has(segments.join("/"))) throw new OutOfScope();
}

/** Passes mode: an entry met while walking is visited only if it is a pass file or leads to one. */
const inScope = (scope: ToolScope | undefined, relPath: string) => scope === undefined || scope.files.has(relPath) || scope.dirs.has(relPath);

async function searchTool(fs: ToolFs, root: string, args: Args, scope: ToolScope | undefined): Promise<string> {
  if (typeof args.query !== "string") throw new Refused(REFUSAL.arguments);
  const query = args.query;
  if (Array.from(query).length < 2 || Array.from(query).length > 200 || /[\n\r]/.test(query)) throw new Refused(REFUSAL.arguments);
  if (args.case_sensitive !== undefined && args.case_sensitive !== null && typeof args.case_sensitive !== "boolean") throw new Refused(REFUSAL.arguments);
  const caseSensitive = args.case_sensitive === true;
  const needle = caseSensitive ? query : query.toLowerCase();
  const segments = pathSegments(optionalPath(args));
  checkDirectoryScope(segments, scope);
  const { path, stats, chain: top } = await walkSegments(fs, root, segments);
  if (!stats.isDirectory()) throw new Plain("not a directory");

  const matches: string[] = [];
  let more = false;
  let visited = 0;
  let scanned = 0;
  let stoppedBy: string | undefined;
  const walk = async (dir: string, rel: string[], dirStats: ToolStats, chain: readonly Checked[]): Promise<void> => {
    let names: string[];
    try {
      names = await listDirectory(fs, dir, dirStats, chain);
    } catch (error) {
      // The directory the call named: its refusal is the call's. A directory found on the way: skipped.
      if (dir !== path) {
        if (error instanceof Refused || error instanceof Plain) return;
      }
      throw error;
    }
    for (const name of names) {
      if (stoppedBy !== undefined || more) return;
      if (isGit(name) || CONTROL.test(name)) continue;
      if (!inScope(scope, [...rel, name].join("/"))) continue;
      if (++visited > WALK_MAX_ENTRIES) {
        stoppedBy = `${WALK_MAX_ENTRIES} entries`;
        return;
      }
      const child = join(dir, name);
      let childStats: ToolStats;
      try {
        childStats = await fs.lstat(child);
      } catch {
        continue;
      }
      if (childStats.isSymbolicLink()) continue;
      if (childStats.isDirectory()) {
        if (!SKIPPED_DIRS.has(name)) await walk(child, [...rel, name], childStats, [...chain, { path: dir, dev: dirStats.dev, ino: dirStats.ino }]);
        continue;
      }
      if (!childStats.isFile()) continue;
      const left = SEARCH_MAX_SCAN_BYTES - scanned;
      if (left <= 0) {
        stoppedBy = "2 MiB of file content";
        return;
      }
      let text: string;
      try {
        const read = await readText(fs, child, childStats, left, [...chain, { path: dir, dev: dirStats.dev, ino: dirStats.ino }]);
        text = read.text;
        scanned += Buffer.byteLength(text, "utf8");
      } catch (error) {
        if (error instanceof Refused || error instanceof Plain) continue; // binary or swapped: skipped
        throw error;
      }
      const relPath = [...rel, name].join("/");
      for (const [i, line] of text.split("\n").entries()) {
        if (!(caseSensitive ? line : line.toLowerCase()).includes(needle)) continue;
        if (matches.length === SEARCH_MAX_MATCHES) {
          more = true;
          return;
        }
        const chars = Array.from(line.replace(/\r$/, ""));
        matches.push(`${relPath}:${i + 1}: ${chars.length > SEARCH_LINE_CHARS ? `${chars.slice(0, SEARCH_LINE_CHARS).join("")}…` : chars.join("")}`);
      }
    }
  };
  await walk(path, segments, stats, top);
  const out = matches.length === 0 ? ["(no matches)"] : matches;
  if (more) out.push(`[more than ${SEARCH_MAX_MATCHES} matches; narrow the query or the path]`);
  if (stoppedBy !== undefined) out.push(`[search stopped after ${stoppedBy}; narrow the path]`);
  return out.join("\n");
}

async function listFilesTool(fs: ToolFs, root: string, args: Args, scope: ToolScope | undefined): Promise<string> {
  const depth = optionalInt(args, "depth", 1, LIST_MAX_DEPTH, 2);
  const segments = pathSegments(optionalPath(args));
  checkDirectoryScope(segments, scope);
  const { path, stats, chain: top } = await walkSegments(fs, root, segments);
  if (!stats.isDirectory()) throw new Plain("not a directory");
  const entries: string[] = [];
  let visited = 0;
  let truncated = false;
  const walk = async (dir: string, rel: string[], dirStats: ToolStats, level: number, chain: readonly Checked[]): Promise<void> => {
    let names: string[];
    try {
      names = await listDirectory(fs, dir, dirStats, chain);
    } catch (error) {
      // The directory the call named: its refusal is the call's. A directory found on the way: skipped.
      if (dir !== path) {
        if (error instanceof Refused || error instanceof Plain) return;
      }
      throw error;
    }
    for (const name of names) {
      if (truncated) return;
      if (isGit(name) || CONTROL.test(name)) continue;
      if (!inScope(scope, [...rel, name].join("/"))) continue;
      if (entries.length === LIST_MAX_ENTRIES || ++visited > WALK_MAX_ENTRIES) {
        truncated = true;
        return;
      }
      const child = join(dir, name);
      const relPath = [...rel, name].join("/");
      let childStats: ToolStats;
      try {
        childStats = await fs.lstat(child);
      } catch {
        continue;
      }
      if (childStats.isSymbolicLink()) {
        entries.push(`${relPath} (symbolic link, not followed)`);
      } else if (childStats.isDirectory()) {
        if (SKIPPED_DIRS.has(name)) continue;
        entries.push(`${relPath}/`);
        if (level < depth) await walk(child, [...rel, name], childStats, level + 1, [...chain, { path: dir, dev: dirStats.dev, ino: dirStats.ino }]);
      } else {
        entries.push(relPath);
      }
    }
  };
  await walk(path, segments, stats, 1, top);
  if (entries.length === 0) entries.push("(empty)");
  if (truncated) entries.push(`[listing stopped at ${entries.length} entries; list a subdirectory]`);
  return entries.join("\n");
}

/** Cuts a string to at most `bytes` UTF-8 bytes without splitting a character. */
export function cutBytes(text: string, bytes: number): string {
  if (bytes <= 0) return "";
  const buffer = Buffer.from(text, "utf8");
  if (buffer.length <= bytes) return text;
  return new TextDecoder("utf-8").decode(buffer.subarray(0, bytes)).replace(/�$/, "");
}

/**
 * The seam, refusing (`under .git`) any entry whose device and inode are those of `<root>/.git`: on a
 * case-folding or normalising file system, or through a short name on NTFS, `.git` can be reached
 * under another name that the textual check does not see. Every walked segment and every entry
 * search and list_files visit goes through `lstat`, so the check covers them all.
 */
async function withoutGit(fs: ToolFs, root: string): Promise<ToolFs> {
  const gitPath = join(root, ".git");
  let git: ToolStats | undefined;
  try {
    git = await fs.lstat(gitPath);
  } catch {
    return fs; // no .git entry: nothing to compare with
  }
  const { dev, ino } = git;
  return {
    ...fs,
    lstat: async (path) => {
      const stats = await fs.lstat(path);
      if (stats.dev === dev && stats.ino === ino && path !== gitPath) throw new Refused(REFUSAL.git);
      return stats;
    },
  };
}

/**
 * Runs one tool call. `name` and `rawArgs` are model output. Every refusal happens before the
 * refused file is opened and returns no file-system content.
 */
export async function runTool(root: string, name: unknown, rawArgs: unknown, fs: ToolFs = realToolFs(), scope?: ToolScope): Promise<ToolOutcome> {
  const refuse = (reason: Refusal): ToolOutcome => ({ refused: true, reason, text: `error: refused (${reason})` });
  if (typeof name !== "string" || !(TOOL_NAMES as readonly string[]).includes(name)) return refuse(REFUSAL.unknownTool);
  try {
    if (typeof rawArgs !== "string") throw new Refused(REFUSAL.arguments);
    const args = parseArgs(rawArgs);
    fs = await withoutGit(fs, root);
    const text = name === "read_file" ? await readFileTool(fs, root, args, scope) : name === "search" ? await searchTool(fs, root, args, scope) : await listFilesTool(fs, root, args, scope);
    return { refused: false, text };
  } catch (error) {
    if (error instanceof OutOfScope) return { refused: false, outOfScope: true, text: OUT_OF_SCOPE };
    if (error instanceof Refused) return refuse(error.reason);
    if (error instanceof Plain) return { refused: false, text: `error: ${error.message}` };
    return { refused: false, text: "error: the call failed" };
  }
}
