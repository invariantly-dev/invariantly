import { constants, lstat as realLstat, open as realOpen, readFile as realReadFile, rename as realRename, stat as realStat, unlink as realUnlink } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { isMap, isScalar, parseAllDocuments, type Document } from "yaml";
import { checkRegistryText, type TestScan } from "./check.js";
import { GitError, openRepo } from "./git.js";
import { classifyDraft, LINKS_DRAFT_NAME, mergeDrafts, REGISTRY_NAME, RULES_DRAFT_NAME, type Draft, type MergeProblem } from "./merge.js";
import { DRAFT_SCOPE_KEY, resolveScope, SCOPE_MESSAGES, scopeNameProblem, scopeValueProblem, shellArgument, type Scope } from "./scope.js";
import { validateText } from "./validate.js";

// `invariantly apply [draft]` (.ai/specs/2026-12-13-init.md, "invariantly apply (PR 1)").
// Merges a draft the user has reviewed (`invariants.proposed.yaml`, `invariants.links.proposed.yaml`,
// or any file of that shape) into `<root>/invariants.yaml`. Plain code: no agent, no network, never
// in CI. Not exported from the package.
// Promises: INV-24 (writes no file but invariants.yaml, through one temporary file renamed over it or
// one exclusive create; only after every check passed and only while invariants.yaml is the file it
// read; deletes nothing but its temporary file and the unchanged draft(s); never opens a path named
// inside a draft), INV-25 (exit codes; nothing on stdout on failure).
// It imports neither the runner nor doctor.ts: nothing it loads can start `claude` (INV-24, AC-A6).
// File-system use: `openRepo` (read-only), `lstat` of the temporary path, the default drafts and
// invariants.yaml, a read of each draft and of invariants.yaml, `check`'s read-only scan of the
// test files (only when a draft holds a link), then one exclusive create (the temporary file, or
// invariants.yaml when none exists), re-reads of invariants.yaml and the draft(s), one `rename`
// onto invariants.yaml, and `unlink` of the draft(s) (or of its own temporary file on failure).
// With `--scope <dir>` (.ai/specs/2026-12-17-directory-scope.md) a strict subdirectory takes the place of
// the work-tree root in all of the above (INV-34; scope.ts): its registry, its temporary file, its
// drafts and its tests, never a parent's. Files are then opened without following a link. With or
// without the flag, a draft that names another directory in `draftScope` is refused: that line is
// compared as text, never used as a path. It prevents mistakes; it does not stop someone who edits it.

export const TEMP_NAME = ".invariants.yaml.apply.tmp";
/** Largest draft `apply` reads, in bytes. */
export const MAX_DRAFT_BYTES = 4 * 1024 * 1024;
/**
 * The only flags a file is ever opened with for writing: exclusive create. `O_NOFOLLOW` does not exist
 * on Windows; there the flags equal `wx`, and the `lstat` of the path before the create refuses a
 * symbolic link (an existing link also makes `O_EXCL` fail).
 */
export const WRITE_FLAGS = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);
export const WRITE_MODE = 0o644;
/** Statements longer than this are cut in the human output. */
const MAX_STATEMENT_SHOWN = 100;
const MAX_PRINTED = 2_000;
const BOM = "\uFEFF";

interface Identity {
  dev: number | bigint;
  ino: number | bigint;
}

interface StatLike extends Identity {
  size: number;
  isFile(): boolean;
  isSymbolicLink(): boolean;
  mode: number;
}

export interface WriteHandle {
  write(buffer: Uint8Array, offset: number, length: number): Promise<{ bytesWritten: number }>;
  chmod(mode: number): Promise<void>;
  sync(): Promise<void>;
  stat(): Promise<Identity>;
  close(): Promise<void>;
}

/** File-system seams. Tests replace single calls to simulate a change between read and write or a failing rename. */
export interface ApplyFs {
  lstat(path: string): Promise<StatLike>;
  stat(path: string): Promise<StatLike>;
  /** `expected` is the entry `lstat` saw, when there is one; with `--scope` only that entry is opened. */
  readFile(path: string, expected?: Identity): Promise<Buffer>;
  /** Opens for writing; always called with `WRITE_FLAGS`. */
  open(path: string, flags: number, mode: number): Promise<WriteHandle>;
  rename(from: string, to: string): Promise<void>;
  unlink(path: string): Promise<void>;
}

