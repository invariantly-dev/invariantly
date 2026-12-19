# D47 point 3: scanner comparison set, current scanner

[DATA] 2026-12-19. The current scanner (`check` of `main` after #233, CLI 0.0.23 plus unreleased fixes) over the comparison set in `packages/cli/test/scanner-corpus/`. Numbers only. Every case is the corpus's own minimal code. Classes and counting rules are defined in `packages/cli/test/scanner-corpus/README.md`; the unit is one (test file, test name, rule) triple.

Reproduce: `pnpm --filter @invariantly/cli exec vitest run test/scanner-corpus.test.ts` (also part of `pnpm test`; no build needed). The test prints the block below and fails when it differs from this note.

Runner data: vitest 5.1.2 lists for 13 cases (`runner-vitest.json`, produced by `collect-vitest.mjs`); not collected for 3 cases (Playwright and pytest are not dependencies of this repository).

```text
Cases: 16
correct links: 53
false links: 8
lost links: 5
ambiguous: 4
uncertain: 4
Known deviations: 17
- #229 function-called-at-once-in-test-arguments: false INV-01 test/a.test.ts::outer > [INV-01] inner
- #229 function-called-at-once-in-test-arguments: lost INV-01 test/a.test.ts::[INV-01] inner
- #232 helper-in-callback-unread-return-type: false INV-01 test/predicate.test.ts::unrelated > [INV-01] fake
- #232 helper-in-callback-unread-return-type: false INV-02 test/asserts.test.ts::unrelated > [INV-02] fake
- #232 helper-in-callback-unread-return-type: false INV-03 test/conditional.test.ts::unrelated > [INV-03] fake
- #232 helper-in-callback-unread-return-type: false INV-04 test/template.test.ts::unrelated > [INV-04] fake
- #232 helper-in-callback-unread-return-type: lost INV-05 test/called-at-once.test.ts::[INV-05] inner
- #225 helper-outside-test-callback: false INV-01 test/a.test.ts::[INV-01] top
- #225 helper-outside-test-callback: false INV-01 test/a.test.ts::s > [INV-01] in suite
- #225 local-function-shadows-runner-name: false INV-01 test/a.test.ts::disabled group > [INV-01] never registered
- no issue (documented limit) parametrised: ambiguous INV-05 test/a.test.ts::[INV-05] loop 1
- no issue (documented limit) parametrised: ambiguous INV-05 test/a.test.ts::[INV-05] loop 2
- no issue (documented limit) parametrised: ambiguous INV-06 test/a.test.ts::[INV-06] template fixed
- no issue (documented limit) parametrised: ambiguous INV-07 test/a.test.ts::[INV-07] plain template
- #237 playwright-describe-step-extend: lost INV-04 tests/cart.spec.ts::[INV-04] on the base function
- #237 vitest-describe-and-extend: lost INV-03 test/a.test.ts::plain > [INV-03] on the base function
- #230 wrapper-calls-callback-during-collection: lost INV-01 test/a.test.ts::[INV-01] inner

     95|     console.log(`Scanner comparison set, current scanner:\n${text}`);
     96|     expect(readFileSync(note, "utf8"), `update ${relative(repoRoot, no…
       |                                                                                                             ^
     97|   });
     98| });
```

Case A (#228 reproduction, `a-helper-in-callback-with-return-type`): correct since #233, no deviation. #237 was filed from this set (aliased runner import, lost link).
