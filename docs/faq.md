# FAQ

**Which models work?**
Any model your Pi can use: run `pi --list-models`. Each agent picks its own, so a cheap model can build
and a stronger one review. When a provider comes from a Pi extension and is not already registered in
your session, list the extension under `pi.extensions`.

**Can process agents use my MCP servers?**
Yes, the ones you list per agent: `mcp: [exa]` gives that agent the tools of your `exa` server and
nothing else. Servers come from `~/.pi/agent/mcp.json` or `~/.pi/agent/mcp-adapter.json`. If a listed
server does not connect, the attempt fails instead of letting the agent answer from memory. Your
conversation keeps all of its MCP servers and extensions as usual.

**Does it work without Pi?**
The engine is independent of Pi's interface, and a `workloop` CLI runs processes headless
(`node bin/workloop.js run "<task>"` from a clone). The agents themselves are Pi sessions, so Pi must be
installed and logged in.

**What does a run cost?**
Whatever the agents' models cost: each attempt is one Pi session. workloop reports Pi's estimate per run.
With a subscription provider the estimate is $0 and you are limited by your plan instead.

**Can I run it overnight?**
Yes. There is no time limit unless you set one. Remove the `approval` steps, or the run will wait for you.
See [examples/overnight](../examples/overnight).

**What happens to my uncommitted changes?**
Nothing. A run starts from your last commit in a separate worktree. Your checkout, including uncommitted
work, is not read or changed.

**Can I use it in a monorepo with git hooks?**
Yes. Your hooks run on every commit and count as checks. If a hook only allows worktrees in a given
folder, set `workspace.worktreeDir`. See [examples/pnpm-monorepo](../examples/pnpm-monorepo).

**Why YAML?**
A process is data, not code: the engine enforces it and the certificate checks the run against it, so
nothing in it may execute. YAML allows comments and readable multi-line instructions, and validation
reports every mistake with its exact path.

**What is the difference between `standards` and the `engineering-refs` skill?**
A standard is a rule the agent is held to, and its whole text is in every prompt of the agent that lists
it. `engineering-refs` ships with the package as a skill: short entries with checked sources, which the
agent opens only when a decision needs one. Put what must always hold in a standard. Leave reference
material to the skill.

**How does an agent get information in the middle of a step without sending the run back?**
List the agents it may consult in `canAsk`. The agent calls `ask_agent` with one question, a read-only
agent answers, and the first agent keeps working. It counts against the budget, at most 8 calls per
attempt. A backtrack is for when an earlier output turns out to be wrong.

**Is the agent forced to follow my coding rules?**
Only the rules you turn into checks. Instructions help; checks decide. A rule you keep repeating in
reviews is worth a `run` check (a lint rule, a dependency rule, a test).

**Where is everything stored?**
The process in `workloop.yaml`; the result on branch `workloop/<run>`; the record (events, agent
sessions, patch, certificate) in `~/.workloop/runs/`. Set `WORKLOOP_HOME` to move it.
