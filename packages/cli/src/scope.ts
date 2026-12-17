import { constants, lstatSync } from "node:fs";
import { access, lstat, open, readFile, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, parse as parsePath, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse } from "yaml";
import { openRepo, type Repo } from "./git.js";

// `--scope <dir>` of `analyze`, `propose`, `link`, `init` and `apply`
// (.ai/specs/2026-12-17-directory-scope.md, D41): one directory of the located work tree that takes
// the place of the work-tree root. Not exported from the package.
// Promises: INV-34 (opt-in; resolved from the current directory; never widened; anything outside the
// work tree, under git metadata, in a nested work tree or behind a symbolic link is refused before
// an agent, a connection or a write), and the output-root parts of INV-19, INV-21, INV-24 and INV-26.
// It imports neither the runner nor doctor.ts, because `apply` loads it (INV-24). It writes nothing.
// File-system use: `realpath` and `lstat` of the selected path, `access` of the selected directory,
// `openRepo` (read-only), and reads of regular files opened without following a link.
// Not a sandbox: a hostile process that changes the tree between a check and the next system call
// can still win that race. The installed agent CLI is only asked to stay inside (see SCOPE_MESSAGES).

export const SCOPE_PROMPT_NAME = "scope-v1";
export const DEFAULT_SCOPE_PROMPT_URL = new URL("./prompts/scope-v1.md", import.meta.url);
/** The top-level key of a scoped draft that names the directory it was generated for. Never in a registry. */
export const DRAFT_SCOPE_KEY = "draftScope";
/** What a guarded call reports, as an error code, once the selected directory is no longer the one resolved. */
export const REPLACED = "the selected directory was replaced";

// Control characters, bidirectional controls and line separators: never accepted in a scope, so a
// resolved scope can be shown, quoted in a command and written in a comment as it is.
const UNSAFE = /[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069\ufeff]/;
const UNSAFE_ALL = new RegExp(UNSAFE.source, "g");
const clean = (text: string) => {
  const chars = Array.from(text.replace(UNSAFE_ALL, ""));
  return chars.length > 500 ? `${chars.slice(0, 499).join("")}…` : chars.join("");
};

const O_NOFOLLOW = constants.O_NOFOLLOW ?? 0;
const O_NONBLOCK = constants.O_NONBLOCK ?? 0;

interface Identity {
  dev: number | bigint;
  ino: number | bigint;
}
const same = (a: Identity, b: Identity) => BigInt(a.dev) === BigInt(b.dev) && BigInt(a.ino) === BigInt(b.ino);
const errno = (error: unknown) => {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return typeof code === "string" ? code : "unknown error";
};
const coded = (code: string) => Object.assign(new Error(code), { code });
const isGitName = (name: string) => name.toLowerCase() === ".git";

/** Whether `path` lies strictly below `root`, by path components (never by string prefix). */
function below(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** Why a `--scope` value is refused by its text alone. */
export function scopeValueProblem(value: string): string | undefined {
  if (value === "") return "it is empty";
  if (UNSAFE.test(value)) return "it holds a control character";
  return undefined;
}

/** Why a `draftScope` value cannot be a directory `resolveScope` names, by its text alone; it is never used as a path to open. */
export function scopeNameProblem(name: string): string | undefined {
  if (name === "" || name === "." || name === "./" || name === "/") return "it names the work-tree root";
  if (UNSAFE.test(name) || name.split("/").some((s) => s === "" || s === "." || s === ".." || isGitName(s))) return "it is not a directory inside the work tree";
  return undefined;
}

/** One shell argument: as it is when it needs no quoting, otherwise quoted for the platform's shell. */
export function shellArgument(value: string, platform: string = process.platform): string {
  const text = value.startsWith("-") ? `./${value}` : value;
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(text)) return text;
  return platform === "win32" ? `"${text}"` : `'${text.replace(/'/g, "'\\''")}'`;
}

/** A path in a command line the user can paste, relative to the current directory. */
function argumentFor(cwd: string, path: string): string {
  const rel = relative(cwd, path) || ".";
  return UNSAFE.test(rel) ? "<dir>" : shellArgument(rel);
}

