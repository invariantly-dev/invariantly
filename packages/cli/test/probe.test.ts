import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  criteriaChanges, fingerprint, inconclusiveText, judge, mergeRecord, notApplied, outcomeLine, parseProbeFile, parseRecord, runOf, sameState, serializeRecord, statementHash,
  stateOf, workTreePath, type JudgeInput, type RecordEntry,
} from "../src/probe.js";
import { readReportFacts } from "../src/report.js";
import { PROBES, scratch } from "./probe-fixture.js";
import { join } from "node:path";
import { writeFileSync } from "node:fs";

// Unit tests of probe.ts (.ai/specs/2026-12-18-recorded-violation-probe.md, phase 1b, steps 5 and 6): the probe file
// and record file reader, the fingerprint, and the outcome of one linked test for every row of the spec's outcome
// table. Pure functions only; the command itself is replayed through the built CLI in probe-record.test.ts.

const schema = JSON.parse(readFileSync(new URL("../../../schema/invariants-probes.v0.schema.json", import.meta.url), "utf8")) as object;
const RULES = new Set(["INV-01", "INV-02"]);
const parse = (text: string) => parseProbeFile(text, schema, RULES);
const problems = (text: string) => {
  const result = parse(text);
  return result.ok ? [] : result.problems.map((p) => `${p.path}  ${p.message}`);
};

describe("the probe file (invariants.probes.yaml)", () => {
  it("[INV-37] accepts the spec's example with every optional key", () => {
    const result = parse(PROBES(`    patch: probes/INV-01-no-clamp.patch
    touches: [src/price.ts]
    depends: [test/helpers/assert.ts, vitest.config.ts, ../shared/conftest.py]
    expect:
      "test/price.test.ts::[INV-01] discount never goes below zero": "expected -4 to be +0"
`));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.file.probes[0]).toMatchObject({ id: "INV-01-no-clamp", rule: "INV-01", touches: ["src/price.ts"] });
  });

  it("[INV-37] version: 0 only; another value is not understood", () => {
    expect(problems(PROBES().replace("version: 0", "version: 1"))).toEqual(["/version  version 1 is not understood (expected 0)"]);
    expect(problems(PROBES().replace("version: 0\n", ""))).toEqual(['  missing required field "version"']);
  });

  it("[INV-37] id: the probe id syntax, unique in the file", () => {
    expect(problems(PROBES().replace("id: INV-01-no-clamp", "id: -leading"))).toEqual([
      "/probes/0/id  a probe id is 1 to 64 characters, letters, digits, '.', '_' and '-', starting with a letter or a digit",
    ]);
    expect(problems(PROBES().replace("id: INV-01-no-clamp", `id: ${"a".repeat(65)}`))).toHaveLength(1);
    const twice = `${PROBES()}${PROBES().split("probes:\n")[1]}`;
    expect(problems(twice)).toEqual(["/probes/1/id  duplicate probe id INV-01-no-clamp (first used at /probes/0/id)"]);
  });

  it("[INV-37] rule: an id of the registry beside it", () => {
    expect(problems(PROBES().replace("rule: INV-01", "rule: INV-09"))).toEqual(["/probes/0/rule  names INV-09, which is not a rule of the registry beside it"]);
    expect(problems(PROBES().replace("rule: INV-01", "rule: price"))).toEqual(["/probes/0/rule  must look like INV-01"]);
  });

  it("[INV-37] violation and revert: required, non-empty prose", () => {
    expect(problems(PROBES().replace("    revert: Revert the probe commit.\n", ""))).toEqual(['/probes/0  missing required field "revert"']);
    expect(problems(PROBES().replace("revert: Revert the probe commit.", 'revert: ""'))).toEqual(["/probes/0/revert  must not be empty"]);
  });

  it("[INV-37] patch, touches and depends: relative paths with /, '..' allowed, at most 32 depends", () => {
    for (const bad of ["/abs/x.ts", "C:/x.ts", "a\\\\b.ts", "a//b.ts", "./a.ts", "a/./b.ts", "a/"]) {
      expect(problems(PROBES(`    patch: "${bad}"\n`)), bad).toHaveLength(1);
    }
    expect(problems(PROBES("    touches: [../src/price.ts]\n"))).toEqual([]);
    const many = Array.from({ length: 33 }, (_, i) => `f${i}.ts`).join(", ");
    expect(problems(PROBES(`    depends: [${many}]\n`))).toEqual(["/probes/0/depends  must have at most 32 entries"]);
    expect(problems(PROBES("    depends: [a.ts, a.ts]\n"))).toEqual(["/probes/0/depends  must not repeat an entry (items 1 and 0 are the same)"]);
  });

  it("[INV-37] expect: 1 to 200 characters per linked test", () => {
    expect(problems(PROBES(`    expect:\n      "t.test.ts::x": ""\n`))).toEqual(["/probes/0/expect/t.test.ts::x  must not be empty"]);
    expect(problems(PROBES(`    expect:\n      "t.test.ts::x": "${"y".repeat(201)}"\n`))).toEqual(["/probes/0/expect/t.test.ts::x  must be at most 200 characters"]);
  });

  it("[INV-37] unknown keys, bad YAML and duplicate keys are problems, all reported at once", () => {
    expect(problems(PROBES("    owner: me\n"))).toEqual(['/probes/0  unknown field "owner"']);
    expect(problems("version: 0\nprobes: [\n")[0]).toMatch(/^ {2}YAML: /);
    expect(problems(PROBES().replace("rule: INV-01", "rule: INV-01\n    rule: INV-02"))[0]).toMatch(/YAML: Map keys must be unique/);
    expect(problems(PROBES("    owner: me\n").replace("rule: INV-01", "rule: INV-09"))).toHaveLength(2);
  });
});

