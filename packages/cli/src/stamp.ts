import { createHash } from "node:crypto";
import { constants, lstat as realLstat, open as realOpen, rename as realRename, unlink as realUnlink } from "node:fs/promises";
import { isAbsolute, sep } from "node:path";
import { GitError, openRepo, readCommitTime, resolveRef } from "./git.js";
import { readReportFacts, ReportError, type ReportFacts } from "./report.js";

// `invariantly stamp <report>…` (.ai/specs/2026-12-14-report-provenance.md, phase 1).
// Promises: INV-28 (writes only `<report>.provenance.json` next to each named report, through
// `<report>.provenance.json.tmp` and `rename`; records only the report's hash, size and start time,
// the HEAD commit and the CI run; refuses a report that started before HEAD was committed; starts no
// process, opens no network connection, reads no credential) and INV-29 (exit codes; all or nothing).
// It may run in CI. It reads three environment variables and no other: GITHUB_ACTIONS, GITHUB_RUN_ID,
// GITHUB_RUN_ATTEMPT. HEAD is read from `.git` through git.ts; no `git` process is started.

/** Version of the sidecar format written here. */
export const MANIFEST_VERSION = 1;
export const SIDECAR_SUFFIX = ".provenance.json";
export const TEMP_SUFFIX = ".tmp";
/** At most this many reports per run, as for `check --report`. */
export const MAX_REPORTS = 32;
/** One exclusive create; never follows a symbolic link where the platform allows it. */
export const WRITE_FLAGS = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);

export interface RunIdentity {
  provider: "github" | "cli";
  id: string;
  attempt: string;
}

export interface Manifest {
  invariantlyProvenance: typeof MANIFEST_VERSION;
  commit: string;
  run: RunIdentity | null;
  report: { sha256: string; bytes: number; startTime: string | null };
  stampedAt: string;
  tool: string;
}

export interface StampOptions {
  runId?: string;
  runAttempt?: string;
  /** Only GITHUB_ACTIONS, GITHUB_RUN_ID and GITHUB_RUN_ATTEMPT are read. */
  env: Readonly<Record<string, string | undefined>>;
  /** The directory whose repository's HEAD is recorded (the current directory). */
  cwd: string;
  /** `@invariantly/cli@<version>`. */
  tool: string;
  now?: () => Date;
}

export interface StampResult {
  exitCode: 0 | 2;
  stdout: string[];
  stderr: string[];
}

/** File-system seams for the write phase. Tests replace single calls to simulate a failing write or rename. */
export interface StampFs {
  lstat(path: string): Promise<{ isFile(): boolean; isSymbolicLink(): boolean }>;
  open(path: string, flags: number, mode: number): Promise<{
    write(buffer: Buffer, offset: number, length: number): Promise<{ bytesWritten: number }>;
    sync(): Promise<void>;
    close(): Promise<void>;
  }>;
  rename(from: string, to: string): Promise<void>;
  unlink(path: string): Promise<void>;
}

const realFs: StampFs = {
  lstat: (path) => realLstat(path),
  open: (path, flags, mode) => realOpen(path, flags, mode),
  rename: (from, to) => realRename(from, to),
  unlink: (path) => realUnlink(path),
};

const RUN_ID = /^[\x21-\x7e]{1,128}$/;
const RUN_ATTEMPT = /^[1-9][0-9]{0,8}$/;

const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException | undefined)?.code ?? "EIO";

