---
name: workloop
description: Create, edit or run a workloop process (workloop.yaml at the repository root) — the file that defines which agents run, in which steps, with which checks and human approvals. Use when the user wants to set up or change a process for dev, bugfix, design, analytics or any repeatable work, add a rule or check, change models, or run a task "through the process".
---

# workloop

workloop runs a task through a process defined in `workloop.yaml` at the repository root (`.workloop/process.yaml` is still read when it does not exist). The code enforces the
steps, runs the checks, sends the run back when evidence contradicts an earlier step, pauses for
human approval, and certifies the run from its event log. Your job is to write that file well and
to start runs; you never approve on the user's behalf.

## Creating or changing a process

1. If the file does not exist, call `process_init` (preset `dev`, `design` or `analytics`; `dev` also has
   `bugfix`). It fills in the repo's test, typecheck and lint commands and the user's default Pi model.
2. Edit the YAML for what the user asked. Translate each principle into something checkable:
   a rule (`run:` command or `builtin:`), an output field, a step, or an approval. A principle
   that cannot be checked becomes one line in an agent's `instructions`, not a document.
3. Call `process_validate` and fix every error it reports. Errors name the exact path and the valid options.
   You may edit workloop.yaml directly; other file changes from the conversation go through a process.
4. Show the user the steps and checks in a short table, not the whole file.

## File reference

```yaml
version: 1
pi: { extensions: [pi-claude-bridge] } # Pi extensions to load (needed for extension providers)
budget: { backtracks: 4 } # optional limits: agentCalls, minutes (active), costUsd, tokens; none by default so runs can go overnight
workspace:
  setup: ["pnpm install --frozen-lockfile --prefer-offline"] # must not modify tracked files
  worktreeDir: .claude/worktrees # optional; for repos whose git hooks only allow worktrees inside the repo
  commits: true # default: commit each verified task on branch workloop/<run> (repo hooks run; never pushed)
  commitMessage: "chore(workloop): {goal}" # when the agent output has no `commit` field
rules: # reusable checks, referenced with `- use: <id>`
  tests: { run: "pnpm test", message: "shown to the agent when it fails" }
  ds-only:
    {
      run: "npx depcruise src --config .dependency-cruiser.cjs",
      message: "Screens import only from the design system.",
    }
agents:
  builder:
    model: provider/model-id # must be available in Pi; validate lists the options
    thinking: medium # off | minimal | low | medium | high | xhigh
    tools: [read, grep, find, ls, bash, edit, write] # Pi tool allowlist
    skills: [] # Pi skill names to load for this agent
    mcp: [exa] # MCP servers (from ~/.pi/agent/mcp.json or mcp-adapter.json) whose tools this agent gets
    blockCommands: ['\bwrangler\b'] # regexes; matching bash commands are blocked for this agent
    canAsk: [researcher] # agents this one may consult mid-work with ask_agent (read-only, counted in the budget)
    instructions: | # the role, in a few lines
      ...
processes:
  dev:
    description: ...
    setup: false # optional: skip workspace.setup (read-only processes that need no install)
    steps:
      - id: research # lowercase-with-dashes
        agent: researcher
        goal: What this step must achieve.
        readOnly: true # file changes are reverted and the attempt fails
        commit: false # optional: leave this step's changes for the next step's commit (e.g. a failing reproduction)
        needs: [] # earlier steps whose output this step receives
        output: # what the agent submits (validated); never markdown files
          facts: { list: { id: string, claim: string, source: string } }
          summary: string # scalars: string, number, boolean, "string[]"; suffix ? = optional
          commit: string # the commit subject for this change; workloop commits it after the checks pass
        checks: # all must pass after the agent submits
          - use: tests
          - run: "pnpm test"
            expect: fail # test-first: must fail at this step
          - runOutput: reproduce.command # run the command the agent submitted in that output field
            expect: fail # e.g. reproduce: must fail now; the fix step runs it again expecting pass
          - builtin: no-new-markdown # also: max-diff-lines (limit), allowed-paths (paths), assertions-not-decrease
            paths: ["docs/adr/**"] # allowed exceptions
          - equal: [query.answer, audit.answer] # two output values must match
        approval: true # pause for the human after this step
        canReturnTo: [research] # earlier steps this one may reopen with evidence
        maxAttempts: 3
        forEach: design.tasks # run once per item (items need id and goal; optional done: [commands])
        review: { fixStep: build, maxRounds: 2 } # reviewer step: needs output findings {file, line, problem, command}
        reviewEach: { agent: reviewer, maxRounds: 2 } # on a build step: review each unit before its commit; proven findings go back to it
defaultProcess: dev
```

How the engine treats agents:

- Agents finish by calling `submit`; claims in text are ignored. Checks run on the host after submit.
- A reviewer finding counts only if its `command` fails in the worktree; others become notes.
- `return_to_step` reopens an earlier step with the evidence; later steps rerun and need re-approval.
- After a return, work items the revised plan leaves unchanged, whose checks still pass, are kept, not rebuilt.
- Final verification reruns every pass-expected check on the final tree before `final.patch` is written.

Writing good checks (the part that decides quality):

- Prefer tests related to the change over the full suite when the suite is slow or has known failures
  (e.g. `vitest run --changed HEAD`). A rule that fails at the base commit blocks every run.
- Mocked tests can confirm a wrong assumption. For external systems, tell the builder to observe the real
  behavior once, or add a check that calls a local instance.
- Certification proves the process was followed, not that the result is right; it is as good as the checks.

## Running (in a Pi conversation)

- Not every request is a code change. A question: answer it with `agent_spawn` (an agent with sources, no run). A diagnosis or a number: a read-only process. A change that follows a diagnosis: `process_start` with `from: <run id>` so it starts from what was found.
- The process tools: `process_init` and `process_validate` (the file), `process_start` (task in the user's words + context; returns at once, runs in the
  background), `process_status`, `process_message` (send / stop / resume), `process_decide`
  (without a decision it shows the user the choices; with approve / reject / answer the user confirms in a dialog), `agent_spawn` (run configured agents in
  parallel outside a process), `process_finish` (certify / apply).
- A `[workloop]` message arrives when a run pauses or finishes. Explain the decision in a few lines and wait.
- File changes from the conversation are blocked in repos with a process file; the user can allow them with `/workloop-direct`.
- When a run blocks, read the reason, fix the cause if it is in the process file or environment, and tell the user.