export interface ApplyDeps {
  /** Decides CI. Default `process.env`. */
  env?: Record<string, string | undefined>;
  /** The current directory the registry is looked up from and `draft` is relative to. Default `process.cwd()`. */
  cwd?: string;
  /** Receives each stderr line. */
  stderr?: (line: string) => void;
  fs?: Partial<ApplyFs>;
}

export interface ApplyResult {
  exitCode: 0 | 1 | 2;
  /** Lines for stdout; empty on every failure. */
  stdout: string[];
}

type Binding = { kind: "none" } | { kind: "malformed"; reason: string } | { kind: "bound"; name: string; rest: string };

const defaultFs: ApplyFs = {
  lstat: (p) => realLstat(p),
  stat: (p) => realStat(p),
  readFile: (p) => realReadFile(p),
  open: (p, flags, mode) => realOpen(p, flags, mode),
  rename: (a, b) => realRename(a, b),
  unlink: (p) => realUnlink(p),
};

// The same sequences and characters `printable()` in analyze.ts removes or replaces. Copied, not
// imported: analyze.ts loads the agent runner. A test pins the two to the same output.
const CSI = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const OSC = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g;
const LINE_BREAKS = /[\t\r\n]/g;
const CONTROL = /[\x00-\x1f\x7f-\x9f]/g;
const BIDI = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** Text made safe for a terminal, as `printable()` in analyze.ts: escapes and controls removed, spaces collapsed, cut to `max` characters. */
export function printable(text: string, max: number = MAX_PRINTED): string {
  const clean = text.replace(CSI, "").replace(OSC, "").replace(LINE_BREAKS, " ").replace(CONTROL, "").replace(BIDI, "").replace(/ {2,}/g, " ").trim();
  const chars = Array.from(clean);
  return chars.length > max ? `${chars.slice(0, Math.max(0, max - 1)).join("")}…` : clean;
}

/** `CI` set to anything but empty, `false` or `0` (case-insensitive): the runner's own test (doctor.ts `isCi`), copied so `apply` never loads doctor.ts. */
export function isCi(value: string | undefined): boolean {
  return value !== undefined && value !== "" && !["false", "0"].includes(value.toLowerCase());
}

const codeOf = (error: unknown) => {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return typeof code === "string" ? code : "unknown error";
};
const sameFile = (a: Identity, b: Identity) => BigInt(a.dev) === BigInt(b.dev) && BigInt(a.ino) === BigInt(b.ino);

