import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat as realLstat, open as realOpen, readdir as realReaddir } from "node:fs/promises";
import { join } from "node:path";
import { BINARY_SNIFF_BYTES, looksBinary, SKIPPED_DIRS, type ToolHandle, type ToolStats } from "./local-tools.js";

// `plan-v1`: the deterministic plan of `analyze --runner local --passes <n>`
// (.ai/specs/2026-12-16-local-runner-directed-passes.md, *The plan*). Derived from the work tree
// without a model, without a connection and without a write: a walk, a fixed skip list, the
// documentation passes first, then the source tree packed by directory into at most `n` passes. The walk
// enters no directory whose name starts with a dot (Q16, D40); the tools then refuse those paths as out of scope.
// Not exported from the package. Promises: INV-33 (same tree and flags, same plan and hash; every
// planned file in exactly one pass, every other walked file in one skip category), INV-31 (the
// walk follows the tools' confinement: `lstat` from the root down, no symbolic link, never `.git`).
// File-system use: `lstat`, `readdir` and a read-only `open` (O_NOFOLLOW) of each candidate file's
// first 8 KiB, all through the one `PlanFs` seam. Nothing is written, moved or deleted.

export const PLAN_NAME = "plan-v1";
export const MIN_PASSES = 2;
export const MAX_PASSES = 12;
export const MAX_PLAN_FILES = 20_000;
export const MAX_PLANNED_BYTES = 256 * 1024;
/** Prefixes shown per pass in the printed plan and in `passes[].scope`. */
export const SHOWN_PREFIXES = 5;

export const LOCKFILES: ReadonlySet<string> = new Set([
  "pnpm-lock.yaml", "package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "bun.lockb", "Cargo.lock", "poetry.lock", "Pipfile.lock",
  "uv.lock", "Gemfile.lock", "composer.lock", "go.sum", "flake.lock", "packages.lock.json", "pubspec.lock", "mix.lock",
]);
const GENERATED = /\.(?:min\.js|min\.css|map)$/;
const HISTORY = /^(?:changelog|history)/i;
const DOC_EXTENSIONS = /\.(?:md|mdx|rst|adoc)$/i;
const DOC_NAMES = /^(?:readme|contributing|security|license)/i;
/** Names the tools would refuse by their text (a control character or a backslash): never planned. */
const UNREADABLE_NAME = /[\x00-\x1f\x7f-\x9f\\]/;

/** Skip categories, in the order the plan prints them. */
export const SKIP_CATEGORIES = ["lockfiles", "generated", "large", "binary", "history", "symbolic links", "unreadable"] as const;
export type SkipCategory = (typeof SKIP_CATEGORIES)[number];

export interface PlanStats extends ToolStats {
  size: number;
}
/** The plan's file-system seam: the tools' calls, with `size` from `lstat`. Nothing in it can write. */
export interface PlanFs {
  lstat(path: string): Promise<PlanStats>;
  open(path: string, flags: number): Promise<ToolHandle>;
  readdir(path: string): Promise<string[]>;
}
export const realPlanFs = (): PlanFs => ({
  lstat: (path) => realLstat(path),
  open: (path, flags) => realOpen(path, flags),
  readdir: (path) => realReaddir(path),
});

export type PassKind = "documentation" | "source";

export interface PlannedPass {
  /** 1-based. */
  index: number;
  kind: PassKind;
  /** Relative paths joined with `/`, in UTF-8 byte order. */
  files: string[];
  bytes: number;
  /** The smallest set of directories (with a trailing `/`) or files whose planned files are exactly this pass's files. */
  prefixes: string[];
}

export interface Plan {
  name: typeof PLAN_NAME;
  /** `--passes` as given. */
  requested: number;
  passes: PlannedPass[];
  files: number;
  bytes: number;
  skipped: Record<SkipCategory, number>;
  /** Names from the skipped-directory list met during the walk (`.git` is never listed). */
  notEntered: string[];
  /** `plan-v1+<first 12 hex digits>`. */
  hash: string;
}