const C = "a".repeat(40);
const V = "b".repeat(40);
const H = "c".repeat(64);
const entry = (over: Partial<RecordEntry> = {}): RecordEntry => ({
  probe: "INV-01-no-clamp", rule: "INV-01", test: "test/price.test.ts::[INV-01] t", outcome: "detected", assertion: "not compared",
  fingerprint: { "test/price.test.ts": H, "missing.ts": null }, correct: { commit: C, reports: [H] }, violation: { commit: V, reports: [H] },
  recordedAt: "2026-12-18T10:00:00.000Z", tool: "@invariantly/cli@x", ...over,
});

describe("the record file (invariants.probes.record.json)", () => {
  it("[INV-37] round-trips: two-space JSON, entries sorted by probe, then test, a final newline", () => {
    const text = serializeRecord([entry({ test: "z" }), entry({ probe: "A", test: "y" }), entry({ test: "b" })]);
    expect(text.endsWith("}\n")).toBe(true);
    expect(text).toContain('\n  "entries": [\n    {\n      "probe": "A"');
    const parsed = parseRecord(text);
    expect(parsed.ok && parsed.record.entries.map((e) => `${e.probe} ${e.test}`)).toEqual(["A y", "INV-01-no-clamp b", "INV-01-no-clamp z"]);
  });

  it("[INV-37] refuses another version, malformed JSON and incomplete entries", () => {
    expect(parseRecord("{")).toEqual({ ok: false, problem: "is not valid JSON" });
    expect(parseRecord('{"invariantlyProbeRecord": 2, "entries": []}')).toEqual({ ok: false, problem: "version 2 is not understood (expected 1)" });
    expect(parseRecord('{"entries": []}')).toEqual({ ok: false, problem: "has no invariantlyProbeRecord" });
    const { fingerprint: _f, ...noPrint } = entry();
    expect(parseRecord(JSON.stringify({ invariantlyProbeRecord: 1, entries: [noPrint] }))).toEqual({ ok: false, problem: "entries[0]: fingerprint is not a map of SHA-256 values" });
    expect(parseRecord(JSON.stringify({ invariantlyProbeRecord: 1, entries: [entry({ outcome: "maybe" as never })] })).ok).toBe(false);
    expect(parseRecord(JSON.stringify({ invariantlyProbeRecord: 1, entries: [entry({ correct: { commit: "short", reports: [] } })] })).ok).toBe(false);
  });

  it("[INV-37] criteria (D45 C): optional; when present, { statement: SHA-256, expect: text or null }", () => {
    // An entry without criteria, as 0.0.21 writes it, is read without error.
    expect(parseRecord(JSON.stringify({ invariantlyProbeRecord: 1, entries: [entry()] })).ok).toBe(true);
    for (const criteria of [{ statement: H, expect: null }, { statement: H, expect: "expected -4 to be +0" }]) {
      const parsed = parseRecord(JSON.stringify({ invariantlyProbeRecord: 1, entries: [entry({ criteria })] }));
      expect(parsed.ok && parsed.record.entries[0]!.criteria).toEqual(criteria);
    }
    for (const criteria of [{ statement: "x", expect: null }, { statement: H }, { statement: H, expect: 1 }, "x"]) {
      expect(parseRecord(JSON.stringify({ invariantlyProbeRecord: 1, entries: [entry({ criteria: criteria as never })] })), JSON.stringify(criteria))
        .toEqual({ ok: false, problem: "entries[0]: criteria is not { statement, expect }" });
    }
  });

  it("[INV-39] criteria changes (D45 C): what differs, statement then expect; undefined without criteria", () => {
    const now = { statement: statementHash("A discount never makes a price negative."), expect: null };
    expect(statementHash("A discount never makes a price negative.")).toMatch(/^[0-9a-f]{64}$/);
    expect(criteriaChanges(undefined, now)).toBeUndefined();
    expect(criteriaChanges(now, now)).toEqual([]);
    expect(criteriaChanges({ ...now, expect: "x" }, now)).toEqual(["expect"]);
    expect(criteriaChanges({ statement: H, expect: "x" }, now)).toEqual(["statement", "expect"]);
    expect(criteriaChanges(now, { ...now, expect: "" })).toEqual(["expect"]);
  });

  it("[INV-37] one entry per probe and test: a new run replaces it, keeps one step of history, keeps the others", () => {
    const old = [entry({ test: "a" }), entry({ test: "b", previous: { outcome: "not detected", violationCommit: C } }), entry({ probe: "other", test: "a" })];
    const { entries, replaced } = mergeRecord(old, [entry({ test: "b", outcome: "not detected", assertion: undefined, violation: { commit: C, reports: [] } })]);
    expect(replaced.size).toBe(1);
    expect(entries).toHaveLength(3);
    const b = entries.find((e) => e.test === "b" && e.probe === "INV-01-no-clamp")!;
    expect(b.previous).toEqual({ outcome: "detected", violationCommit: V });
    expect(entries.filter((e) => e.test === "a")).toHaveLength(2);
  });
});