type Walked = { ok: true; path: string; isDirectory: boolean; isFile: boolean } | { ok: false; reason: string };

/**
 * Follows `raw` one segment at a time, from the (real) current directory or the file-system root,
 * with `lstat`. A symbolic link inside the work tree is refused, and so is one on a relative path; a
 * link above the work tree on an absolute path (such as /tmp on macOS) is resolved, but never
 * followed by `..`, whose meaning would then depend on the link.
 */
async function follow(raw: string, cwd: string, root: string): Promise<Walked> {
  const windows = process.platform === "win32";
  const absolute = isAbsolute(raw);
  if (windows && !absolute && /^[A-Za-z]:/.test(raw)) return { ok: false, reason: "it is relative to another drive" };
  const start = absolute ? parsePath(raw).root : "";
  const segments = raw.slice(start.length).split(windows ? /[\\/]/ : "/").filter((s) => s !== "" && s !== ".");
  let current = absolute ? resolve(start) : cwd;
  let viaLink = false;
  let rootId: Identity;
  let stats: Awaited<ReturnType<typeof lstat>>;
  try {
    rootId = await lstat(root);
    stats = await lstat(current);
  } catch (error) {
    return { ok: false, reason: `it cannot be read (${errno(error)})` };
  }
  for (const segment of segments) {
    if (!stats.isDirectory()) return { ok: false, reason: "it is not a directory" };
    if (segment === "..") {
      if (viaLink) return { ok: false, reason: "it goes through a symbolic link before `..`" };
      current = dirname(current);
      // Every ancestor of a real path is a real directory.
      stats = await lstat(current).catch(() => stats);
      continue;
    }
    const next = join(current, segment);
    if (below(root, next) && isGitName(segment)) return { ok: false, reason: "it is git metadata" };
    try {
      stats = await lstat(next);
      if (stats.isSymbolicLink()) {
        if (!absolute || below(root, next)) return { ok: false, reason: "it goes through a symbolic link" };
        current = await realpath(next);
        if (below(root, current)) return { ok: false, reason: "it goes through a symbolic link" };
        viaLink = true;
        stats = await lstat(current);
      } else {
        current = next;
      }
    } catch (error) {
      const code = errno(error);
      return { ok: false, reason: code === "ENOENT" || code === "ENOTDIR" ? "it does not exist" : `it cannot be read (${code})` };
    }
    // The root under another spelling (a case-folding file system): continue from its real path.
    if (same(stats, rootId)) current = root;
  }
  return { ok: true, path: current, isDirectory: stats.isDirectory(), isFile: stats.isFile() };
}

interface Link extends Identity {
  path: string;
}

/** A strict subdirectory of the work tree, resolved and checked. */
export class Scope {
  /** Commands end with this: `--scope <dir>`, relative to the current directory and quoted. */
  readonly flag: string;

  constructor(
    /** The real path of the work-tree root. */
    readonly root: string,
    /** The real path of the selected directory: what replaces the work-tree root. */
    readonly dir: string,
    /** `dir` relative to `root`, joined with `/`: what `draftScope` holds. */
    readonly name: string,
    /** The real path of the current directory. */
    readonly cwd: string,
    /** Every directory from the root to `dir`, as checked. */
    private readonly chain: readonly Link[],
    /** The git metadata entries of the work tree, never readable under another name. */
    private readonly git: readonly Identity[],
  ) {
    this.flag = `--scope ${argumentFor(cwd, dir)}`;
  }

  /** `invariantly <command> --scope <dir>`. */
  command(command: string): string {
    return `invariantly ${command} ${this.flag}`;
  }

  /** A path as an argument relative to the current directory. */
  argument(path: string): string {
    return argumentFor(this.cwd, path);
  }

  /** Whether every directory from the root to the selected one is still the directory that was checked. */
  intact(): boolean {
    try {
      return this.chain.every((dir) => {
        const now = lstatSync(dir.path, { bigint: true });
        return now.isDirectory() && !now.isSymbolicLink() && same(now, dir);
      });
    } catch {
      return false;
    }
  }