export type PlanResult = { ok: true; plan: Plan } | { ok: false; reason: string };

/** `--passes`: a whole number from 2 to 12, as a string from the command line or a number. */
export function parsePasses(value: unknown): number | undefined {
  const n = typeof value === "number" ? value : typeof value === "string" && /^\d{1,2}$/.test(value) ? Number(value) : NaN;
  return Number.isInteger(n) && n >= MIN_PASSES && n <= MAX_PASSES ? n : undefined;
}

/** UTF-8 byte order, independent of locale and platform. */
export const byteOrder = (a: string, b: string) => Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));

export const isDocumentation = (path: string) => {
  const base = path.slice(path.lastIndexOf("/") + 1);
  return DOC_EXTENSIONS.test(base) || DOC_NAMES.test(base);
};

const O_NOFOLLOW = constants.O_NOFOLLOW ?? 0;
const FILE_FLAGS = constants.O_RDONLY | O_NOFOLLOW;

class TooMany extends Error {}

type Checked = { path: string; dev: number; ino: number };

/** True when the first 8 KiB of a checked regular file are binary; undefined when it cannot be read as checked. */
async function sniff(fs: PlanFs, path: string, expected: PlanStats, chain: readonly Checked[]): Promise<boolean | undefined> {
  let handle: ToolHandle;
  try {
    handle = await fs.open(path, FILE_FLAGS);
  } catch {
    return undefined;
  }
  try {
    const actual = await handle.stat();
    if (actual.dev !== expected.dev || actual.ino !== expected.ino || !actual.isFile()) return undefined;
    // As the tools do: every directory on the way is still the one walked (no link swapped in).
    for (const dir of chain) {
      const now = await fs.lstat(dir.path);
      if (now.isSymbolicLink() || now.dev !== dir.dev || now.ino !== dir.ino) return undefined;
    }
    const buffer = Buffer.alloc(Math.min(BINARY_SNIFF_BYTES, Math.max(expected.size, 0)));
    let filled = 0;
    while (filled < buffer.length) {
      const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, filled);
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    return looksBinary(buffer.subarray(0, filled));
  } catch {
    return undefined;
  } finally {
    await handle.close().catch(() => {});
  }
}

interface Walked {
  planned: Array<{ path: string; size: number }>;
  skipped: Record<SkipCategory, number>;
  notEntered: Set<string>;
}