/** Every message `apply` writes. Paths and draft text reach them only through `printable()`. */
export const MESSAGES = {
  ci: (value: string) => [
    `✖ apply: not available in CI (CI=${printable(value, 40)})`,
    "  apply merges a draft a person has just reviewed, on that person's machine. In CI, use `invariantly check`.",
  ],
  repo: (message: string) => [`✖ apply: ${printable(message)}`],
  unreadable: (path: string, code: string) => [`✖ apply: cannot read ${printable(path)} (${printable(code, 40)}); nothing was written`],
  leftover: (temp: string) => [`✖ apply: ${printable(temp)} exists, left by an interrupted apply; delete it, then run apply again. Nothing was written.`],
  noDraft: () => ["✖ apply: no draft found: run invariantly propose or invariantly link first"],
  draftMissing: (draft: string) => [`✖ apply: ${printable(draft)} does not exist`],
  draftNotFile: (draft: string) => [`✖ apply: ${printable(draft)} is not a file`],
  draftTooLarge: (draft: string) => [`✖ apply: ${printable(draft)} is larger than 4 MiB; nothing was written`],
  draftNotText: (draft: string) => [`✖ apply: ${printable(draft)} is not UTF-8 text; nothing was written`],
  draftIsRegistry: (draft: string) => [`✖ apply: ${printable(draft)} is the registry itself; name a draft written by invariantly propose or invariantly link`],
  registryLink: (file: string) => [`✖ apply: ${printable(file)} is a symbolic link; apply replaces only a regular file. Nothing was written.`],
  registryNotText: (file: string) => [`✖ apply: ${printable(file)} is not UTF-8 text; nothing was written`],
  registryNotFile: (file: string) => [`✖ apply: ${printable(file)} is not a regular file; nothing was written`],
  registryInvalid: (file: string, count: number, argument?: string) => [
    `✖ apply: ${printable(file)} is not a valid registry (${count} problem(s)); nothing was written`,
    `  Run \`invariantly validate ${argument ?? printable(file)}\` to see the problems, fix them, then run apply again.`,
  ],
  noRegistry: () => ["✖ apply: no invariants.yaml: run invariantly init, or apply a rules draft first (invariantly propose writes one). Nothing was written."],
  scanFailed: (code: string) => [`✖ apply: cannot read the test files (${printable(code, 40)}); nothing was written`],
  notDraft: (draft: string, reason?: string) => `✖ apply: ${printable(draft)} is not a draft written by invariantly propose or invariantly link${reason ? ` (${printable(reason, 200)})` : ""}`,
  bindingMalformed: (draft: string, reason: string) => [`✖ apply: ${printable(draft)} has an unusable ${DRAFT_SCOPE_KEY} line (${reason}); nothing was written`, "  Write the draft again with invariantly propose or invariantly link."],
  bindingMismatch: (draft: string, name: string, target: string, directory: string) => [
    `✖ apply: ${printable(draft)} was generated for ${name}, not for ${target}; nothing was written`,
    `  Keep the draft in ${name}, review it, then run: invariantly apply --scope ${directory}`,
  ],
  noScopedDraft: (scope: Scope) => [`✖ apply: no draft found in ${scope.name}: run ${scope.command("propose")} or ${scope.command("link")} first`],
  noScopedRegistry: (scope: Scope) => [`✖ apply: no invariants.yaml in ${scope.name}: run ${scope.command("init")}, or apply a rules draft first (${scope.command("propose")} writes one). Nothing was written.`],
  draftRefused: (draft: string, reason: string) => [`✖ apply: cannot use ${printable(draft)}: ${reason}; nothing was written`],
  problems: (labels: string, problems: readonly MergeProblem[]) => {
    const rows = problems.map((p) => ({ path: p.path === "" ? "(file)" : p.draft === undefined ? `(result) ${p.path}` : p.path, id: p.id ?? "", message: printable(p.message) }));
    const pathWidth = Math.max(...rows.map((r) => r.path.length));
    const idWidth = Math.max(...rows.map((r) => r.id.length));
    return [
      `✖ ${printable(labels)}: ${problems.length} problem(s), nothing written`,
      ...rows.map((r) => `  ${r.path.padEnd(pathWidth)}  ${idWidth > 0 ? `${r.id.padEnd(idWidth)}  ` : ""}${r.message}`.trimEnd()),
      "Fix or delete these items in the draft, then run apply again.",
    ];
  },
  appeared: (file: string) => [`✖ apply: ${printable(file)} appeared while apply ran; nothing was written`],
  tempAppeared: (temp: string) => [`✖ apply: ${printable(temp)} appeared while apply ran; nothing was written. Delete it, then run apply again.`],
  createFailed: (file: string, code: string) => [`✖ apply: cannot create ${printable(file)} (${printable(code, 40)}); nothing was written`],
  writeFailed: (file: string, code: string, cleanup: Cleanup) => [
    `✖ apply: writing ${printable(file)} failed (${printable(code, 40)}); invariants.yaml is unchanged and the draft is kept`,
    CLEANUP[cleanup],
  ],
  registryChanged: () => ["✖ apply: invariants.yaml changed while apply ran; nothing written"],
  draftChanged: (draft: string) => [`✖ apply: ${printable(draft)} changed while apply ran; nothing written. Review it, then run apply again.`],
  renameFailed: (file: string, code: string, cleanup: Cleanup) => [
    `✖ apply: replacing ${printable(file)} failed (${printable(code, 40)}); it is unchanged and the draft is kept`,
    "  An editor or a virus scanner holding the file can cause this; close it, then run apply again.",
    CLEANUP[cleanup],
  ],
  formatting: (lines: readonly number[]) => {
    const shown = lines.slice(0, 20).join(", ");
    return `⚠ formatting of ${lines.length} line(s) changed: ${shown}${lines.length > 20 ? ", …" : ""}`;
  },
  mixedEndings: (file: string) => `⚠ ${printable(file)} had mixed line endings; it now uses LF`,
  keptChanged: (draft: string) => `⚠ kept ${printable(draft)}: it changed after apply read it; review it and delete it yourself`,
  keptLink: (draft: string) => `⚠ kept ${printable(draft)}: it is a symbolic link; delete it yourself when you are done`,
  keptFailed: (draft: string, code: string) => `⚠ kept ${printable(draft)}: deleting it failed (${printable(code, 40)}); delete it yourself`,
};

