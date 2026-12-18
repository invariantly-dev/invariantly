import { constants, lstat as realLstat, open as realOpen, rename as realRename, unlink as realUnlink } from "node:fs/promises";
import { isAbsolute, resolve, sep } from "node:path";
import { GitError, openRepo, readCommitTime, resolveRef, type Repo } from "./git.js";
import {
  MANIFEST_VERSION, probeIdProblem, readReportFacts, readSidecar, ReportError, runIdentity, shownDirectory, SIDECAR_SUFFIX, usableDirectory,
  type Manifest, type ReportFacts, type RunIdentity,
} from "./report.js";
import { resolveScope, SCOPE_MESSAGES } from "./scope.js";

// `invariantly stamp <report>…` (.ai/specs/2026-12-14-report-provenance.md, phase 1).
// Promises: INV-28 (writes only `<report>.provenance.json` next to each named report, through
// `<report>.provenance.json.tmp` and `rename`; records only the report's hash, size and start time,
// the HEAD commit, the CI run and one directory of the work tree (the current one, or `--scope`,
// .ai/specs/2026-12-17-report-directory-binding.md); refuses a report that started before HEAD was committed; starts no
// process, opens no network connection, reads no credential) and INV-29 (exit codes; all or nothing).
// With `--probe <id>` (.ai/specs/2026-12-18-recorded-violation-probe.md, phase 1a) the manifest also records the
// probe whose planted violation the report ran with; only the id's syntax is checked, no probe file is opened.
// It may run in CI. It reads three environment variables and no other: GITHUB_ACTIONS, GITHUB_RUN_ID,
// GITHUB_RUN_ATTEMPT. HEAD is read from `.git` through git.ts; no `git` process is started.

// The manifest format (version, sidecar suffix, types) and the run identity live in report.ts, which also reads
// sidecars for `check --report` (phase 2); they are re-exported here unchanged.
export { MANIFEST_VERSION, runIdentity, SIDECAR_SUFFIX, type Manifest, type RunIdentity };
export const TEMP_SUFFIX = ".tmp";
/** At most this many reports per run, as for `check --report`. */
export const MAX_REPORTS = 32;
/** One exclusive create; never follows a symbolic link where the platform allows it. */
export const WRITE_FLAGS = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);

export interface StampOptions {
  runId?: string;
  runAttempt?: string;
  /** `--scope <dir>`: the directory the tests belong to, relative to `cwd`; without it, `cwd`. */
  scope?: string;
  /** `--probe <id>`: the report ran with this probe's planted violation. Only its syntax is checked. */
  probe?: string;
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

const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException | undefined)?.code ?? "EIO";

const describeRun = (run: RunIdentity | null): string =>
  run === null ? "no CI run" : `run ${run.id} attempt ${run.attempt} (${run.provider})`;

const runWords = (run: RunIdentity | null): string => (run === null ? "no CI run" : `run ${run.id} attempt ${run.attempt}`);

const probeWords = (probe: string | undefined): string => (probe === undefined ? "no probe" : `planted violation ${probe}`);

/**
 * The directory to record, relative to the work-tree root (`.` is the root), or why there is none. The root is
 * recognised without resolving anything when `cwd` is where `.git` was found.
 */
async function stampedDirectory(repo: Repo, cwd: string, scope: string | undefined): Promise<{ directory: string } | { problem: string }> {
  const problem = (reason: string) => ({
    problem: scope !== undefined ? SCOPE_MESSAGES.invalid("stamp", scope, reason).join("\n")
      : `cannot record the current directory: ${reason}; name the directory the tests belong to with --scope <dir>`,
  });
  if (scope === undefined && resolve(cwd) === repo.root) return { directory: "." };
  const resolved = await resolveScope(scope ?? ".", repo, cwd);
  if (!resolved.ok) return problem(resolved.reason);
  const directory = resolved.scope?.name ?? ".";
  return usableDirectory(directory) ? { directory } : problem("its name cannot be recorded");
}

