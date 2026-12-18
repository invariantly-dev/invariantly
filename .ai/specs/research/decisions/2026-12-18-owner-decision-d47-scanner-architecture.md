# Owner decision on the test scanner's architecture — 2026-12-18 (D47)

- Date, owner: 2026-12-18, project owner, written instruction. Recorded as given; no further questions were asked.
- Context: 0.0.23 (#224, PR #226) and its open follow-up #225 extended the JavaScript/TypeScript scan of `check` with more reading of language structure (test callbacks, functions called at once, wrappers). The owner decides where this line of work stops and how a replacement is judged.
- Brief row: D47 in `.ai/specs/product-brief.md` (*Decisions*).

## D47 — Stop developing our own JavaScript/TypeScript grammar; freeze the scanner and compare alternatives after the first pilot loop

1. **Architecture.** The project stops developing its own JavaScript/TypeScript grammar as the target architecture. The current scanner stays the production scanner until an alternative has been verified.
2. **Maintenance rule for the current scanner.** Allowed fixes are: false evidence that a rule is protected, loss of correct links, significant regressions, problems blocking a real pilot, and security. No new elaborate heuristics that interpret language semantics. A fix that needs a significant extension of the parser goes to the owner for a separate decision.
3. **Bounded experiment after the first pilot loop.** After the first pilot loop, a bounded experiment compares three variants:
   - (A) an AST parser as an integral part of the CLI;
   - (B) an AST parser as an optional adapter or a separate package;
   - (C) the current frozen scanner supplemented with information from test runners.

   First candidate for the AST variants: the TypeScript Compiler API; the choice of technology stays open. The experiment measures: correctly recognised tests, false links, lost correct links, ambiguous cases, agreement with real runner reports, run time and memory, install size, number and nature of new dependencies, offline installation (#44), supply-chain security, dual-use requirements, expected maintenance cost. No production migration and no new mandatory CLI dependency is approved. Implementation of a new parser has not started and must not start before that experiment is commissioned.
4. **Invariants of the architecture.**
   - Plain `check` stays deterministic and local and does not execute the examined code.
   - Rule verification needs no AI.
   - Producing data with a runner stays a separate, deliberate operation.
   - Missing evidence never raises the level of trust.
   - Ambiguity is visible to the user.
   - A test's declaration, its execution and its effectiveness stay separate pieces of information.
   - A migration must not worsen offline use or weaken existing security boundaries.
   - Two competing production parsers are not kept indefinitely.
5. **Overriding product principle** (the criterion for judging future technical proposals, whoever makes them): "Invariantly is responsible for the trustworthiness of the evidence that product rules are protected. It uses existing test tools as sources of knowledge about tests and their execution. Every limitation of the available evidence must be visible to the user."
6. **Definition of success.** The adopted definition of success (D42) stays in force; any technology migration is subordinate to it. Current priority: the first pilot loop.

- Status: active.
- Review by: when the first pilot loop is done (the experiment in point 3 may then be commissioned).
- Required path to change: owner approves a superseding row.

## Comparison set for the experiment (point 3)

Cases recorded on 2026-12-18 with our own minimal examples, to be measured by every variant:

- the helper call in a test callback with a return type, a false link (issue #228);
- the test registered in a function called at once in a test's arguments, linked by the scan but reported at file level by the runner (issue #229);
- the test registered in a callback that an intermediate function calls during collection, a link lost in 0.0.23 (issue #230);
- the local helper named like a runner function, called outside any test's callback (#225).