type Cleanup = "removed" | "gone" | "replaced" | "unchecked";
const CLEANUP: Record<Cleanup, string> = {
  removed: "  The temporary file was removed. Nothing else in the repository was changed.",
  gone: "  The temporary file is no longer there. Nothing else in the repository was changed.",
  replaced: "  Another file now has the temporary file's name; it was left alone. Nothing else in the repository was changed.",
  unchecked: "  The temporary file could not be checked, so it was not removed: delete it yourself. Nothing else in the repository was changed.",
};

/** A draft as read: its bytes, its text without a BOM, and the identity of the file read. */
interface ReadDraft {
  path: string;
  label: string;
  bytes: Buffer;
  text: string;
  identity: Identity;
}

/** The whole command. Writes stderr through `deps.stderr`; returns stdout and the exit code. */
export async function apply(draftArg: string | undefined, options: { schema: object; scope?: string }, deps: ApplyDeps = {}): Promise<ApplyResult> {
  let scope: Scope | undefined;
  const say = (lines: string[]) => {
    for (const line of lines) (deps.stderr ?? ((l: string) => process.stderr.write(`${l}\n`)))(line);
  };
  const fail = (exitCode: 1 | 2, lines: string[]): ApplyResult => {
    say(lines);
    // Every scoped failure names its target, so a retry cannot land on another registry.
    if (scope !== undefined) say([SCOPE_MESSAGES.retry(scope, draftArg === undefined ? "apply" : `apply ${scopeValueProblem(draftArg) === undefined ? shellArgument(draftArg) : "<draft>"}`)]);
    return { exitCode, stdout: [] };
  };
  const env = deps.env ?? process.env;
  let fs: ApplyFs = { ...defaultFs, ...deps.fs };

  // CI first: nothing is stat'ed or read (AC-A9).
  if (isCi(env.CI)) return fail(2, MESSAGES.ci(env.CI!));

  // The registry is invariants.yaml at the root of the work tree that contains the current directory.
  let cwd = resolve(deps.cwd ?? process.cwd());
  let root: string;
  try {
    const repo = await openRepo(cwd);
    root = repo.root;
    if (options.scope !== undefined) {
      const resolved = await resolveScope(options.scope, repo, cwd);
      if (!resolved.ok) return fail(2, SCOPE_MESSAGES.invalid("apply", options.scope, resolved.reason));
      scope = resolved.scope;
    }
  } catch (error) {
    if (error instanceof GitError) return fail(2, MESSAGES.repo(error.message));
    return fail(2, MESSAGES.unreadable(cwd, codeOf(error)));
  }
  if (scope !== undefined) {
    const selected = scope;
    root = scope.dir;
    cwd = scope.cwd;
    // No read follows a link, and every call first checks that the selected directory is still there.
    fs = scope.guard({ ...defaultFs, stat: defaultFs.lstat, readFile: (p: string, expected?: Identity) => selected.readRegular(p, expected), ...deps.fs });
  }
  const show = (p: string) => relative(cwd, p) || p;
  const registryPath = join(root, REGISTRY_NAME);
  const tempPath = join(root, TEMP_NAME);
  const registryLabel = show(registryPath);

  // A leftover temporary file means an earlier run was interrupted.
  try {
    await fs.lstat(tempPath);
    return fail(2, MESSAGES.leftover(show(tempPath)));
  } catch (error) {
    if (codeOf(error) !== "ENOENT") return fail(2, MESSAGES.unreadable(show(tempPath), codeOf(error)));
  }

  // Which drafts: the one named, or the default names at the root (both: rules first, Q8).
  const paths: string[] = [];
  if (draftArg !== undefined) {
    paths.push(resolve(cwd, draftArg));
  } else {
    for (const name of [RULES_DRAFT_NAME, LINKS_DRAFT_NAME]) {
      const candidate = join(root, name);
      try {
        await fs.lstat(candidate);
        paths.push(candidate);
      } catch (error) {
        if (codeOf(error) !== "ENOENT") return fail(2, MESSAGES.unreadable(show(candidate), codeOf(error)));
      }
    }
    if (paths.length === 0) return fail(2, scope === undefined ? MESSAGES.noDraft() : MESSAGES.noScopedDraft(scope));
  }
  if (scope !== undefined) {
    // Before any draft is opened: each one is a regular file below the selected directory, reached without a link, and not the registry.
    const registryEntry = await fs.lstat(registryPath).catch(() => undefined);
    for (const [i, path] of paths.entries()) {
      const label = draftArg ?? show(path);
      const located = await scope.locate(draftArg ?? path);
      if (!located.ok) return fail(2, MESSAGES.draftRefused(label, located.reason));
      paths[i] = located.path;
      if (registryEntry === undefined) continue;
      try {
        if (sameFile(await fs.lstat(located.path), registryEntry)) return fail(2, MESSAGES.draftIsRegistry(label));
      } catch (error) {
        return fail(2, MESSAGES.unreadable(label, codeOf(error)));
      }
    }
  }
  if (paths.some((p) => p === registryPath)) return fail(2, MESSAGES.draftIsRegistry(show(registryPath)));

  const drafts: ReadDraft[] = [];
  for (const path of paths) {
    const read = await readDraft(path, show(path), fs);
    if ("lines" in read) return fail(2, read.lines);
    drafts.push(read);
  }

  // A draft generated for one directory is never merged into another registry, whatever its name or place.
  const texts = new Map<ReadDraft, string>();
  const refused: string[] = [];
  for (const draft of drafts) {
    const binding = readBinding(draft.text);
    if (binding.kind === "malformed") refused.push(...MESSAGES.bindingMalformed(draft.label, binding.reason));
    else if (binding.kind === "bound" && binding.name !== scope?.name) {
      const workTree = scope?.root ?? root;
      refused.push(...MESSAGES.bindingMismatch(draft.label, binding.name, scope?.name ?? "the work-tree root", shellArgument(relative(cwd, join(workTree, binding.name)) || ".")));
    } else texts.set(draft, binding.kind === "bound" ? binding.rest : draft.text);
  }
  if (refused.length > 0) {
    say(refused);
    return { exitCode: 1, stdout: [] };
  }

  // The registry: a regular file, read once, valid; or nothing at all.
  let registry: { bytes: Buffer; identity: Identity; mode: number; text: string; crlf: boolean; mixed: boolean; bom: boolean } | undefined;
  let before: StatLike | undefined;
  try {
    before = await fs.lstat(registryPath);
  } catch (error) {
    if (codeOf(error) !== "ENOENT") return fail(2, MESSAGES.unreadable(registryLabel, codeOf(error)));
  }
  if (before !== undefined) {
    if (before.isSymbolicLink()) return fail(2, MESSAGES.registryLink(registryLabel));
    if (!before.isFile()) return fail(2, MESSAGES.registryNotFile(registryLabel));
    if (drafts.some((d) => sameFile(d.identity, before!))) return fail(2, MESSAGES.draftIsRegistry(drafts.find((d) => sameFile(d.identity, before!))!.label));
    let bytes: Buffer;
    try {
      bytes = await fs.readFile(registryPath, before);
    } catch (error) {
      return fail(2, MESSAGES.unreadable(registryLabel, codeOf(error)));
    }
    let decoded: string;
    try {
      decoded = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      // Decoding leniently would turn a stray byte into U+FFFD in the written file, unseen by every check.
      return fail(2, MESSAGES.registryNotText(registryLabel));
    }
    const bom = decoded.startsWith(BOM);
    const raw = bom ? decoded.slice(1) : decoded;
    const crlfCount = raw.match(/\r\n/g)?.length ?? 0;
    const lfCount = raw.match(/\n/g)?.length ?? 0;
    const crlf = crlfCount > 0 && crlfCount === lfCount;
    const mixed = crlfCount > 0 && crlfCount !== lfCount;
    const text = crlfCount > 0 ? raw.replace(/\r\n/g, "\n") : raw;
    const validated = validateText(text, options.schema, REGISTRY_NAME);
    if (!validated.ok) return fail(2, MESSAGES.registryInvalid(registryLabel, validated.problems.length, scope?.argument(registryPath)));
    registry = { bytes, identity: before, mode: before.mode, text, crlf, mixed, bom };
  }

  // Recognise each draft by its content; rules drafts are applied before links drafts (Q8).
  const classified: Draft[] = [];
  const problems: MergeProblem[] = [];
  const notDrafts: string[] = [];
  for (const draft of drafts) {
    const result = classifyDraft(texts.get(draft)!, draft.label, options.schema);
    if (result.kind === "not-draft") notDrafts.push(MESSAGES.notDraft(draft.label, result.reason));
    else {
      classified.push(result.draft);
      problems.push(...result.problems);
    }
  }
  if (notDrafts.length > 0) return fail(1, notDrafts);
  classified.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "rules" ? -1 : 1));
  if (registry === undefined && !classified.some((d) => d.kind === "rules")) return fail(2, scope === undefined ? MESSAGES.noRegistry() : MESSAGES.noScopedRegistry(scope));

  // `check`'s own scan, read-only, only when a draft holds a link.
  let scan: TestScan | undefined;
  if (classified.some(holdsLink)) {
    // The scan does not depend on the rules; with no registry yet, a one-rule placeholder stands in for it.
    const scanText = registry?.text ?? "version: 0\nrules:\n  - { id: INV-01, statement: s, source: s, rationale: s }\n";
    try {
      scan = (await checkRegistryText(scanText, registryPath, options.schema)).scan;
    } catch (error) {
      return fail(2, MESSAGES.scanFailed(codeOf(error)));
    }
    if (scan === undefined) return fail(2, MESSAGES.scanFailed("registry"));
  }

  // Checks 2–5 on the whole input; every problem in one run.
  const merged = mergeDrafts({ ...(registry ? { registry: registry.text } : {}), drafts: classified, ...(scan ? { scan } : {}), schema: options.schema, prior: problems });
  if (!merged.ok) return fail(1, MESSAGES.problems(drafts.map((d) => d.label).join(", "), merged.problems));

  let out = merged.text;
  if (registry?.crlf) out = out.replace(/\n/g, "\r\n");
  if (registry?.bom) out = BOM + out;
  const bytes = Buffer.from(out, "utf8");

  if (registry === undefined) {
    // One exclusive create of invariants.yaml, after checking the drafts are still what was read.
    const changed = await changedDraft(drafts, fs);
    if (changed !== undefined) return fail(2, scope === undefined || scope.intact() ? MESSAGES.draftChanged(changed.label) : SCOPE_MESSAGES.replaced("apply", scope.name));
    const written = await writeExclusive(registryPath, bytes, undefined, fs);
    if (written.lines !== undefined) return fail(2, written.kind === "exists" ? MESSAGES.appeared(registryLabel) : written.lines(registryLabel));
  } else {
    // One exclusive create of the temporary file, check 6, then one rename over invariants.yaml.
    const written = await writeExclusive(tempPath, bytes, registry.mode, fs);
    if (written.lines !== undefined) return fail(2, written.kind === "exists" ? MESSAGES.tempAppeared(show(tempPath)) : written.lines(show(tempPath)));
    const stop = async (lines: string[]) => {
      const cleanup = await removeOwn(tempPath, written.identity, fs);
      if (scope === undefined) return fail(2, lines);
      // A replaced directory is the cause to name, and its temporary file is never deleted through the new path.
      return fail(2, [...(scope.intact() ? lines : SCOPE_MESSAGES.replaced("apply", scope.name)), ...(cleanup === "removed" || cleanup === "gone" ? [] : [SCOPE_MESSAGES.leftover(TEMP_NAME)])]);
    };
    if (!(await unchanged(registryPath, registry, fs, "lstat"))) return stop(MESSAGES.registryChanged());
    const changed = await changedDraft(drafts, fs);
    if (changed !== undefined) return stop(MESSAGES.draftChanged(changed.label));
    try {
      await fs.rename(tempPath, registryPath);
    } catch (error) {
      return fail(2, MESSAGES.renameFailed(registryLabel, codeOf(error), await removeOwn(tempPath, written.identity, fs)));
    }
  }

  // The registry is written. Delete each draft only while it is the file and the bytes read (Q7 A).
  const deleted: string[] = [];
  const warnings: string[] = [];
  if (merged.formatting.length > 0) warnings.push(MESSAGES.formatting(merged.formatting));
  if (registry?.mixed) warnings.push(MESSAGES.mixedEndings(registryLabel));
  for (const draft of drafts) {
    if (!(await unchanged(draft.path, draft, fs, "lstat"))) {
      const link = await fs.lstat(draft.path).then((e) => e.isSymbolicLink(), () => false);
      warnings.push(link ? MESSAGES.keptLink(draft.label) : MESSAGES.keptChanged(draft.label));
      continue;
    }
    try {
      await fs.unlink(draft.path);
      deleted.push(draft.label);
    } catch (error) {
      warnings.push(MESSAGES.keptFailed(draft.label, codeOf(error)));
    }
  }
  say(warnings);
  return { exitCode: 0, stdout: report(registryLabel, merged, deleted, scope?.argument(registryPath)) };
}

