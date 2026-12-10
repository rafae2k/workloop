# Testing

This file helps with decisions about what a test should assert, what to replace with a test double, where to start a new feature and how to check that tests catch real bugs. All sources were opened and checked on 2026-12-10; the summaries are paraphrases.

## A test that does not change when the code inside changes

- **Source**: Erik Kuefler (ed. Tom Manshreck), "Unit Testing", ch. 12 of _Software Engineering at Google_, <https://abseil.io/resources/swe-book/html/ch12.html>, checked on 2026-12-10.
- **What it teaches**: the ideal test changes only when the requirement changes. Pure refactoring, a new feature and a bug fix should not force edits to old tests. If they do, the test looks at the inside of the code or is at the wrong level of abstraction.
- **When to use**: when deciding what a new test asserts (a row written to the database, the body sent to the vendor, not the order of internal calls) and when reviewing a test that breaks in a refactoring with no bug.
- **When not to use**: the chapter's ratio of about 80% unit tests and 20% larger-scope tests. If your default is a real database at the seam, do not copy the ratio.

## Test double: the closer to the real thing, the more it is worth

- **Source**: Andrew Trenk and Dillon Bly, "Test Doubles", ch. 13 of _Software Engineering at Google_, <https://abseil.io/resources/swe-book/html/ch13.html>, checked on 2026-12-10.
- **What it teaches**: a double makes the test fast and free of flakiness, but it has a cost. The code must be testable, not every case fits, and the test loses value when the double drifts from real behavior (fidelity). Google overused mocking frameworks, the tests were laborious and found few bugs, and it now prefers the real implementation when possible, complementing the tests that use doubles with larger-scope tests.
- **When to use**: a fake of a vendor (ERP, carrier, gateway), only for what is outside your control, with its own behavior (it stores what it receives and answers the way the vendor answers).
- **When not to use**: a fake of something that already runs for real in the test environment (database, key-value store), or a fake that returns "the contract we wished for".

## Mock only at the border other systems observe

- **Source**: Vladimir Khorikov, "When to Mock", Enterprise Craftsmanship, 2020-04-15, <https://enterprisecraftsmanship.com/posts/when-to-mock/>, checked on 2026-12-10.
- **What it teaches**: the conversation between classes of your own app is an implementation detail. The conversation with an external system that others observe (email, queue) is observable behavior and is worth locking down with a mock. A database that only the app accesses is part of the app and the real one is used. A mock is for commands (effects); a query receives a stub with a ready answer.
- **When to use**: a rule such as "mock only outbound HTTP": real database, a stub of the outbound HTTP call to the vendor, and the assertion on the body that was sent.
- **When not to use**: the reasoning depends on the database being accessed only by your application. If another system starts reading or writing the database directly, the calculation changes (conclusion drawn from the text's definition, not stated by the source).

## Start with the test that crosses the system

- **Source**: Steve Freeman and Nat Pryce, _Growing Object-Oriented Software, Guided by Tests_, official table of contents <https://growing-object-oriented-software.com/toc.html> and the chapter 4 preview at the publisher <https://www.oreilly.com/library/view/growing-object-oriented-software/9780321574442/ch04.html>, checked on 2026-12-10.
- **What it teaches**: before the first feature, build the "walking skeleton": the thinnest slice that builds, starts and tests end to end, automatically. The acceptance test runs end to end, so it requires the build, deploy and test cycle to be ready before you see the first test fail. After that, each feature starts with an acceptance test (the table of contents lists "Start Each Feature with an Acceptance Test").
- **When to use**: a new asynchronous flow (webhook, queue, workflow, database): write first the test that crosses everything with a real database and a fake vendor, and only then the parts.
- **When not to use**: a small, already understood change, where a full-flow test is excessive. The book also uses mocks of internal collaborators to guide design; that part goes against the Khorikov entry above.

## Mutation testing: coverage shows it ran, not that anyone checked

- **Source**: Goran Petrović and Marko Ivanković, "State of Mutation Testing at Google" (ICSE-SEIP 2018), <https://research.google/pubs/state-of-mutation-testing-at-google/>; and Stryker, "Supported mutators", <https://stryker-mutator.io/docs/mutation-testing-elements/supported-mutators/>, checked on 2026-12-10.
- **What it teaches**: mutation testing plants small faults in the code and measures whether the tests catch them. Running everything is expensive. Google reduces the cost with a diff-based approach: few mutants, none on uncovered lines or on "arid" ones (of little interest), and the result shows up in code review. Stryker lists its mutators (swap `+` for `-`, empty a block, flip `true`).
- **When to use**: after writing a test for a service or a workflow step, to prove it fails with a real bug, on rules that move money or trigger dispatch.
- **When not to use**: as a repository-wide number target, or by loosening the threshold until it passes. Google applies it to reviewed changes, not to everything.

## Not checked

- Ch. 11 of _Software Engineering at Google_: only the opening was read, and it is not cited.
- _Unit Testing Principles, Practices, and Patterns_ by Khorikov: only the author's article above was used.
- The book by Freeman and Pryce: only the official table of contents and the publisher's chapter 4 preview were read, not the chapters.
- Stryker's documentation of its `incremental` mode.
- The Google paper (full PDF): only the summary on the research page was read.
