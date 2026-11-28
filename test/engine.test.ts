import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, test } from "node:test";
import { FakeAgent } from "../src/agents/fake.ts";
import { certify } from "../src/engine/certify.ts";
import { decide, drive, openRun } from "../src/engine/engine.ts";
import { readEventLines } from "../src/engine/state.ts";
import { DEV_PROCESS, FACT, PLAN, SUM_FIXED, deps, happyScript, start } from "./helpers.ts";

async function events(dir: string): Promise<{ type: string; [k: string]: unknown }[]> {
  return (await readEventLines(path.join(dir, "events.jsonl"))).map((l) => JSON.parse(l));
}

async function approveAll(ctx: Awaited<ReturnType<typeof start>>): Promise<void> {
  while (ctx.run.state.status === "paused") {
    await decide(ctx.d, ctx.run, { kind: "approve", by: "cli" });
    await ctx.drive();
  }
}

describe("engine", () => {
  test("happy path: every step runs in order, final patch is certified except for fake agents", async () => {
    const ctx = await start(DEV_PROCESS, happyScript());
    await ctx.drive();
    assert.equal(ctx.run.state.status, "paused");
    assert.equal(ctx.run.state.pause?.step, "design");
    await approveAll(ctx);
    assert.equal(ctx.run.state.status, "done");
    const patch = await readFile(path.join(ctx.run.store.dir, "final.patch"), "utf8");
    assert.match(patch, /return a \+ b/);
    const cert = await certify(ctx.d.config, ctx.run.store.dir, ctx.run.state);
    const failed = cert.findings.filter((f) => !f.ok).map((f) => f.check);
    assert.deepEqual(failed, ["real agents"], JSON.stringify(cert.findings, null, 2));
    assert.equal(cert.verdict, "NOT CERTIFIED");
    assert.deepEqual(
      ctx.d.agent.calls.map((c) => c.key),
      ["research", "design", "build#T1", "review"],
    );
  });

  test("contradiction: builder returns to research, later steps go stale and rerun with the evidence", async () => {
    const script = happyScript();
    script.research = [
      { submit: { facts: [{ id: "F1", claim: "sum() multiplies", source: "guess" }] } },
      { submit: FACT },
    ];
    script["build#T1"] = [
      {
        return: {
          to: "research",
          reason: "F1 is wrong: sum() subtracts",
          evidence: "src/sum.js:2 `return a - b`",
        },
      },
      { write: { "src/sum.js": SUM_FIXED }, submit: { summary: "fixed" } },
    ];
    script.design = [{ submit: PLAN }, { submit: PLAN }];
    const ctx = await start(DEV_PROCESS, script);
    await ctx.drive();
    await approveAll(ctx);
    assert.equal(ctx.run.state.status, "done");
    assert.deepEqual(
      ctx.d.agent.calls.map((c) => c.key),
      ["research", "design", "build#T1", "research", "design", "build#T1", "review"],
    );
    const reresearch = ctx.d.agent.calls[3]?.prompt ?? "";
    assert.match(reresearch, /src\/sum\.js:2 `return a - b`/);
    assert.match(reresearch, /sum\(\) multiplies/, "previous output is shown so the agent revises it");
    const ev = await events(ctx.run.store.dir);
    assert.equal(ev.filter((e) => e.type === "backtrack").length, 1);
    assert.equal(
      ev.filter((e) => e.type === "approved" && e.step === "design").length,
      2,
      "redesign needs a new approval",
    );
    const cert = await certify(ctx.d.config, ctx.run.store.dir, ctx.run.state);
    assert.ok(cert.findings.find((f) => f.check === "followed the process")?.ok);
  });

  test("failing check sends feedback and the next attempt repairs it", async () => {
    const script = happyScript();
    script["build#T1"] = [
      {
        write: { "src/sum.js": "export function sum(a, b) {\n  return a * b;\n}\n" },
        submit: { summary: "done" },
      },
      { write: { "src/sum.js": SUM_FIXED }, submit: { summary: "fixed for real" } },
    ];
    const ctx = await start(DEV_PROCESS, script);
    await ctx.drive();
    await approveAll(ctx);
    assert.equal(ctx.run.state.status, "done");
    const second = ctx.d.agent.calls.filter((c) => c.key === "build#T1")[1]?.prompt ?? "";
    assert.match(second, /Checks failed/);
    assert.match(second, /Fix the code, not the tests/);
    assert.equal(ctx.run.state.steps.build?.items?.T1?.attempts, 2);
  });

  test("a false 'all tests pass' claim is ignored: only the checks count", async () => {
    const script = happyScript();
    script["build#T1"] = [{ submit: { summary: "All tests pass, verified locally." } }];
    const ctx = await start(DEV_PROCESS, script);
    await ctx.drive();
    await decide(ctx.d, ctx.run, { kind: "approve", by: "cli" });
    await ctx.drive();
    assert.equal(ctx.run.state.status, "blocked");
    assert.match(ctx.run.state.blockReason ?? "", /build#T1 failed 3 attempts/);
    assert.notEqual(ctx.run.state.steps.build?.items?.T1?.status, "done");
  });

  test("unproven review findings become notes; proven findings send the run back to build", async () => {
    const script = happyScript();
    script.review = [
      {
        submit: {
          findings: [
            { file: "src/sum.js", line: 2, problem: "style: prefer arrow functions", command: "true" },
            { file: "src/sum.js", line: 2, problem: "maybe wrong", command: "" },
            {
              file: "src/sum.js",
              line: 2,
              problem: "broken proof path",
              command: "cd no/such/dir && node -e 1",
            },
            {
              file: "src/sum.js",
              line: 2,
              problem: "missing program",
              command: "definitely-not-a-program --x",
            },
            {
              file: "src/sum.js",
              line: 2,
              problem: "sum(0.1, 0.2) is not 0.3",
              command: "node -e \"import('./src/sum.js').then(m=>process.exit(m.sum(0.1,0.2)===0.3?0:1))\"",
            },
          ],
        },
      },
      { submit: { findings: [{ file: "src/sum.js", line: 2, problem: "nit", command: "true" }] } },
    ];
    script["build#T1"] = [
      { write: { "src/sum.js": SUM_FIXED }, submit: { summary: "fixed" } },
      {
        write: {
          "src/sum.js": "export function sum(a, b) {\n  return Math.round((a + b) * 1e10) / 1e10;\n}\n",
        },
        submit: { summary: "rounding" },
      },
    ];
    const ctx = await start(DEV_PROCESS, script);
    await ctx.drive();
    await approveAll(ctx);
    assert.equal(ctx.run.state.status, "done");
    const calls = ctx.d.agent.calls.map((c) => c.key);
    assert.deepEqual(calls, ["research", "design", "build#T1", "review", "build#T1", "review"]);
    assert.match(ctx.d.agent.calls[4]?.prompt ?? "", /sum\(0\.1, 0\.2\)/);
    assert.doesNotMatch(
      ctx.d.agent.calls[4]?.prompt ?? "",
      /arrow functions/,
      "unproven findings are not sent to the builder",
    );
    assert.ok(ctx.run.state.notes.some((n) => n.includes("arrow functions")));
    assert.ok(ctx.run.state.notes.some((n) => n.includes("broken proof path (proof command could not run")));
    assert.ok(ctx.run.state.notes.some((n) => n.includes("missing program (proof command could not run")));
    assert.doesNotMatch(ctx.d.agent.calls[4]?.prompt ?? "", /broken proof path|missing program/);
  });

  test("ask_human pauses the run; the answer is passed to the same step", async () => {
    const script = happyScript();
    script.research = [{ ask: "Should negative numbers be supported?" }, { submit: FACT }];
    const ctx = await start(DEV_PROCESS, script);
    await ctx.drive();
    assert.equal(ctx.run.state.pause?.kind, "question");
    await decide(ctx.d, ctx.run, { kind: "answer", by: "cli", text: "Yes" });
    await ctx.drive();
    assert.match(ctx.d.agent.calls[1]?.prompt ?? "", /Human answer: Yes/);
    assert.equal(ctx.run.state.steps.research?.attempts, 1, "asking does not consume an attempt");
  });

  test("a human rejection sends the run back with the reason", async () => {
    const script = happyScript();
    script.design = [{ submit: PLAN }, { submit: PLAN }];
    const ctx = await start(DEV_PROCESS, script);
    await ctx.drive();
    await decide(ctx.d, ctx.run, { kind: "reject", by: "cli", message: "Also handle strings", to: "design" });
    await ctx.drive();
    assert.match(ctx.d.agent.calls[2]?.prompt ?? "", /Also handle strings/);
    assert.equal(ctx.run.state.pause?.step, "design");
  });

  test("malformed output is rejected without consuming an attempt; three in a row block", async () => {
    const script = happyScript();
    script.research = [
      { none: "Here are the facts: ..." },
      { submit: { facts: [{ id: "F1" }] } },
      { submit: FACT },
    ];
    const ctx = await start(DEV_PROCESS, script);
    await ctx.drive();
    assert.equal(ctx.run.state.steps.research?.attempts, 1);
    assert.equal(ctx.run.state.steps.research?.status, "done");

    const bad = happyScript();
    bad.research = [{ none: "no" }];
    const ctx2 = await start(DEV_PROCESS, bad);
    await ctx2.drive();
    assert.equal(ctx2.run.state.status, "blocked");
    assert.match(ctx2.run.state.blockReason ?? "", /did not submit valid output 3 times/);
    assert.equal(ctx2.run.state.steps.research?.attempts, 0);
  });

  test("work item done entries must be commands: prose is rejected while the planner can fix it", async () => {
    const script = happyScript();
    script.design = [
      { submit: { tasks: [{ id: "T1", goal: "fix sum", done: ["sum() returns a + b"] }] } },
      { submit: PLAN },
    ];
    const ctx = await start(DEV_PROCESS, script);
    await ctx.drive();
    assert.equal(ctx.run.state.pause?.step, "design");
    const retry = ctx.d.agent.calls[2]?.prompt ?? "";
    assert.match(retry, /tasks\[id=T1\]\.done: "sum\(\) returns a \+ b" is not a shell command/);
    assert.match(ctx.d.agent.calls[1]?.prompt ?? "", /"done" entries are EXECUTED as shell commands/);
    assert.equal(ctx.run.state.steps.design?.attempts, 1, "a malformed plan does not consume an attempt");
  });

  test("a read-only step that edits files is reverted and retried", async () => {
    const script = happyScript();
    script.research = [
      { write: { "src/sum.js": SUM_FIXED, "notes.txt": "x" }, submit: FACT },
      { submit: FACT },
    ];
    const ctx = await start(DEV_PROCESS, script);
    await ctx.drive();
    assert.equal(ctx.run.state.steps.research?.status, "done");
    assert.equal(
      await readFile(path.join(ctx.run.state.worktree, "src/sum.js"), "utf8"),
      "export function sum(a, b) {\n  return a - b;\n}\n",
    );
    await assert.rejects(readFile(path.join(ctx.run.state.worktree, "notes.txt")));
    assert.match(ctx.d.agent.calls[1]?.prompt ?? "", /read-only step/);
  });

  test("markdown growth fails the no-new-markdown rule", async () => {
    const script = happyScript();
    script["build#T1"] = [
      {
        write: { "src/sum.js": SUM_FIXED, "docs/PLAN.md": "# plan\nlots of text\n" },
        submit: { summary: "x" },
      },
      { delete: ["docs/PLAN.md"], submit: { summary: "removed the doc" } },
    ];
    const ctx = await start(DEV_PROCESS, script);
    await ctx.drive();
    await approveAll(ctx);
    assert.equal(ctx.run.state.status, "done");
    assert.match(
      ctx.d.agent.calls.filter((c) => c.key === "build#T1")[1]?.prompt ?? "",
      /docs\/PLAN\.md \(new\)/,
    );
  });

  test("a check that modifies tracked files blocks the run", async () => {
    const yaml = DEV_PROCESS.replace('run: "node --test test/"', 'run: "echo changed >> src/sum.js"');
    const ctx = await start(yaml, happyScript());
    await ctx.drive();
    await decide(ctx.d, ctx.run, { kind: "approve", by: "cli" });
    await ctx.drive();
    assert.equal(ctx.run.state.status, "blocked");
    assert.match(ctx.run.state.blockReason ?? "", /changed tracked files/);
  });

  test("a later change that breaks earlier work fails final verification (stale evidence)", async () => {
    const script = happyScript();
    script.design = [{ submit: { tasks: [...PLAN.tasks, { id: "T2", goal: "add file", done: [] }] } }];
    script["build#T2"] = [
      {
        write: { "src/sum.js": "export function sum() {\n  return 0;\n}\n", "src/extra.js": "export {};\n" },
        submit: { summary: "x" },
      },
    ];
    const yaml = DEV_PROCESS.replace("          - use: tests\n", "");
    const ctx = await start(yaml, script);
    await ctx.drive();
    await approveAll(ctx);
    assert.equal(ctx.run.state.status, "blocked");
    assert.match(
      ctx.run.state.blockReason ?? "",
      /final verification failed[\s\S]*node --test test\/sum\.test\.js/,
    );
  });

  test("crash mid-run, then resume from the persisted state", async () => {
    const script = happyScript();
    script["build#T1"] = [
      { crash: true },
      { write: { "src/sum.js": SUM_FIXED }, submit: { summary: "fixed" } },
    ];
    const ctx = await start(DEV_PROCESS, script);
    await ctx.drive();
    await decide(ctx.d, ctx.run, { kind: "approve", by: "cli" });
    await assert.rejects(ctx.drive(), /simulated crash/);
    const reopened = await openRun(ctx.run.store.dir);
    assert.equal(reopened.state.cursor.step, 2);
    const d2 = { ...ctx.d, agent: new FakeAgent({ ...script, "build#T1": [script["build#T1"]![1]!] }) };
    await drive(d2, reopened);
    await decide(d2, reopened, { kind: "approve", by: "cli" });
    await drive(d2, reopened);
    assert.equal(reopened.state.status, "done");
    const cert = await certify(ctx.d.config, reopened.store.dir, reopened.state);
    assert.ok(cert.findings.find((f) => f.check === "event log intact")?.ok);
  });

  test("test-first: a check with expect: fail passes only while the test fails", async () => {
    const yaml = `version: 1
${"agents:\n  builder: { model: fake/scripted }"}
processes:
  bugfix:
    steps:
      - id: reproduce
        agent: builder
        maxAttempts: 2
        goal: Write a failing test.
        output: { test: string }
        checks:
          - run: "node --test test/"
            expect: fail
      - id: fix
        agent: builder
        goal: Fix.
        output: { summary: string }
        checks:
          - run: "node --test test/"
`;
    const ctx = await start(
      yaml,
      {
        reproduce: [
          {
            write: { "test/sum.test.js": "import { test } from 'node:test';\ntest('x', () => {});\n" },
            submit: { test: "trivial" },
          },
          {
            write: {
              "test/sum2.test.js":
                "import { test } from 'node:test';\nimport assert from 'node:assert';\nimport { sum } from '../src/sum.js';\ntest('neg', () => assert.equal(sum(-1, -1), -2));\n",
              "test/sum.test.js": "import { test } from 'node:test';\ntest('x', () => {});\n",
            },
            submit: { test: "test/sum2.test.js" },
          },
        ],
        fix: [{ write: { "src/sum.js": SUM_FIXED }, submit: { summary: "fixed" } }],
      },
      { "test/sum.test.js": "import { test } from 'node:test';\ntest('x', () => {});\n" },
    );
    await ctx.drive();
    assert.equal(ctx.run.state.status, "done");
    assert.match(ctx.d.agent.calls[1]?.prompt ?? "", /expected this command to fail/);
  });
});

test("runOutput: the reproduction command from the agent must fail before the fix and pass after", async () => {
  const yaml = `version: 1
agents:
  builder: { model: fake/scripted }
processes:
  bugfix:
    steps:
      - id: reproduce
        agent: builder
        goal: Reproduce.
        output: { command: string }
        checks:
          - runOutput: reproduce.command
            expect: fail
      - id: fix
        agent: builder
        needs: [reproduce]
        goal: Fix.
        output: { summary: string }
        checks:
          - runOutput: reproduce.command
`;
  const ctx = await start(yaml, {
    reproduce: [{ submit: { command: "true" } }, { submit: { command: "node --test test/sum.test.js" } }],
    fix: [
      { submit: { summary: "claims fixed" } },
      { write: { "src/sum.js": SUM_FIXED }, submit: { summary: "fixed" } },
    ],
  });
  await ctx.drive();
  assert.equal(ctx.run.state.status, "done");
  assert.deepEqual(
    ctx.d.agent.calls.map((c) => c.key),
    ["reproduce", "reproduce", "fix", "fix"],
  );
  assert.match(ctx.d.agent.calls[1]?.prompt ?? "", /expected this command to fail/);
  assert.match(ctx.d.agent.calls[0]?.prompt ?? "", /the command you submit in reproduce\.command must FAIL/);
  const ev = await events(ctx.run.store.dir);
  const final = ev.find((e) => e.type === "final_checks") as unknown as {
    results: { name: string; ok: boolean }[];
  };
  assert.deepEqual(final.results, [{ name: "command from reproduce.command", ok: true }]);
});

test("tracked files that match .gitignore are not reported as changes", async () => {
  const yaml = DEV_PROCESS.replace(
    "          - builtin: no-new-markdown\n",
    '          - builtin: no-new-markdown\n          - builtin: allowed-paths\n            paths: ["src/**"]\n',
  );
  const ctx = await start(
    yaml,
    happyScript(),
    { ".gitignore": "out/\n*.log\n", "evidence.log": "kept\n" },
    undefined,
    ["evidence.log"],
  );
  await ctx.drive();
  await approveAll(ctx);
  assert.equal(ctx.run.state.status, "done", ctx.run.state.blockReason);
  assert.doesNotMatch(await readFile(path.join(ctx.run.store.dir, "final.patch"), "utf8"), /evidence\.log/);
});

test("workspace.worktreeDir puts the worktree inside the repo (for repos whose hooks require it)", async () => {
  const yaml = DEV_PROCESS.replace(
    "version: 1\n",
    "version: 1\nworkspace: { worktreeDir: .claude/worktrees }\n",
  );
  const ctx = await start(yaml, happyScript(), { ".gitignore": "out/\n.claude/worktrees/\n" });
  assert.equal(
    ctx.run.state.worktree,
    path.join(ctx.repo, ".claude/worktrees", `workloop-${ctx.run.state.runId}`),
  );
  await ctx.drive();
  await approveAll(ctx);
  assert.equal(ctx.run.state.status, "done");
  const cert = await certify(ctx.d.config, ctx.run.store.dir, ctx.run.state);
  assert.ok(
    cert.findings.find((f) => f.check === "patch rebuilds the verified tree")?.ok,
    JSON.stringify(cert.findings),
  );
});

describe("budgets block with a one-line reason", () => {
  test("agent calls", async () => {
    const ctx = await start(DEV_PROCESS.replace("agentCalls: 30", "agentCalls: 2"), happyScript());
    await ctx.drive();
    await decide(ctx.d, ctx.run, { kind: "approve", by: "cli" });
    await ctx.drive();
    assert.match(ctx.run.state.blockReason ?? "", /^agent call budget exhausted \(2\/2\)$/);
  });

  test("attempts per step", async () => {
    const script = happyScript();
    script["build#T1"] = [{ submit: { summary: "nothing changed" } }];
    const ctx = await start(DEV_PROCESS, script);
    await ctx.drive();
    await decide(ctx.d, ctx.run, { kind: "approve", by: "cli" });
    await ctx.drive();
    assert.match(ctx.run.state.blockReason ?? "", /^build#T1 failed 3 attempts/);
  });

  test("backtracks", async () => {
    const script = happyScript();
    script["build#T1"] = [{ return: { to: "design", reason: "again", evidence: "x" } }];
    const ctx = await start(DEV_PROCESS.replace("backtracks: 3", "backtracks: 1"), script);
    await ctx.drive();
    await approveAll(ctx);
    assert.match(ctx.run.state.blockReason ?? "", /^backtrack budget exhausted/);
  });

  test("tokens and estimated cost", async () => {
    const script = happyScript();
    script.research = [{ submit: FACT, usage: { tokens: 5000, costUsd: 0.6 } }];
    const tokens = await start(
      DEV_PROCESS.replace("backtracks: 3 }", "backtracks: 3, tokens: 1000 }"),
      script,
    );
    await tokens.drive();
    await decide(tokens.d, tokens.run, { kind: "approve", by: "cli" }).catch(() => undefined);
    await tokens.drive();
    assert.match(tokens.run.state.blockReason ?? "", /^token budget exhausted \(5000\/1000\)$/);
    const cost = await start(DEV_PROCESS.replace("backtracks: 3 }", "backtracks: 3, costUsd: 0.5 }"), script);
    await cost.drive();
    assert.match(cost.run.state.blockReason ?? "", /^estimated cost budget exhausted \(\$0\.60\/\$0\.5\)$/);
  });

  test("active minutes", async () => {
    const ctx = await start(DEV_PROCESS.replace("minutes: 30", "minutes: 1"), happyScript());
    ctx.run.state.usage.activeMs = 61_000;
    await ctx.drive();
    assert.match(ctx.run.state.blockReason ?? "", /^time budget exhausted/);
  });

  test("no limits by default: an overnight run is not stopped by time or call count", async () => {
    const ctx = await start(DEV_PROCESS.replace("agentCalls: 30, minutes: 30, ", ""), happyScript());
    assert.equal(ctx.d.config.budget.minutes, undefined);
    assert.equal(ctx.d.config.budget.agentCalls, undefined);
    ctx.run.state.usage.activeMs = 10 * 60 * 60_000;
    ctx.run.state.usage.agentCalls = 500;
    await ctx.drive();
    await approveAll(ctx);
    assert.equal(ctx.run.state.status, "done", ctx.run.state.blockReason);
  });
});

describe("certification detects tampering", () => {
  test("edited event log and modified final.patch are caught", async () => {
    const ctx = await start(DEV_PROCESS, happyScript());
    await ctx.drive();
    await approveAll(ctx);
    const dir = ctx.run.store.dir;
    await writeFile(path.join(dir, "final.patch"), "tampered");
    const lines = (await readFile(path.join(dir, "events.jsonl"), "utf8")).split("\n").filter(Boolean);
    await writeFile(
      path.join(dir, "events.jsonl"),
      `${lines.filter((l) => !l.includes('"approved"')).join("\n")}\n`,
    );
    const cert = await certify(ctx.d.config, dir, ctx.run.state);
    const failed = new Set(cert.findings.filter((f) => !f.ok).map((f) => f.check));
    assert.ok(failed.has("event log intact"));
    assert.ok(failed.has("followed the process"));
    assert.ok(failed.has("final.patch matches the log"));
  });
});

void deps;