/**
 * The `draftScope` line of a draft, as data. `none` leaves the text to the ordinary recognition, which
 * also refuses any spelling of the key this does not see. `rest` is the same document without the key.
 */
function readBinding(text: string): Binding {
  if (!text.includes(DRAFT_SCOPE_KEY)) return { kind: "none" };
  let docs: Document[];
  try {
    const parsed = parseAllDocuments(text);
    if (!Array.isArray(parsed)) return { kind: "none" };
    docs = parsed;
  } catch {
    return { kind: "none" };
  }
  const values = docs.flatMap((doc) => (isMap(doc.contents) ? doc.contents.items.filter((pair) => isScalar(pair.key) && pair.key.value === DRAFT_SCOPE_KEY).map((pair) => pair.value) : []));
  if (values.length === 0) return { kind: "none" };
  const malformed = (reason: string): Binding => ({ kind: "malformed", reason });
  if (docs.length !== 1) return malformed("the file holds several YAML documents");
  if (values.length !== 1) return malformed("it appears more than once");
  // Any other YAML error: the ordinary recognition reports it, with its reason.
  if (docs[0]!.errors.length > 0) return { kind: "none" };
  const value: unknown = isScalar(values[0]) ? values[0].value : undefined;
  if (typeof value !== "string") return malformed("it is not a string");
  const problem = scopeNameProblem(value);
  if (problem !== undefined) return malformed(problem);
  try {
    const { [DRAFT_SCOPE_KEY]: _binding, ...rest } = docs[0]!.toJS() as Record<string, unknown>;
    return { kind: "bound", name: value, rest: JSON.stringify(rest) };
  } catch {
    return { kind: "none" };
  }
}