/** The walk (spec, *Walk* and *Skipped*): every regular file under the root is planned or counted once. */
async function walk(fs: PlanFs, root: string): Promise<Walked> {
  const skipped = Object.fromEntries(SKIP_CATEGORIES.map((c) => [c, 0])) as Record<SkipCategory, number>;
  const planned: Array<{ path: string; size: number }> = [];
  const notEntered = new Set<string>();
  // `.git` under another name (a case-folding file system): the same device and inode are never entered.
  let git: PlanStats | undefined;
  try {
    git = await fs.lstat(join(root, ".git"));
  } catch {
    git = undefined;
  }
  let seen = 0;
  const visit = async (dir: string, rel: string, chain: readonly Checked[]): Promise<void> => {
    let names: string[];
    try {
      names = await fs.readdir(dir);
    } catch {
      if (rel !== "") skipped.unreadable += 1; // a directory that cannot be listed: counted once, its files unknown
      return;
    }
    for (const name of [...names].sort(byteOrder)) {
      if (name.toLowerCase() === ".git") continue;
      const path = join(dir, name);
      const relPath = rel === "" ? name : `${rel}/${name}`;
      let stats: PlanStats;
      try {
        stats = await fs.lstat(path);
      } catch {
        continue;
      }
      if (git !== undefined && stats.dev === git.dev && stats.ino === git.ino) continue;
      if (stats.isSymbolicLink()) {
        if (++seen > MAX_PLAN_FILES) throw new TooMany();
        skipped["symbolic links"] += 1;
        continue;
      }
      if (stats.isDirectory()) {
        // Q16 (D40): in passes mode no directory whose name starts with a dot is entered, at any depth
        // (agent tooling, virtual environments, caches); listed like the skipped directories. Dot-files are planned.
        if (SKIPPED_DIRS.has(name) || name.startsWith(".")) notEntered.add(name);
        else if (UNREADABLE_NAME.test(name)) skipped.unreadable += 1; // the tools refuse its name: counted once, not entered
        else await visit(path, relPath, [...chain, { path, dev: stats.dev, ino: stats.ino }]);
        continue;
      }
      if (!stats.isFile()) continue;
      if (++seen > MAX_PLAN_FILES) throw new TooMany();
      const category: SkipCategory | undefined = UNREADABLE_NAME.test(name)
        ? "unreadable"
        : LOCKFILES.has(name)
          ? "lockfiles"
          : GENERATED.test(name)
            ? "generated"
            : HISTORY.test(name)
              ? "history"
              : stats.size > MAX_PLANNED_BYTES
                ? "large"
                : undefined;
      if (category !== undefined) {
        skipped[category] += 1;
        continue;
      }
      const binary = await sniff(fs, path, stats, chain);
      if (binary === undefined) skipped.unreadable += 1;
      else if (binary) skipped.binary += 1;
      else planned.push({ path: relPath, size: stats.size });
    }
  };
  const rootStats = await fs.lstat(root);
  if (!rootStats.isDirectory() || rootStats.isSymbolicLink()) throw new Error("root");
  await visit(root, "", [{ path: root, dev: rootStats.dev, ino: rootStats.ino }]);
  planned.sort((a, b) => byteOrder(a.path, b.path));
  return { planned, skipped, notEntered };
}

type Unit = { start: number; end: number; size: number };

/** Units (spec, *Packing* 1): a directory within `T` bytes is one unit; larger ones split into children, recursively. */
function units(files: ReadonlyArray<{ path: string; size: number }>, target: number): Unit[] {
  const out: Unit[] = [];
  const split = (start: number, end: number, prefix: string) => {
    let i = start;
    while (i < end) {
      const rest = files[i]!.path.slice(prefix.length);
      const slash = rest.indexOf("/");
      if (slash < 0) {
        out.push({ start: i, end: i + 1, size: files[i]!.size });
        i += 1;
        continue;
      }
      const dir = `${prefix}${rest.slice(0, slash + 1)}`;
      let j = i;
      let size = 0;
      while (j < end && files[j]!.path.startsWith(dir)) size += files[j++]!.size;
      if (size <= target) out.push({ start: i, end: j, size });
      else split(i, j, dir);
      i = j;
    }
  };
  const total = files.reduce((sum, f) => sum + f.size, 0);
  if (files.length > 0 && total <= target) out.push({ start: 0, end: files.length, size: total });
  else split(0, files.length, "");
  return out;
}

/** Greedy left-to-right fill with capacity `capacity`: the groups, as unit index ranges. */
function greedy(list: readonly Unit[], capacity: number): Array<[number, number]> {
  const groups: Array<[number, number]> = [];
  let start = 0;
  let sum = 0;
  for (let i = 0; i < list.length; i++) {
    if (i > start && sum + list[i]!.size > capacity) {
      groups.push([start, i]);
      start = i;
      sum = 0;
    }
    sum += list[i]!.size;
  }
  if (list.length > 0) groups.push([start, list.length]);
  return groups;
}

/** Packing (spec, *Packing* 2): at most `k` contiguous groups, minimising the largest; exact binary search over whole bytes. */
export function pack(files: ReadonlyArray<{ path: string; size: number }>, k: number): string[][] {
  if (files.length === 0 || k < 1) return [];
  const total = files.reduce((sum, f) => sum + f.size, 0);
  const list = units(files, Math.ceil(total / k));
  let low = Math.max(...list.map((u) => u.size));
  let high = total;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (greedy(list, mid).length <= k) high = mid;
    else low = mid + 1;
  }
  return greedy(list, low).map(([a, b]) => files.slice(list[a]!.start, list[b - 1]!.end).map((f) => f.path));
}

