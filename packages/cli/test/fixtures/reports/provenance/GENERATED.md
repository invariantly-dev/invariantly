# Provenance fixtures

Synthetic reports for `check-provenance.test.ts`, written by hand in the shape of vitest 5.1.2's `json` and `junit`
reporters (see `../vitest/GENERATED.md` for real output). They reproduce the *Measured* scenario of
`.ai/specs/2026-12-14-report-provenance.md` in a two-commit project built by the test:

- `A.json`, `A.xml`: commit A, where `test/refund.test.ts` holds `it("[INV-01] pays a refund at most once", …)`;
  the test passed; report start `2026-12-14T14:10:10.522Z`.
- `B.json`, `B.xml`: commit B, where the same test is `it.skipIf(!process.env.REFUND_DB)(…)`, a runtime skip the
  static scan cannot see; the test was skipped; report start `2026-12-14T14:11:09.614Z`.

The test commits A at `2026-12-14T09:59:16Z`, B at `2026-12-14T14:11:05Z` and a docs-only commit C at
`2026-12-14T14:12:06Z`, as in the measurement. Host names are `runner`.