/** Whether a draft holds at least one link: a `tests` entry of a new rule, or a links-draft entry. */
function holdsLink(draft: Draft): boolean {
  if (draft.kind === "links") return draft.links.some((l) => l.tests.length > 0);
  const rules = draft.data.rules;
  return Array.isArray(rules) && rules.some((r) => typeof r === "object" && r !== null && Array.isArray((r as { tests?: unknown }).tests) && (r as { tests: unknown[] }).tests.length > 0);
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function report(registryLabel: string, merged: Extract<ReturnType<typeof mergeDrafts>, { ok: true }>, deleted: readonly string[], checkArgument?: string): string[] {
  const parts = [merged.rules.length > 0 ? plural(merged.rules.length, "rule") : "", merged.links.length > 0 ? plural(merged.links.length, "link") : ""].filter((p) => p !== "");
  const counts = parts.length > 0 ? parts.join(" and ") : "nothing";
  const out = [merged.created ? `✔ ${printable(registryLabel)} created: added ${counts}` : `✔ ${printable(registryLabel)}: added ${counts}`];
  const idWidth = Math.max(0, ...merged.rules.map((r) => r.id.length), ...merged.links.map((l) => l.id.length));
  const statusWidth = Math.max(0, ...merged.rules.map((r) => (r.status ?? "(none)").length));
  for (const rule of merged.rules) {
    out.push(`  + ${rule.id.padEnd(idWidth)}  ${(rule.status ?? "(none)").padEnd(statusWidth)}  ${printable(rule.statement, MAX_STATEMENT_SHOWN)}`);
  }
  const indent = " ".repeat(4 + idWidth + 2);
  for (const link of merged.links) {
    out.push(`  + ${link.id.padEnd(idWidth)}  tests: ${printable(link.test)}`);
    if (link.reason !== undefined && link.reason.trim() !== "") out.push(`${indent}reason: ${printable(link.reason)}`);
  }
  if (deleted.length > 0) out.push(`Deleted ${deleted.map((d) => printable(d)).join(", ")}`);
  out.push(`Next: npx @invariantly/cli check${checkArgument === undefined ? "" : ` ${checkArgument}`}`);
  return out;
}

/** Reads a draft: a file of at most 4 MiB of UTF-8 text. Returns failure lines for exit 2. */
async function readDraft(path: string, label: string, fs: ApplyFs): Promise<ReadDraft | { lines: string[] }> {
  let info: StatLike;
  try {
    info = await fs.stat(path);
  } catch (error) {
    const code = codeOf(error);
    return { lines: code === "ENOENT" || code === "ENOTDIR" ? MESSAGES.draftMissing(label) : MESSAGES.unreadable(label, code) };
  }
  if (!info.isFile()) return { lines: MESSAGES.draftNotFile(label) };
  if (info.size > MAX_DRAFT_BYTES) return { lines: MESSAGES.draftTooLarge(label) };
  let bytes: Buffer;
  try {
    bytes = await fs.readFile(path, info);
  } catch (error) {
    return { lines: MESSAGES.unreadable(label, codeOf(error)) };
  }
  if (bytes.length > MAX_DRAFT_BYTES) return { lines: MESSAGES.draftTooLarge(label) };
  let decoded: string;
  try {
    decoded = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return { lines: MESSAGES.draftNotText(label) };
  }
  if (decoded.includes("\0")) return { lines: MESSAGES.draftNotText(label) };
  return { path, label, bytes, text: decoded.startsWith(BOM) ? decoded.slice(1) : decoded, identity: info };
}

/** Whether the entry at `path` is still a regular file with the identity and the bytes that were read. */
async function unchanged(path: string, read: { bytes: Buffer; identity: Identity }, fs: ApplyFs, how: "lstat" | "stat"): Promise<boolean> {
  try {
    const now = await (how === "lstat" ? fs.lstat(path) : fs.stat(path));
    if (!now.isFile() || now.isSymbolicLink() || !sameFile(now, read.identity)) return false;
    return (await fs.readFile(path, now)).equals(read.bytes);
  } catch {
    return false;
  }
}

/** The first draft that is no longer the file and the bytes read (followed through a link, as it was read). */
async function changedDraft(drafts: readonly ReadDraft[], fs: ApplyFs): Promise<ReadDraft | undefined> {
  for (const draft of drafts) if (!(await unchanged(draft.path, draft, fs, "stat"))) return draft;
  return undefined;
}

type WriteOutcome =
  | { lines: undefined; identity: Identity }
  | { lines: (label: string) => string[]; kind: "exists" | "failed" };

/** One exclusive create, one write of the whole buffer, fsync, close. On a failed write, removes only its own file. */
async function writeExclusive(path: string, bytes: Buffer, mode: number | undefined, fs: ApplyFs): Promise<WriteOutcome> {
  // Windows has no O_NOFOLLOW: refuse a symbolic link at the path before the create (O_EXCL refuses it too).
  try {
    await fs.lstat(path);
    return { lines: () => [], kind: "exists" };
  } catch (error) {
    if (codeOf(error) !== "ENOENT") return { lines: (label) => MESSAGES.createFailed(label, codeOf(error)), kind: "failed" };
  }
  let handle: WriteHandle;
  try {
    handle = await fs.open(path, WRITE_FLAGS, WRITE_MODE);
  } catch (error) {
    if (codeOf(error) === "EEXIST") return { lines: () => [], kind: "exists" };
    return { lines: (label) => MESSAGES.createFailed(label, codeOf(error)), kind: "failed" };
  }
  let identity: Identity | undefined;
  let closed = false;
  try {
    identity = await handle.stat();
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesWritten } = await handle.write(bytes, offset, bytes.length - offset);
      if (bytesWritten <= 0) throw Object.assign(new Error("short write"), { code: "EIO" });
      offset += bytesWritten;
    }
    // Keep the registry's permission bits when replacing it; best effort (Windows has few).
    if (mode !== undefined) await handle.chmod(mode & 0o7777).catch(() => {});
    await handle.sync();
    closed = true;
    await handle.close();
    return { lines: undefined, identity };
  } catch (error) {
    if (!closed) await handle.close().catch(() => {});
    const cleanup = await removeOwn(path, identity, fs);
    return { lines: (label) => MESSAGES.writeFailed(label, codeOf(error), cleanup), kind: "failed" };
  }
}

/** Deletes `path` only when the entry there is still the file this run created. */
async function removeOwn(path: string, identity: Identity | undefined, fs: ApplyFs): Promise<Cleanup> {
  if (identity === undefined) return "unchecked";
  try {
    let now: StatLike;
    try {
      now = await fs.lstat(path);
    } catch (error) {
      if (codeOf(error) === "ENOENT") return "gone";
      throw error;
    }
    if (!sameFile(now, identity)) return "replaced";
    await fs.unlink(path);
    return "removed";
  } catch {
    return "unchecked";
  }
}
