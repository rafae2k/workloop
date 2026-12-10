# team

Agents that work as a team: the builder asks the researcher, each task is reviewed before it is committed,
and a change of plan keeps the work that is still valid.

Use it for a task big enough to split into several tasks, in a repository where the facts matter (how an
API answers, where a function is used) and a wrong guess costs a rework. For a small bug, see
[js-bugfix](../js-bugfix).

What happens in a run:

- The researcher lists the facts, each with a source. The architect writes the tasks, each with `done`
  commands and acceptance criteria. You approve the plan.
- For each task, the builder works, and when it needs a fact it asks the researcher (`canAsk`) instead of
  guessing. The researcher is read-only and answers once; at most 8 questions per attempt.
- When the tests pass, the reviewer looks at that task's diff before the commit (`reviewEach`). A finding
  counts only if its command fails. Proven findings go back to the same task, at most twice.
- If the builder finds that the plan is wrong, it goes back to `plan` (`canReturnTo`). Tasks that the new
  plan did not change, and whose checks still pass, are kept. Only changed or new tasks are built again.
- At the end the reviewer looks at the whole change and you approve it.

Change `npm test` in `rules` to your own check.