/** The smallest set of directories (or files) whose planned files are exactly `pass`. */
export function prefixesOf(pass: readonly string[], all: readonly string[]): string[] {
  const count = (paths: readonly string[]) => {
    const m = new Map<string, number>();
    for (const path of paths) {
      const parts = path.split("/");
      for (let i = 1; i < parts.length; i++) {
        const dir = `${parts.slice(0, i).join("/")}/`;
        m.set(dir, (m.get(dir) ?? 0) + 1);
      }
    }
    return m;
  };
  const inAll = count(all);
  const inPass = count(pass);
  if (pass.length === all.length) return ["./"];
  const out = new Set<string>();
  for (const path of pass) {
    const parts = path.split("/");
    let chosen = path;
    for (let i = 1; i < parts.length; i++) {
      const dir = `${parts.slice(0, i).join("/")}/`;
      if (inAll.get(dir) === inPass.get(dir)) {
        chosen = dir;
        break;
      }
    }
    out.add(chosen);
  }
  return [...out].sort(byteOrder);
}

/** `plan-v1+<12 hex>`: SHA-256 over `{"plan":"plan-v1","n":<n>,"passes":[[<path>,…],…]}`. */
export function planHash(requested: number, passes: ReadonlyArray<{ files: readonly string[] }>): string {
  const canonical = JSON.stringify({ plan: PLAN_NAME, n: requested, passes: passes.map((p) => [...p.files]) });
  return `${PLAN_NAME}+${createHash("sha256").update(canonical, "utf8").digest("hex").slice(0, 12)}`;
}

/** The plan for `--passes <requested>`; a `reason` (bad-options) when it cannot be made. */
export async function makePlan(root: string, requested: number, fs: PlanFs = realPlanFs()): Promise<PlanResult> {
  let walked: Walked;
  try {
    walked = await walk(fs, root);
  } catch (error) {
    if (error instanceof TooMany) return { ok: false, reason: `the tree has more than ${MAX_PLAN_FILES.toLocaleString("en-US")} files; --passes is not available for it` };
    return { ok: false, reason: "the work tree cannot be read" };
  }
  const { planned } = walked;
  if (planned.length === 0) return { ok: false, reason: "nothing to analyse with --passes" };
  const docs = planned.filter((f) => isDocumentation(f.path));
  const source = planned.filter((f) => !isDocumentation(f.path));
  const d = docs.reduce((sum, f) => sum + f.size, 0);
  const s = source.reduce((sum, f) => sum + f.size, 0);
  let docPasses = 0;
  if (docs.length > 0) {
    const share = d + s === 0 ? docs.length / planned.length : d / (d + s);
    docPasses = Math.max(1, Math.round(requested * share));
    if (source.length > 0) docPasses = Math.min(docPasses, requested - 1);
  }
  const groups: Array<{ kind: PassKind; files: string[] }> = [
    ...pack(docs, docPasses).map((files) => ({ kind: "documentation" as const, files })),
    ...pack(source, requested - docPasses).map((files) => ({ kind: "source" as const, files })),
  ];
  const sizes = new Map(planned.map((f) => [f.path, f.size]));
  const all = planned.map((f) => f.path);
  const passes: PlannedPass[] = groups.map((g, i) => ({
    index: i + 1,
    kind: g.kind,
    files: g.files,
    bytes: g.files.reduce((sum, path) => sum + sizes.get(path)!, 0),
    prefixes: prefixesOf(g.files, all),
  }));
  return {
    ok: true,
    plan: {
      name: PLAN_NAME,
      requested,
      passes,
      files: planned.length,
      bytes: planned.reduce((sum, f) => sum + f.size, 0),
      skipped: walked.skipped,
      notEntered: [...walked.notEntered].sort(byteOrder),
      hash: planHash(requested, passes),
    },
  };
}

