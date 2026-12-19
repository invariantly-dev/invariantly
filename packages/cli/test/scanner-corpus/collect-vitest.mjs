#!/usr/bin/env node
// Records vitest's own list of tests for the corpus cases whose case.yaml says `runner: vitest`.
// Not part of `pnpm test`: run it by hand after adding or changing a vitest case, then review the diff of
// runner-vitest.json. See README.md (*Runner data*).
//
//   node packages/cli/test/scanner-corpus/collect-vitest.mjs [case-id …]
//
// For each case it copies the stored files into a fresh scratch directory (dropping the `.txt` suffix), links the
// package's own node_modules there (the vitest this repository already installs, no other runner), and runs
//   vitest run --reporter=json --outputFile=<scratch>/vitest.json
// with CI and the colour variables unset. `vitest run` collects by executing the files, unlike `vitest list`, whose
// default in vitest 5 is a static parse. The corpus code is the corpus's own minimal code; nothing else runs.
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const here = dirname(fileURLToPath(import.meta.url));
const cli = join(here, "..", "..");
const vitestBin = join(cli, "node_modules", ".bin", "vitest");

const wanted = process.argv.slice(2);
const cases = readdirSync(here, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .filter((id) => (wanted.length ? wanted.includes(id) : parse(readFileSync(join(here, id, "case.yaml"), "utf8")).runner === "vitest"))
  .sort();

const version = execFileSync(vitestBin, ["--version"], { encoding: "utf8" }).trim();
const env = { ...process.env, NO_COLOR: "1" };
delete env.CI;
delete env.FORCE_COLOR;

for (const id of cases) {
  const scratch = mkdtempSync(join(tmpdir(), "invariantly-corpus-"));
  try {
    const files = join(here, id, "files");
    const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]);
    for (const stored of walk(files)) {
      const rel = relative(files, stored).replace(/\.txt$/, "");
      mkdirSync(dirname(join(scratch, rel)), { recursive: true });
      cpSync(stored, join(scratch, rel));
    }
    symlinkSync(join(cli, "node_modules"), join(scratch, "node_modules"), "dir");
    const out = join(scratch, "vitest.json");
    try {
      execFileSync(vitestBin, ["run", "--reporter=json", `--outputFile=${out}`], { cwd: scratch, env, stdio: "ignore", timeout: 120_000 });
    } catch {
      // A failing file (the lexical-error case) makes vitest exit 1; the JSON report is still written.
    }
    const report = JSON.parse(readFileSync(out, "utf8"));
    const rel = (path) => relative(scratch, path).split("\\").join("/");
    const fileEntries = report.testResults.map((f) => ({
      file: rel(f.name),
      status: f.status,
      ...(f.message ? { message: f.message.split("\n")[0].split(scratch).join("<case>") } : {}),
    })).sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
    const tests = report.testResults.flatMap((f) => f.assertionResults.map((a) => ({
      file: rel(f.name),
      name: [...a.ancestorTitles, a.title].join(" > "),
      status: a.status,
    }))).sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0)); // stable: in-file order is kept
    const data = {
      producedBy: "node packages/cli/test/scanner-corpus/collect-vitest.mjs (vitest run --reporter=json, CI unset)",
      runner: version,
      node: process.version,
      files: fileEntries,
      tests,
    };
    writeFileSync(join(here, id, "runner-vitest.json"), JSON.stringify(data, null, 2) + "\n");
    console.log(`${id}: ${tests.length} tests in ${fileEntries.length} files`);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
