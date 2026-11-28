# overnight

Start a task before bed, read the result in the morning.

This process has no `approval` steps, so it never waits for you. What replaces the approvals:

- every task is committed only after its checks pass, on branch `workloop/<run>`; your `main` is not
  touched and nothing is pushed;
- the reviewer's findings must come with a failing command, and go back to the builder up to three times;
- the architect writes down every decision it made alone in `assumptions`: read those first;
- attempts, review rounds and backtracks stop a run that keeps failing. There is no time limit.

In the morning, ask Pi _"what did the overnight run do?"_, read the branch, and merge it, open a PR, or
delete it.
