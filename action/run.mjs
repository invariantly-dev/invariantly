#!/usr/bin/env node
// The GitHub Action's runner: install the pinned @invariantly/cli, run `check --json`,
// write the job summary and exit with the CLI's code. Node built-ins only; no network
// access of its own (npm does the one download), no token, no secret, no AI.
import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import process from "node:process";

const PACKAGE = "@invariantly/cli";
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const FETCH_HINT = "Fetch full history: set `fetch-depth: 0` on the `actions/checkout` step.";

/**
 * Turns one CLI run into a job summary (Markdown), a short log and the Action's exit code.
 * Pure: reads nothing, writes nothing.
 * `reports` tells whether the `reports` input named at least one report; `requireProvenance` and
 * `requireExecution` whether the CLI was started with `--require-provenance` and `--require-execution`.
 * @param {{ stdout: string, stderr: string, exit: number | null, base?: string, version: string, reports?: boolean, requireProvenance?: boolean, requireExecution?: boolean }} run
 * @returns {{ summary: string, log: string, exit: number }}
 */
export function render({ stdout, stderr, exit, base, version, reports = false, requireProvenance = false, requireExecution = false }) {
  const footer = `\n---\n<sub>${esc(PACKAGE)}@${esc(version)}</sub>\n`;
  if (exit === 2) {
    const message = (stderr ?? "").trim() || "(no message)";
    if (requireProvenance && message.startsWith(REFUSED)) return refused(message, footer);
    const hint = /^base ref not found/.test(message) || message.includes("merge base not found");
    return {
      summary: `## ⛔ invariantly check could not run\n\n${fence(message)}\n${hint ? `\n${FETCH_HINT}\n` : ""}${footer}`,
      log: `⛔ invariantly check could not run (exit 2)\n${message}${hint ? `\n${FETCH_HINT}` : ""}`,
      exit: 2,
    };
  }
  if (exit !== 0 && exit !== 1) {
    return unexpected(`the CLI exited with status ${exit}`, stderr, version);
  }
  let report;
  try {
    report = JSON.parse(stdout);
  } catch {
    return unexpected(stdout.trim() === "" ? "empty output" : "output is not JSON", stderr, version);
  }
  const fault = invalidReport(report, exit, base !== undefined, reports, requireProvenance, requireExecution);
  if (fault) return unexpected(fault, stderr, version);

  const lines = [];
  const log = [];
  const rules = `${report.ruleCount} rule(s) in ${code(report.file)}`;
  // A rules-not-approved warning is lifted out of the collapsed list into one visible line.
  // Only the first such entry is shown; any further ones (malformed input) are dropped.
  const notice = report.warnings.find((w) => w.code === NOTICE_CODE);
  const warnings = report.warnings.filter((w) => w.code !== NOTICE_CODE);
  if (report.ok) {
    lines.push("## ✅ invariantly check: every rule has an active test", "", rules);
    log.push(`✅ every rule has an active test (${report.ruleCount} rule(s) in ${oneLine(report.file)})`);
  } else {
    // linkProblems is optional: CLIs before registry links do not emit it.
    const linkProblems = report.linkProblems ?? [];
    // notExecuted is present only with reports; it counts as a problem, as in the CLI.
    const notExecuted = report.notExecuted ?? [];
    // notCovered counts as a problem only when the CLI says execution was required (--require-execution).
    const notCovered = report.executionRequired === true ? report.notCovered ?? [] : [];
    const count = report.problems.length + report.untested.length + report.unknownMarkers.length + linkProblems.length + notExecuted.length + notCovered.length;
    lines.push(`## ❌ invariantly check: ${count} problem(s)`, "", rules);
    log.push(`❌ ${oneLine(report.file)}: ${count} problem(s)`);
    if (report.problems.length > 0) {
      lines.push("", "### Invalid registry", "");
      for (const p of report.problems) {
        lines.push(`- ${code(p.path || "(file)")} ${esc(p.message)}`);
        log.push(`  ${p.path || "(file)"}  ${oneLine(p.message)}`);
      }
    }
    if (report.untested.length > 0) {
      lines.push("", "### Rules without an active test", "");
      for (const r of report.untested) {
        const skipped = r.skipped > 0 ? ` (${r.skipped} skipped or todo)` : "";
        lines.push(`- ${code(r.id)} no active test${skipped}`);
        log.push(`  ${oneLine(r.id)}  no active test${skipped}`);
      }
    }
    if (report.unknownMarkers.length > 0) {
      lines.push("", "### Markers naming no rule", "");
      for (const m of report.unknownMarkers) {
        lines.push(`- ${code(`${m.file}:${m.line}`)} ${code(`[${m.id}]`)}`);
        log.push(`  ${oneLine(`${m.file}:${m.line}`)}  [${oneLine(m.id)}] names no rule`);
      }
    }
    if (linkProblems.length > 0) {
      lines.push("", "### Broken registry links", "");
      for (const p of linkProblems) {
        lines.push(`- ${code(p.id)} ${code(p.code)} ${code(p.test)} ${code(p.path)}`);
        log.push(`  ${oneLine(p.id)}  ${oneLine(p.code)}  ${oneLine(p.test)}  [${oneLine(p.path)}]`);
      }
    }
  }

  if (notice) {
    lines.splice(3, 0, "", `ℹ ${esc(notice.message)}`);
    log.splice(1, 0, `ℹ ${oneLine(notice.message)}`);
  }

  if (reports) execution(report, lines, log);

  // Present only when invariants.probes.yaml exists beside the registry (CLIs from 0.0.21 on); without `probes` nothing
  // changes. Advisory: it never changes the exit code. Its warnings are in warnings[] and listed with the others below.
  const probes = probesLine(report);
  if (probes) {
    lines.push("", probes.md);
    log.push(probes.text);
  }

  lines.push("");
  if (base === undefined) {
    lines.push("Contract change not evaluated (not a pull request event).");
    log.push("Contract change not evaluated (not a pull request event).");
  } else if (!report.contractChange.changed) {
    lines.push(`No contract change since ${code(base)}.`);
    log.push(`No contract change since ${base}.`);
  } else {
    const reasons = report.contractChange.reasons;
    lines.push("### Contract change (advisory — does not fail this job)", "");
    log.push(`⚑ Contract change (advisory — does not fail this job): ${reasons.length} reason(s)`);
    for (const r of reasons) {
      const rule = r.ruleId === undefined ? "" : ` ${code(r.ruleId)}`;
      lines.push(`- ${code(r.kind)} ${code(r.path)}${rule}`);
      log.push(`  ${oneLine(r.kind)}  ${oneLine(r.path)}${r.ruleId === undefined ? "" : `  ${oneLine(r.ruleId)}`}`);
    }
  }

  if (!reports) {
    lines.push("", "Execution not checked (no reports input).");
    log.push("Execution not checked (no reports input).");
  }

  if (warnings.length > 0) {
    lines.push("", `<details><summary>Warnings (${warnings.length})</summary>`, "");
    for (const w of warnings) {
      const where = w.line === undefined ? w.path : `${w.path}:${w.line}`;
      lines.push(`- ${code(w.code)} ${code(where)} ${esc(w.message)}`);
      log.push(`  ⚠ ${oneLine(w.code)}  ${oneLine(where)}  ${oneLine(w.message)}`);
    }
    lines.push("", "</details>");
  }

  return { summary: `${lines.join("\n")}\n${footer}`, log: log.join("\n"), exit };
}

