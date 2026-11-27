# workloop

Define how work gets done — agents, steps, checks, human approvals — in one YAML file.
workloop runs a task through it with [Pi](https://pi.dev) agents. The process lives in code, not in the
model's memory: steps can't be skipped, "tests pass" claims are ignored in favor of real checks, a step
that finds an earlier step was wrong sends the run back, and every run can be certified from its event log.

## Quickstart

```bash
cd workloop && npm install && pi install "$PWD"   # Node 22.18+, Pi installed and logged in
cd your-repo && workloop init                     # or ask Pi: "set up a workloop process for this repo"
git add .workloop && git commit -m "workloop process"
pi                                                # then just talk: "fix the NaN in cartTotal"
```

In the conversation, the Pi agent picks the process and starts it. The steps show live above the input
box. You talk to redirect the agent that is working, stop or resume the run, and approve or reject when
it pauses (you confirm in a dialog; the agent never approves alone). It can also spawn the configured
agents in parallel for questions. In a repo with a process file, the conversation agent cannot edit
files itself; `/workloop-direct` allows it for the session. `/workloop`, `/workloop-approve` and
`/workloop-reject <why>` work too. The `workloop` CLI does the same headless.

## The process file

```yaml
agents:
  builder: { model: anthropic/claude-sonnet-5-5, tools: [read, bash, edit, write], instructions: "..." }
rules:
  tests: { run: "pnpm test", message: "Fix the code, not the tests." }
processes:
  dev:
    steps:
      - {
          id: research,
          agent: researcher,
          readOnly: true,
          goal: "...",
          output: { facts: { list: { id: string, claim: string, source: string } } },
        }
      - {
          id: design,
          agent: architect,
          needs: [research],
          approval: true,
          goal: "...",
          output: { tasks: { list: { id: string, goal: string, done: "string[]" } } },
        }
      - id: build
        agent: builder
        forEach: design.tasks # one pass per task; each task's `done` commands are extra checks
        canReturnTo: [research, design]
        checks: [{ use: tests }, { builtin: no-new-markdown }, { builtin: max-diff-lines, limit: 400 }]
      - {
          id: review,
          agent: reviewer,
          readOnly: true,
          approval: true,
          review: { fixStep: build },
          output: { findings: { list: { file: string, line: number, problem: string, command: string } } },
        }
```

Presets: `dev` (+ `bugfix`: the agent's reproduction command must fail before the fix and pass after),
`design`, `analytics` (an independent agent must reproduce the number). `examples/pnpm-monorepo/` is a
process for a large pnpm monorepo. `skills/workloop/SKILL.md` is the full field reference.

## What is enforced, and what is not

| Enforced by code                    | How                                                                                                                                           |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Step order, approvals, return paths | state machine + event log replay (`certify`)                                                                                                  |
| Definition of done                  | your commands, run on the host after the agent submits                                                                                        |
| Read-only steps                     | tree hash before/after; changes are reverted                                                                                                  |
| Review findings                     | only findings whose command fails go back to the builder                                                                                      |
| No doc sprawl, small diffs          | built-in rules: `no-new-markdown`, `max-diff-lines`, `assertions-not-decrease`, `allowed-paths`                                               |
| Result integrity                    | `final.patch` + base commit must rebuild the verified tree                                                                                    |
| Commits                             | one per verified task on branch `workloop/<run>`, after the checks; the repo's git hooks run; agents cannot commit or push; nothing is pushed |

Certification proves the run followed the process; whether the result is right depends on the checks you
write. Not a sandbox: agents and checks run as you, in a git worktree. The event log is tamper-evident, not
tamper-proof; approvals are recorded by channel (CLI or Pi dialog), not authenticated. Costs are Pi's
catalog estimates; subscription providers report $0 and are budgeted by calls, tokens and time instead.

License: Apache-2.0.