describe("the fingerprint", () => {
  it("[INV-37] is the SHA-256 of the bytes with CRLF turned into LF; a lone CR stays", () => {
    const sha = (text: string) => createHash("sha256").update(text).digest("hex");
    expect(fingerprint(Buffer.from("a\r\nb\r\n"))).toBe(sha("a\nb\n"));
    expect(fingerprint(Buffer.from("a\rb"))).toBe(sha("a\rb"));
    expect(fingerprint(Buffer.from(""))).toBe(sha(""));
  });

  it("[INV-37] absent and unreadable states: absent equals absent, unreadable never equals anything", () => {
    expect(sameState(stateOf(undefined), stateOf(undefined))).toBe(true);
    expect(sameState(stateOf(Buffer.from("x\r\n")), stateOf(Buffer.from("x\n")))).toBe(true);
    const unreadable = { kind: "unreadable" as const, why: "a symbolic link" };
    expect(sameState(unreadable, unreadable)).toBe(false);
    expect(sameState(stateOf(Buffer.from("x")), stateOf(undefined))).toBe(false);
  });

  it("[INV-37] paths from the registry's directory: '..' may leave it, never the work tree", () => {
    expect(workTreePath("", "test/a.ts")).toBe("test/a.ts");
    expect(workTreePath("packages/a", "../../vitest.config.ts")).toBe("vitest.config.ts");
    expect(workTreePath("packages/a", "../../../x")).toBeUndefined();
    expect(workTreePath("", "../x")).toBeUndefined();
  });
});

