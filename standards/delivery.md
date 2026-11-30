# Delivery

How work is cut, committed and shipped. Small, reversible steps are what make fast teams safe.

## Rules

1. **Small batches.** Each task is independently checkable and small enough to review in one sitting; one change does one thing. Large changes are split into a sequence of small ones that each leave the system working [1][2].
   Enforced by: `max-diff-lines` per step; one commit per task.

2. **Each commit builds, passes its checks, and says why.** Conventional Commit type and scope; the subject says the effect; the body, when needed, says why, not what [3].
   Enforced by: workloop commits only after a task's checks pass; the repo's commit hooks run.

3. **Separate deploy from release.** Ship incomplete or risky work behind a feature flag that defaults off; remove the flag when the rollout is done. Flags are temporary code with an owner and a removal task [4].

4. **Do only what was asked.** No unrequested features, settings, refactors of unrelated code, or documents. Scope that grows hides risk and makes review expensive.
   Enforced by: the review question below; `allowed-paths` where a task's area is known.

5. **"Done" is decided before the work starts,** as commands that pass only when it is done. Prose criteria are argued forever; commands either pass or fail.

6. **Fix the cause, then add the check.** When something breaks, find why the system allowed it, fix that, and add the test, lint rule or alert that stops it recurring.

7. **Shape before building.** For anything bigger than a task: the problem, the appetite (how much time it is worth), the solution at the right level of detail, and what is out of scope [5].

8. **Code review checks that the change improves the code base,** even if not perfectly [6].

## For the design step

- Tasks are small and ordered so each one leaves the system working.
- Each task's `done` is a command; risky behavior ships behind a flag with a removal task.

## Review questions

- Does the change do anything the task did not ask for?
- Does any commit mix unrelated changes, or leave the system broken between commits?
- Is there a new flag without a removal task?
- Is there a fix without the check that prevents the same bug?

## Sources

1. DORA, Working in small batches — https://dora.dev/capabilities/working-in-small-batches/
2. Google Engineering Practices, Small CLs — https://google.github.io/eng-practices/review/developer/small-cls.html
3. Conventional Commits — https://www.conventionalcommits.org/en/v1.0.0/
4. Pete Hodgson, Feature Toggles — https://martinfowler.com/articles/feature-toggles.html
5. Ryan Singer, Shape Up — https://basecamp.com/shapeup
6. Google Engineering Practices, The Standard of Code Review — https://google.github.io/eng-practices/review/reviewer/standard.html
