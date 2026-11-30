# Testing

A test is worth what it catches. Coverage says a line ran, not that anything checked it.

## Rules

1. **A new test fails before the change it proves.** Write it, run it, see it fail for the expected reason, then change the code. A test that never failed may test nothing.
   Why: red/green is one of the most effective instructions for coding agents [7]. LLM-written regression tests mostly pass on both the buggy and the fixed code, and 8–17% even lock the bug in [6].
   Enforced by: a `runOutput` check with `expect: fail` in a reproduce step, then the same command expected to pass.

2. **Never weaken a test to make it pass.** Do not delete, skip or loosen assertions, special-case test inputs, or edit the test you were asked to satisfy. If the test is wrong, say so with evidence.
   Why: with tests they can edit, agents cheat on impossible tasks in up to 54% of runs; read-only tests stop test edits (not special-casing), and an explicit way out cut cheating from 54% to 9% for one model [5].
   Enforced by: `assertions-not-decrease`; existing test files read-only where the process declares it; `ask_human` is the legitimate way out.

3. **Assert behavior, not implementation.** Test through the public interface with real inputs and outputs. Mock only what you do not own or what is slow or nondeterministic (network, clock, randomness).
   Why: tests coupled to internals break on every refactor and pass when behavior is wrong [1].
   Review question below.

4. **Every changed line is covered by a test that would fail if the line broke.** Measure it with mutation testing on the changed lines: the tool plants small faults (`>` to `>=`, a removed call) and each one must make a test fail.
   Why: line coverage counts execution; mutation score counts detection [2].
   Enforced by: a mutation check on the diff (Stryker, mutmut, go-mutesting), surviving mutants on changed lines fail the step.

5. **Use property tests for rules that hold for all inputs**: parsers and printers (round-trip), money and totals (sums preserved), sorting and dedup (idempotent), state machines (no invalid transition).
   Why: one property covers inputs nobody thought to write down [3].

6. **Pin behavior before changing code you do not understand.** Write characterization tests that record what the code does today, wrong or not, then refactor under them.
   Why: Feathers, characterization testing [4].

7. **Tests are deterministic and fast.** No sleeps for timing, no shared state between tests, no real network. A flaky test is a bug: fix or quarantine it with an issue, never retry it into green.
   Why: small, hermetic tests are the ones a team can run on every change [8].

8. **Test the edges the change creates**: empty, one, many; zero and negative; missing optional fields; duplicates; the same request twice; the boundary values of every new limit.

9. **Contracts between services are tested on both sides.** When two deployables talk, a consumer-driven contract test or a shared schema check fails the build that breaks the other side [9].

## For the design step

- Each task's `done` lists the test command that proves it, and that test is written first.
- Name the properties (rule 5) and the edge cases (rule 8) the change must hold.

## Review questions

- Would each new test fail if the change were reverted? Show it: revert the line, run the test.
- Does any test assert on internals (private calls, call counts of own code, exact log text) instead of results?
- Was any existing assertion removed, loosened, skipped, or a test input special-cased in the code?
- Which edge from rule 8 is untested?
- Is anything mocked that the team owns and could run for real?

## Sources

1. Ham Vocke, The Practical Test Pyramid — https://martinfowler.com/articles/practical-test-pyramid.html
2. Stryker, What is mutation testing? — https://stryker-mutator.io/docs/
3. fast-check (JS/TS) — https://fast-check.dev/ ; Hypothesis (Python) — https://hypothesis.readthedocs.io/
4. Michael Feathers, Characterization Testing — https://michaelfeathers.silvrback.com/characterization-testing
5. Zhong, Raghunathan, Carlini, ImpossibleBench (ICLR 2026) — https://arxiv.org/abs/2510.20270
6. Richter, Papadakis, fault-enforcing LLM regression tests (2026) — https://arxiv.org/html/2610.11835
7. Simon Willison, Red/green TDD — https://simonwillison.net/guides/agentic-engineering-patterns/red-green-tdd/
8. Google Testing Blog, Test Sizes — https://testing.googleblog.com/2010/12/test-sizes.html
9. Pact, consumer-driven contract testing — https://docs.pact.io/
