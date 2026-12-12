# Vitest report fixtures

Generated with `vitest/5.1.2 linux-arm64 node-v22.23.5` and pnpm
`10.28.0`, using the workspace lockfile and the offline pnpm store.

Run these commands from the repository root in Bash. The fixed temporary
directory must be free. Copying the installed pnpm dependency tree there keeps
absolute paths in the raw JSON failure stacks under the synthetic directory.

```bash
timeout 120 pnpm install --offline --frozen-lockfile
timeout 15 pnpm --filter @invariantly/cli exec vitest --version
set -eu
fixtures="$PWD/packages/cli/test/fixtures/reports/vitest"
scratch=/tmp/invariantly-vitest-report-fixtures
mkdir "$scratch"
trap 'rm -r -- "$scratch"' EXIT
mkdir -p "$scratch/workspace/packages/cli"
cp -a node_modules "$scratch/workspace/node_modules"
cp -a packages/cli/node_modules "$scratch/workspace/packages/cli/node_modules"
cli="$scratch/workspace/packages/cli"
unset CI
export NO_COLOR=1

for root in "$scratch/primary" "$scratch/alternate"; do
  mkdir -p "$root/tests"
  ln -s "$cli/node_modules" "$root/node_modules"
  cp "$fixtures/project/vitest.config.mjs.template" "$root/vitest.config.mjs"
  for template in "$fixtures"/project/tests/*.template; do
    filename=${template##*/}
    cp "$template" "$root/tests/${filename%.template}"
  done
done

run_report() {
  local root=$1 reporter=$2 output=$3 expected=$4 status=0
  shift 4
  (
    cd "$root"
    timeout 60 "$cli/node_modules/.bin/vitest" run --reporter="$reporter" \
      --outputFile="$fixtures/$output" "$@"
  ) || status=$?
  printf '%s: exit %s (expected %s)\n' "$output" "$status" "$expected"
  test "$status" -eq "$expected"
}

run_report "$scratch/primary" json full.json 1
run_report "$scratch/primary" junit full.xml 1
run_report "$scratch/primary" json shard-1-of-2.json 1 --shard=1/2
run_report "$scratch/primary" json shard-2-of-2.json 0 --shard=2/2
run_report "$scratch/alternate" json alternate-root.json 1
```

| Report | Exit | Contents |
| --- | ---: | --- |
| `full.json` | 1 | Eight cases in two files with absolute paths under `/tmp/invariantly-vitest-report-fixtures/primary`. |
| `full.xml` | 1 | The same eight cases. Vitest uses relative paths in `classname` and emits todo as `<skipped/>`. |
| `shard-1-of-2.json` | 1 | Six cases from `tests/included-outcomes.test.js`, including the deliberate failure. |
| `shard-2-of-2.json` | 0 | Both passing cases from `tests/included-parameters.test.js`. |
| `alternate-root.json` | 1 | The full case set under `/tmp/invariantly-vitest-report-fixtures/alternate`, suitable for `--report-root`. |

The templates cover a pass and a failure in nested suites, explicit skip, todo,
`skipIf(condition)`, `ctx.skip()`, and two expanded `test.each` cases.
The config's `include` leaves `tests/excluded.test.js` out of every report.
The `.template` suffix keeps the inputs outside normal Vitest discovery.
Reports are committed as emitted. Durations, timestamps, hostname, and test
ordering can vary on regeneration.