const passed = { status: "passed" } as const;
const failed = (message: string, errorOnly = false) => ({ status: "failed", message, errorOnly }) as const;
const base: JudgeInput = { unreadable: [], changed: [], correct: passed, violation: failed("AssertionError: expected -4 to be +0") };

describe("the outcome of one linked test: every row of the spec's outcome table, in its order", () => {
  it("[INV-38] the test file or a depends file differs between the runs: inconclusive, tests differ", () => {
    expect(judge({ ...base, changed: ["test/helpers/assert.ts"], correct: failed("x"), violation: passed }))
      .toEqual({ outcome: "inconclusive", why: { reason: "tests differ", files: ["test/helpers/assert.ts"] } });
  });

  it("[INV-38] a fingerprinted file cannot be read (owner answer: inconclusive, nothing written)", () => {
    expect(judge({ ...base, unreadable: [{ path: "a.ts", why: "a symbolic link" }], changed: ["b.ts"] }))
      .toEqual({ outcome: "inconclusive", why: { reason: "unreadable", files: [{ path: "a.ts", why: "a symbolic link" }] } });
  });

  it("[INV-38] the correct run was not green: absent, skipped, ambiguous or failed there", () => {
    for (const correct of [runOf([], false), runOf([{ kind: "json", file: "f", title: "t", status: "skipped" }], false), runOf([], true), failed("x")]) {
      expect(judge({ ...base, correct }).outcome).toBe("inconclusive");
      expect(judge({ ...base, correct, notApplied: {} })).toMatchObject({ why: { reason: "correct not green" } });
    }
  });

  it("[INV-38] nothing but the linked tests and depends differs, or none of touches: violation not applied", () => {
    expect(judge({ ...base, notApplied: {} })).toEqual({ outcome: "inconclusive", why: { reason: "not applied" } });
    expect(judge({ ...base, notApplied: { touches: ["src/price.ts"] } })).toEqual({ outcome: "inconclusive", why: { reason: "not applied", touches: ["src/price.ts"] } });
    expect(notApplied(["test/a.test.ts"], new Set(["test/a.test.ts"]))).toEqual({});
    expect(notApplied([], new Set())).toEqual({});
    expect(notApplied(["src/unused.ts"], new Set(), ["src/price.ts"])).toEqual({ touches: ["src/price.ts"] });
    expect(notApplied(["src/price.ts", "src/unused.ts"], new Set(), ["src/price.ts"])).toBeUndefined();
    expect(notApplied(["src/unused.ts"], new Set())).toBeUndefined();
  });

  it("[INV-38] absent, skipped or not executed in the violation run: inconclusive, not executed", () => {
    for (const violation of [runOf([], false), runOf([{ kind: "junit", classname: "c", title: "t", status: "skipped" }], false), runOf([], true)]) {
      expect(judge({ ...base, violation })).toEqual({ outcome: "inconclusive", why: { reason: "not executed" } });
    }
  });

  it("[INV-38] failed, expect given and not in the failure message: inconclusive, failed for another reason", () => {
    expect(judge({ ...base, violation: failed("Error: boom"), expect: "expected -4 to be +0" }))
      .toEqual({ outcome: "inconclusive", why: { reason: "other reason", expected: "expected -4 to be +0" } });
  });

  it("[INV-38] failed and expect matched: detected, assertion compared", () => {
    expect(judge({ ...base, expect: "expected -4 to be +0" })).toEqual({ outcome: "detected", assertion: "compared" });
  });

  it("[INV-38] failed with JUnit <error> entries only and expect matched: detected, assertion compared (D45 A)", () => {
    expect(judge({ ...base, violation: failed("failed on setup with RuntimeError: not ready", true), expect: "not ready" }))
      .toEqual({ outcome: "detected", assertion: "compared" });
    expect(judge({ ...base, violation: failed("failed on setup with RuntimeError: not ready", true), expect: "assert -4 == 0" }))
      .toEqual({ outcome: "inconclusive", why: { reason: "other reason", expected: "assert -4 == 0" } });
  });

  it("[INV-38] failed with JUnit <error> entries only, no expect: inconclusive, ended with an error (D45 A)", () => {
    expect(judge({ ...base, violation: failed("failed on setup with RuntimeError: not ready", true) }))
      .toEqual({ outcome: "inconclusive", why: { reason: "error only" } });
  });

  it("[INV-38] failed, no expect: detected, assertion not compared", () => {
    expect(judge({ ...base, violation: failed("Error: boom") })).toEqual({ outcome: "detected", assertion: "not compared" });
  });

  it("[INV-38] passed with the violation: not detected", () => {
    expect(judge({ ...base, violation: passed, expect: "x" })).toEqual({ outcome: "not detected" });
  });

  it("[INV-38] several entries of one test: any failure counts (owner answer); an error counts as a failure", () => {
    expect(runOf([
      { kind: "json", file: "f", title: "t 1", status: "passed" },
      { kind: "json", file: "f", title: "t 2", status: "failed", message: "expected 1 to be 2" },
    ], false)).toEqual({ status: "failed", message: "expected 1 to be 2", errorOnly: false });
    // An error alone makes the test failed, marked errorOnly (D45 A); one failure among errors does not.
    expect(runOf([{ kind: "junit", classname: "c", title: "t", status: "error", message: "fixture" }], false)).toEqual({ status: "failed", message: "fixture", errorOnly: true });
    expect(runOf([
      { kind: "junit", classname: "c", title: "t", status: "error", message: "fixture" },
      { kind: "junit", classname: "c", title: "t", status: "failed", message: "assert 1 == 2" },
    ], false)).toEqual({ status: "failed", message: "fixture\nassert 1 == 2", errorOnly: false });
    expect(runOf([
      { kind: "junit", classname: "c", title: "t", status: "passed" },
      { kind: "junit", classname: "c", title: "t", status: "error", message: "teardown" },
    ], false)).toEqual({ status: "failed", message: "teardown", errorOnly: true });
    expect(runOf([{ kind: "json", file: "f", title: "t", status: "passed" }, { kind: "json", file: "f", title: "t", status: "skipped" }], false)).toEqual({ status: "passed" });
  });

  it("[INV-38] the printed lines use only the spec's words for each outcome", () => {
    expect(outcomeLine("t", { outcome: "detected", assertion: "compared" }, "P")).toBe("  detected      t (assertion compared)");
    expect(outcomeLine("t", { outcome: "detected", assertion: "not compared" }, "P"))
      .toBe("  detected      t (failure not compared; add expect to tell an assertion from a crash)");
    expect(outcomeLine("t", { outcome: "not detected" }, "P", entry()))
      .toBe("  not detected  t: it passed with the planted violation; either it does not detect this violation, or the change did not reach the code it runs; no longer detects planted violation P (detected it at bbbbbbb)");
    expect(inconclusiveText({ reason: "not executed" })).toBe("not executed in the violation run (environment or build failure?)");
    expect(outcomeLine("t", { outcome: "inconclusive", why: { reason: "error only" } }, "P"))
      .toBe("  inconclusive  t: it ended with an error, not a failed assertion (a JUnit <error> and no <failure> in the violation run); give expect for this test to compare its message");
  });
});

