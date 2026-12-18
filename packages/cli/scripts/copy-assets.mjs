// Files whose source of truth lives at the repo root; the package ships copies.
import { copyFileSync, mkdirSync, readdirSync, rmSync } from "node:fs";

const root = new URL("../../../", import.meta.url);
const pkg = new URL("../", import.meta.url);

mkdirSync(new URL("schema/", pkg), { recursive: true });
for (const file of ["invariants.v0.schema.json", "invariants-probes.v0.schema.json"]) {
  copyFileSync(new URL(`schema/${file}`, root), new URL(`schema/${file}`, pkg));
}
for (const file of ["README.md", "LICENSE", "NOTICE"]) {
  copyFileSync(new URL(file, root), new URL(file, pkg));
}

// The versioned agent prompts live in packages/cli/prompts/; `dist/` is in `files`, so they ship from there.
rmSync(new URL("dist/prompts/", pkg), { recursive: true, force: true });
mkdirSync(new URL("dist/prompts/", pkg), { recursive: true });
for (const file of readdirSync(new URL("prompts/", pkg)).filter((name) => name.endsWith(".md"))) {
  copyFileSync(new URL(`prompts/${file}`, pkg), new URL(`dist/prompts/${file}`, pkg));
}
