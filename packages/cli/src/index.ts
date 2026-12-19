#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import type { BaseComparison } from "./base.js";
import type { CheckResult } from "./check.js";
import type { Result } from "./validate.js";

const pkg = readJson<{ version: string }>("../package.json");
const schema = readJson<object>("../schema/invariants.v0.schema.json");

const HELP = `invariantly ${pkg.version}

Usage:
  invariantly validate [file] [--json]   Check a registry (default: invariants.yaml)
  invariantly check [file] [--json] [--base <ref>]
                                         Validate the registry, then check that every rule has an
                                         active test, linked by an [INV-NN] marker or by the rule's
                                         tests list, every marker names a rule and every listed
                                         test exists
                                         (scans *.test.* / *.spec.* files and pytest's test_*.py /
                                         *_test.py files under the registry's directory)
    --base <ref>                         Also report whether the commits since the merge base of
                                         <ref> and HEAD change a contract path, a rule, or remove
                                         or skip a guarding test. Advisory: never changes the exit
                                         code. Compares commits only; reads .git, runs no git.
  invariantly doctor                     Report whether the Claude CLI on PATH starts (runs only
                                         \`claude --version\`; reads no agent credentials, checks no
                                         sign-in, installs nothing, does not run in CI)
  invariantly analyze [dir] [--json]     Preview the candidate rules an agent finds in the git
                                         repository that contains [dir] (default: .). Runs the
                                         \`claude\` CLI you installed and signed in to, read-only,
                                         once; repository content goes to the model provider
                                         through that CLI. Writes nothing; does not run in CI
  invariantly propose [dir] [--json]     Write a draft registry for you to complete and approve to
                                         invariants.proposed.yaml at the root of the git repository
                                         that contains [dir] (default: .), from the same read-only
                                         \`claude\` run as analyze. Creates only that file, only when
                                         nothing exists at that path, and never changes
                                         invariants.yaml; does not run in CI
  invariantly link [dir] [--json]        Write proposed test links for the rules that have no active
                                         test to invariants.links.proposed.yaml at the root of the
                                         git repository that contains [dir] (default: .), from one
                                         read-only \`claude\` run. invariantly keeps only links to a
                                         test its own scan finds, unique and active. Creates only
                                         that file, only when nothing exists at that path, and never
                                         changes invariants.yaml or a test; does not run in CI
  invariantly --version
  invariantly --help

Exit codes:
  validate  0 valid, 1 invalid registry, 2 usage or file error.
  check     0 valid and every rule linked, 1 invalid registry, a rule without an active test,
            a marker naming an unknown rule, or a tests entry naming no test or several tests,
            2 usage or file error (with --base also an unknown ref, a missing merge base or
            a repository the reader cannot handle).
  doctor    0 the Claude CLI starts, 2 usage error, CLI missing or not usable, CI set, or Windows.
  analyze   0 at least one candidate rule kept, 1 the agent ran but its output is empty,
            invalid, used a refused tool or named only sources outside the repository, 2 usage
            error, [dir] missing or not in a readable git work tree, nothing to analyse, CI set,
            CLI missing, failing or not signed in, timeout, or Windows. Failures print nothing
            to stdout.
  propose   0 a draft with at least one rule written, 1 the agent ran but its output is empty,
            invalid or used a refused tool, no candidate was left after filtering, or the draft
            failed validation, 2 usage error, [dir] missing or not in a readable git work tree,
            nothing to analyse, a draft already exists, the root is not writable, invariants.yaml
            unreadable or invalid, writing failed, CI set, CLI missing, failing or not signed in,
            timeout, or Windows. Failures print nothing to stdout and create no file.
  link      0 a draft with at least one verified link written, a valid agent output left no
            verified link (no file), or no rule needed a link (no agent started), 1 the agent
            ran but its output is invalid or used a refused tool, or the draft failed its check,
            2 usage error, [dir] missing or not in a readable git work tree, nothing to analyse,
            a draft already exists, the root is not writable, invariants.yaml missing,
            unreadable or invalid, writing failed, CI set, CLI missing, failing or not signed
            in, timeout, or Windows. Failures print nothing to stdout and create no file.
--json documents carry "schemaVersion": 1; unknown reason kinds and warning codes must be ignored.
Format: https://github.com/invariantly-dev/invariantly/blob/main/schema/invariants.v0.schema.json`;

// `init` and `apply` are listed in --help only, so the usage errors of the other commands, which print HELP,
// keep their output byte for byte (golden snapshots).
const HELP_APPLY = `  invariantly init [dir]                 Create invariants.yaml at the root of the git repository
                                         that contains [dir] (default: .) when none exists: one
                                         read-only \`claude\` run finds promises, a second finds the
                                         tests that check them. Writes no rule as approved, keeps
                                         only links to an existing, active test, and changes no
                                         other file; does not run in CI
  invariantly apply [draft]              Merge a draft you reviewed (from propose or link) into
                                         invariants.yaml at the root of the git work tree that
                                         contains the current directory. Without [draft]: the
                                         drafts at that root, rules first. Takes everything still
                                         in the draft, checks every item first and writes nothing
                                         if any fails; then deletes the draft. No agent, no
                                         network; does not run in CI
  invariantly --version`;
