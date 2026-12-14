import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

// The README's "Example without AI" must work exactly as written: its two code blocks, saved under
// the names the steps give, make the built CLI's `check` exit 0 with the result line the README
// quotes. CI also runs this file on native Windows (the `apply-windows` job), where the README says
// `check` works too. `check` only reads the files, so no Python is needed.

const pkgDir = realpathSync(fileURLToPath(new URL("..", import.meta.url)));
const repoRoot = join(pkgDir, "..", "..");
const bin = join(pkgDir, "dist", "index.js");
/** A Windows checkout may have CRLF line endings; the example is compared as LF. */
const readme = readFileSync(join(repoRoot, "README.md"), "utf8").replace(/\r\n/g, "\n");

/** The section's text, from its heading to the next `## ` heading or the end. */
function section(heading: string): string {
  const start = readme.indexOf(`\n## ${heading}\n`);
  expect(start, `README has no "## ${heading}" section`).toBeGreaterThan(-1);
  const end = readme.indexOf("\n## ", start + 1);
  return readme.slice(start, end === -1 ? undefined : end);
}

/** Every fenced code block of a language, with the list-item indentation removed. */
function codeBlocks(text: string, lang: string): string[] {
  const re = new RegExp(`^( *)\`\`\`${lang}\\n([\\s\\S]*?)^\\1\`\`\`$`, "gm");
  return [...text.matchAll(re)].map(([, indent, body]) =>
    body!
      .split("\n")
      .map((line) => (line.startsWith(indent!) ? line.slice(indent!.length) : line))
      .join("\n"),
  );
}

let dir: string | undefined;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

describe("README example without AI", () => {
  it("runs as written: check exits 0 with the result line the README quotes", () => {
    const example = section("Example without AI");
    expect(example).toContain("Save the rule in `invariants.yaml`");
    expect(example).toContain("Save the test in `test_price.py` in the same folder");
    expect(example).toContain("Run `npx @invariantly/cli check`");

    const yaml = codeBlocks(example, "yaml");
    const python = codeBlocks(example, "python");
    expect(yaml).toHaveLength(1);
    expect(python).toHaveLength(1);
    expect(yaml[0]).toContain('"test_price.py::test_discount_limit"');
    expect(python[0]).toContain("def test_discount_limit():");

    const result = /\*\*Result:\*\* `([^`]+)`/.exec(example)?.[1];
    expect(result).toBe("✔ invariants.yaml: 1 rule(s), each with an active test (1 test file(s))");

    dir = mkdtempSync(join(tmpdir(), "invariantly-readme-"));
    writeFileSync(join(dir, "invariants.yaml"), yaml[0]!);
    writeFileSync(join(dir, "test_price.py"), python[0]!);

    const r = spawnSync(process.execPath, [bin, "check"], { cwd: dir, encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout.replace(/\r\n/g, "\n")).toBe(`${result}\n`);
    // `check` reads the files; it does not run the tests (nothing is written next to them).
    expect(readdirSync(dir).sort()).toEqual(["invariants.yaml", "test_price.py"]);
  });
});
