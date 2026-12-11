# How it works

A run takes one task through one process. The engine owns the order of the steps, the checks, the
commits and the record. Agents do the work inside the steps and have no say over what happens next.

## A run, start to finish

```mermaid
sequenceDiagram
  actor You
  participant Chat as Pi agent (your conversation)
  participant Engine as workloop engine
  participant Agent as Process agent
  participant Git as Run worktree

  You->>Chat: "the cart total is NaN, fix it"
  Chat->>Engine: process_start(bugfix, task)
  Engine->>Git: worktree + branch workloop/run from your last commit
  loop each step
    Engine->>Agent: task, earlier outputs, the checks that will run
    Agent->>Git: edits files
    Agent->>Engine: submit(output)
    Engine->>Git: runs the checks
    alt a check fails
      Engine->>Agent: the real error, try again
    else all pass
      Engine->>Git: commit (your git hooks run)
    end
  end
  Engine-->>Chat: paused for approval (output + diff)
  Chat-->>You: what you are deciding, in a few lines
  You->>Engine: approve, from the choices
  Engine->>Git: final checks on the finished tree
  Engine-->>Chat: done, certified, branch name
```

1. **Start.** workloop creates a git worktree from your last commit, on a new branch `workloop/<run>`.
   Uncommitted changes in your checkout are not part of the run. `workspace.setup` runs once there
   (for example `npm ci`).
2. **Each step.** A fresh Pi session starts for the step's agent, with only the tools and skills listed
   for that agent. Its prompt holds the task, the outputs of the steps it `needs`, the checks that will
   run, and the output it must submit. The session ends when the agent calls `submit`.
3. **Checks.** workloop validates the output against the declared shape, then runs every check of the
   step itself. Text such as "all tests pass" in the agent's answer is ignored.
4. **Consulting.** An agent whose config lists `canAsk` has an `ask_agent` tool. It puts a question to
   another agent and keeps working with the answer. The consulted agent is read-only (a change it makes
   is reverted), cannot consult further, and its call counts against the budget. At most 8 calls per
   attempt. This is not a backtrack.
5. **Retry.** A failed check sends its real output back to the agent as feedback, up to `maxAttempts`.
6. **Unit review.** A step with `reviewEach` has each unit reviewed after its checks pass and before its
   commit. A finding counts only when its `command` fails in the worktree. Proven findings go back to the
   same unit, at most `maxRounds` times, then the run blocks. A fix round does not use up the unit's
   attempts and does not use `budget.backtracks`.
7. **Commit.** When the checks pass (and the unit review is clean), workloop commits the step on the run branch with the agent's
   `commit` message. The repository's own git hooks run. If a hook rejects the commit, its output becomes
   feedback. If a hook rewrites files, the commit is undone and the new content is checked again.
8. **Approval.** A step with `approval: true` pauses the run. Your Pi agent explains what you are
   deciding, then shows you the choices: approve, send back with an instruction, or write in the chat.
9. **Finish.** Every pass-expected check runs again on the final tree. Then workloop writes
   `final.patch`, removes the worktree and leaves the branch for you to merge, open a PR from, or delete.
   Nothing is pushed.

## One attempt of a step

```mermaid
flowchart TD
  start[Attempt starts] --> agent[Agent works in a fresh Pi session]
  agent --> outcome{The agent called}
  outcome -- submit --> shape{Output has the declared shape?}
  outcome -- ask_human --> question[Pause: question for you]
  outcome -- return_to_step --> back[Reopen an earlier step with the evidence]
  agent -. ask_agent .-> helper[Read-only agent answers, work continues]
  shape -- no --> retry[Feedback, next attempt]
  shape -- yes --> ro{readOnly step changed files?}
  ro -- yes --> revert[Revert the changes] --> retry
  ro -- no --> checks[Run the step's checks]
  checks -- a check failed --> retry
  checks -- all passed --> slice{reviewEach set?}
  slice -- proven findings --> retry2[Back to the same unit with the findings]
  slice -- clean --> review{Review step with proven findings?}
  review -- yes --> fix[Back to the fix step with the findings]
  review -- no --> commit[Commit on the run branch]
  commit -- a hook rejected it --> retry
  commit -- ok --> approval{approval: true?}
  approval -- yes --> pause[Pause for you]
  approval -- no --> next[Next step]
```

## Going back

Two things send a run back to an earlier step, and both count against `budget.backtracks`:

- **Evidence.** An agent whose step lists `canReturnTo` can call `return_to_step` with evidence that an
  earlier output is wrong: say, the research said a field is a fraction, and the service returns `12`.
  The earlier step reruns with its previous output and the evidence, and every step after it reruns too.
  Steps with `approval: true` need your approval again.
- **Review.** A `review` step's findings count only when their `command` fails in the worktree. Proven
  findings go to the step named in `review.fixStep`, at most `maxRounds` times. Findings whose command
  passes, or cannot run, are kept as notes.

A `forEach` step after the one a run goes back to does not start over. For each work item in the revised
plan, workloop compares it with the item built before. If it is unchanged and the unit's checks still
pass on the current tree, the unit is kept and not rebuilt. Changed and new items are built. The
checks that expect a failure are not run again for a kept unit. A review that sends findings to its
`fixStep` rebuilds every item of that step.

```mermaid
flowchart LR
  research[research<br/>fact: tax is a fraction] --> design[design]
  design --> build[build]
  build -->|"return_to_step(research)<br/>evidence: service returned 12"| research2[research again]
  research2 --> design2[design again<br/>needs approval again]
  design2 --> build2[build] --> review[review]
```

## Limits

There is no time limit by default, so a run can work through the night. What keeps a stuck run from
looping forever is the number of attempts per step (`maxAttempts`), review rounds (`review.maxRounds`)
and backtracks (`budget.backtracks`). You can add `budget.minutes`, `budget.agentCalls`,
`budget.tokens` or `budget.costUsd` if you want hard limits.

## Where things are

| What                       | Where                                                         |
| -------------------------- | ------------------------------------------------------------- |
| The process                | `workloop.yaml` at the repository root                        |
| The result                 | branch `workloop/<run>` and `final.patch`                     |
| The run record             | `~/.workloop/runs/<repo>/<run>/` (`WORKLOOP_HOME` to move it) |
| Each agent session         | `agents/*.jsonl` in the run record                            |
| The worktree while it runs | the run record, or `workspace.worktreeDir` in your repo       |