// `--scope` is listed in --help only, like the local-runner flags.
const HELP_SCOPE = `    --scope <dir>                        For analyze, propose, link, init and apply: use this one
                                         directory of the repository, relative to the current
                                         directory, in place of the repository's root. Its
                                         registry, drafts, tests and paths are then its own. The
                                         installed agent CLI is only asked to stay inside it;
                                         --runner local is held to it. A draft written with
                                         --scope is merged only with apply --scope <dir>
`;
const HELP_APPLY_EXIT = `  init      0 invariants.yaml written (also with rules without a test, or rules only after a
            failed link step, with a warning), 1 the first agent ran but its output is empty,
            invalid or used a refused tool, or no rule was left, 2 usage error, invariants.yaml
            or a leftover temporary file already there, [dir] missing or not in a readable git
            work tree, the root not writable, test files unreadable, writing failed, CI set,
            CLI missing, failing or not signed in, timeout, or Windows. Failures print nothing
            to stdout and write nothing.
  apply     0 invariants.yaml written, 1 not a draft or an item failed a check (nothing
            written), 2 usage error, CI set, not in a git work tree, no draft found, a draft
            unreadable or over 4 MiB, invariants.yaml missing for a links draft, unreadable,
            invalid or changed while apply ran, test files unreadable, a leftover temporary
            file, or writing failed. Failures print nothing to stdout and write nothing.
--json documents carry`;

// `stamp` is listed in --help only, like init and apply, and parsed on its own (`stampArgs`), so every
// other command's usage errors, including an unknown --run-id, keep their output byte for byte.
const HELP_STAMP = `  invariantly stamp <report>... [--run-id <id>] [--run-attempt <n>] [--scope <dir>] [--probe <id>]
                                         Write <report>.provenance.json next to each runner report:
                                         its SHA-256 and size, its start time, the HEAD commit (read
                                         from .git, no git process), the CI run (GITHUB_RUN_ID and
                                         GITHUB_RUN_ATTEMPT when GITHUB_ACTIONS=true, or --run-id)
                                         and the directory the tests belong to: the current one, or
                                         --scope <dir> (check --report compares it when the registry
                                         is below the repository's root). Refuses a report that
                                         started before HEAD was committed, and one already stamped
                                         for another commit, run, directory or probe. --probe <id>
                                         marks a report of a run with a planted violation (the id's
                                         syntax only is checked); check --report never counts such a
                                         report as evidence. Writes nothing else; no agent, no
                                         network; may run in CI
  invariantly --version`;
// `probe record` is listed in --help only, like stamp, and parsed on its own (`probeArgs`), so every other
// command's usage errors keep their output byte for byte (probe-golden.test.ts).
const HELP_PROBE = `  invariantly probe record <probe-id> --correct <report>... --violation <report>... [--report-root <dir>]... [file]
                                         Judge, for each active linked test of the probe's rule,
                                         whether it detected the planted violation that
                                         invariants.probes.yaml (beside the registry) describes:
                                         from the stamped reports of the correct commit and of the
                                         planted commit (stamp --probe <probe-id>). Writes the
                                         result to invariants.probes.record.json beside the
                                         registry, with a fingerprint of each test file and the
                                         probe's depends files; an inconclusive test gets no entry.
                                         Writes nothing while a file that differs between the two
                                         commits is not, in the work tree, its version in the
                                         correct commit. Applies, reverts and runs nothing; reads
                                         .git, runs no git; no agent, no network; may run in CI
  invariantly --version`;
const HELP_PROBE_EXIT = `  probe     0 an entry written for every linked test and each detected the planted
            violation, 1 the record written and at least one linked test not detected or
            inconclusive, 2 usage error, registry, probe file, record file or report unreadable
            or invalid, a report without a matching provenance manifest, the wrong probe or
            commit, a planted file still in the work tree, or every linked test inconclusive
            (nothing written). Every run ends with a Record: line. Failures print nothing
            to stdout.
--json documents carry`;
const HELP_STAMP_EXIT = `  stamp     0 every report stamped, 2 usage error, HEAD unreadable, a directory that cannot
            be recorded, a report unreadable, malformed, over 64 MiB, started before HEAD was
            committed or already stamped for another commit, run, directory or probe, an
            invalid --probe id, or writing
            failed (nothing written when any report fails before writing).
--json documents carry`;

// `check --require-provenance`, `--run-id` and `--run-attempt` are listed in --help only, like --report.
const HELP_STRICT = `    --require-provenance                 Refuse every report whose provenance manifest (written
                                         by invariantly stamp) is missing, does not match HEAD, the
                                         CI run and, for a registry below the repository's root,
                                         its directory, or cannot be checked: exit 2, naming each
                                         refused report, no --json document. Requires --report.
    --require-execution                  Exit 1 for every linked rule none of whose tests ran
                                         in the supplied reports (no report of its test family,
                                         or no report entry matches its tests). For the CI job
                                         that collects every report of the run. Requires --report.
    --run-id <id>, --run-attempt <n>     The CI run to compare manifests with; overrides
                                         GITHUB_RUN_ID and GITHUB_RUN_ATTEMPT (read when
                                         GITHUB_ACTIONS=true). Requires --report.`;