/** The run identity (Q6 of the spec): the options, else GitHub's variables when GITHUB_ACTIONS=true, else null. */
export function runIdentity(options: Pick<StampOptions, "runId" | "runAttempt" | "env">): RunIdentity | null | string {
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

const describeRun = (run: RunIdentity | null): string =>
  run === null ? "no CI run" : `run ${run.id} attempt ${run.attempt} (${run.provider})`;

/** Stamps every report, or none: any failure before the renames writes nothing that stays. */
export async function stamp(paths: readonly string[], options: StampOptions, fs: StampFs = realFs): Promise<StampResult> {
  const stderr: string[] = [];
  const failed = (lines: string[]): StampResult => ({ exitCode: 2, stdout: [], stderr: [...stderr, ...lines] });

  if (!paths.length) return failed(["stamp needs at least one report path"]);
  if (paths.length > MAX_REPORTS) return failed([`stamp takes at most ${MAX_REPORTS} reports`]);
  if (paths.some((path) => !path)) return failed(["stamp needs non-empty report paths"]);
  const run = runIdentity(options);
  if (typeof run === "string") return failed([run]);

  // HEAD and its committer time, from .git, before any report is read.
  let commit: string;
  let committed: number;
  try {
    const repo = await openRepo(options.cwd);
    commit = await resolveRef(repo, "HEAD");
    committed = (await readCommitTime(repo, commit)) * 1000;
  } catch (error) {
    if (error instanceof GitError) return failed([`cannot read HEAD: ${error.message}`]);
    throw error;
  }

  // Read and check every report; every problem is reported in one run. Each path is opened as given (relative
  // to cwd, never normalised, so `link/../r.json` reaches what the OS reaches), and one spelling is read once.
  const unique = [...new Set(paths)];
  const problems: string[] = [];
  const read: { path: string; sidecar: string; temp: string; sha256: string; bytes: number; startTime: string | null }[] = [];
  for (const path of unique) {
    const target = isAbsolute(path) ? path : `${options.cwd}${options.cwd.endsWith(sep) ? "" : sep}${path}`;
    let facts: ReportFacts;
    try {
      facts = await readReportFacts(target);
    } catch (error) {
      if (!(error instanceof ReportError)) throw error;
      // The reader names the path it opened; the message names the path as given.
      problems.push(`${path}: ${error.message.slice(target.length + 2).replaceAll(target, path)}`);
      continue;
    }
    if (facts.startTime !== null && Date.parse(facts.startTime) < committed) {
      problems.push(`${path}: report started ${facts.startTime} before HEAD was committed ${new Date(committed).toISOString()}; run the tests again, then stamp`);
      continue;
    }
    const sidecar = target + SIDECAR_SUFFIX;
    const temp = sidecar + TEMP_SUFFIX;
    const label = path + SIDECAR_SUFFIX;
    // A sidecar may be replaced only when it is a regular file; the temporary file must not exist.
    try {
      const existing = await fs.lstat(sidecar);
      if (!existing.isFile() || existing.isSymbolicLink()) {
        problems.push(`${label}: exists and is not a regular file; remove it, then stamp again`);
        continue;
      }
    } catch (error) {
      if (codeOf(error) !== "ENOENT") {
        problems.push(`${label}: cannot inspect (${codeOf(error)})`);
        continue;
      }
    }
    try {
      await fs.lstat(temp);
      problems.push(`${path}${SIDECAR_SUFFIX}${TEMP_SUFFIX}: a leftover temporary file is in the way; remove it, then stamp again`);
      continue;
    } catch (error) {
      if (codeOf(error) !== "ENOENT") {
        problems.push(`${path}${SIDECAR_SUFFIX}${TEMP_SUFFIX}: cannot inspect (${codeOf(error)})`);
        continue;
      }
    }
    // Hashed now, so no report's bytes are kept until the write phase.
    read.push({ path, sidecar, temp, sha256: createHash("sha256").update(facts.bytes).digest("hex"), bytes: facts.bytes.length, startTime: facts.startTime });
  }
  if (problems.length) return failed([...problems, `nothing written: ${problems.length} of ${unique.length} report(s) could not be stamped`]);

  // Write every temporary file first; one failure removes the ones written and leaves every sidecar as it was.
  const stampedAt = (options.now?.() ?? new Date()).toISOString();
  const created: string[] = [];
  const discard = async () => {
    for (const temp of created) await fs.unlink(temp).catch(() => {});
  };
  for (const { path, temp, sha256, bytes: size, startTime } of read) {
    const manifest: Manifest = {
      invariantlyProvenance: MANIFEST_VERSION,
      commit,
      run,
      report: { sha256, bytes: size, startTime },
      stampedAt,
      tool: options.tool,
    };
    const bytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    let handle: Awaited<ReturnType<StampFs["open"]>>;
    try {
      handle = await fs.open(temp, WRITE_FLAGS, 0o666);
    } catch (error) {
      await discard();
      return failed([`${path}${SIDECAR_SUFFIX}${TEMP_SUFFIX}: cannot create (${codeOf(error)})`, "nothing written"]);
    }
    created.push(temp);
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
      return failed([`${path}${SIDECAR_SUFFIX}${TEMP_SUFFIX}: cannot write (${codeOf(error)})`, "nothing written"]);
    }
  }

  // Then rename each over its sidecar. A failure here cannot undo the renames before it; the message names them.
  const stdout: string[] = [];
  for (const [index, { path, sidecar, temp }] of read.entries()) {
    try {
      await fs.rename(temp, sidecar);
    } catch (error) {
      await discard();
      const done = read.slice(0, index).map((entry) => entry.path + SIDECAR_SUFFIX);
      return failed([
        `${path}${SIDECAR_SUFFIX}: cannot replace (${codeOf(error)})`,
        done.length ? `already written: ${done.join(", ")}` : "nothing written",
      ]);
    }
    created.splice(created.indexOf(temp), 1);
    stdout.push(`✔ ${path}${SIDECAR_SUFFIX}: commit ${commit.slice(0, 7)}, ${describeRun(run)}`);
  }
  return { exitCode: 0, stdout, stderr };
}
