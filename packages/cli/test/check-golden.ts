import { spawnSync } from "node:child_process";
import { expect } from "vitest";
import { fileURLToPath } from "node:url";

const bin = fileURLToPath(new URL("../dist/index.js", import.meta.url));

/** Keep the complete CLI streams and exit code, normalizing only fixture directory names. */
export function expectCheckGolden(args: string[], directory: string, cwd = directory): void {
  expect([[], ["--json"]].map((flags) => {
    const run = spawnSync(process.execPath, [bin, "check", ...args, ...flags], {
      cwd,
      encoding: "utf8",
      timeout: 10_000,
    });
    if (run.error) throw run.error;
    return {
      status: run.status,
      stdout: run.stdout.replaceAll(directory, "<fixture>"),
      stderr: run.stderr.replaceAll(directory, "<fixture>"),
    };
  })).toMatchSnapshot();
}