describe("failure messages in reports (report.ts)", () => {
  const write = (name: string, text: string) => {
    const path = join(scratch(), name);
    writeFileSync(path, text);
    return path;
  };

  it("[INV-37] are read only when asked for: check --report's entries stay as they were", async () => {
    const path = write("r.json", JSON.stringify({ testResults: [{ name: "/w/a.test.ts", assertionResults: [
      { ancestorTitles: [], title: "t", status: "failed", failureMessages: ["AssertionError: one", "two"] },
    ] }] }));
    expect((await readReportFacts(path)).report.entries[1]).not.toHaveProperty("message");
    expect((await readReportFacts(path, { messages: true })).report.entries[1]).toMatchObject({ status: "failed", message: "AssertionError: one\ntwo" });
  });

  it("[INV-37] JUnit: the message attribute and the text of <failure> and <error>, CDATA included, cut at 64 KiB", async () => {
    const path = write("r.xml", `<testsuite name="s">
  <testcase classname="tests.test_a" name="test_x"><failure message="assert -4 == 0"><![CDATA[def test_x():
>   assert -4 == 0]]></failure></testcase>
  <testcase classname="tests.test_a" name="test_y"><error message="fixture &apos;db&apos; not found"/></testcase>
  <testcase classname="tests.test_a" name="test_z"><failure>${"x".repeat(70_000)}</failure></testcase>
  <testcase classname="tests.test_a" name="test_ok"/>
</testsuite>`);
    const plain = (await readReportFacts(path)).report.entries;
    expect(plain.every((e) => !("message" in e))).toBe(true);
    const [x, y, z, ok] = (await readReportFacts(path, { messages: true })).report.entries;
    expect(x).toMatchObject({ status: "failed", message: "assert -4 == 0\ndef test_x():\n>   assert -4 == 0" });
    expect(y).toMatchObject({ status: "error", message: "fixture 'db' not found" });
    expect(z?.message).toHaveLength(64 * 1024);
    expect(ok).not.toHaveProperty("message");
  });
});

