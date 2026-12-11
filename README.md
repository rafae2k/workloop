<h1 align="center">workloop</h1>

<p align="center">
  <b>Write down how work gets done. Agents follow it. The code makes sure.</b>
</p>

<p align="center">
  <a href="LICENSE"><img alt="license" src="https://img.shields.io/badge/license-Apache--2.0-blue"></a>
  <a href="https://pi.dev"><img alt="Pi package" src="https://img.shields.io/badge/Pi-package-6f42c1"></a>
</p>

<p align="center">
  <img src="docs/assets/demo.gif" alt="A bugfix run in a Pi conversation: the steps update live, the run pauses for approval, the user approves in the terminal, and the run finishes certified on its own branch" width="900">
  <br>
  <sub>A real run with <code>openai-codex/gpt-6.2-sol</code> on <a href="examples/js-bugfix">examples/js-bugfix</a>. Time spent waiting for the model is cut.</sub>
</p>

---

Coding agents write good code and follow processes badly. They skip the failing test, say "tests pass"
without running them, widen the scope, leave a `SUMMARY.md` nobody asked for, and commit before checking.
More instructions in the prompt do not fix this: the model forgets them or decides otherwise.

workloop takes the process out of the prompt and puts it in code. You describe it once in `workloop.yaml`:
which agents, which steps, what "done" means, where a human approves. Then you just talk to
[Pi](https://pi.dev) as usual, and every task goes through that process:

- **Steps run in order.** An agent cannot skip one or approve its own work.
- **"Done" means your commands passed**, run by workloop after the agent submits. Claims are ignored.
- **Reviews need proof.** A finding counts only with a command that fails because of it.
- **Each unit can be reviewed before it is committed.** With `reviewEach`, proven findings go back to the same unit, not to the end of the run.
- **Agents can consult each other.** With `canAsk`, a builder asks a read-only researcher mid-step instead of guessing.
- **Wrong facts send the run back.** When the build disproves the research, the run reopens research with the evidence.
- **Your checkout is never touched.** Each run works in its own git worktree, and each verified task becomes a commit on branch `workloop/<run>`. Nothing is pushed.
- **Every run can be audited.** A hash-chained event log lets `certify` replay the run against the process.

## Quickstart

You need [Pi](https://pi.dev) with a model you can use, Node 22.18+ and git.

```bash
pi install git:github.com/rafae2k/workloop
cd your-repo
pi
```

Then, in the conversation:

```text
> set up a workloop process for this repo        ← writes and validates workloop.yaml; commit it
> the cart total is NaN when qty is missing, fix it
```

The agent picks a process, starts it and stays available while the run works. To try it on a toy repo
first, see [examples/js-bugfix](examples/js-bugfix).

## What you see

|                                                                             |                                                                                     |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| ![Steps update live above the input box](docs/assets/running.png)           | ![The run pauses and the agent explains the decision](docs/assets/paused.png)       |
| **Live steps.** The current agent and its last action, above the input box. | **Pauses explained.** The agent summarizes what you are deciding, in plain words.   |
| ![Approval is a choice only you can make](docs/assets/approve-dialog.png)   | ![The result: one commit on its own branch, main untouched](docs/assets/branch.png) |
| **You approve, not the agent.** The choices open in your terminal.          | **One commit per verified task**, on `workloop/<run>`. Your `main` is untouched.    |

While a run works you keep talking: _"use the existing price helper"_ reaches the agent working now
without restarting it; _"stop"_ and _"continue"_ pause and resume, and the agent cleans up what a stopped
attempt left behind. See [docs/conversation.md](docs/conversation.md).

## How it works

```mermaid
flowchart LR
  you([You]) <-->|talk| chat[Pi agent]
  chat -->|process_start, process_message, process_decide| engine[workloop engine]
  file[(workloop.yaml)] --> engine
  engine -->|one session per attempt| agents[Process agents]
  agents -->|edit files| wt[Run worktree<br/>branch workloop/run]
  engine -->|run checks, then commit| wt
  engine -->|every event| log[(events.jsonl)]
  log --> cert[certify]
  wt --> cert
```

For each step, workloop starts a fresh Pi session for the step's agent with the task, the outputs of
earlier steps and the checks that will run. The agent finishes by calling `submit` with structured output.
Then workloop runs the checks itself. If one fails, the real error goes back to the agent for another
attempt. If they pass, the task is committed and the next step starts. The full lifecycle is in
[docs/how-it-works.md](docs/how-it-works.md).

## The process file

A bugfix process, from [examples/js-bugfix/workloop.yaml](examples/js-bugfix/workloop.yaml) (agents omitted):

```yaml
processes:
  bugfix:
    steps:
      - id: reproduce
        agent: builder
        commit: false # the failing test is committed together with the fix
        goal: Write a test that reproduces the bug. Do not fix it yet. Submit the command that runs only that test.
        output: { command: string, cause: string }
        checks:
          - runOutput: reproduce.command # the agent's own command...
            expect: fail # ...must FAIL: proof the bug is reproduced

      - id: fix
        agent: builder
        needs: [reproduce]
        canReturnTo: [reproduce]
        goal: Fix the root cause. Do not edit the reproducing test.
        output: { summary: string, commit: string }
        checks:
          - runOutput: reproduce.command # the same test must now pass
          - run: npm test
          - builtin: assertions-not-decrease
          - builtin: max-diff-lines
            limit: 100

      - id: review
        agent: reviewer
        readOnly: true
        review: { fixStep: fix, maxRounds: 2 }
        approval: true
        goal: Review the fix. Is it the root cause or a patch over the symptom?
        output:
          findings: { list: { file: string, line: number, problem: string, command: string } }
```

Every field is in [docs/process-file.md](docs/process-file.md). `workloop validate` names the exact path
of every error. You rarely write the file by hand: ask Pi to change it.

Agents are held to `standards`: rules put in full into every prompt (see [standards/](standards/README.md)). The `engineering-refs` skill, shipped with the package, is different: checked references with sources that an agent opens only when a decision needs them.

## Examples

| Example                                 | Shows                                                                                  |
| --------------------------------------- | -------------------------------------------------------------------------------------- |
| [js-bugfix](examples/js-bugfix)         | A toy repo to try in two minutes: reproduce → fix → review                             |
| [tests-only](examples/tests-only)       | Add tests and prove production code did not change                                     |
| [overnight](examples/overnight)         | No pauses: start before bed, read the branch in the morning                            |
| [pnpm-monorepo](examples/pnpm-monorepo) | A large monorepo: slow suites, git hooks, worktrees inside the repo                    |
| [team](examples/team)                   | Agents that ask each other, a review per task, a plan change that keeps finished tasks |

## What is enforced, and what is not

| Enforced by code          | How                                                                                              |
| ------------------------- | ------------------------------------------------------------------------------------------------ |
| Step order and approvals  | A state machine; the log is replayed by `certify`                                                |
| Definition of done        | Your commands, run by workloop after the agent submits                                           |
| Read-only steps           | Tree hash before and after; changes are reverted                                                 |
| Small, focused diffs      | Built-in checks: `max-diff-lines`, `allowed-paths`, `no-new-markdown`, `assertions-not-decrease` |
| Agents stay in their copy | Tool calls that touch your checkout, commit, push or approve are blocked                         |
| Result integrity          | The branch and `final.patch` must rebuild the verified tree                                      |

Certification proves the run followed the process. Whether the result is right depends on the checks
you write. workloop is not a sandbox: agents and checks run as you. The log is tamper-evident, not
tamper-proof. Approvals are recorded by channel, not authenticated. Details in
[docs/certification.md](docs/certification.md).

## Docs

- [How it works](docs/how-it-works.md): the run lifecycle, retries, backtracks and commits
- [The process file](docs/process-file.md): every field
- [Checks](docs/checks.md): writing checks that actually decide quality
- [Talking to a run](docs/conversation.md): instruct, stop, approve, reject, parallel agents
- [Certification](docs/certification.md): what a certificate proves, and what it does not
- [FAQ](docs/faq.md): models, MCP, cost, the CLI, why YAML

## Status

Version 0.1, early. Used in real Pi runs with Claude and GPT models, on small repos and on a large
private pnpm monorepo. Expect the process file format to change before 1.0.

## Contributing

```bash
npm install
npm run check   # prettier, tsc, tests
```

Please open an issue before a large change. Bug reports with the run's `events.jsonl` are the most useful.

## License

[Apache-2.0](LICENSE)