/** The warning code shown as one visible line under the heading instead of in the collapsed list. */
const NOTICE_CODE = "rules-not-approved";
/** Warning codes about linked tests' results and reports' provenance, also shown as notes in the Execution section. */
const NOTE_CODES = new Set([
  "report-test-failed", "report-test-conflict",
  "report-provenance-mismatch", "report-provenance-unchecked", "report-older-than-commit",
]);
const STATES = { absent: "absent from reports", skipped: "skipped in reports" };
/** How a report's provenance status reads in the summary; an unknown status (open enum) is shown as-is. */
const PROVENANCE = { match: "match", mismatch: "mismatch", missing: "no manifest", unchecked: "not checked" };
/** The same statuses counted in the Provenance line, worded as the CLI's own summary line. */
const TALLY = { mismatch: "mismatch", missing: "without manifest", unchecked: "not checked" };
/** A status's wording, or the status itself when it is unknown (an open enum; never an inherited property). */
const word = (map, status) => (Object.hasOwn(map, status) ? map[status] : status);
/** How a not-covered rule's reason reads in the summary; `no-report-for-family` is worded per test family instead. */
const UNMATCHABLE = "no report entry can be matched to its tests";
const EXECUTION_HINT = "(set require-execution: true to fail on them)";
const CLI_HINT = "(use --require-provenance to refuse it)";
const ACTION_HINT = "(set require-provenance: true to refuse it)";
/** The first line of the CLI's message when `--require-provenance` refuses (exit 2). */
const REFUSED = "✖ --require-provenance: ";
const STAMP_HINT = "Run `invariantly stamp` on each report right after the tests, in the job that ran them, and keep each `<report>.provenance.json` next to its report.";

