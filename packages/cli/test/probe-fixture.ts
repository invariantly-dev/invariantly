import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect } from "vitest";
import { quietRepo } from "./quiet-git.js";

// Shared setup for the probe tests (.ai/specs/2026-12-18-recorded-violation-probe.md, phase 1b): the spec's
// minimal example, our own (one rule `INV-01`, `src/price.ts` and `src/cart.ts`, two linked Vitest tests in two
// layers, and the same in pytest), committed case by case in a throw-away repository. The runner reports are
// written by hand in the shapes Vitest and pytest give them: no test runner is started. Every directory a test
// creates is removed after it.

export const bin = fileURLToPath(new URL("../dist/index.js", import.meta.url));
/** Tests that start several CLI processes get an explicit budget. */
export const SLOW = 90_000;

const COMMITTED = "2026-12-17T10:00:00Z";
const { GITHUB_ACTIONS: _a, GITHUB_RUN_ID: _r, GITHUB_RUN_ATTEMPT: _n, ...localEnv } = process.env;

export interface Output { status: number | null; stdout: string; stderr: string }

/** Runs the built CLI without CI variables. */
export function cli(cwd: string, ...args: string[]): Output {
  const r = spawnSync(process.execPath, [bin, ...args], { cwd, encoding: "utf8", timeout: 20_000, env: localEnv });
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

const created: string[] = [];
afterEach(() => {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A temporary directory, removed after the test. */
export function scratch(prefix = "invariantly-probe-"): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  created.push(dir);
  return dir;
}

export function put(dir: string, files: Record<string, string | null>): void {
  for (const [name, content] of Object.entries(files)) {
    const path = join(dir, name);
    if (content === null) {
      rmSync(path, { force: true });
      continue;
    }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
}

export interface Repository {
  /** The temporary directory: the repository is `<root>/repo`, reports go to `<root>/reports`. */
  root: string;
  dir: string;
  git(...args: string[]): string;
  /** Writes `files` (null deletes), commits everything, returns the commit id. */
  commit(files: Record<string, string | null>, message: string): string;
  /** Makes the work tree exactly the tree of `commit` (HEAD stays). */
  tree(commit: string): void;
  /** Writes a report under `<root>/reports`, returns its absolute path. */
  report(name: string, text: string): string;
  /** Replaces the temporary directory and the given commits in CLI output. */
  clean(text: string, commits?: Record<string, string>): string;
}

/** A quiet git repository with `files` committed as its first commit. */
export function repository(files: Record<string, string>): Repository {
  const root = scratch();
  const dir = join(root, "repo");
  mkdirSync(dir);
  mkdirSync(join(root, "reports"));
  const git = (...args: string[]) => {
    const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], {
      cwd: dir, encoding: "utf8", env: { ...localEnv, GIT_AUTHOR_DATE: COMMITTED, GIT_COMMITTER_DATE: COMMITTED },
    });
    expect(r.status, r.stderr).toBe(0);
    return r.stdout.trim();
  };
  git("init", "-q");
  quietRepo(git);
  const commit = (changes: Record<string, string | null>, message: string) => {
    put(dir, changes);
    git("add", "-A");
    git("commit", "-q", "--allow-empty", "-m", message);
    return git("rev-parse", "HEAD");
  };
  commit(files, "first");
  return {
    root, dir, git, commit,
    tree: (id) => {
      git("checkout", "-q", "--detach", id);
    },
    report: (name, text) => {
      const path = join(root, "reports", name);
      writeFileSync(path, text);
      return path;
    },
    clean: (text, commits = {}) => {
      let out = text.replaceAll(root, "<tmp>");
      for (const [name, id] of Object.entries(commits)) out = out.replaceAll(id, `<${name}>`).replaceAll(id.slice(0, 7), `<${name}7>`);
      return out;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// The minimal example (TypeScript, Vitest). Cases as in the spec's table *Measured on 0.0.20*.
// ---------------------------------------------------------------------------------------------

export const PROBE = "INV-01-no-clamp";
export const PRICE_TEST = "test/price.test.ts::[INV-01] discount never goes below zero";
export const CART_TEST = "test/cart.test.ts::[INV-01] cart total stays non-negative";

export const REGISTRY = `version: 0
rules:
  - id: INV-01
    statement: A discount never makes a price negative.
    source: Example
    rationale: Customers would be paid to buy.
    status: approved
`;

export const PRICE = {
  correct: "export const discounted = (price: number, off: number): number => Math.max(0, price - off);\n",
  violation: "export const discounted = (price: number, off: number): number => price - off;\n",
  syntax: "export const discounted = (price: number, off: number): number => price - ;\n",
  throws: 'export const discounted = (_price: number, _off: number): number => {\n  throw new Error("boom");\n};\n',
};

export const CART = 'import { discounted } from "./price";\n\nexport const total = (prices: number[], off: number): number =>\n  prices.reduce((sum, price) => sum + discounted(price, off), 0);\n';

export const PRICE_TESTS = {
  full: `import { expect, it } from "vitest";
import { discounted } from "../src/price";

it("[INV-01] discount never goes below zero", () => {
  expect(discounted(10, 3)).toBe(7);
  expect(discounted(1, 5)).toBe(0);
});
`,
  weak: `import { expect, it } from "vitest";
import { discounted } from "../src/price";

it("[INV-01] discount never goes below zero", () => {
  expect(discounted(10, 3)).toBe(7);
});
`,
  table: `import { expect, it } from "vitest";
import { discounted } from "../src/price";

const cases: [number, number, number][] = [[10, 3, 7], [1, 5, 0]];

it("[INV-01] discount never goes below zero", () => {
  for (const [price, off, expected] of cases) expect(discounted(price, off)).toBe(expected);
});
`,
  helper: `import { it } from "vitest";
import { discounted } from "../src/price";
import { expectAtLeastZero } from "./helpers/assert";

it("[INV-01] discount never goes below zero", () => {
  expectAtLeastZero(discounted(1, 5));
});
`,
};

export const CART_TESTS = {
  full: `import { expect, it } from "vitest";
import { total } from "../src/cart";

it("[INV-01] cart total stays non-negative", () => {
  expect(total([1, 3], 2)).toBe(1);
});
`,
  weak: `import { expect, it } from "vitest";
import { total } from "../src/cart";

it("[INV-01] cart total stays non-negative", () => {
  expect(total([5, 3], 2)).toBe(4);
});
`,
};

export const HELPER = {
  full: 'import { expect } from "vitest";\n\nexport const expectAtLeastZero = (value: number): void => {\n  expect(value).toBe(0);\n};\n',
  empty: "export const expectAtLeastZero = (_value: number): void => {};\n",
};

export const VITEST_CONFIG = 'import { defineConfig } from "vitest/config";\n\nexport default defineConfig({});\n';

/** Case 1's tree: correct code, full tests. */
export const CASE_1 = {
  "invariants.yaml": REGISTRY,
  "src/price.ts": PRICE.correct,
  "src/cart.ts": CART,
  "test/price.test.ts": PRICE_TESTS.full,
  "test/cart.test.ts": CART_TESTS.full,
  "vitest.config.ts": VITEST_CONFIG,
};

/** How one linked test came out in a Vitest run. */
export type Outcome = "passed" | { failed: string } | "absent";

/** A Vitest JSON report of the two test files, named by absolute path under `/w` as Vitest writes them. */
export function vitestReport(price: Outcome, cart: Outcome): string {
  const file = (name: string, title: string, outcome: Outcome) => ({
    name: `/w/${name}`,
    status: outcome === "passed" ? "passed" : "failed",
    message: outcome === "absent" ? "Transform failed with 1 error" : "",
    assertionResults: outcome === "absent" ? [] : [{
      ancestorTitles: [], title, fullName: title,
      status: outcome === "passed" ? "passed" : "failed",
      failureMessages: outcome === "passed" ? [] : [outcome.failed],
    }],
  });
  return JSON.stringify({
    startTime: Date.parse("2026-12-17T11:00:00Z"),
    success: price === "passed" && cart === "passed",
    testResults: [
      file("test/price.test.ts", "[INV-01] discount never goes below zero", price),
      file("test/cart.test.ts", "[INV-01] cart total stays non-negative", cart),
    ],
  });
}

export const FAILED = {
  price: { failed: "AssertionError: expected -4 to be +0 // Object.is equality\n    at test/price.test.ts:6:30" },
  cart: { failed: "AssertionError: expected 0 to be 1 // Object.is equality\n    at test/cart.test.ts:5:27" },
  boom: { failed: "Error: boom\n    at discounted (src/price.ts:2:9)" },
} as const;

export const REPORT_ROOT = ["--report-root", "/w"];

export const PROBES = (extra = "") => `version: 0
probes:
  - id: ${PROBE}
    rule: INV-01
    violation: |
      In src/price.ts, make \`discounted\` return \`price - off\` instead of
      \`Math.max(0, price - off)\`. Nothing else changes.
    revert: Revert the probe commit.
${extra}`;

// ---------------------------------------------------------------------------------------------
// The same example in pytest, reported as JUnit XML.
// ---------------------------------------------------------------------------------------------

export const PY_PRICE_TEST = "tests/test_price.py::test_discount_never_below_zero";
export const PY_CART_TEST = "tests/test_cart.py::test_cart_total_non_negative";

export const PY_CASE_1 = {
  "invariants.yaml": REGISTRY,
  "src/price.py": "def discounted(price, off):\n    return max(0, price - off)\n",
  "tests/test_price.py": 'import pytest\nfrom src.price import discounted\n\n\n@pytest.mark.invariant("INV-01")\ndef test_discount_never_below_zero():\n    assert discounted(1, 5) == 0\n',
  "tests/test_cart.py": 'import pytest\nfrom src.price import discounted\n\n\n@pytest.mark.invariant("INV-01")\ndef test_cart_total_non_negative():\n    assert discounted(1, 2) + discounted(3, 2) == 1\n',
};
export const PY_PRICE_VIOLATION = { "src/price.py": "def discounted(price, off):\n    return price - off\n" };

/** A pytest JUnit report of both Python tests; `violation`: both failed on their assertion. */
export function pytestReport(violation: boolean): string {
  const testcase = (module: string, name: string, message: string) => violation
    ? `  <testcase classname="tests.${module}" name="${name}" time="0.001"><failure message="${message}">def ${name}():
&gt;       ${message}
E       AssertionError</failure></testcase>`
    : `  <testcase classname="tests.${module}" name="${name}" time="0.001"/>`;
  return `<?xml version="1.0" encoding="utf-8"?>
<testsuites><testsuite name="pytest" errors="0" failures="${violation ? 2 : 0}" skipped="0" tests="2" time="0.01" timestamp="2026-12-17T11:00:00.000000+00:00" hostname="h">
${testcase("test_price", "test_discount_never_below_zero", "assert -4 == 0")}
${testcase("test_cart", "test_cart_total_non_negative", "assert 0 == 1")}
</testsuite></testsuites>
`;
}

/** The spec's *Vocabulary* table: these words are never used for a probe run, an edited test or a later probe run. */
export const NEVER = [/\bregression/i, /\bfault/i, /\bbugs?\b/i, /failure of the product/i, /\bverified\b/i, /\battest/i, /\bcertifi/i,
  /\bproven\b/i, /\bweakened\b/i, /protection lost/i, /\bbroken\b/i, /violation reproduced/i];