  /** The same file-system calls, each refused once the selected directory was replaced: no read, write or cleanup goes through it. */
  guard<T extends object>(fs: T): T {
    const out: Record<string, unknown> = {};
    for (const [name, call] of Object.entries(fs)) {
      out[name] = typeof call !== "function" ? call : async (...args: unknown[]) => {
        if (!this.intact()) throw coded(REPLACED);
        return (call as (...a: unknown[]) => unknown)(...args);
      };
    }
    return out as T;
  }

  /**
   * The local runner's read-only seam, confined to the selected directory. The tools and the plan
   * `lstat` their root before and after every open, so checking the directories above it there covers
   * each read. An entry outside, or one that is git metadata under another name, is refused.
   */
  confine<S extends Identity, T extends { lstat(path: string): Promise<S> }>(fs: T): T {
    return {
      ...fs,
      lstat: async (path: string) => {
        if (path !== this.dir && !below(this.dir, path)) throw coded("EACCES");
        if (path === this.dir && !this.intact()) throw coded(REPLACED);
        const stats = await fs.lstat(path);
        if (this.git.some((entry) => same(entry, stats))) throw coded("EACCES");
        return stats;
      },
    };
  }

  /**
   * A regular file's bytes, opened without following a link and only as the entry that was checked
   * (`expected`, or the `lstat` made here). Rejects with a code that says why, ENOENT included.
   */
  async readRegular(path: string, expected?: Identity): Promise<Buffer> {
    const entry = await lstat(path);
    if (entry.isSymbolicLink()) throw coded("symbolic link");
    if (!entry.isFile()) throw coded("not a regular file");
    if (expected !== undefined && !same(entry, expected)) throw coded("replaced while it was read");
    // O_NONBLOCK: an entry swapped for a FIFO must not hang the open.
    const handle = await open(path, constants.O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || !same(opened, entry)) throw coded("replaced while it was read");
      if (!this.intact()) throw coded(REPLACED);
      return await handle.readFile();
    } finally {
      await handle.close();
    }
  }

  /**
   * A file named on the command line (a draft), resolved from the current directory: its path below
   * the selected directory, with no link on the way. Nothing is opened.
   */
  async locate(raw: string): Promise<{ ok: true; path: string } | { ok: false; reason: string }> {
    const walked = await follow(raw, this.cwd, this.root);
    if (!walked.ok) return walked;
    if (!below(this.dir, walked.path)) return { ok: false, reason: `it is outside ${this.name}` };
    if (!walked.isFile) return { ok: false, reason: "it is not a regular file" };
    return { ok: true, path: walked.path };
  }
}

export type ResolvedScope = { ok: true; scope: Scope | undefined } | { ok: false; reason: string };

/**
 * Resolves `--scope` against the located repository, from the current directory. The work-tree root
 * gives no scope at all, so the command runs exactly as without the flag. Never widens a selection.
 */
export async function resolveScope(raw: string, repo: Repo, currentDirectory: string = process.cwd()): Promise<ResolvedScope> {
  const refuse = (reason: string): ResolvedScope => ({ ok: false, reason });
  const problem = scopeValueProblem(raw);
  if (problem !== undefined) return refuse(problem);
  let root: string;
  let cwd: string;
  try {
    root = await realpath(repo.root);
    cwd = await realpath(currentDirectory);
  } catch (error) {
    return refuse(`it cannot be resolved (${errno(error)})`);
  }
  const walked = await follow(raw, cwd, root);
  if (!walked.ok) return walked;
  if (!walked.isDirectory) return refuse("it is not a directory");
  if (walked.path === root) return { ok: true, scope: undefined };
  if (!below(root, walked.path)) return refuse(`it is outside the work tree ${clean(root)}`);
  try {
    // The names as stored on disk, so one directory has one name on a case-folding file system.
    const dir = await realpath(walked.path);
    if (!below(root, dir) || !same(await lstat(dir), await lstat(walked.path))) return refuse("it goes through a symbolic link");
    const segments = relative(root, dir).split(sep);
    if (segments.some(isGitName)) return refuse("it is git metadata");
    const name = segments.join("/");
    if (UNSAFE.test(name)) return refuse("it holds a control character");

    const git: Identity[] = [];
    for (const path of [join(root, ".git"), await realpath(repo.gitDir), await realpath(repo.commonDir)]) git.push(await lstat(path, { bigint: true }));
    const chain: Link[] = [];
    for (let i = 0; i <= segments.length; i++) {
      const path = join(root, ...segments.slice(0, i));
      const stats = await lstat(path, { bigint: true });
      if (stats.isSymbolicLink() || !stats.isDirectory()) return refuse("it goes through a symbolic link");
      if (git.some((entry) => same(entry, stats))) return refuse("it is git metadata");
      chain.push({ path, dev: stats.dev, ino: stats.ino });
    }
    await access(dir, constants.R_OK | constants.X_OK);
    let containing: string;
    try {
      containing = await realpath((await openRepo(dir)).root);
    } catch {
      return refuse("the git repository that contains it cannot be read");
    }
    if (containing !== root) return refuse(`it belongs to another git work tree, ${clean(containing)}`);
    return { ok: true, scope: new Scope(root, dir, name, cwd, chain, git) };
  } catch (error) {
    return refuse(`it cannot be read (${errno(error)})`);
  }
}

