# Code design

Code is read far more than written, and the next reader is often an agent with no memory of why. Design for the change that will come.

## Rules

1. **Deep modules: a small interface over a lot of behavior.** A function or module should hide a decision (a format, a protocol, a rule) behind an interface simpler than what it does. A wrapper that only passes calls through adds a layer and hides nothing.
   Why: Ousterhout, A Philosophy of Software Design [1]: complexity comes from dependencies and obscurity; deep modules reduce both.

2. **Parse at the boundary, then trust the types.** Data from outside (HTTP, queue, file, env, database row, LLM output) is converted once, where it enters, into a type that can only hold valid values. Inside, no code re-checks or casts it.
   Why: "Parse, don't validate" [2]. A validated `string` must be re-validated everywhere; a parsed `Email` cannot be invalid.
   Enforced by: lint banning type assertions (`as`, `any`, `# type: ignore`) on external data; a schema library at each entry point.

3. **Make illegal states unrepresentable.** Prefer a union of explicit states (`{status: "paid", paidAt}` | `{status: "open"}`) over optional fields that must agree. The compiler then checks what reviewers would have to remember.
   Why: Minsky, Effective ML Revisited [3].

4. **Functional core, imperative shell.** Keep decisions in pure functions that take values and return values; keep I/O (database, network, clock, randomness) in a thin outer layer that calls them. The core is then tested without mocks.
   Why: Bernhardt, Boundaries [4].

5. **Simple over easy.** Do not interleave concerns that change for different reasons (business rule + persistence + formatting in one function). Familiar is not the same as simple.
   Why: Hickey, Simple Made Easy [5].

6. **No abstraction before the third use.** Duplicate twice; extract on the third, once the real shape is visible. When an abstraction grows flags and special cases for each caller, inline it back and re-extract.
   Why: YAGNI [6]; "duplication is far cheaper than the wrong abstraction" [7].

7. **Errors are values the caller must handle, or failures that stop.** No empty `catch`, no catch-log-continue, no returning `null` for "something went wrong". Name the failure, keep its cause, and decide at one level who handles it.
   Enforced by: lint (no empty catch, no floating promises, no unused results).

8. **Names say what, in the domain's words.** A reader should know what a function does and returns without opening it. Avoid `data`, `info`, `handle`, `manager`, `utils`, `helper`.

9. **Small units, shallow nesting.** Keep functions under the repo's complexity limit (cyclomatic about 10–15; cognitive complexity is a better guide for nested code [8]), nesting at most 3 levels, at most 4 parameters. Above that, a type or a function is usually missing.
   Enforced by: complexity lint; a new function above the limit fails, a touched function may not get more complex ("no worse than before").

10. **One source of truth per rule.** A business rule, a constant, a mapping lives in one place. If two places must change together, they should be one place.
    Enforced by: duplication detector, no worse than before.

11. **Delete what is not used.** No dead code, commented-out code, unused exports, speculative parameters or "for later" options.
    Enforced by: dead-code detector (knip, vulture, deadcode, staticcheck).

## For the design step

- For each new module, state in one sentence what decision it hides. If you cannot, merge it into its caller.
- Name the boundary where outside data is parsed, and the type it becomes.

## Review questions

- Is there a layer, class or function that only forwards calls? What does it hide?
- Is external data used anywhere without passing through a parser? Any cast on it?
- Can two fields contradict each other (status vs. timestamp, flag vs. optional value)?
- Is a decision tested only through mocks because it is tangled with I/O?
- Was an abstraction added for one or two callers, or a flag added to an existing one for this case?
- Is any error swallowed, logged and ignored, or turned into `null`?
- Can you tell what each new function does from its name and signature alone?

## Sources

1. John Ousterhout, A Philosophy of Software Design — https://web.stanford.edu/~ouster/cgi-bin/book.php
2. Alexis King, Parse, don't validate — https://lexi-lambda.github.io/blog/2019/11/05/parse-don-t-validate/
3. Yaron Minsky, Effective ML Revisited — https://blog.janestreet.com/effective-ml-revisited/
4. Gary Bernhardt, Boundaries — https://www.destroyallsoftware.com/talks/boundaries
5. Rich Hickey, Simple Made Easy — https://www.infoq.com/presentations/Simple-Made-Easy/
6. Martin Fowler, Yagni — https://martinfowler.com/bliki/Yagni.html
7. Sandi Metz, The Wrong Abstraction — https://sandimetz.com/blog/2016/1/20/the-wrong-abstraction
8. G. Ann Campbell, Cognitive Complexity (SonarSource) — https://www.sonarsource.com/docs/CognitiveComplexity.pdf