/** A strict-provenance refusal (exit 2): the provenance line and every refused report with its reason, from stderr. */
function refused(message, footer) {
  const [first, ...rest] = message.split(/\r?\n/);
  const line = `Provenance: required; ${first.slice(REFUSED.length).trim()}.`;
  const items = [];
  for (const entry of rest.map((l) => l.trim()).filter(Boolean)) {
    const m = entry.match(/^(.+?): provenance (mismatch|missing|not checked): (.*)$/);
    items.push(m ? `- ${code(m[1])} provenance ${m[2]}: ${esc(m[3])}` : `- ${esc(entry)}`);
  }
  const summary = [
    "## ⛔ invariantly check: provenance refused", "", esc(line), "",
    ...(items.length > 0 ? [...items, ""] : []),
    STAMP_HINT,
  ].join("\n");
  return {
    summary: `${summary}\n${footer}`,
    log: [`⛔ invariantly check: provenance refused (exit 2)`, line, ...rest.map(oneLine), STAMP_HINT].join("\n"),
    exit: 2,
  };
}

/** The Provenance line: required or not, how many reports match, and the commit and run compared. */
function provenanceLine(report, md) {
  const p = report.provenance;
  if (p === undefined) return "Provenance: not reported by this CLI version.";
  const fmt = md ? code : oneLine;
  const tally = new Map();
  for (const r of report.reports) {
    const status = r.provenance?.status ?? "not reported";
    tally.set(status, (tally.get(status) ?? 0) + 1);
  }
  const match = tally.get("match") ?? 0;
  tally.delete("match");
  // Present only for a registry below the work-tree root (CLIs from 0.0.20 on), where the CLI compared it.
  // Shown without the characters the CLI drops from it in its own text output, then made inert like other text.
  const directory = typeof p.directory === "string" ? `directory ${fmt(p.directory.replace(UNPRINTABLE_ALL, ""))}` : undefined;
  const run = p.run ? `run ${fmt(p.run.id)} attempt ${fmt(p.run.attempt)}` : undefined;
  const target = p.commit === null
    ? `(no HEAD commit to compare with${directory ? `; registry ${directory}` : ""})`
    : `commit ${fmt(p.commit.slice(0, 7))}${directory && run ? `, ${directory} and ${run}`
      : directory ? ` and ${directory} (no CI run identity)` : run ? ` and ${run}` : " (no CI run identity)"}`;
  // Matching reports stamped in an earlier attempt of the run compared with (a re-run of one job is legitimate).
  const attempt = Number(p.run?.attempt);
  const earlier = report.reports.filter((r) => r.provenance?.status === "match"
    && Number(r.provenance.run?.attempt) < attempt).length;
  const rest = (earlier > 0 ? `; ${earlier} from an earlier attempt` : "")
    + [...tally].map(([status, n]) => `; ${n} ${md ? esc(word(TALLY, status)) : oneLine(word(TALLY, status))}`).join("");
  return `Provenance: ${p.required ? "required" : "not required"}; ${match} of ${report.reports.length} ${report.reports.length === 1 ? "report matches" : "reports match"} ${target}${rest}.`;
}

/** The probe states `check` counts, in the order of its Probes line; any other state (an open set) follows as-is. */
const PROBE_STATES = ["confirmed", "needs re-confirmation", "not confirmed"];
/** The warning of a probe file the CLI does not understand: it then shows no states and no Probes line. */
const PROBE_FILE_INVALID = "probe-file-invalid";

/** At most this many state names outside PROBE_STATES are listed in the Probes line; the rest are counted. */
const MAX_OTHER_STATES = 5;

/**
 * The Probes line, computed only from `probes` (tests[].state, summary.rulesProbed, and summary.confirmedAssertionCompared
 * with summary.confirmedFailureNotCompared when the CLI gives them) and ruleCount: the CLI's own summary line without
 * the number of probes, which `--json` does not carry. Undefined without `probes`, and when the probe file is not
 * understood (as in the CLI). A malformed `probes` object never fails the job: it gets one line.
 *
 * The two confirmed counts (owner decision D45) come only from the summary: a document of 0.0.21, which has neither,
 * gets the line without them. State names outside the three known states (an open set) are listed, at most five,
 * then "and N more" (N further state names).
 */