describe("what probe.ts may do", () => {
  it("[INV-37] imports no process, network or AI module, and reads no environment variable", () => {
    const text = readFileSync(new URL("../src/probe.ts", import.meta.url), "utf8");
    const imports = [...text.matchAll(/^(?:import|export)[^;]*?from\s+"([^"]+)";/gms)].map((m) => m[1]);
    // Phase 1c moved the reader, the fingerprint and the linked tests into probe-read.ts (shared with check).
    expect(imports.sort()).toEqual(["./check.js", "./git.js", "./probe-read.js", "./probe-read.js", "./report.js", "./validate.js", "node:fs/promises", "node:path", "yaml"]);
    expect(text).not.toMatch(/\bimport\s*\(|\brequire\s*\(|\bfetch\s*\(|process\.env|child_process|node:net|node:http/);
    const shared = readFileSync(new URL("../src/probe-read.ts", import.meta.url), "utf8");
    expect([...shared.matchAll(/^(?:import|export)[^;]*?from\s+"([^"]+)";/gms)].map((m) => m[1]).sort())
      .toEqual(["./check.js", "./report.js", "ajv/dist/2020.js", "node:crypto", "node:fs/promises", "node:path", "yaml"]);
    expect(shared).not.toMatch(/\bimport\s*\(|\brequire\s*\(|\bfetch\s*\(|process\.env|child_process|node:net|node:http/);
    // The one write: the temporary file, then a rename over the record. No other write call.
    expect(text.match(/\b(writeFile|appendFile|mkdir|copyFile|symlink|truncate|chmod|utimes|rm|rmdir)\s*\(/g)).toBeNull();
  });
});
