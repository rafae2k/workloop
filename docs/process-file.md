# The process file

`workloop.yaml` sits at the root of the repository, next to `package.json` or `tsconfig.json`, and is
committed with the code. Everyone who opens Pi in the repository gets the same processes.
(`.workloop/process.yaml` is still read when `workloop.yaml` does not exist.)

You rarely write it by hand. In Pi, ask: _"set up a workloop process for this repo"_ or _"make the
review step stricter"_. The agent edits the file and validates it. Validation names the exact field of
every error and the valid options:

```text
✗ processes.dev.steps[2].checks[0].use: unknown rule "lint". Defined rules: tests, typecheck
✗ agents.builder.model: "anthropic/claude-sonet-5-5" is not available. Models for anthropic: …
```

## The whole file at a glance

```yaml
version: 1
pi: { extensions: [] } # Pi extensions that agent sessions load (e.g. one that provides your model)
budget: { backtracks: 4 } # see Budget
workspace: { setup: ["npm ci"] } # see Workspace
rules: { tests: { run: "npm test" } } # reusable checks
agents: { builder: { model: openai/gpt-5.5 } } # who does the work
processes: { bugfix: { steps: [] } } # what happens, in order
defaultProcess: bugfix # optional; used when a task does not name a process
```

## Agents

```yaml
agents:
  builder:
    model: anthropic/claude-sonnet-5-5 # provider/id, as in `pi --list-models`
    thinking: medium # off | minimal | low | medium | high | xhigh (default medium)
    tools: [read, grep, find, ls, bash, edit, write] # Pi tools this agent may use
    skills: [] # Pi skills to load for this agent, by name (the model decides whether to read them)
    standards: [code-design, testing] # rules put in full into every prompt (see standards/)
    mcp: [] # MCP servers from your Pi config whose tools this agent gets, e.g. [exa]
    blockCommands: ['\bwrangler\b', '\.envrc'] # bash commands (regex) this agent may not run
    canAsk: [researcher] # agents this one may consult while it works (read-only); see below
    instructions: | # its role, in a few lines
      Implement exactly the work item, test first. Keep the diff small.
```

Each agent session starts clean: it does not see your conversation, your extensions, or MCP servers it
does not list. It does read the repository's `AGENTS.md`.

`standards` are the rules the agent is held to: testing, architecture, API design, security and more,
written for agents with how each rule is enforced and the questions a reviewer asks. Unlike `skills`, which
Pi lists by name for the model to open if it chooses, a standard's whole text is in every prompt. Add your
own, or replace a built-in one, in `.workloop/standards/<name>.md`. See [standards/](../standards/README.md).

`blockCommands` is how a process gives an agent some access and not more. For example, a researcher may
query production through a read-only script while deploys, the raw CLI and reading the credentials file
stay blocked, and the builder gets no production access at all. It matches the command text, so it stops
mistakes and drift, not a determined agent.

`mcp` names servers defined in `~/.pi/agent/mcp.json` (or `mcp-adapter.json`); validation reports a
name that is not there. The agent gets only those servers' tools. If one does not connect, the attempt
fails: an agent without its search tool answers from memory, which must not pass as research. A
`readOnly` step only protects the repository. Calls an MCP server makes elsewhere (creating a ticket,
deploying) cannot be reverted, so give such servers to agents you trust with them. Agents without `edit` and `write` can still change
files through `bash`; mark such steps `readOnly: true` and workloop reverts any change.

`canAsk` gives the agent an `ask_agent` tool: while it works it can put one precise question to another
agent, for example a builder asking the researcher how an API responds. The consulted agent runs with its
own model, tools and MCP servers, is read-only (a change it makes is reverted), cannot consult further, and
its calls count against the budget. At most 8 calls per attempt. Use it so that missing information is a
question, not a guess and not a backtrack.

## Steps

```yaml
processes:
  dev:
    description: Research, design (you approve), build each task, review.
    setup: true # false: skip workspace.setup for this process (read-only work that needs no install)
    steps:
      - id: build # lowercase-with-dashes
        agent: builder
        goal: Implement the work item so its done commands and the rules pass.
        needs: [research, design] # earlier steps whose output this step receives
        output: # what the agent must submit; validated
          summary: string
          commit: string
        checks: [{ use: tests }] # all must pass after the agent submits; see docs/checks.md
        forEach: design.tasks # run once per item of an earlier list output
        canReturnTo: [research, design] # earlier steps this one may reopen with evidence
        maxAttempts: 4 # default 3
        readOnly: false # true: file changes are reverted and the attempt fails
        commit: true # false: leave the changes for the next step's commit
        approval: false # true: pause for you after this step
        review: { fixStep: build, maxRounds: 2 } # only on review steps; see below
        reviewEach: { agent: reviewer, maxRounds: 2 } # review each unit right after its checks pass
```