function probesLine(report) {
  if (report.probes === undefined) return undefined;
  if (report.warnings.some((w) => w.code === PROBE_FILE_INVALID)) return undefined;
  const p = report.probes;
  const counted = (value) => Number.isInteger(value) && value >= 0;
  const split = isObject(p?.summary) ? [p.summary.confirmedAssertionCompared, p.summary.confirmedFailureNotCompared] : [];
  const hasSplit = split.length === 2 && split.every(counted);
  if (!isObject(p) || !Array.isArray(p.tests) || !p.tests.every((t) => isObject(t) && typeof t.state === "string")
    || !isObject(p.summary) || !counted(p.summary.rulesProbed) || (!hasSplit && split.some((v) => v !== undefined))) {
    const line = "Probes: not shown; the probes object in the CLI output is malformed.";
    return { md: esc(line), text: line };
  }
  const tally = new Map(PROBE_STATES.map((state) => [state, 0]));
  for (const t of p.tests) tally.set(t.state, (tally.get(t.state) ?? 0) + 1);
  const make = (fmt) => {
    const n = (state) => fmt(tally.get(state));
    const needs = tally.get("needs re-confirmation") === 1 ? "needs" : "need";
    const others = [...tally].slice(PROBE_STATES.length);
    const other = others.slice(0, MAX_OTHER_STATES).map(([state, k]) => `; ${fmt(k)} ${fmt(state)}`).join("")
      + (others.length > MAX_OTHER_STATES ? `; and ${fmt(others.length - MAX_OTHER_STATES)} more` : "");
    const strength = hasSplit ? ` (${fmt(split[0])} assertion compared, ${fmt(split[1])} failure not compared)` : "";
    return `Probes: ${n("confirmed")} of ${fmt(p.tests.length)} linked tests confirmed by a planted violation${strength}; `
      + `${n("needs re-confirmation")} ${needs} re-confirmation; ${n("not confirmed")} not confirmed${other} `
      + `(${fmt(p.summary.rulesProbed)} of ${fmt(report.ruleCount)} rules probed).`;
  };
  return { md: make(esc), text: make(oneLine) };
}

/** The Execution section: computed only from reports[], ruleFacts[], notExecuted[], links[] and warnings[]. */
function execution(report, lines, log) {
  const count = (value) => value.toLocaleString("en-US");
  const n = report.reports.length;
  const heading = `Execution (from ${count(n)} ${n === 1 ? "report" : "reports"})`;
  lines.push("", `### ${heading}`, "");
  log.push(heading);
  for (const r of report.reports) {
    // Present only with CLIs that compare provenance; then the report's status (and a mismatch's reasons).
    const status = r.provenance === undefined ? ""
      : `; provenance: ${esc(word(PROVENANCE, r.provenance.status))}${r.provenance.reasons.length > 0 ? ` (${r.provenance.reasons.map(esc).join(", ")})` : ""}`;
    lines.push(`- ${code(r.path)} ${esc(r.format)}, ${count(r.entries)} entries, ${count(r.matched)} matched${status}`);
  }
  const linked = report.ruleFacts.filter((rule) => rule.linked).length;
  const executed = report.ruleFacts.filter((rule) => rule.executed === "yes").length;
  const notExecuted = report.notExecuted.length;
  const executedLine = `Executed: ${count(executed)} of ${count(linked)} linked rules; ${count(notExecuted)} not executed; ${count(linked - executed - notExecuted)} not covered by a report.`;
  lines.push("", executedLine);
  log.push(executedLine);
  // Present only when the CLI was started with --require-execution (a CLI from 0.0.15 on).
  if (report.executionRequired === true) {
    const missing = (report.notCovered ?? []).length;
    const required = `Execution: required; ${missing > 0 ? `${count(missing)} linked ${missing === 1 ? "rule" : "rules"} not covered by a report` : "every linked rule covered by a report"}.`;
    lines.push(required);
    log.push(required);
  }
  // Computed from links[] alone, so it works with CLIs that emit no unmatchable warning (0.0.8).
  const links = report.links ?? [];
  const unmatchable = links.filter((link) => link.execution === "unmatchable").length;
  if (unmatchable > 0) {
    const line = unmatchable === 1
      ? "1 linked test could not be matched to a report entry."
      : `${count(unmatchable)} linked tests could not be matched to a report entry.`;
    lines.push(line);
    log.push(line);
  }
  lines.push(provenanceLine(report, true));
  log.push(provenanceLine(report, false));
  if (notExecuted > 0) {
    lines.push("", "#### Rules linked but not executed", "");
    for (const { id } of report.notExecuted) {
      const tests = new Map();
      for (const link of links) {
        if (link.id !== id || link.execution === undefined) continue;
        const ref = link.ref ?? `${link.file}:${link.line}`;
        const state = STATES[link.execution] ?? link.execution;
        tests.set(`${ref}\0${state}`, { ref, state });
      }
      const list = [...tests.values()];
      lines.push(`- ${code(id)} ${list.map((t) => `${code(t.ref)} (${esc(t.state)})`).join(", ")}`.trimEnd());
      log.push(`  ✖ ${oneLine(id)}: linked but not executed: ${list.map((t) => `${oneLine(t.ref)} (${oneLine(t.state)})`).join(", ")}`);
    }
  }
  // Present with every `check --report` of a CLI from 0.0.15 on: failing with require-execution, notes without it.
  const notCovered = report.notCovered ?? [];
  if (notCovered.length > 0) {
    const required = report.executionRequired === true;
    lines.push("", required ? "#### Rules not covered by a report" : `#### Rules not covered by a report: notes ${EXECUTION_HINT}`, "");
    for (const rule of notCovered) {
      const parts = notCoveredParts(report, rule);
      lines.push(`- ${code(rule.id)} ${parts.map(({ reason, tests }) => `${esc(reason)}${tests.length > 0 ? `: ${tests.map(code).join(", ")}` : ""}`).join("; ")}`.trimEnd());
      if (required) {
        log.push(`  ✖ ${oneLine(rule.id)}: linked but not covered by a report: ${parts.map(({ reason, tests }) => `${oneLine(reason)}${tests.length > 0 ? `: ${tests.map(oneLine).join(", ")}` : ""}`).join("; ")}`);
      }
    }
  }
  const notes = report.warnings.filter((w) => NOTE_CODES.has(w.code));
  if (notes.length > 0) {
    lines.push("", "#### Notes", "");
    // The CLI's hint names its flag; in the Action the same switch is the require-provenance input.
    for (const w of notes) lines.push(`- ${esc(w.message.replace(CLI_HINT, ACTION_HINT))}`);
  }
}