const CHECK_EXIT_2 = `a repository the reader cannot handle).`;
// `analyze --runner local` is listed in --help only, so every usage error keeps its output byte for byte.
const ANALYZE_ENTRY_END = `                                         through that CLI. Writes nothing; does not run in CI
`;
const HELP_LOCAL = `    --runner local --endpoint <url> --model <name> [--timeout <min>] [--context <tokens>]
                   [--final-answer <schema|plain>] [--passes <n> [--plan-only]]
                                         Experimental: instead of \`claude\`, run invariantly's own
                                         loop with its own read-only tools against an
                                         OpenAI-compatible model server you name. Loopback
                                         endpoints only (127.0.0.1, [::1], localhost); sends
                                         INVARIANTLY_LOCAL_API_KEY as a bearer key when set;
                                         --timeout 1-480 (default 60), --context 16384-1048576
                                         (default 32768); --final-answer plain asks for the
                                         final answer without a server-enforced schema
                                         (default schema; invariantly validates it either way).
                                         --passes 2-12 splits the work tree into at most n
                                         scoped passes, run one after another, each a new
                                         conversation; --plan-only prints that plan and
                                         connects to nothing (no --endpoint or --model needed).
                                         No model has passed invariantly's measurement yet
`;
const ANALYZE_EXIT_2 = `CLI missing, failing or not signed in, timeout, or Windows. Failures print nothing
            to stdout.
  propose`;
const HELP_LOCAL_EXIT = `CLI missing, failing or not signed in, timeout, or Windows; with --runner local
            1 also after 10 refused tool calls, and 2 also an invalid option, a server that
            cannot be reached, redirects, refuses the key or answers an error, or a context
            window too small. Failures print nothing to stdout.
  propose`;
const HELP_STRICT_EXIT = `a repository the reader cannot handle; with --require-provenance also
            a report whose provenance is missing, does not match or cannot be checked).`;

/** The arguments of `invariantly stamp`, or undefined when argv is not a well-formed stamp invocation. */
function stampArgs(argv: string[]): { paths: string[]; runId?: string; runAttempt?: string; scope?: string[]; probe?: string[] } | undefined {
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { "run-id": { type: "string" }, "run-attempt": { type: "string" }, ...SCOPE_OPTION, probe: { type: "string", multiple: true } },
    });
    if (positionals[0] !== "stamp") return undefined;
    return { paths: positionals.slice(1), runId: values["run-id"], runAttempt: values["run-attempt"], scope: values.scope, probe: values.probe };
  } catch {
    return undefined;
  }
}

const PROBE_USAGE = "usage: invariantly probe record <probe-id> --correct <report>... --violation <report>... [--report-root <dir>]... [file]";
const PROBE_OPTIONS = {
  correct: { type: "string", multiple: true },
  violation: { type: "string", multiple: true },
  "report-root": { type: "string", multiple: true },
} as const;

/** The arguments of `invariantly probe record`, a usage error, or undefined when argv is not a `probe` call. */
function probeArgs(argv: string[], first: string | undefined):
  { error: string } | { id: string; correct: string[]; violation: string[]; roots: string[]; file: string } | undefined {
  if (first !== "probe") return undefined;
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, options: PROBE_OPTIONS });
  } catch (error) {
    return { error: `${(error as Error).message}\n${PROBE_USAGE}` };
  }
  const { values, positionals } = parsed;
  const [, sub, id, file = "invariants.yaml", ...extra] = positionals;
  const correct = values.correct ?? [];
  const violation = values.violation ?? [];
  const roots = values["report-root"] ?? [];
  const error = sub !== "record" ? `probe takes one subcommand, record` : id === undefined ? "probe record needs a probe id"
    : !PROBE_ID_SYNTAX.test(id) ? "a probe id is 1 to 64 characters, letters, digits, '.', '_' and '-', starting with a letter or a digit"
    : extra.length ? `probe record takes one probe id and at most one registry file: ${positionals.slice(2).join(" ")}`
    : !correct.length || !violation.length ? "probe record needs --correct <report> and --violation <report>"
    : correct.length > 32 || violation.length > 32 ? "--correct and --violation may each be given at most 32 times"
    : [...correct, ...violation].some((path) => !path) ? "--correct and --violation require a non-empty path"
    : roots.some((root) => !root || root.split(/[\\/]/).includes("..")) ? "--report-root requires a directory without '..' segments"
    : file === "" ? "probe record needs a non-empty registry path" : undefined;
  return error !== undefined ? { error: `${error}\n${PROBE_USAGE}` } : { id: id!, correct, violation, roots, file };
}
const PROBE_ID_SYNTAX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const OPTIONS = {
  json: { type: "boolean", default: false },
  base: { type: "string" },
  report: { type: "string", multiple: true },
  "report-root": { type: "string", multiple: true },
  help: { type: "boolean", short: "h", default: false },
  version: { type: "boolean", short: "v", default: false },
} as const;
/** `analyze` only: the experimental `local` runner (.ai/specs/2026-12-15-local-runner.md, phase 1). */
const ANALYZE_OPTIONS = {
  runner: { type: "string" },
  endpoint: { type: "string" },
  model: { type: "string" },
  timeout: { type: "string" },
  context: { type: "string" },
  "final-answer": { type: "string" },
  passes: { type: "string" },
  "plan-only": { type: "boolean" },
} as const;
const LOCAL_ONLY_FLAGS = ["endpoint", "model", "timeout", "context"] as const;
/** The agent commands and `apply`: one directory instead of the work tree (.ai/specs/2026-12-17-directory-scope.md). */
const SCOPE_OPTION = { scope: { type: "string", multiple: true } } as const;
const SCOPED_COMMANDS: ReadonlySet<string | undefined> = new Set(["propose", "link", "init", "apply"]);
/** Why the given --scope values are not one directory; undefined when there are none or one. */
const scopeUsage = (scope: string[] | undefined): string | undefined =>
  scope === undefined ? undefined : scope.length !== 1 ? "--scope may be given only once" : scope[0] === "" ? "--scope requires a directory" : undefined;