| Field         | Meaning                                                                                     |
| ------------- | ------------------------------------------------------------------------------------------- |
| `needs`       | The step's prompt includes these steps' outputs. Only earlier steps.                        |
| `output`      | The shape of `submit`. The agent cannot finish without matching it.                         |
| `forEach`     | One pass per item. Items need `id` and `goal`; an optional `done: [commands]` adds checks.  |
| `canReturnTo` | Gives the agent `return_to_step`. Each use counts against `budget.backtracks`.              |
| `readOnly`    | Research and review steps. A change is reverted and the attempt fails.                      |
| `commit`      | `false` on a step whose changes should not be committed alone, like a failing reproduction. |
| `approval`    | The run pauses after this step until you approve or send it back.                           |
| `review`      | Marks a review step. Proven findings go back to `fixStep`, at most `maxRounds` times.       |
| `reviewEach`  | Reviews each unit before its commit. Proven findings go back to the same unit.              |

A review step must be `readOnly: true` and declare
`findings: { list: { file: string, line: number, problem: string, command: string } }`. A finding counts
only when its `command` fails in the worktree.

`reviewEach` puts the review next to the work: after a unit's checks pass and before it is committed, the
named agent reviews that unit's diff. A finding counts only when its `command` fails; proven findings go
back to the same unit as feedback, at most `maxRounds` times, then the run blocks with the proof. It does
not use the backtrack budget. A final `review` step can still look at the whole change.

When a run goes back to an earlier step, a `forEach` step after it does not start over: a unit whose work
item is unchanged in the revised plan, and whose checks still pass on the current tree, is kept. Changed or
new items are built. A review that sends findings to its `fixStep` rebuilds every item of that step.

### Output types

```yaml
output:
  summary: string
  lines: number
  ok: boolean
  files: "string[]"
  note: string? # ? makes a field optional
  tasks: { list: { id: string, goal: string, done: "string[]" } } # a list of objects
```

Field names are plain (letters, digits, underscore): they become tool parameters. Optional goes on the type (`note: string?`) or on a list (`optional: true`), never on the name; validation rejects `note?: string` and says so.

`commit: string` is special: when the step's checks pass, it becomes the commit message.

### Processes that only read, and runs that continue

Not all work changes files. A process whose steps are all `readOnly` answers a question: a diagnosis with its evidence, a number that a second agent computes again (`equal`). Set `setup: false` on it when the agents need nothing installed.

A run can start from what an earlier run found: `workloop run "<task>" --from <run>` (in a conversation, `process_start` with `from`). The earlier run's finished outputs are given to the steps that need no earlier step, so a fix starts from the diagnosis instead of finding the cause again. The earlier run may be done or paused; it needs at least one finished step.

## Rules

Rules are named checks that steps reference with `use`, so a command is written once:

```yaml
rules:
  tests:
    run: "npm test"
    message: Fix the code, not the tests. # shown to the agent when it fails
    timeoutSec: 600 # default 600
    expect: pass # or fail
```

## Workspace

```yaml
workspace:
  setup: ["pnpm install --frozen-lockfile"] # once per run, in the worktree; must not change tracked files
  worktreeDir: .claude/worktrees # optional: put worktrees inside the repo (for hooks that require it)
  commits: true # default: commit each verified step on branch workloop/<run>
  commitMessage: "chore(workloop): {goal}" # used when the output has no commit; {goal} {step} {item} {run}
```

With `commits: false`, the run works on a detached worktree and the result is only `final.patch`.

## Budget

```yaml
budget:
  backtracks: 4 # default 4: returns to an earlier step, review rounds and your rejections
  minutes: 240 # optional: active minutes; time paused waiting for you does not count
  agentCalls: 100 # optional: agent attempts
  tokens: 2000000 # optional
  costUsd: 20 # optional: Pi's catalog estimate; subscriptions report 0 and are not metered
```

Only `backtracks` has a default. Without the optional limits a run can work all night; attempts, review
rounds and backtracks still stop a run that keeps failing.

## Pi

```yaml
pi:
  extensions: ["pi-claude-bridge"] # Pi extensions agent sessions load, matched by package path
```

Needed only when a model's provider comes from a Pi extension and is not already registered in your
Pi session.