/**
 * Why a not-covered rule has no execution evidence, with its tests, computed from notCovered[], links[] and
 * reports[].families: one part per test family without a supplied report, then one for tests in a reported family
 * that no report entry can be matched to. An unknown reason (an open enum) is shown as-is, without tests.
 */
function notCoveredParts(report, rule) {
  const reported = new Set(report.reports.flatMap((r) => r.families));
  const links = (report.links ?? []).filter((link) => link.id === rule.id && link.execution !== undefined);
  const refs = (list) => [...new Set(list.map((link) => link.ref ?? `${link.file}:${link.line}`))];
  const parts = [];
  for (const reason of rule.reasons) {
    if (reason === "no-report-for-family") {
      const byFamily = new Map();
      for (const link of links) {
        const family = link.file.endsWith(".py") ? "python" : "javascript";
        if (reported.has(family)) continue;
        if (!byFamily.has(family)) byFamily.set(family, []);
        byFamily.get(family).push(link);
      }
      if (byFamily.size === 0) parts.push({ reason: "no supplied report has tests of its family", tests: [] });
      for (const [family, list] of [...byFamily].sort(([a], [b]) => (a < b ? -1 : 1))) {
        parts.push({ reason: `no supplied report has ${family} tests`, tests: refs(list) });
      }
    } else if (reason === "unmatchable") {
      const list = links.filter((link) => link.execution === "unmatchable" && reported.has(link.file.endsWith(".py") ? "python" : "javascript"));
      parts.push({ reason: UNMATCHABLE, tests: refs(list) });
    } else {
      parts.push({ reason, tests: [] });
    }
  }
  return parts;
}

/** A diagnostic for a failure outside the CLI: always exit 2. */
export function diagnostic(title, detail, version) {
  const footer = version ? `\n---\n<sub>${esc(PACKAGE)}@${esc(version)}</sub>\n` : "";
  const body = detail ? `\n\n${fence(detail)}\n` : "\n";
  return {
    summary: `## ⛔ invariantly check: ${esc(title)}${body}${footer}`,
    log: `⛔ invariantly check: ${title}${detail ? `\n${detail}` : ""}`,
    exit: 2,
  };
}

function unexpected(reason, stderr, version) {
  const detail = [reason, (stderr ?? "").trim()].filter(Boolean).join("\n");
  return diagnostic("unexpected CLI output", detail, version);
}

