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
────────────────────────────────────────────
▸ bugfix · fix · builder
  ✓ reproduce  ▸ fix  · review
  fix · bash npm test
  2 agent calls · 15s
```

| You say                          | What happens                                                               |
| -------------------------------- | -------------------------------------------------------------------------- |
| _"how is it going?"_             | The agent reads the run's status                                           |
| _"the test must use priceCents"_ | The agent working now gets it in its session and adjusts, keeping its work |
| _"stop the run"_                 | Interrupts the current agent and pauses the run                            |
| _"continue"_                     | Resumes, after you confirm in a dialog                                     |

An instruction reaches the working agent after the tool it is running, before its next step; nothing is
thrown away. If it arrives after the agent submitted, the agent submits again. Between agents, the next
one gets it.

When you stop a step that writes files, what the attempt changed is saved as `stopped-<attempt>.patch` in
the run folder and stays in the worktree. On resume, the next attempt gets the list of those files and
keeps only what serves the task.

Each instruction is logged as an event of the run (`delivered: live` or `queued`), and its text is in the receiving agent's session log.

## Decisions

When a step needs you, the agent explains in a few lines what you are deciding, with the parts of the
step's output and diff that matter. Then the choices open in your terminal:

```text
plan · waiting for your approval
→ Approve and continue to tests
  Send back with an instruction
  Something else (write in the chat)
```

Picking one is the decision; "Send back" asks for the instruction. "Something else" (or Esc) closes the
choices and you talk it through; when you say what you want in the chat, it becomes a decision only after
you confirm it in a dialog.

The agent cannot approve on its own, and an agent inside the process cannot approve anything. You can
also decide directly: `/workloop-approve`, or `/workloop-reject <why> [--to step]`.

An agent inside the process may ask you a question instead of guessing. The run pauses and your Pi agent
relays it; the choices offer "Answer the question".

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