/** `check --report` only: strict provenance (.ai/specs/2026-12-14-report-provenance.md, phase 3). */
const CHECK_OPTIONS = {
  "require-provenance": { type: "boolean" },
  "require-execution": { type: "boolean" },
  "run-id": { type: "string" },
  "run-attempt": { type: "string" },
} as const;

async function main(argv: string[]): Promise<number> {
  const stampCall = stampArgs(argv);
  if (stampCall) {
    const scopeProblem = scopeUsage(stampCall.scope);
    if (scopeProblem !== undefined) {
      console.error(scopeProblem);
      return 2;
    }
    if (stampCall.probe !== undefined && stampCall.probe.length !== 1) {
      console.error("--probe may be given only once");
      return 2;
    }
    // Loaded only for `stamp`: report.ts, git.ts and scope.ts, no runner and no process module (INV-28).
    const { stamp } = await import("./stamp.js");
    const { exitCode, stdout, stderr } = await stamp(stampCall.paths, {
      runId: stampCall.runId, runAttempt: stampCall.runAttempt, scope: stampCall.scope?.[0], probe: stampCall.probe?.[0], env: process.env, cwd: process.cwd(), tool: `@invariantly/cli@${pkg.version}`,
    });
    for (const line of stderr) console.error(line);
    for (const line of stdout) console.log(line);
    return exitCode;
  }
  // `probe record` (.ai/specs/2026-12-18-recorded-violation-probe.md, phase 1b): parsed on its own, like stamp.
  const probeCall = probeArgs(argv, parseArgs({ args: argv, allowPositionals: true, strict: false, options: { ...OPTIONS, ...CHECK_OPTIONS, ...ANALYZE_OPTIONS, ...SCOPE_OPTION, ...PROBE_OPTIONS } }).positionals[0]);
  if (probeCall) {
    if ("error" in probeCall) {
      console.error(probeCall.error);
      return 2;
    }
    // Loaded only for `probe`: probe.ts, check.ts, report.ts, git.ts; no runner and no process module.
    const { recordProbe } = await import("./probe.js");
    const { exitCode, stdout, stderr } = await recordProbe({
      probe: probeCall.id, correct: probeCall.correct, violation: probeCall.violation, roots: probeCall.roots, file: probeCall.file,
      schema, probeSchema: readJson<object>("../schema/invariants-probes.v0.schema.json"), tool: `@invariantly/cli@${pkg.version}`,
    });
    for (const line of stderr) console.error(line);
    for (const line of stdout) console.log(line);
    return exitCode;
  }
  let parsed;
  try {
    // The strict-provenance flags belong to `check` only: every other command (or none) is parsed exactly as
    // before they existed, so its usage errors keep their message and help text (golden snapshots).
    // Likewise the local-runner flags belong to `analyze` only, and --scope to the agent commands, `apply` and `stamp`.
    const all = { ...OPTIONS, ...CHECK_OPTIONS, ...ANALYZE_OPTIONS, ...SCOPE_OPTION };
    const first = parseArgs({ args: argv, allowPositionals: true, strict: false, options: all }).positionals[0];
    parsed = parseArgs({ args: argv, allowPositionals: true, options: first === "check" ? { ...OPTIONS, ...CHECK_OPTIONS } : first === "analyze" ? { ...OPTIONS, ...ANALYZE_OPTIONS, ...SCOPE_OPTION } : SCOPED_COMMANDS.has(first) || first === "stamp" ? { ...OPTIONS, ...SCOPE_OPTION } : OPTIONS });
  } catch (error) {
    console.error(`${(error as Error).message}\n\n${HELP}`);
    return 2;
  }
  // Without `check`, the three strict-provenance keys are simply absent; without `analyze`, the local-runner keys.
  const { values, positionals } = parsed as typeof parsed & {
    values: { "require-provenance"?: boolean; "require-execution"?: boolean; "run-id"?: string; "run-attempt"?: string; scope?: string[] } & { [K in Exclude<keyof typeof ANALYZE_OPTIONS, "plan-only">]?: string } & { "plan-only"?: boolean };
  };

  if (positionals[0] === "stamp") {
    // A well-formed stamp call was handled before; here a flag stamp does not take was given (also --help, --version).
    console.error("stamp takes report paths, --run-id, --run-attempt, --scope and --probe only");
    return 2;
  }
  if (values.version) {
    console.log(pkg.version);
    return 0;
  }
  const [command, file = "invariants.yaml", ...extra] = positionals;
  if (values.help || command === undefined) {
    // Existing usage errors include the original help text and keep their output unchanged.
    console.log(values.help ? HELP.replace("  invariantly doctor", `    --report <path>                      Read a Vitest/Jest JSON or JUnit XML runner report.
                                         Repeat up to 32 times. A linked rule that did not run
                                         exits 1. A bad or unmapped report exits 2.
    --report-root <dir>                  Declare a runner path prefix or relative project root.
                                         Repeat as needed. Requires --report.
${HELP_STRICT}
  invariantly doctor`).replace(CHECK_EXIT_2, HELP_STRICT_EXIT)
      .replace(ANALYZE_ENTRY_END, `${ANALYZE_ENTRY_END}${HELP_LOCAL}`).replace(ANALYZE_EXIT_2, HELP_LOCAL_EXIT).replace("  invariantly --version", HELP_APPLY).replace("  invariantly --version", `${HELP_SCOPE}  invariantly --version`).replace("--json documents carry", HELP_APPLY_EXIT)
      .replace("  invariantly --version", HELP_STAMP).replace("--json documents carry", HELP_STAMP_EXIT)
      .replace("  invariantly --version", HELP_PROBE).replace("--json documents carry", HELP_PROBE_EXIT) : HELP);
    return values.help ? 0 : 2;
  }
  const scopeProblem = scopeUsage(values.scope);
  if (scopeProblem !== undefined) {
    console.error(scopeProblem);
    return 2;
  }
  const scoped = values.scope === undefined ? {} : { scope: values.scope[0]! };
  const reportPaths = values.report ?? [];
  const roots = values["report-root"] ?? [];
  if (reportPaths.length || roots.length) {
    const message = command !== "check" ? "--report and --report-root work only with check"
      : !reportPaths.length ? "--report-root requires --report"
      : reportPaths.length > 32 ? "--report may be given at most 32 times"
      : reportPaths.some((path) => !path) ? "--report requires a non-empty path"
      : roots.some((root) => !root || root.split(/[\\/]/).includes("..")) ? "--report-root requires a directory without '..' segments"
      : undefined;
    if (message) {
      console.error(message);
      return 2;
    }
  }
  // Required execution (.ai/specs/2026-12-15-check-report-require-execution.md). Only `check` gets here with it.
  const requireExecution = values["require-execution"] === true;
  if (values["require-execution"] !== undefined && !reportPaths.length) {
    console.error("--require-execution works only with --report");
    return 2;
  }
  // Strict provenance (phase 3). Only `check` gets here with these flags (see the parse above).
  const requireProvenance = values["require-provenance"] === true;
  const runFlags = { runId: values["run-id"], runAttempt: values["run-attempt"] };
  const strictFlag = values["require-provenance"] !== undefined ? "--require-provenance"
    : runFlags.runId !== undefined ? "--run-id" : runFlags.runAttempt !== undefined ? "--run-attempt" : undefined;
  if (strictFlag !== undefined) {
    if (!reportPaths.length) {
      console.error(`${strictFlag} requires --report`);
      return 2;
    }
    if (runFlags.runId !== undefined || runFlags.runAttempt !== undefined) {
      // The same validation and precedence as `stamp`: --run-id wins over GITHUB_RUN_ID.
      const { runIdentity } = await import("./report.js");
      const found = runIdentity({ ...runFlags, env: {} });
      if (typeof found === "string") {
        console.error(found);
        return 2;
      }
    }
  }
  if (command === "doctor") {
    if (positionals.length > 1 || values.json || values.base !== undefined) {
      console.error(`doctor takes no file, --json or --base\n\n${HELP}`);
      return 2;
    }
    // Loaded only for `doctor`, so `check` and `validate` never load a process module (INV-06).
    const { diagnose, realProbe, report } = await import("./doctor.js");
    const { exitCode, stdout, stderr } = report(await diagnose(process.env, realProbe()));
    for (const line of stdout) console.log(line);
    for (const line of stderr) console.error(line);
    return exitCode;
  }
  if (command === "analyze") {
    if (positionals.length > 2 || values.base !== undefined) {
      console.error(`analyze takes at most one directory and --json\n\n${HELP}`);
      return 2;
    }
    // --runner local is explicit and complete, or absent; a local-runner flag never runs the `claude` runner (INV-30).
    const runner = values.runner ?? "claude";
    if (runner !== "claude" && runner !== "local") {
      console.error("--runner must be claude or local");
      return 2;
    }
    if (runner === "claude" && LOCAL_ONLY_FLAGS.some((flag) => values[flag] !== undefined)) {
      console.error("--endpoint, --model, --timeout and --context work only with --runner local");
      return 2;
    }
    // A separate message, so the one above keeps its text byte for byte.
    if (runner === "claude" && values["final-answer"] !== undefined) {
      console.error("--final-answer works only with --runner local");
      return 2;
    }
    // Directed passes (experimental): separate messages, so the ones above keep their text byte for byte.
    const planOnly = values["plan-only"] === true;
    if (runner === "claude" && (values.passes !== undefined || values["plan-only"] !== undefined)) {
      console.error("--passes and --plan-only work only with --runner local");
      return 2;
    }
    if (values["plan-only"] !== undefined && values.passes === undefined) {
      console.error("--plan-only requires --passes <n>");
      return 2;
    }
    if (planOnly && values.json) {
      console.error("--plan-only prints the plan for people and takes no --json");
      return 2;
    }
    if (runner === "local" && !planOnly && (values.endpoint === undefined || values.model === undefined)) {
      console.error("--runner local requires --endpoint <url> and --model <name>");
      return 2;
    }
    const local = runner === "local" ? { endpoint: values.endpoint, model: values.model, timeout: values.timeout, context: values.context, finalAnswer: values["final-answer"] } : undefined;
    const passes = values.passes === undefined ? {} : { passes: values.passes, ...(planOnly ? { planOnly } : {}) };
    // Loaded only for `analyze`, so `check` and `validate` never load the runner or a process module (INV-06).
    const { analyze } = await import("./analyze.js");
    const { exitCode, stdout } = await analyze(positionals[1] ?? ".", local === undefined ? { json: values.json, ...scoped } : { json: values.json, local, ...passes, ...scoped }, { stderr: (line) => console.error(line) });
    for (const line of stdout) console.log(line);
    return exitCode;
  }
  if (command === "propose") {
    if (positionals.length > 2 || values.base !== undefined) {
      console.error(`propose takes at most one directory and --json\n\n${HELP}`);
      return 2;
    }
    // Loaded only for `propose`, so `check` and `validate` never load the runner or a process module (INV-06).
    const { propose } = await import("./propose.js");
    const { exitCode, stdout } = await propose(positionals[1] ?? ".", { json: values.json, schema, ...scoped }, { stderr: (line) => console.error(line) });
    for (const line of stdout) console.log(line);
    return exitCode;
  }
  if (command === "link") {
    if (positionals.length > 2 || values.base !== undefined) {
      console.error(`link takes at most one directory and --json\n\n${HELP}`);
      return 2;
    }
    // Loaded only for `link`, so `check` and `validate` never load the runner or a process module (INV-06).
    const { link } = await import("./link.js");
    const { exitCode, stdout } = await link(positionals[1] ?? ".", { json: values.json, schema, ...scoped }, { stderr: (line) => console.error(line) });
    for (const line of stdout) console.log(line);
    return exitCode;
  }
  if (command === "init") {
    if (positionals.length > 2 || values.json || values.base !== undefined) {
      console.error(`init takes at most one directory and no flags\n\n${HELP}`);
      return 2;
    }
    // Loaded only for `init`, so `check` and `validate` never load the runner or a process module (INV-06).
    const { init } = await import("./init.js");
    const { exitCode, stdout } = await init(positionals[1] ?? ".", { schema, ...scoped }, { stderr: (line) => console.error(line) });
    for (const line of stdout) console.log(line);
    return exitCode;
  }
  if (command === "apply") {
    if (positionals.length > 2 || values.json || values.base !== undefined) {
      console.error(`apply takes at most one draft and no flags\n\n${HELP}`);
      return 2;
    }
    // Loaded only for `apply`; apply.ts loads neither the runner nor doctor.ts (INV-24).
    const { apply } = await import("./apply.js");
    const { exitCode, stdout } = await apply(positionals[1], { schema, ...scoped }, { stderr: (line) => console.error(line) });
    for (const line of stdout) console.log(line);
    return exitCode;
  }
  if ((command !== "validate" && command !== "check") || extra.length > 0) {
    console.error(`Unknown command or extra arguments: ${positionals.join(" ")}\n\n${HELP}`);
    return 2;
  }

  // Loaded here, not at startup, so `doctor` opens no file outside the package (INV-11).
  const [{ BaseRefError, compareWithBase }, { checkRegistryText, probeStates, ProvenanceRefusedError, RULES_NOT_APPROVED, UnmappedReportError }, { GitError }, { validateText }, { draftKind, LINK_DRAFT_NOTE, PROPOSE_DRAFT_NOTE }] = await Promise.all([
    import("./base.js"),
    import("./check.js"),
    import("./git.js"),
    import("./validate.js"),
    import("./draft-note.js"),
  ]);

  const ref = values.base;
  if (ref !== undefined && (command !== "check" || ref === "" || ref.startsWith("-"))) {
    console.error(`${command !== "check" ? "--base works only with check" : `invalid base ref: ${ref}`}\n\n${HELP}`);
    return 2;
  }

  let comparison: BaseComparison | undefined;
  let result: Result | CheckResult;
  // The registry text, read once: what is validated and checked is also what the draft note looks at.
  let text: string;
  try {
    // Preserve the legacy comparison order. With reports, validate report input before
    // comparison and send no output until all inputs have been accepted.
    if (ref !== undefined && !reportPaths.length) comparison = await compareWithBase(file, schema, ref);
    text = await readFile(file, "utf8");
    if (reportPaths.length) {
      const { expectedIdentity, readReportFacts, readSidecar, ReportError, SIDECAR_SUFFIX } = await import("./report.js");
      const seen = new Set<string>();
      const read = [];
      for (const path of reportPaths) {
        // A lexical rewrite can change the file reached through a symlink.
        if (seen.has(path)) continue;
        seen.add(path);
        try {
          // Keep the hash and size, not the bytes: at most 32 reports of 64 MiB each are read.
          const { report, bytes, sha256, startTime } = await readReportFacts(path);
          read.push({ report, size: bytes.length, sha256, startTime });
        } catch (error) {
          if (!(error instanceof ReportError)) throw error;
          console.error(error.message);
          return 2;
        }
      }
      // Provenance: each sidecar next to the path as given, never a path named in a report; HEAD of the registry's
      // repository and the CI run. Advisory unless --require-provenance, which refuses (exit 2) any report that
      // does not match.
      const sidecars: Awaited<ReturnType<typeof readSidecar>>[] = [];
      for (const { report } of read) sidecars.push(await readSidecar(report.path + SIDECAR_SUFFIX));
      const provenance = {
        required: requireProvenance,
        expected: await expectedIdentity(dirname(file), process.env, runFlags),
        reports: read.map(({ size, sha256, startTime }, index) => ({ sha256, bytes: size, startTime, sidecar: sidecars[index]! })),
      };
      const reports = read.map(({ report }) => report);
      const checked = (await checkRegistryText(text, file, schema, { runnerReports: { reports, roots, provenance, requireExecution } })).result;
      if (ref !== undefined) comparison = await compareWithBase(file, schema, ref);
      if (!values.json) for (const warning of checked.warnings) if (warning.code !== RULES_NOT_APPROVED) console.error(`⚠ ${warning.message}`);
      result = checked;
    } else {
      result = command === "check"
        ? (await checkRegistryText(text, file, schema, values.json ? {} : { warn: (message) => console.error(`⚠ ${message}`) })).result
        : validateText(text, schema, file);
    }
  } catch (error) {
    if (error instanceof BaseRefError || error instanceof GitError || error instanceof UnmappedReportError || error instanceof ProvenanceRefusedError) {
      console.error(error.message);
      return 2;
    }
    const err = error as NodeJS.ErrnoException;
    const target = err.path ?? file;
    console.error(err.code === "ENOENT" ? `File not found: ${target}` : `Cannot read ${target}: ${err.message}`);
    return 2;
  }

  // Probe states (.ai/specs/2026-12-18-recorded-violation-probe.md, phase 1c): only when invariants.probes.yaml
  // exists beside a valid registry. Advisory: they never change `result` or the exit code (Q6).
  const probed = command === "check"
    ? await probeStates(text, result as CheckResult, () => readJson<object>("../schema/invariants-probes.v0.schema.json"))
    : undefined;

  if (values.json) {
    // schemaVersion comes first; check's warnings are reported here, not on stderr. linkNotes is for people only.
    const { warnings, linkNotes: _notes, ...rest } = result as CheckResult;
    const doc = command === "check"
      ? {
        schemaVersion: 1, ...rest, ...(comparison ? { contractChange: comparison.contractChange } : {}),
        ...(probed ? { probes: probed.probes } : {}), warnings: probed ? [...warnings, ...probed.warnings] : warnings,
      }
      : { schemaVersion: 1, ...result };
    console.log(JSON.stringify(doc, null, 2));
  } else if (!result.ok && result.problems.length > 0) {
    console.error(`✖ ${file}: ${result.problems.length} problem(s)`);
    for (const p of result.problems) console.error(`  ${p.path || "(file)"}  ${p.message}`);
  } else if (command === "check") {
    printCheck(file, result as CheckResult);
  } else {
    console.log(`✔ ${file}: ${result.ruleCount} rule(s), format v0 valid`);
  }
  if (!values.json && command === "check") await printExecutionSummary(result as CheckResult);
  if (!values.json) {
    // After the result: the count of rules not approved yet (check only), then a note when the file is a draft.
    const unapproved = command === "check" ? (result as CheckResult).warnings.find((w) => w.code === RULES_NOT_APPROVED) : undefined;
    if (unapproved) console.log(`ℹ ${unapproved.message}`);
    const kind = draftKind(text);
    const registryValid = result.problems.length === 0;
    if (kind === "link" && !registryValid) console.error(LINK_DRAFT_NOTE);
    if (kind === "propose" && registryValid) (result.ok ? console.log : console.error)(PROPOSE_DRAFT_NOTE);
  }
  if (probed && !values.json) {
    // After the existing lines, before --base's contract-change line; the summary line goes where the Executed line does.
    for (const warning of probed.warnings) console.error(`⚠ ${warning.message}`);
    if (probed.summary) (result.ok ? console.log : console.error)(probed.summary);
  }
  if (comparison && !values.json) printContractChange(comparison);
  // A contract change is advisory: the exit code follows the coverage result only (OD-01).
  return result.ok ? 0 : 1;
}