const CLEAN = /[\x00-\x1f\x7f-\x9f؜‎‏‪-‮⁦-⁩]/g;
/** A path of the user's tree, safe to print: control and bidirectional characters removed. */
export const cleanPath = (path: string) => path.replace(CLEAN, "");

const thousands = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
/** `312 KiB`, `1.7 MiB`, `800 bytes`. */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} byte${bytes === 1 ? "" : "s"}`;
  if (bytes < 1024 * 1024) return `${thousands(Math.floor(bytes / 1024))} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

/** The displayed prefixes: at most five, then `and N more`. */
export function shownPrefixes(pass: PlannedPass): string[] {
  const shown = pass.prefixes.slice(0, SHOWN_PREFIXES).map(cleanPath);
  return pass.prefixes.length > SHOWN_PREFIXES ? [...shown, `and ${pass.prefixes.length - SHOWN_PREFIXES} more`] : shown;
}

const SKIP_WORDS: Record<SkipCategory, (n: number, long: boolean) => string> = {
  lockfiles: (n) => `${n} lockfile${n === 1 ? "" : "s"}`,
  generated: (n) => `${n} generated`,
  large: (n, long) => `${n} large${long ? " (over 256 KiB)" : ""}`,
  binary: (n) => `${n} binary`,
  history: (n) => `${n} history`,
  "symbolic links": (n) => `${n} symbolic link${n === 1 ? "" : "s"}`,
  unreadable: (n) => `${n} unreadable`,
};

/** The skip counts as words; categories with nothing skipped are left out. */
export function describeSkipped(plan: Plan, long: boolean): string {
  const parts = SKIP_CATEGORIES.filter((c) => plan.skipped[c] > 0).map((c) => SKIP_WORDS[c](plan.skipped[c], long));
  return parts.length === 0 ? "none" : parts.join(", ");
}

/** `6 passes` or `2 passes (fewer than --passes 4: the tree is small)`; without the noun for the notice: `6`, `2 (fewer …)`. */
export function passCount(plan: Plan, noun = true): string {
  const m = plan.passes.length;
  const fewer = m < plan.requested ? ` (fewer than --passes ${plan.requested}: the tree is small)` : "";
  return `${m}${noun ? ` pass${m === 1 ? "" : "es"}` : ""}${fewer}`;
}

/** `47–49 KiB` or `49 KiB`. */
export function budgetRange(budgets: readonly number[]): string {
  const low = Math.floor(Math.min(...budgets) / 1024);
  const high = Math.floor(Math.max(...budgets) / 1024);
  return low === high ? `${low} KiB` : `${low}–${high} KiB`;
}

/** The printed plan (`--plan-only`): for people, not a contract. Skipped files are counted, never named. */
export function describePlan(plan: Plan, budgets: readonly number[], context: number): string[] {
  const out = [`${plan.hash}: ${passCount(plan)} for ${thousands(plan.files)} files (${formatSize(plan.bytes)}); --passes ${plan.requested}`];
  for (const pass of plan.passes) {
    out.push(`  pass ${pass.index}${pass.kind === "documentation" ? " (documentation)" : ""}: ${thousands(pass.files.length)} file${pass.files.length === 1 ? "" : "s"}, ${formatSize(pass.bytes)} — ${shownPrefixes(pass).join(", ")}`);
  }
  const dirs = plan.notEntered.length === 0 ? "" : `; directories not entered: ${plan.notEntered.map(cleanPath).join(", ")}`;
  out.push(`  skipped: ${describeSkipped(plan, true)}${dirs}`);
  out.push(`  each pass can read ${budgetRange(budgets)} at --context ${context} (the budget depends on the pass message)`);
  return out;
}
