# Talking to a run

You never call workloop yourself. You talk to Pi as usual, and the Pi agent uses workloop's tools.

## Starting

Ask for the work: _"the cart total is NaN when qty is missing, fix it"_. The agent picks the process that
fits, says which one, and starts it. The run works in the background; the conversation stays free.

In a repository with `workloop.yaml`, the conversation agent cannot change files itself: work goes
through a process. It can still read, answer questions and edit `workloop.yaml`. To allow direct edits
for the rest of the session, run `/workloop-direct` (`/workloop-direct off` to undo).

## While it runs

The steps show above the input box, with the current agent and its last action:

```text
workloop · bugfix · RUNNING · 2 agent call(s) · 15s · 0 backtrack(s)
  ✓ reproduce
  ▸ fix  builder
      fix · bash: npm test
  · review
```

| You say                                        | What happens                                                  |
| ---------------------------------------------- | ------------------------------------------------------------- |
| _"how is it going?"_                           | The agent reads the run's status                              |
| _"note for the builder: use the price helper"_ | Delivered at the agent's next attempt                         |
| _"interrupt it: the test must use priceCents"_ | The current agent stops now and retries with your instruction |
| _"stop the run"_                               | Interrupts the current agent and pauses the run               |
| _"continue"_                                   | Resumes, after you confirm in a dialog                        |

Each instruction is logged as an event of the run, and its text is in the receiving agent's session log.

## Decisions

When a step needs you, the agent explains in a few lines what you are deciding, with the parts of the
step's output and diff that matter. It offers the choices: approve the result, or send it back with an
instruction. Your answer becomes a decision only after you confirm it in a dialog in your terminal:

```text
Approve "review" and continue?
→ Yes
  No
```

The agent cannot approve on its own, and an agent inside the process cannot approve anything. You can
also decide directly: `/workloop-approve`, or `/workloop-reject <why> [--to step]`.

An agent inside the process may ask you a question instead of guessing. The run pauses and your Pi agent
relays it; your answer goes back through the same dialog.

## When it finishes

The agent summarizes what changed, the checks that passed, and the branch. From there:

- **Review the branch**: `git log main..workloop/<run>`, or check it out.
- **Merge it or open a PR** as you normally would. workloop never pushes.
- **Apply it without a commit**: ask the agent to apply the result; it writes `final.patch` into your
  working tree after you confirm.

## Questions outside a process

Ask for several agents at once: _"have the researcher and the reviewer check where else qty is read"_.
They run in parallel with the definitions from `workloop.yaml`, outside any process. Their answers are
not checked or certified.

## Commands

| Command                              | Does                                                  |
| ------------------------------------ | ----------------------------------------------------- |
| `/workloop`                          | Shows the current run                                 |
| `/workloop-approve`                  | Approves the paused step                              |
| `/workloop-reject <why> [--to step]` | Sends the run back with your reason                   |
| `/workloop-direct [off]`             | Allows (or blocks again) direct edits in this session |
