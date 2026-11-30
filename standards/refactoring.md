# Refactoring

Refactoring changes structure without changing behavior. If behavior changes, it is not a refactoring, and it goes in a different commit.

## Rules

1. **Behavior is pinned before structure moves.** If the code has no tests that would catch a behavior change, write characterization tests first: call it with real inputs and assert what it returns today [3].
   Enforced by: a "pin" step before the refactor; its tests must pass before and after.

2. **Tidy and change in separate commits.** A structural commit (`refactor:`) changes no test expectations and no behavior; a behavioral commit changes behavior with the least structure around it. Tidy first when it makes the change easier, otherwise after or never [4].
   Enforced by: a refactor step where existing tests are read-only and must keep passing; `max-diff-lines` per step.

3. **Small steps, each one green.** Use the named moves from the catalog (Extract Function, Inline Function, Move Function, Replace Conditional with Polymorphism, Introduce Parameter Object, Split Phase…) one at a time, running the tests after each [1].

4. **Big changes go in parallel, not in place.** To replace something many callers use: add the new path next to the old (expand), move callers one by one (migrate), then delete the old path (contract). Removing the old path is a task of its own, not a "later".
   Why: Parallel Change [5], Branch by Abstraction [6], Strangler Fig for whole systems [7].

5. **Refactor where it pays.** Prioritize code that is both complex and frequently changed (hotspots: change frequency from git history × complexity). Complex code nobody touches can wait.
   Why: Tornhill, Your Code as a Crime Scene [8].

6. **A smell is a reason to look, not a verdict.** Common smells and the usual move [2]:
   - Long Function → Extract Function, Split Phase
   - Large Class / God module → Extract Class, Move Function
   - Duplicated Code → Extract Function on the third copy (see code-design)
   - Long Parameter List → Introduce Parameter Object
   - Feature Envy (uses another module's data more than its own) → Move Function
   - Data Clumps (the same fields travel together) → Introduce Parameter Object or a type
   - Primitive Obsession (strings and numbers for domain values) → a type with a parser
   - Repeated Switches on the same type → Replace Conditional with Polymorphism or a lookup table
   - Shotgun Surgery (one change touches many files) → Move Function, Combine into module
   - Divergent Change (one module changes for many reasons) → Split by reason to change
   - Speculative Generality → Inline, Remove Dead Code
   - Message Chains (`a.b().c().d()`) → Hide Delegate
   - Comments explaining what code does → Extract Function with a name that says it

7. **Lock the lesson in.** After a refactor removes a class of problem, add the check that stops it coming back (an import rule, a lint rule, a "no worse than before" count).

## For the design step

- State which smell each refactoring task removes, which named move it uses, and which check proves behavior is unchanged.
- For expand/migrate/contract, the contract (delete) task is in the task list.

## Review questions

- Did any test expectation change in a commit labeled as a refactoring?
- Is there a behavior change mixed into a structural commit?
- Is the old path still there with no task to remove it?
- Did the refactoring move complexity somewhere else (ten shallow functions instead of one deep one) rather than remove it?
- What check now prevents this smell from returning?

## Sources

1. Martin Fowler, Catalog of Refactorings — https://refactoring.com/catalog/
2. Martin Fowler, Code Smell — https://martinfowler.com/bliki/CodeSmell.html
3. Michael Feathers, Working Effectively with Legacy Code — https://www.oreilly.com/library/view/working-effectively-with/0131177052/
4. Kent Beck, Tidy First? — https://www.oreilly.com/library/view/tidy-first/9781098151232/
5. Danilo Sato, Parallel Change — https://martinfowler.com/bliki/ParallelChange.html
6. Martin Fowler, Branch By Abstraction — https://martinfowler.com/bliki/BranchByAbstraction.html
7. Martin Fowler, Strangler Fig — https://martinfowler.com/bliki/StranglerFigApplication.html
8. Adam Tornhill, Your Code as a Crime Scene (2nd ed.) — https://pragprog.com/titles/atcrime2/your-code-as-a-crime-scene-second-edition/