/** Returns why the report cannot be rendered, or "" when it can. Unknown fields are ignored. */
export function invalidReport(report, exit, withBase, withReports = false, requireProvenance = false, requireExecution = false) {
  if (!isObject(report)) return "the report is not a JSON object";
  if (report.schemaVersion !== 1) return `unsupported schemaVersion ${JSON.stringify(report.schemaVersion)}`;
  if (typeof report.ok !== "boolean") return "ok is not a boolean";
  if (report.ok !== (exit === 0)) return `ok is ${report.ok} but the CLI exited with status ${exit}`;
  if (typeof report.file !== "string") return "file is not a string";
  if (!Number.isInteger(report.ruleCount) || report.ruleCount < 0) return "ruleCount is not a count";
  const lists = {
    problems: (p) => isObject(p) && typeof p.path === "string" && typeof p.message === "string",
    untested: (r) => isObject(r) && typeof r.id === "string" && Number.isInteger(r.skipped) && r.skipped >= 0,
    unknownMarkers: (m) => isObject(m) && typeof m.id === "string" && typeof m.file === "string" && Number.isInteger(m.line),
    warnings: (w) =>
      isObject(w) && typeof w.code === "string" && typeof w.message === "string" && typeof w.path === "string" &&
      (w.line === undefined || Number.isInteger(w.line)),
  };
  for (const [name, valid] of Object.entries(lists)) {
    if (!Array.isArray(report[name])) return `${name} is not an array`;
    const index = report[name].findIndex((entry) => !valid(entry));
    if (index >= 0) return `${name}[${index}] is malformed`;
  }
  // Optional (absent from CLIs before registry links), but when present it must be well formed.
  if (report.linkProblems !== undefined) {
    if (!Array.isArray(report.linkProblems)) return "linkProblems is not an array";
    const index = report.linkProblems.findIndex(
      (p) => !isObject(p) || typeof p.code !== "string" || typeof p.id !== "string" || typeof p.path !== "string" || typeof p.test !== "string",
    );
    if (index >= 0) return `linkProblems[${index}] is malformed`;
  }
  if (withReports) {
    const fault = invalidExecution(report);
    if (fault) return fault;
  }
  // A CLI started with --require-provenance that still printed a document must say it was required.
  if (requireProvenance && report.provenance?.required !== true) return "provenance.required is not true although require-provenance was set";
  // Likewise for --require-execution (a CLI before 0.0.15 rejects the flag with exit 2 instead).
  if (requireExecution && report.executionRequired !== true) return "executionRequired is not true although require-execution was set";
  if (withBase) {
    const change = report.contractChange;
    if (!isObject(change)) return "contractChange is missing";
    if (typeof change.changed !== "boolean" || !Array.isArray(change.reasons)) return "contractChange is malformed";
    if (change.changed !== change.reasons.length > 0) return "contractChange.changed disagrees with its reasons";
    const index = change.reasons.findIndex(
      (r) => !isObject(r) || typeof r.kind !== "string" || typeof r.path !== "string" || (r.ruleId !== undefined && typeof r.ruleId !== "string"),
    );
    if (index >= 0) return `contractChange.reasons[${index}] is malformed`;
  }
  return "";
}

/** The fields `check --report` adds; required when the `reports` input was given. Unknown values are ignored. */
function invalidExecution(report) {
  const count = (value) => Number.isInteger(value) && value >= 0;
  const lists = {
    reports: (r) =>
      isObject(r) && typeof r.path === "string" && typeof r.format === "string" && Array.isArray(r.families) &&
      r.families.every((f) => typeof f === "string") && count(r.entries) && count(r.matched) && count(r.ambiguous),
    notExecuted: (r) => isObject(r) && typeof r.id === "string" && typeof r.path === "string",
    ruleFacts: (r) =>
      isObject(r) && typeof r.id === "string" && typeof r.path === "string" && typeof r.linked === "boolean" &&
      (r.executed === null || typeof r.executed === "string"),
  };
  for (const [name, valid] of Object.entries(lists)) {
    if (report[name] === undefined) return `${name} is missing although reports were given`;
    if (!Array.isArray(report[name])) return `${name} is not an array`;
    const index = report[name].findIndex((entry) => !valid(entry));
    if (index >= 0) return `${name}[${index}] is malformed`;
  }
  if (report.links !== undefined) {
    if (!Array.isArray(report.links)) return "links is not an array";
    const index = report.links.findIndex(
      (l) =>
        !isObject(l) || typeof l.id !== "string" || typeof l.file !== "string" || !Number.isInteger(l.line) ||
        (l.ref !== undefined && typeof l.ref !== "string") || (l.execution !== undefined && typeof l.execution !== "string"),
    );
    if (index >= 0) return `links[${index}] is malformed`;
  }
  // Provenance fields (CLIs after 0.0.12): validated only when present, so older documents still render.
  const run = (r) => r === null || (isObject(r) && typeof r.provider === "string" && typeof r.id === "string" && typeof r.attempt === "string");
  const commit = (c) => c === null || typeof c === "string";
  // `directory` (CLIs from 0.0.20 on, only for a registry below the work-tree root): absent, null or any string.
  // The registry's own directory is written as named on disk, so any character may occur; it is cleaned when shown.
  const directory = (d) => d === undefined || d === null || typeof d === "string";
  if (report.provenance !== undefined) {
    const p = report.provenance;
    if (!isObject(p) || typeof p.required !== "boolean" || !commit(p.commit) || !run(p.run) || !directory(p.directory)) return "provenance is malformed";
  }
  const index = report.reports.findIndex(
    (r) => r.provenance !== undefined && (!isObject(r.provenance) || typeof r.provenance.status !== "string" ||
      !Array.isArray(r.provenance.reasons) || !r.provenance.reasons.every((x) => typeof x === "string") ||
      !directory(r.provenance.directory)),
  );
  if (index >= 0) return `reports[${index}].provenance is malformed`;
  // Required-execution fields (CLIs from 0.0.15 on): validated only when present, so older documents still render.
  if (report.executionRequired !== undefined && typeof report.executionRequired !== "boolean") return "executionRequired is not a boolean";
  if (report.notCovered !== undefined) {
    if (!Array.isArray(report.notCovered)) return "notCovered is not an array";
    const at = report.notCovered.findIndex(
      (r) => !isObject(r) || typeof r.id !== "string" || typeof r.path !== "string" || !Array.isArray(r.reasons) || !r.reasons.every((x) => typeof x === "string"),
    );
    if (at >= 0) return `notCovered[${at}] is malformed`;
  }
  return "";
}

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
/** Control, bidirectional and line-separator characters: the set the CLI drops from a directory it prints. */
const UNPRINTABLE_ALL = /[\p{Cc}\p{Bidi_Control}\u2028\u2029\ufeff]/gu;
/** One line of text: line breaks become a space, then the characters the CLI drops when it prints a directory are dropped. */
const oneLine = (text) => String(text).replace(/[\r\n]+/g, " ").replace(UNPRINTABLE_ALL, "");

