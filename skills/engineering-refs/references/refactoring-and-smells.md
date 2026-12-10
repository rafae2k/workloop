# Refactoring and code smells

This file helps with decisions about changing code that already exists: what to look at first, how to slice the change, how to pin current behavior and how to migrate without a rewrite. Each entry is an open source read and checked on 2026-12-10.

## Code smell and the smell table (Fowler, refactoring.guru)

- **Source**: Martin Fowler, [Code Smell](https://martinfowler.com/bliki/CodeSmell.html), and the smell catalog at refactoring.guru ([Large Class](https://refactoring.guru/smells/large-class), [Divergent Change](https://refactoring.guru/smells/divergent-change), [Shotgun Surgery](https://refactoring.guru/smells/shotgun-surgery), [Primitive Obsession](https://refactoring.guru/smells/primitive-obsession), [Duplicate Code](https://refactoring.guru/smells/duplicate-code), [Dead Code](https://refactoring.guru/smells/dead-code), [Feature Envy](https://refactoring.guru/smells/feature-envy), [Long Method](https://refactoring.guru/smells/long-method)), checked on 2026-12-10.
- **What it teaches**: a smell is a quick-to-spot signal that often points to a deeper problem, but it is not a defect by itself. The work is to look at what is underneath and only then choose the refactoring.
- **When to use**: as a reading list before opening a refactor. The command finds the candidate; the decision is human.
- **When not to use**: never treat the number from a command as a verdict. A large file of generated data or table declarations can be right.

The table below pairs each smell with a way to find candidates and the movement that fixes it. Where no generic command exists, the column says "review".

| Smell                              | Detection                                    | Movement that fixes it                                            |
| ---------------------------------- | -------------------------------------------- | ----------------------------------------------------------------- |
| God file / Large Class             | A, then B                                    | Extract Class or Extract Function by responsibility, in slices    |
| Divergent Change                   | B and the file's log                         | Extract Class, Split Phase                                        |
| Shotgun Surgery                    | F                                            | Move Function to a single owner; factory function                 |
| Primitive Obsession                | review                                       | Replace Primitive with Object (a branded type in a shared module) |
| Duplicate Code                     | G                                            | Extract Function into one shared place                            |
| Dead Code                          | a dead-code detector (not run for this file) | Delete; version control keeps it                                  |
| Silent catch                       | D                                            | Rethrow, or log the error with an identifier                      |
| Service imports a concrete adapter | E                                            | Move the translation into the adapter; depend on the port         |
| Feature Envy, Long Method          | review                                       | Move Function, Extract Function                                   |

Generic commands used in the table, to adapt to the repository layout:

```bash
# A: production files over 800 lines (exclude tests, generated code, migrations, build output)
find . -path '*/node_modules' -prune -o -type f -name '*.ts' ! -name '*.test.*' ! -name '*.d.ts' -print0 | xargs -0 wc -l | awk '$1>800 && $2!="total"' | sort -rn
# B: most changed files in 90 days
git log --since=90.days --format= --name-only | grep -v '\.test\.' | sort | uniq -c | sort -rn | head
# D: empty catch
grep -rnE "catch *(\([a-z]+\))? *\{ *\}|\.catch\(\(\) => *\{ *\}\)" src --include=*.ts | grep -v "\.test\."
# E: services or engine importing from the adapters directory
grep -rn "from \"[./]*/adapters/" src/services src/engine --include=*.ts | grep -v "\.test\."
# F: the same adapter built by hand in several places
grep -rn "new <AdapterName>" src --include=*.ts | grep -v "\.test\."
# G: copied generic error message
grep -rn "err instanceof Error ? err.message : String(err)" src --include=*.ts | grep -v "\.test\."
```

## Large Class applied to a huge file (refactoring.guru)

- **Source**: refactoring.guru, [Large Class](https://refactoring.guru/smells/large-class), checked on 2026-12-10.
- **What it teaches**: the block grows because it is easier to put new code where similar code already is. The way out is to separate what has its own role (Extract Class) and leave each part with few reasons to change.
- **When to use**: a file that is in the list from command A and also ranks high in command B. Split by reason to change, one slice per `refactor:` commit, with a characterization test first (see the characterization tests entry).
- **When not to use**: do not split only to lower the line count. Ousterhout reminds us that depth matters more than size (see the deep modules entry in code-design.md). Generated data files are already out of command A; a large declarations file inside it needs judgment before touching.

## Extract Function and Split Phase (Fowler, refactoring.com)

- **Source**: Martin Fowler, [Extract Function](https://refactoring.com/catalog/extractFunction.html) and [Split Phase](https://refactoring.com/catalog/splitPhase.html), in the catalog of _Refactoring_ (2nd edition), checked on 2026-12-10.
- **What it teaches**: Extract Function moves a fragment into a function whose name says what it does. Split Phase separates the work into two stages, one that reads and converts the input and one that computes, linked by an intermediate record.
- **When to use**: a workflow step that mixes a database read, a rule and a vendor call. The rule becomes a pure function in a shared rules module; the call stays in the adapter.
- **When not to use**: do not extract a one-line function that only renames the previous one; it removes depth (see Ousterhout).

## Replace Primitive with Object (Fowler, refactoring.com)

- **Source**: Martin Fowler, [Replace Primitive with Object](https://refactoring.com/catalog/replacePrimitiveWithObject.html), and refactoring.guru, [Primitive Obsession](https://refactoring.guru/smells/primitive-obsession), checked on 2026-12-10.
- **What it teaches**: when a simple value gains rules (compare, validate, format), it deserves its own type with that behavior attached, instead of a loose string or number spread around.
- **When to use**: a fact that goes out to a vendor (amount in cents, address, each kind of id), especially when several functions convert the same thing and each answers differently for an invalid value.
- **When not to use**: a value local to one function.

## Characterization tests (Feathers)

- **Source**: Michael Feathers, [Characterization Testing](https://michaelfeathers.silvrback.com/characterization-testing), checked on 2026-12-10. Of the book _Working Effectively with Legacy Code_, only the [glossary](https://www.oreilly.com/library/view/working-effectively-with/0131177052/gloss.html) on the publisher's page was read.
- **What it teaches**: write the test to find out what the code does today, not what it should do. Run it with a fake expected value, copy the real result and give the test a name. In production the system becomes its own specification; you need to know when behavior changes, even if it looks like a defect.
- **When to use**: before any refactoring slice in a file that has no test proving its effect. For an external effect, prove it down to the body sent to the vendor, with a real database and a mock only at the outbound HTTP call.
- **When not to use**: it is not a specification of correctness. If the test pins a known defect, record the issue with an owner instead of letting the test "legitimize" the error.

## Seams (Feathers, Fowler)

- **Source**: Martin Fowler, [Legacy Seam](https://martinfowler.com/bliki/LegacySeam.html), and Michael Feathers, [chapter 4 of the book, at the publisher](https://www.oreilly.com/library/view/working-effectively-with/0131177052/ch04.html) (only the opening was read), checked on 2026-12-10.
- **What it teaches**: a seam is a point where behavior can be changed without editing that place. Finding or creating a seam lets you break a dependency to test, observe and redirect the flow to new modules.
- **When to use**: when testing code that calls a vendor, the clock or the database. Prefer the seams the codebase already has, such as stubbing outbound HTTP and a controllable clock.
- **When not to use**: do not create an interface just to have a seam if an existing seam already solves it.

## Tidy First? (Beck)

- **Source**: Kent Beck, [First, After, Later, Never](https://newsletter.kentbeck.com/p/first-after-later-never) (only the open excerpt was read; the issue is paid) and the chapter [Guard Clauses](https://www.oreilly.com/library/view/tidy-first/9781098151232/ch01.html) of _Tidy First?_, checked on 2026-12-10.
- **What it teaches**: tidying the structure has a right moment relative to the behavior change. "Never" only suits code that will no longer change. "Later" works if there is time to do it well. A guard clause makes preconditions explicit, but seven or eight in one routine call for splitting the complexity.
- **When to use**: a small tidying that makes the day's behavior change simpler, in its own commit. The parts on "first" and "after" were not read and are not described.
- **When not to use**: do not mix a large tidying with the behavior change in the same commit.

## Parallel Change (Sato)

- **Source**: Danilo Sato, [Parallel Change](https://martinfowler.com/bliki/ParallelChange.html), checked on 2026-12-10.
- **What it teaches**: an incompatible change to an interface becomes three phases: expand (accept the old and the new), migrate the consumers and contract (remove the old). Each phase can be delivered on its own.
- **When to use**: changing the owner of a fact, renaming a column or changing a port contract that has many consumers.
- **When not to use**: an interface with a single consumer, changed in the same commit; change it directly.

## Strangler Fig (Fowler)

- **Source**: Martin Fowler, [Strangler Fig](https://martinfowler.com/bliki/StranglerFigApplication.html), checked on 2026-12-10.
- **What it teaches**: instead of rewriting the whole system, build the new one beside the old, move behavior over gradually and let the old one die. A full rewrite tends to fail because it takes time and the old behavior is hard to reproduce completely.
- **When to use**: replacing a vendor or a whole flow.
- **When not to use**: a small swap; Parallel Change is enough.

## Not checked

None of the cited sources was left unopened. The books _Refactoring_, _Working Effectively with Legacy Code_ and _Tidy First?_ were not read in full; only the author, publisher and catalog pages cited above. Of Beck's issue on timing, only what the open page shows was read (never and later).
