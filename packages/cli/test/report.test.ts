import { mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { readReport, ReportError, REPORT_LIMIT } from "../src/report.js";

const fixtures = fileURLToPath(new URL("./fixtures/reports/", import.meta.url));
const directories: string[] = [];
function report(content: string | Buffer): string {
  const directory = mkdtempSync(join(tmpdir(), "invariantly-report-"));
  directories.push(directory);
  const path = join(directory, "report.data");
  writeFileSync(path, content);
  return path;
}
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("runner report reader", () => {
  it.each([
    ["vitest/full.json", 10], ["vitest/full.xml", 8], ["vitest/alternate-root.json", 10],
    ["vitest/shard-1-of-2.json", 7], ["vitest/shard-2-of-2.json", 3],
    ["pytest/xunit1.xml", 9], ["pytest/xunit2.xml", 9], ["pytest/integration.xml", 1],
  ] as const)("reads %s with %s entries", async (file, count) => {
    expect((await readReport(join(fixtures, file))).entries).toHaveLength(count);
  });

  it.each([
    [" ", "unrecognised report format"],
    ["{}", "no testResults array"],
    ["{", "malformed JSON"],
    ['{"testResults":[null]}', "testResults[0]"],
    ['{"testResults":[{"name":"a","assertionResults":[{"status":1}]}]}', "assertionResults[0]"],
    ["<!DOCTYPE testsuite><testsuite/>", "DOCTYPE"],
    ["<?xml junk?><testsuite/>", "malformed XML declaration"],
    ["<?xml?><testsuite/>", "malformed XML declaration"],
    ['<testsuite><properties><testcase name="injected"/></properties></testsuite>', "expected a testsuite parent"],
    ['<testsuites><testcase name="injected"/></testsuites>', "expected a testsuite parent"],
    ["<other/>", "expected testsuites or testsuite"],
    ["<testsuite><testcase/></testsuite>", "testcase 1: missing name"],
    ['<testsuite><testcase name="&external;"/></testsuite>', "undefined XML entity"],
    ["<testsuite><other></testsuite>", "malformed XML"],
    ["<testsuite/><testsuite/>", "malformed XML"],
    ["<testsuite>" + "<item>".repeat(64), "nesting exceeds 64"],
  ])("[INV-23] rejects malformed report input (%s)", async (contents, expected) => {
    const path = report(contents);
    await expect(readReport(path)).rejects.toThrow(expect.objectContaining({
      name: "ReportError", path, message: expect.stringContaining(expected),
    }));
  });

  it("[INV-23] rejects oversized, non-regular and invalid UTF-8 input", async () => {
    const large = report("");
    truncateSync(large, REPORT_LIMIT + 1);
    await expect(readReport(large)).rejects.toThrow("exceeds 64 MiB");
    await expect(readReport(directories[0]!)).rejects.toThrow("not a regular file");
    await expect(readReport(report(Buffer.from([0xc3])))).rejects.toThrow("not valid UTF-8");
  });

  it("accepts empty reports and XML's supported text syntax", async () => {
    expect((await readReport(report('\ufeff{"testResults":[]}'))).entries).toEqual([]);
    expect((await readReport(report("<?xml version='1.0'?><testsuites><!-- empty --></testsuites>"))).entries).toEqual([]);
    const path = report('<testsuite><testcase name="one &amp; &#x32; &gt; three"><failure><![CDATA[<broken>]]></failure></testcase></testsuite>');
    expect((await readReport(path)).entries).toEqual([
      { kind: "junit", classname: "", title: "one & 2 > three", status: "failed", record: 0 },
    ]);
  });

  it("numbers file records: one per JSON testResults item, one per JUnit testsuite", async () => {
    const json = report(JSON.stringify({ testResults: [
      { name: "a.test.js", assertionResults: [{ ancestorTitles: [], title: "x", status: "passed" }] },
      { name: "a.test.js", assertionResults: [{ ancestorTitles: [], title: "x", status: "pending" }] },
    ] }));
    expect((await readReport(json)).entries.map((entry) => [entry.title, entry.status, entry.record])).toEqual([
      [undefined, undefined, 0], ["x", "passed", 0], [undefined, undefined, 1], ["x", "skipped", 1],
    ]);
    const xml = report('<testsuites><testsuite><testcase name="x"/></testsuite><testsuite><testcase name="x"/><testcase name="y"/></testsuite></testsuites>');
    expect((await readReport(xml)).entries.map((entry) => [entry.title, entry.record])).toEqual([["x", 0], ["x", 1], ["y", 1]]);
  });

  it("[INV-23] handles truncated payloads and mixed arbitrary bytes with typed errors", async () => {
    const sample = '<testsuites><testsuite><testcase name="test"><failure/></testcase></testsuite></testsuites>';
    for (let length = 0; length < sample.length; length++) {
      await expect(readReport(report(sample.slice(0, length)))).rejects.toBeInstanceOf(ReportError);
      const bytes = Buffer.from(Array.from({ length }, (_, i) => (i * 131 + length * 37) & 255));
      await expect(readReport(report(bytes))).rejects.toBeInstanceOf(ReportError);
    }
  });
});
