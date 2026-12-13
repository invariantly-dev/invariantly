import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { mergeDrafts, type Draft } from "../dist/merge.js";

// INV-24: apply writes only a result whose every existing value is unchanged. The final comparison of
// `mergeDrafts` ("result-changed") cannot be reached through real input (anchors, aliases, tags,
// merge keys, special characters and YAML 1.1 values were tried: the schema or the round trip
// holds), so the test uses the documented `afterBuild` seam to alter the built text, keeping it a valid registry.

const pkgDir = realpathSync(fileURLToPath(new URL("..", import.meta.url)));
const schema = JSON.parse(readFileSync(join(pkgDir, "schema", "invariants.v0.schema.json"), "utf8")) as object;

const REGISTRY = `version: 0
rules:
  - id: INV-01
    statement: "An order is never shipped before it is paid."
    source: README
    rationale: Money.
`;
const draft: Draft = { kind: "rules", label: "d.yaml", data: { version: 0, rules: [{ id: "INV-02", statement: "Orders are audited.", source: "README", rationale: "Trust." }] } };

describe("mergeDrafts result-changed", () => {
  it("[INV-24] refuses a merged registry that changes more than the appended entries, though it is still valid", () => {
    const untouched = mergeDrafts({ registry: REGISTRY, schema, drafts: [draft] });
    expect(untouched.ok).toBe(true);

    const result = mergeDrafts({ registry: REGISTRY, schema, drafts: [draft], afterBuild: (text) => text.replace("rationale: Money.", "rationale: Cash.") });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problems.map((p) => p.code)).toEqual(["result-changed"]);
    expect(result.problems[0]!.message).toContain("more than the appended rules and tests entries");
  });
});
