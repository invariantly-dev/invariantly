import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { NEVER } from "./probe-fixture.js";

// The agent skill at skills/invariantly/SKILL.md must stay honest: every command and flag it names
// exists in the built CLI's own --help, every repository path it links to exists (and every
// #anchor names a heading there), and it keeps the probe vocabulary of
// .ai/specs/2026-12-18-recorded-violation-probe.md. It is copied into other repositories, so it
// links to this repository by absolute URL, as the README does.

const pkgDir = realpathSync(fileURLToPath(new URL("..", import.meta.url)));
const repoRoot = join(pkgDir, "..", "..");
const bin = join(pkgDir, "dist", "index.js");
/** A Windows checkout may have CRLF line endings; the skill is compared as LF. */
const skill = readFileSync(join(repoRoot, "skills", "invariantly", "SKILL.md"), "utf8").replace(/\r\n/g, "\n");
const BLOB = "https://github.com/invariantly-dev/invariantly/blob/main/";

function help(): string {
  const r = spawnSync(process.execPath, [bin, "--help"], { encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });
  expect(r.status).toBe(0);
  return r.stdout;
}

/** GitHub's anchor for a Markdown heading: lower case, punctuation dropped, spaces to dashes. */
const slug = (heading: string) => heading.trim().toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, "").replace(/ /g, "-");

function anchors(markdown: string): Set<string> {
  const outsideFences = markdown.replace(/^```[\s\S]*?^```$/gm, "");
  return new Set([...outsideFences.matchAll(/^#{1,6} (.+)$/gm)].map(([, heading]) => slug(heading!)));
}

describe("agent skill", () => {
  it("has front matter with its name and a one-sentence description, and a body under 300 lines", () => {
    const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(skill);
    expect(match, "SKILL.md starts with YAML front matter").not.toBeNull();
    const [, front, body] = match!;
    expect(front).toMatch(/^name: invariantly$/m);
    const description = /^description: (.+)$/m.exec(front!)?.[1] ?? "";
    expect(description).toMatch(/^Load this skill when .+\.$/);
    expect(description.split(/\. /)).toHaveLength(1);
    expect(body!.split("\n").length).toBeLessThan(300);
  });

  it("names only commands and flags that the CLI's --help lists", () => {
    const text = help();
    const usage = new Set([...text.matchAll(/^ {2}invariantly ([a-z]+(?: record)?)/gm)].map(([, command]) => command!));
    expect(usage.size).toBeGreaterThan(8);

    const named = [...skill.matchAll(/\b(?:invariantly|npx @invariantly\/cli) ([a-z]+)(?: (record)\b)?/g)]
      .map(([, command, sub]) => (sub ? `${command} ${sub}` : command!));
    expect(named.length).toBeGreaterThan(5);
    expect(named.filter((command) => !usage.has(command))).toEqual([]);
    for (const command of ["check", "validate", "stamp", "init", "propose", "analyze", "link"]) expect(named, command).toContain(command);

    const flags = [...new Set([...skill.matchAll(/(?<![\w-])--[a-z][a-z-]*/g)].map(([flag]) => flag))];
    expect(flags.length).toBeGreaterThan(4);
    expect(flags.filter((flag) => !text.includes(flag))).toEqual([]);
  });

  it("links only to repository files that exist, and to headings they have", () => {
    const links = [...skill.matchAll(/\]\(([^)\s]+)\)/g)].map(([, target]) => target!);
    expect(links.length).toBeGreaterThan(5);
    expect(links.filter((target) => !target.startsWith(BLOB)), "every link is an absolute URL into this repository").toEqual([]);
    for (const target of links) {
      const [path, anchor] = target.slice(BLOB.length).split("#");
      const file = join(repoRoot, path!);
      expect(existsSync(file), path).toBe(true);
      if (anchor) expect([...anchors(readFileSync(file, "utf8"))], target).toContain(anchor);
    }
    expect(links.some((target) => target.includes("docs/format.md"))).toBe(true);
    expect(links.some((target) => target.includes("docs/commands.md"))).toBe(true);
  });

  it("states the hard rules the agent must keep", () => {
    const flat = skill.replace(/\s+/g, " ");
    expect(flat).toContain("Never change a rule's `statement`, `status` or `id`, never add a rule as `approved`, never delete a rule.");
    expect(flat).toContain("Never remove, skip or loosen a linked test to make `check` pass.");
    expect(flat).toContain("Never plant a violation, run a probe loop or write `invariants.probes.record.json` unless the owner asked for it in this task.");
    expect(flat).toContain("never push a commit that contains a planted violation");
    expect(flat).toContain("Never run `invariantly init`, `invariantly propose`, `invariantly analyze` or `invariantly link` on your own.");
    expect(flat).toContain("Report results as they are.");
    expect(flat).toContain("used once, by the owner, on one private pilot repository");
    for (const heading of ["a) A rule has no active test", "b) A linked test was removed, skipped or renamed in this change", "c) A report is missing, stale or does not match the commit", "d) A probe needs re-confirmation or is not confirmed", "e) The change intentionally alters what a rule promises"]) {
      expect(skill, heading).toContain(`### ${heading}\n`);
      const section = skill.slice(skill.indexOf(`### ${heading}\n`)).split(/\n### |\n## /)[0]!;
      for (const part of ["**What you see", "**What it means:**", "**What the agent may do:**", "**What only the owner may do:**"]) expect(section, `${heading}: ${part}`).toContain(part);
    }
  });

  it("uses only the probe vocabulary and never calls provenance more than a consistency check", () => {
    for (const word of [...NEVER, /tamper/i]) expect(skill, String(word)).not.toMatch(word);
  });
});