/** Text from the repository, made inert in Markdown and HTML. */
function esc(text) {
  return oneLine(text).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]).replace(/([\\`*_[\]#|~!])/g, "\\$1");
}

/** An inline code span that survives backticks in its content. */
function code(text) {
  const value = oneLine(text);
  const longest = Math.max(0, ...(value.match(/`+/g) ?? []).map((run) => run.length));
  const ticks = "`".repeat(longest + 1);
  const pad = value.startsWith("`") || value.endsWith("`") ? " " : "";
  return `${ticks}${pad}${value}${pad}${ticks}`;
}

/** A fenced block that survives fences in its content. */
function fence(text) {
  const longest = Math.max(2, ...(text.match(/`{3,}/g) ?? []).map((run) => run.length));
  const ticks = "`".repeat(longest + 1);
  return `${ticks}text\n${text}\n${ticks}`;
}

/** Credential-looking variables from the caller's job never reach npm or the CLI (INV-10). */
const SECRET_NAME = /TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|PRIVATE_KEY|_AUTH|AUTH_/i;
export function childEnv(env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !SECRET_NAME.test(name)));
}

/** Runs the Action: env in, summary + log out, exit code returned. `node` exists for tests. */
export function main(env = process.env, { node = process.execPath } = {}) {
  let version = "";
  try {
    const manifest = JSON.parse(readFileSync(join(import.meta.dirname, "..", "packages", "cli", "package.json"), "utf8"));
    version = String(manifest.version ?? "");
  } catch (error) {
    return finish(diagnostic("cannot read the Action's CLI version", error.message), env);
  }
  if (!VERSION.test(version)) return finish(diagnostic("the Action's CLI version is not a version", version), env);

  const file = env.INV_FILE || "invariants.yaml";
  if (file.startsWith("-")) return finish(diagnostic("invalid file input", `file must not start with "-": ${file}`, version), env);

  // require-provenance: exactly "true" turns strict mode on; "false" and empty leave it off; anything else is refused.
  const reports = lines(env.INV_REPORTS).length > 0;
  const strict = env.INV_REQUIRE_PROVENANCE ?? "";
  if (strict !== "true" && strict !== "false" && strict !== "") {
    return finish(diagnostic("invalid require-provenance input", `require-provenance must be "true" or "false": ${strict}`, version), env);
  }
  const requireProvenance = strict === "true";
  // require-execution: the same values, refused the same way.
  const complete = env.INV_REQUIRE_EXECUTION ?? "";
  if (complete !== "true" && complete !== "false" && complete !== "") {
    return finish(diagnostic("invalid require-execution input", `require-execution must be "true" or "false": ${complete}`, version), env);
  }
  const requireExecution = complete === "true";
  if (requireProvenance && !reports) {
    return finish(diagnostic("require-provenance requires reports", "Set the reports input to the test-runner reports whose provenance manifests should be required.", version), env);
  }
  if (requireExecution && !reports) {
    return finish(diagnostic("require-execution requires reports", "Set the reports input to every test-runner report of the run; require-execution fails on linked rules none of whose tests they show as executed.", version), env);
  }

  const event = env.INV_EVENT || env.GITHUB_EVENT_NAME || "";
  if (event === "pull_request_target") {
    return finish(diagnostic("pull_request_target is not supported", "Run the Action on pull_request: pull_request_target checks out the base branch, not the pull request.", version), env);
  }
  let base;
  if (event === "pull_request") {
    base = env.INV_BASE || "";
    if (base === "") {
      return finish(diagnostic("the pull_request event carries no base commit", "github.event.pull_request.base.sha is empty, so the contract change cannot be evaluated.", version), env);
    }
  }

  const prefix = join(env.RUNNER_TEMP || tmpdir(), "invariantly");
  const spec = `${PACKAGE}@${version}`;
  const child = childEnv(env);
  const npmArgs = ["install", "--no-save", "--ignore-scripts", "--no-audit", "--no-fund", "--prefix", prefix, spec];
  // npm is npm.cmd on Windows, which needs a shell: pass one quoted command line there.
  const install = process.platform === "win32"
    ? spawnSync(["npm", ...npmArgs].map((a) => `"${a}"`).join(" "), { encoding: "utf8", env: child, shell: true, maxBuffer: 64 * 1024 * 1024 })
    : spawnSync("npm", npmArgs, { encoding: "utf8", env: child, maxBuffer: 64 * 1024 * 1024 });
  if (install.error || install.status !== 0) {
    const detail = install.error ? install.error.message : `${install.stderr ?? ""}${install.stdout ?? ""}`.trim() || `npm exited with status ${install.status ?? install.signal}`;
    return finish(diagnostic(`could not install ${spec}`, detail, version), env);
  }

  const bin = join(prefix, "node_modules", "@invariantly", "cli", "dist", "index.js");
  // The `=` form keeps each line one argument, also when it starts with "-"; no shell is involved.
  const reportArgs = [...lines(env.INV_REPORTS).map((p) => `--report=${p}`), ...lines(env.INV_REPORT_ROOTS).map((d) => `--report-root=${d}`)];
  // GITHUB_ACTIONS, GITHUB_RUN_ID and GITHUB_RUN_ATTEMPT reach the CLI through `child` (no credential-looking
  // name), so it compares each report's manifest with this workflow run.
  const args = [bin, "check", file, "--json", ...(base === undefined ? [] : ["--base", base]), ...reportArgs, ...(requireProvenance ? ["--require-provenance"] : []), ...(requireExecution ? ["--require-execution"] : [])];
  const cli = spawnSync(node, args, { encoding: "utf8", env: child, maxBuffer: 64 * 1024 * 1024 });
  if (cli.error) return finish(diagnostic("could not run the CLI", cli.error.message, version), env);
  if (cli.signal) return finish(diagnostic(`the CLI was terminated by ${cli.signal}`, (cli.stderr ?? "").trim(), version), env);

  return finish(render({ stdout: cli.stdout ?? "", stderr: cli.stderr ?? "", exit: cli.status, base, version, reports, requireProvenance, requireExecution }), env);
}

/** A multi-line input: one entry per line, surrounding spaces trimmed, blank lines dropped. No glob expansion. */
function lines(value) {
  return (value ?? "").split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "");
}

/** Logs the result, appends the summary when a path is set, and returns the exit code. */
function finish({ summary, log, exit }, env) {
  // CLI and npm output is repository-influenced: keep `::` lines in it from acting as workflow commands.
  const token = `invariantly-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const actions = env.GITHUB_ACTIONS === "true";
  console.log(actions ? `::stop-commands::${token}\n${log}\n::${token}::` : log);
  const path = env.GITHUB_STEP_SUMMARY;
  if (!path) return exit;
  try {
    appendFileSync(path, summary);
  } catch (error) {
    console.error(`⛔ cannot write the job summary to ${path}: ${error.message}`);
    return 2;
  }
  return exit;
}

// Run when started as a script, also through a symlinked path. import.meta.filename is
// already resolved through symlinks, so compare it with the resolved argv[1].
if (isEntry(process.argv[1])) {
  process.exitCode = main();
}

function isEntry(argv1) {
  if (!argv1) return false;
  try {
    return realpathSync(resolve(argv1)) === import.meta.filename;
  } catch {
    return resolve(argv1) === import.meta.filename;
  }
}