function printCheck(file: string, result: CheckResult): void {
  const scanned = `${result.testFileCount} test file(s)`;
  if (result.ok) {
    console.log(`✔ ${file}: ${result.ruleCount} rule(s), each with an active test (${scanned})`);
    return;
  }
  const count = result.untested.length + result.unknownMarkers.length + result.linkProblems.length + (result.notExecuted?.length ?? 0)
    + (result.executionRequired ? result.notCovered?.length ?? 0 : 0);
  console.error(`✖ ${file}: ${count} problem(s) (${scanned})`);
  for (const rule of result.untested) {
    const skipped = rule.skipped > 0 ? ` (${rule.skipped} skipped or todo)` : "";
    console.error(`  ${rule.id}  no active test${skipped}`);
  }
  for (const m of result.unknownMarkers) {
    console.error(`  ${m.file}:${m.line}  marker [${m.id}] names no rule in the registry: "${m.test}"`);
  }
  for (const p of result.linkProblems) {
    const what = p.code === "link-ambiguous" ? "linked test is ambiguous" : "linked test not found";
    const note = result.linkNotes.get(p.path);
    console.error(`  ${p.id}  ${what}${note ? ` (${note})` : ""}: ${p.test}  [${p.path}]`);
  }
}

async function printExecutionSummary(result: CheckResult): Promise<void> {
  if (!result.reports || !result.ruleFacts || !result.notExecuted || result.problems.length) return;
  for (const { id } of result.notExecuted) {
    const tests = new Set(result.links.filter((link) => link.id === id && link.execution !== undefined)
      .map((link) => `${link.ref ?? link.file + ":" + link.line} (${link.execution === "absent" ? "absent from reports" : "skipped in reports"})`));
    console.error(`✖ ${id}: linked but not executed: ${[...tests].join(", ")}`);
  }
  if (result.executionRequired) for (const rule of result.notCovered ?? []) console.error(`✖ ${rule.id}: linked but not covered by a report: ${notCoveredDetail(result, rule.id)}`);
  const linked = result.ruleFacts.filter((rule) => rule.linked).length;
  const executed = result.ruleFacts.filter((rule) => rule.executed === "yes").length;
  const notExecuted = result.notExecuted.length;
  const count = (value: number): string => value.toLocaleString("en-US");
  const entries = result.reports.reduce((sum, report) => sum + report.entries, 0);
  const matched = result.reports.reduce((sum, report) => sum + report.matched, 0);
  const output = result.ok ? console.log : console.error;
  output(`Executed: ${count(executed)} of ${count(linked)} linked rules; ${count(notExecuted)} not executed; ${count(linked - executed - notExecuted)} not covered by a report (${count(result.reports.length)} reports, ${count(entries)} entries, ${count(matched)} matched)`);
  // Amendment A2: links whose tests no report entry can match (parameterised titles, non-literal titles, ambiguity).
  const unmatchable = result.links.filter((link) => link.execution === "unmatchable").length;
  if (unmatchable) output(`${count(unmatchable)} linked ${unmatchable === 1 ? "test" : "tests"} could not be matched to a report entry`);
  if (result.executionRequired) {
    const missing = result.notCovered?.length ?? 0;
    output(`Execution: required; ${missing ? `${count(missing)} linked ${missing === 1 ? "rule" : "rules"} not covered by a report` : "every linked rule covered by a report"}`);
  }
  const provenance = await provenanceSummary(result);
  if (provenance) output(provenance);
}