/** The fixed instruction added to every scoped task. It holds no path and no repository text. */
export async function loadScopePrompt(url: URL = DEFAULT_SCOPE_PROMPT_URL): Promise<string> {
  return readFile(url, "utf8");
}

/** A task text and its version with the scope instruction: `<task>\n<scope-v1>`, `<version>+scope-v1`. */
export function withScopePrompt(task: { text: string; version: string }, instruction: string): { text: string; version: string } {
  return { text: `${task.text}\n${instruction}`, version: `${task.version}+${SCOPE_PROMPT_NAME}` };
}

/**
 * A checked draft text with its binding as the first key, after the header comment; undefined when
 * the result would not parse to the same data plus the binding.
 */
export function bindDraft(text: string, name: string): string | undefined {
  const lines = text.split("\n");
  const at = lines.findIndex((line) => !line.startsWith("#"));
  // A JSON string is a YAML double-quoted scalar.
  lines.splice(at, 0, `${DRAFT_SCOPE_KEY}: ${JSON.stringify(name)}`);
  const bound = lines.join("\n");
  try {
    return isDeepStrictEqual(parse(bound), { [DRAFT_SCOPE_KEY]: name, ...(parse(text) as object) }) ? bound : undefined;
  } catch {
    return undefined;
  }
}

/** The lines every command adds for a strict subdirectory. `command` is the command's name. */
export const SCOPE_MESSAGES = {
  invalid: (command: string, raw: string, reason: string) => [`✖ ${command}: cannot use --scope ${clean(raw) || '""'}: ${reason}. Nothing was started or written.`],
  empty: (command: string, name: string) => [`✖ ${command}: nothing to analyse in ${name}: it is empty`],
  replaced: (command: string, name: string) => [`✖ ${command}: ${name} was replaced while ${command} ran; nothing was written`],
  /** After `replaced`, when this run's temporary file could not be removed. */
  leftover: (temp: string) => `  ${temp} was left behind in the directory that was replaced; delete it there yourself.`,
  brokenInstall: (command: string) => [`✖ ${command}: cannot read the prompt file prompts/scope-v1.md; the installation is broken`, "  Reinstall @invariantly/cli."],
  /** Before any run. */
  selected: (name: string) => `  Selected directory: ${name} (--scope). It takes the place of the repository root: only its files are in scope and paths are relative to it.`,
  /** The installed runner only: it cannot be confined, and the user must know before it starts. */
  bestEffort: () => [
    "⚠ The installed CLI is asked to read only the selected directory, but invariantly cannot enforce that.",
    "  It may still load instructions from parent directories or read other files, and send their content to the model provider.",
    "  If you need isolation, run it in a separate checkout that holds only this directory.",
  ],
  /** The local runner only. */
  confined: () => "  invariantly's own tools refuse every path outside it.",
  /** How a scoped draft is merged: shown in reports and written in the draft's header. */
  applyAfterReview: (scope: Scope) => `Review every entry, delete the ones you reject, keep the ${DRAFT_SCOPE_KEY} line, then run: ${scope.command("apply")}`,
  retry: (scope: Scope, command: string) => `  Selected directory: ${scope.name}. To try again: ${scope.command(command)}`,
};
