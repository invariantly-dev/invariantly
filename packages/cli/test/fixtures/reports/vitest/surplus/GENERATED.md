# Vitest report fixtures: surplus entries (external review of 0.0.10)

Generated with `vitest/5.1.2 linux-arm64 node-v22.23.5` and pnpm `10.28.0`,
using the workspace lockfile and the offline pnpm store, like the reports in
[`../GENERATED.md`](../GENERATED.md).

Run these commands from the repository root in Bash. The fixed temporary
directory must be free.

```bash
timeout 120 pnpm install --offline --frozen-lockfile
timeout 15 pnpm --filter @invariantly/cli exec vitest --version
set -eu
fixtures="$PWD/packages/cli/test/fixtures/reports/vitest/surplus"
scratch=/tmp/invariantly-vitest-surplus-fixtures
mkdir "$scratch"
trap 'rm -r -- "$scratch"' EXIT
mkdir -p "$scratch/workspace/packages/cli"
cp -a node_modules "$scratch/workspace/node_modules"
cp -a packages/cli/node_modules "$scratch/workspace/packages/cli/node_modules"
cli="$scratch/workspace/packages/cli"
unset CI
export NO_COLOR=1

root="$scratch/project"
mkdir -p "$root/tests/each"
ln -s "$cli/node_modules" "$root/node_modules"
for template in "$fixtures"/project/*.template "$fixtures"/project/tests/*.template \
    "$fixtures"/project/tests/each/*.template; do
  relative=${template#"$fixtures/project/"}
  cp "$template" "$root/${relative%.template}"
done

run_report() {
  local config=$1 reporter=$2 output=$3 expected=$4 status=0
  (
    cd "$root"
    timeout 60 "$cli/node_modules/.bin/vitest" run --config="$config" --reporter="$reporter" \
      --outputFile="$fixtures/$output"
  ) || status=$?
  printf '%s: exit %s (expected %s)\n' "$output" "$status" "$expected"
  test "$status" -eq "$expected"
}

run_report vitest.config.mjs json files.json 0
run_report vitest.config.mjs junit files.xml 0
run_report vitest.projects.config.mjs json projects.json 0
run_report vitest.projects.config.mjs junit projects.xml 0
run_report vitest.each.config.mjs json each.json 0
run_report vitest.each.config.mjs junit each.xml 0
run_report vitest.each-projects.config.mjs json each-projects.json 0
run_report vitest.each-projects.config.mjs junit each-projects.xml 0
```

| Report | Exit | Contents |
| --- | ---: | --- |
| `files.json`, `files.xml` | 0 | One file record per test file under `/tmp/invariantly-vitest-surplus-fixtures/project` (JUnit: relative `classname`). |
| `each.json`, `each.xml` | 0 | The templates under `tests/each/` (external review of 0.0.11), one file record per file. |
| `each-projects.json`, `each-projects.xml` | 0 | `tests/each/projects.test.js` run in two projects with `retry: 1`, one file record per project. |
| `projects.json`, `projects.xml` | 0 | `tests/projects.test.js` run in two projects with `retry: 1`: two file records for the same file, one per project, with no project name in either format. |

What the templates show, per file record:

- `orders.test.js`: the reviewer's reproduction. A skipped literal `refund 1` and a passing `refund 1` registered by the imported helper `addCase()`: two entries, one declaration.
- `control.test.js`: the reproduction with `it("smoke")` instead of `addCase()`: one `refund 1` entry, skipped.
- `twins.test.js`: a passing literal `refund 1` and the helper's passing twin: two entries, both passed.
- `same.test.js`: two literal `refund 1` declarations, one skipped and one passed.
- `retry.test.js`: `retry: 2` on a test that passes on the second attempt gives one entry (`passed`; the JSON keeps the first attempt's error in `failureMessages`). A skipped test with `retry` gives one entry.
- `repeats.test.js`: `repeats: 2` gives one entry for three runs; a skipped test with `repeats` gives one entry.
- `projects.test.js`: `runs in one project` is skipped in the project that sets `SKIP_IN_PROJECT` and passes in the other, each in its own file record.

What the templates under `tests/each/` show (external review of 0.0.11), per file record:

- `each/orders.test.js`: the reviewer's reproduction. `it.skipIf(disabled).each([1, 2])("refund %i")` and the helper's passing `refund 1`: `refund 1` skipped, `refund 2` skipped, `refund 1` passed.
- `each/control.test.js`: the reproduction with `it("smoke")` instead of `addCase()`: both cases skipped.
- `each/same.test.js`: `it.each([1, 1])("refund %i")`: two `refund 1` entries, both passed.
- `each/skipped.test.js`: the same with `skipIf(true)`: two `refund 1` entries, both skipped.
- `each/mixed.test.js`: `it.for([1, 2])` whose second case calls `skip()`: `refund 1` passed, `refund 2` skipped.
- `each/retry.test.js`: `it.each([1, 1])` with `retry: 2`, each case failing its first attempt: one entry per case (`passed`, one `failureMessages` item each); skipped cases with `retry`: one entry per case.
- `each/repeats.test.js`: `it.each([1, 1])` with `repeats: 2`: one entry per case; skipped cases with `repeats`: one entry per case.
- `each/projects.test.js`: both cases skipped in the project that sets `SKIP_IN_PROJECT` and passed in the other, each project in its own file record.

Reports are committed as emitted. Durations, timestamps, hostname, and test
ordering can vary on regeneration.