/**
 * Why a not-covered rule has no execution evidence, with its tests: one part per test family without a supplied
 * report, then one for tests in a reported family that no report entry can be matched to.
 */
function notCoveredDetail(result: CheckResult, id: string): string {
  const reported = new Set(result.reports?.flatMap((report) => report.families) ?? []);
  const groups = new Map<string, Set<string>>();
  for (const link of result.links) {
    if (link.id !== id || link.execution === undefined) continue;
    const family = link.file.endsWith(".py") ? "python" : "javascript";
    const reason = !reported.has(family) ? `no supplied report has ${family} tests`
      : link.execution === "unmatchable" ? "no report entry can be matched to its tests" : undefined;
    if (reason === undefined) continue;
    let tests = groups.get(reason);
    if (!tests) groups.set(reason, tests = new Set());
    tests.add(link.ref ?? `${link.file}:${link.line}`);
  }
  return [...groups].sort(([a], [b]) => (a.startsWith("no supplied") === b.startsWith("no supplied") ? (a < b ? -1 : 1) : a.startsWith("no supplied") ? -1 : 1))
    .map(([reason, tests]) => `${reason}: ${[...tests].join(", ")}`).join("; ");
}

/** The `Provenance:` summary line (advisory): how many reports' sidecars match the commit (and run) checked. */
async function provenanceSummary(result: CheckResult): Promise<string | undefined> {
  if (!result.provenance || !result.reports) return undefined;
  const { shownDirectory } = await import("./report.js");
  const statuses = result.reports.map((report) => report.provenance?.status);
  const total = statuses.length;
  const tally = (status: string): number => statuses.filter((s) => s === status).length;
  if (tally("missing") === total) return `Provenance: not checked for ${total} reports (no manifest; see invariantly stamp)`;
  const { commit, run, directory } = result.provenance;
  // The directory is named only for a registry below the work-tree root, where it was compared.
  const parts = [
    ...(commit === null ? [] : [`this commit (${commit.slice(0, 7)})`]),
    ...(typeof directory === "string" ? [`directory (${shownDirectory(directory)})`] : []),
    ...(run ? [`run (${run.id} attempt ${run.attempt})`] : []),
  ];
  const target = commit === null ? "(no HEAD commit to compare with)"
    : parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
  // Matching reports stamped in an earlier attempt of the expected run (a re-run of one job is legitimate).
  const earlier = run === null ? 0 : result.reports.filter(({ provenance: p }) =>
    p?.status === "match" && p.run !== null && Number(p.run.attempt) < Number(run.attempt)).length;
  const rest = [
    [earlier, "from an earlier attempt"],
    [tally("mismatch"), "mismatch"], [tally("unchecked"), "not checked"], [tally("missing"), "without manifest"],
    // Reports stamped with --probe: never evidence; the `report-planted` warning names each.
    [tally("planted"), tally("planted") === 1 ? "report of a planted violation, not counted" : "reports of a planted violation, not counted"],
  ].filter(([n]) => n).map(([n, what]) => `${n} ${what}`);
  // No CI run identity: sidecars were compared with the commit only.
  if (run === null && result.reports.some((report) => report.provenance?.commit != null && report.provenance.status !== "planted")) rest.push("run not compared");
  // Strict mode prints this line only when nothing was refused, so every report matched.
  const required = result.provenance.required ? "required; " : "";
  return `Provenance: ${required}${tally("match")} of ${total} reports match ${target}${rest.length ? `; ${rest.join("; ")}` : ""}`;
}

function printContractChange({ ref, contractChange, globs }: BaseComparison): void {
  if (!contractChange.changed) {
    console.log(`✔ no contract change since ${ref}`);
    return;
  }
  console.log(`⚑ contract-change since ${ref}: ${contractChange.reasons.length} reason(s)`);
  const width = Math.max(...contractChange.reasons.map((r) => r.kind.length));
  for (const r of contractChange.reasons) {
    const glob = globs.get(r.path);
    const rule = r.ruleId !== undefined && r.test !== undefined ? `${r.ruleId}  ${r.test}` : r.ruleId;
    const detail = rule ?? (r.kind === "contract-path" && glob !== undefined ? `matches ${glob}` : "");
    console.log(`  ${r.kind.padEnd(width)}  ${r.path}${detail ? `  ${detail}` : ""}`);
  }
}

function readJson<T>(relative: string): T {
  return JSON.parse(readFileSync(new URL(relative, import.meta.url), "utf8")) as T;
}

process.exitCode = await main(process.argv.slice(2));
