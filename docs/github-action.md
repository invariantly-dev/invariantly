# Run it in GitHub Actions

> **Not in a release tag yet.** No `vX.Y.Z` tag of this repository contains `action.yml` yet; until the first one, reference the Action by a commit SHA on `main`. The Action runs the CLI version in its own `packages/cli/package.json` (today `@invariantly/cli@0.0.8`, which has `--base`).

This repository ships a composite GitHub Action at its root. One step after `actions/checkout` runs `invariantly check --base <the PR's base commit>` with a pinned `@invariantly/cli`:

```yaml
on: pull_request
permissions:
  contents: read
jobs:
  invariants:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: invariantly-dev/invariantly@<full commit SHA>   # vX.Y.Z — recommended: pin the SHA of a release tag
        # with:
        #   file: invariants.yaml
```

- **`fetch-depth: 0` is required.** `--base` needs the PR's base commit and the merge base in the checkout. The default shallow checkout lacks them, and the job then fails with exit `2` and a hint to set `fetch-depth: 0` on `actions/checkout`.
- **Coverage gates the job.** The job fails when `check` exits `1` (invalid registry, a rule without an active test, an unknown marker, a broken registry link) or `2` (usage or file error, missing history, install failure, unexpected CLI output). The job summary lists the untested rules, unknown markers, broken registry links (`link-not-found`, `link-ambiguous`) and warnings.
- **A contract change is advisory.** If the PR changes a promise, the summary shows a "Contract change (advisory — does not fail this job)" section with one line per reason. It never fails the job and the Action applies no label.
- **Versions and pinning.** Action releases are tagged `vX.Y.Z`, and tag `vX.Y.Z` runs `@invariantly/cli@X.Y.Z` (the version in that tag's `packages/cli/package.json`). The `cli-vX.Y.Z` tags mark npm publishes of the CLI and are not Action references. There is no moving major tag (such as `v0`) before 1.0. **Recommended:** pin the full commit SHA of a `vX.Y.Z` tag, with the tag in a comment, since tags can move and the job downloads `@invariantly/cli` from npm at run time (install scripts disabled).
- **Minimal trust.** The Action needs only `contents: read`. It reads no token and no secret, drops credential-looking variables (`*TOKEN*`, `*SECRET*`, `*_AUTH*`, …) from the environment it gives npm and the CLI, and makes no AI call. Because credential-like variables are removed before npm runs, authenticated or private npm mirrors are not supported. It pins `@invariantly/cli` exactly; the CLI's own dependencies resolve within their semver ranges at run time.
- **Events.** Use `pull_request`. `pull_request_target` is unsupported and exits `2`: its default checkout is the base branch, so it would check the wrong code. On `push` and `workflow_dispatch` the Action runs coverage only, and the summary says the contract change was not evaluated.
- **Input.** `file` (default `invariants.yaml`) is the registry path relative to the workspace. There are no outputs.
- **Runners.** The Action is tested on ubuntu-latest only.
