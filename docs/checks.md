# Checks

A check is how a step proves it is done. workloop runs it after the agent submits, in the run's
worktree, and only its exit code counts. The agent sees the checks before it starts, and gets the real
output when one fails.

Certification proves the process was followed. Whether the result is right depends on these checks, so
this is the part of the file worth the most thought.

## Kinds

```yaml
checks:
  - use: tests # a rule defined under `rules`
  - run: "npm test" # a command; must exit 0
  - run: "npm test"
    expect: fail # must exit non-zero: test-first
  - runOutput: reproduce.command # run the command the agent submitted in that output field
    expect: fail
  - builtin: max-diff-lines
    limit: 200
  - equal: [query.total, audit.total] # two output values must be identical
```

Every kind accepts `message`, shown to the agent when the check fails. `run` and `runOutput` accept
`timeoutSec` (default 600).

### `runOutput`: let the agent name the test, then hold it to it

The agent knows which test it wrote; workloop makes sure that test behaves. In a bugfix, the same
command must fail in `reproduce` and pass in `fix`:

```yaml
- id: reproduce
  output: { command: string }
  checks: [{ runOutput: reproduce.command, expect: fail }]
- id: fix
  needs: [reproduce]
  checks: [{ runOutput: reproduce.command }] # now it must pass
```

### What a command check can read

`run` and `runOutput` commands get two environment variables:

| Variable               | Holds                                                                          |
| ---------------------- | ------------------------------------------------------------------------------ |
| `WORKLOOP_BASE_COMMIT` | The commit the run started from                                                |
| `WORKLOOP_OUTPUTS`     | Path to a JSON file with the outputs so far, by step id (outside the worktree) |

With them a check can compare the change against the start ("no worse than before": run the same
measure on `git worktree add` of the base commit) or against what an earlier step declared ("the
plan only touches the resources the design listed").

### `equal`: two agents must agree

For numbers that matter, have a second agent compute the same thing independently and require the
values to match. The analytics preset does this.

## Built-in checks

| Check                     | Fails when                                                                 | Options                               |
| ------------------------- | -------------------------------------------------------------------------- | ------------------------------------- |
| `max-diff-lines`          | The step changed more lines than `limit`                                   | `limit`                               |
| `allowed-paths`           | Any file changed in the run is outside `paths`                             | `paths` (globs)                       |
| `no-new-markdown`         | A Markdown file was added or grew, outside `paths`                         | `paths` (allowed exceptions)          |
| `assertions-not-decrease` | Test files have fewer `assert`/`expect` calls than at the start of the run | `paths` (test globs; common defaults) |

They target the usual ways agents go wrong: a scope that grows, edits outside the area of the task,
reports and summaries nobody asked for, and tests deleted or weakened until they pass.

## Writing good checks

- **Test the change, not the whole world.** If the full suite is slow or already has failures, run the
  tests related to the change (`vitest run --changed HEAD`, `jest --findRelatedTests`). A check that
  fails at the starting commit blocks every run.
- **Mocks can confirm a wrong idea.** A test that mocks an external service passes against whatever the
  agent believes. For external systems, ask the builder to observe the real behavior once, or add a check
  against a local instance.
- **Turn repeated review comments into checks.** If you keep writing "screens must use the design system",
  a dependency rule (`depcruise`, ESLint `no-restricted-imports`) as a `run` check enforces it for good.
- **Checks must not change files.** A check that modifies the worktree fails the attempt.
- **Your git hooks are checks too.** With commits on, a pre-commit or commit-msg hook that rejects the
  commit sends its output back to the agent.