/**
 * Why a sidecar that already records the report being stamped may not be replaced, or undefined when it records
 * the same commit, run id, run attempt (the provider is not compared), directory and probe (none, or the same id);
 * a sidecar without a usable directory may be stamped again at the work-tree root only. Names both identities; the
 * new commit, the directories and the probes only when they differ.
 */
function relabelling(manifest: Manifest, commit: string, run: RunIdentity | null, directory: string, probe: string | undefined): string | undefined {
  const sameRun = manifest.run === null ? run === null : run !== null && manifest.run.id === run.id && manifest.run.attempt === run.attempt;
  const sameDirectory = (manifest.directory ?? ".").normalize("NFC") === directory.normalize("NFC");
  const sameProbe = manifest.probe === probe;
  if (manifest.commit === commit && sameRun && sameDirectory && sameProbe) return undefined;
  const now = manifest.commit === commit ? runWords(run) : `commit ${commit.slice(0, 7)}, ${runWords(run)}`;
  const [before, after] = sameDirectory ? ["", ""]
    : [manifest.directory == null ? ", no recorded directory" : `, directory ${shownDirectory(manifest.directory)}`, `, directory ${directory}`];
  const [was, will] = sameProbe ? ["", ""] : [`, ${probeWords(manifest.probe)}`, `, ${probeWords(probe)}`];
  return `already stamped for commit ${manifest.commit.slice(0, 7)}, ${runWords(manifest.run)}${before}${was}; refusing to re-label it as ${now}${after}${will}`;
}

/** Stamps every report, or none: any failure before the renames writes nothing that stays. */
export async function stamp(paths: readonly string[], options: StampOptions, fs: StampFs = realFs): Promise<StampResult> {
  const stderr: string[] = [];
  const failed = (lines: string[]): StampResult => ({ exitCode: 2, stdout: [], stderr: [...stderr, ...lines] });

  if (!paths.length) return failed(["stamp needs at least one report path"]);
  if (paths.length > MAX_REPORTS) return failed([`stamp takes at most ${MAX_REPORTS} reports`]);
  if (paths.some((path) => !path)) return failed(["stamp needs non-empty report paths"]);
  const run = runIdentity(options);
  if (typeof run === "string") return failed([run]);
  const { probe } = options;
  const probeProblem = probe === undefined ? undefined : probeIdProblem(probe);
  if (probeProblem !== undefined) return failed([probeProblem]);

  // HEAD and its committer time, from .git, and the directory, before any report is read.
  let repo: Repo;
  let commit: string;
  let committed: number;
  try {
    repo = await openRepo(options.cwd);
    commit = await resolveRef(repo, "HEAD");
    committed = (await readCommitTime(repo, commit)) * 1000;
  } catch (error) {
    if (error instanceof GitError) return failed([`cannot read HEAD: ${error.message}`]);
    throw error;
  }
  const named = await stampedDirectory(repo, options.cwd, options.scope);
  if ("problem" in named) return failed([named.problem]);
  const { directory } = named;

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
      // A sidecar that already records these exact report bytes keeps its identity: stamping again is allowed
      // only for the same commit, run id, run attempt and directory (idempotent). A sidecar for other bytes (the report was
      // regenerated) or one that is not a usable version-1 manifest is replaced.
      const current = await readSidecar(sidecar);
      if (current.kind === "manifest" && current.manifest.report.sha256 === facts.sha256) {
        const relabel = relabelling(current.manifest, commit, run, directory, probe);
        if (relabel) {
          problems.push(`${path}: ${relabel} (stamp a report once, in the job that produced it; delete ${label} to stamp it again)`);
          continue;
        }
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
    read.push({ path, sidecar, temp, sha256: facts.sha256, bytes: facts.bytes.length, startTime: facts.startTime });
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
      directory,
      // Present only with --probe: without it the manifest is byte for byte as on 0.0.20.
      ...(probe === undefined ? {} : { probe }),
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
    stdout.push(`✔ ${path}${SIDECAR_SUFFIX}: commit ${commit.slice(0, 7)}, ${describeRun(run)}${directory === "." ? "" : `, directory ${directory}`}${probe === undefined ? "" : `, ${probeWords(probe)}`}`);
  }
  return { exitCode: 0, stdout, stderr };
}
