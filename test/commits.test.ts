import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, test } from "node:test";
import { certify } from "../src/engine/certify.ts";
import { commitMessage, decide } from "../src/engine/engine.ts";
import { DEV_PROCESS, PLAN, SUM_FIXED, SUM_TEST, happyScript, start } from "./helpers.ts";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { cwd })
    .toString()
    .trim();

async function approveAll(ctx: Awaited<ReturnType<typeof start>>) {
  while (ctx.run.state.status === "paused") {
    await decide(ctx.d, ctx.run, { kind: "approve", by: "cli" });
    await ctx.drive();
  }
}

/** Hooks live in the fixture repo (core.hooksPath), so the user's global hooks never interfere. */
async function addHook(repo: string, name: string, body: string) {
  const dir = path.join(repo, ".hooks");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, name), `#!/bin/sh\n${body}\n`);
  await chmod(path.join(dir, name), 0o755);
  git(repo, "config", "core.hooksPath", dir);
}

const TWO_TASKS = {
  tasks: [
    { id: "T1", goal: "fix sum so it adds", done: [] },
    { id: "T2", goal: "add a helper module", done: [] },
  ],
};

describe("commits on a run branch", () => {
  test("one commit per verified task on workloop/<run>, none for read-only steps; certify checks the branch", async () => {
    const script = happyScript();
    script.design = [{ submit: TWO_TASKS }];
    script["build#T2"] = [
      { write: { "src/extra.js": "export const x = 1;\n" }, submit: { summary: "helper" } },
    ];
    const ctx = await start(DEV_PROCESS, script);
    const branch = `workloop/${ctx.run.state.runId}`;
    assert.equal(ctx.run.state.branch, branch);
    await ctx.drive();
    await approveAll(ctx);
    assert.equal(ctx.run.state.status, "done", ctx.run.state.blockReason);
    const log = git(ctx.repo, "log", "--format=%s", `main..${branch}`).split("\n");
    assert.deepEqual(log, ["chore(workloop): add a helper module", "chore(workloop): fix sum so it adds"]);
    assert.equal(git(ctx.repo, "rev-parse", `${branch}^{tree}`), ctx.run.state.final?.tree);
    assert.equal(git(ctx.repo, "rev-parse", "main"), ctx.run.state.baseCommit, "main is not touched");
    const cert = await certify(ctx.d.config, ctx.run.store.dir, ctx.run.state);
    const finding = cert.findings.find((f) => f.check === "branch holds the verified tree");
    assert.ok(finding?.ok, JSON.stringify(cert.findings));
    assert.match(finding?.detail ?? "", /2 commit\(s\)/);

    git(ctx.repo, "update-ref", `refs/heads/${branch}`, `${branch}~1`);
    const moved = await certify(ctx.d.config, ctx.run.store.dir, ctx.run.state);
    assert.match(
      moved.findings.find((f) => f.check === "branch holds the verified tree")?.detail ?? "",
      /moved after the run/,
    );
  });

  test("the agent's `commit` output is the message", async () => {
    const yaml = DEV_PROCESS.replace(
      "          summary: string\n",
      "          summary: string\n          commit: string?\n",
    );
    const script = happyScript();
    script["build#T1"] = [
      {
        write: { "src/sum.js": SUM_FIXED },
        submit: { summary: "x", commit: "fix(sum): add instead of subtract" },
      },
    ];
    const ctx = await start(yaml, script);
    await ctx.drive();
    await approveAll(ctx);
    assert.equal(
      git(ctx.repo, "log", "-1", "--format=%s", ctx.run.state.branch ?? ""),
      "fix(sum): add instead of subtract",
    );
  });

  test("a hook that rejects the commit sends the task back with the hook's output", async () => {
    const yaml = DEV_PROCESS.replace(
      "          summary: string\n",
      "          summary: string\n          commit: string?\n",
    );
    const script = happyScript();
    script["build#T1"] = [
      { write: { "src/sum.js": SUM_FIXED }, submit: { summary: "x", commit: "fixed stuff" } },
      { submit: { summary: "x", commit: "fix(sum): add" } },
    ];
    const ctx = await start(yaml, script);
    await addHook(
      ctx.repo,
      "commit-msg",
      `grep -qE '^(fix|feat|chore)(\\(.+\\))?: ' "$1" || { echo "commitlint: type may not be empty"; exit 1; }`,
    );
    await ctx.drive();
    await approveAll(ctx);
    assert.equal(ctx.run.state.status, "done", ctx.run.state.blockReason);
    const retry = ctx.d.agent.calls.filter((c) => c.key === "build#T1")[1]?.prompt ?? "";
    assert.match(
      retry,
      /git hooks rejected the commit \(message: "fixed stuff"\)[\s\S]*commitlint: type may not be empty/,
    );
    assert.equal(git(ctx.repo, "log", "-1", "--format=%s", ctx.run.state.branch ?? ""), "fix(sum): add");
  });

  test("a hook that rewrites files makes the task re-verify the final content", async () => {
    const script = happyScript();
    script["build#T1"] = [
      { write: { "src/sum.js": SUM_FIXED }, submit: { summary: "x" } },
      { submit: { summary: "again" } },
    ];
    const ctx = await start(DEV_PROCESS, script);
    await addHook(
      ctx.repo,
      "pre-commit",
      "grep -q '// formatted' src/sum.js || { echo '// formatted' >> src/sum.js; git add src/sum.js; }",
    );
    await ctx.drive();
    await approveAll(ctx);
    assert.equal(ctx.run.state.status, "done", ctx.run.state.blockReason);
    assert.match(
      ctx.d.agent.calls.filter((c) => c.key === "build#T1")[1]?.prompt ?? "",
      /A git hook changed files/,
    );
    assert.match(
      git(ctx.repo, "show", `${ctx.run.state.branch}:src/sum.js`),
      /return a \+ b;\n\}\n\/\/ formatted/,
    );
    assert.equal(git(ctx.repo, "rev-parse", `${ctx.run.state.branch}^{tree}`), ctx.run.state.final?.tree);
  });

  test("an agent's own commit is undone; workloop commits after the checks", async () => {
    const script = happyScript();
    script["build#T1"] = [
      {
        write: { "src/sum.js": SUM_FIXED },
        shell: "git -c user.email=a@b -c user.name=agent commit -qam 'wip by agent'",
        submit: { summary: "x" },
      },
    ];
    const ctx = await start(DEV_PROCESS, script);
    await ctx.drive();
    await approveAll(ctx);
    assert.equal(ctx.run.state.status, "done", ctx.run.state.blockReason);
    const log = git(ctx.repo, "log", "--format=%an|%s", `main..${ctx.run.state.branch}`).split("\n");
    assert.equal(log.length, 1, log.join("\n"));
    assert.match(log[0] ?? "", /\|chore\(workloop\): fix sum$/);
    assert.doesNotMatch(log[0] ?? "", /^agent\|/, "the agent's commit is gone");
    assert.ok(ctx.run.state.notes.some((n) => n.includes("the agent made its own commit")));
  });

  test("workspace.commits: false keeps a detached worktree and no branch", async () => {
    const yaml = DEV_PROCESS.replace("version: 1\n", "version: 1\nworkspace: { commits: false }\n");
    const ctx = await start(yaml, happyScript());
    assert.equal(ctx.run.state.branch, undefined);
    await ctx.drive();
    await approveAll(ctx);
    assert.equal(ctx.run.state.status, "done");
    assert.equal(git(ctx.repo, "branch", "--list", "workloop/*"), "");
  });

  test("the reviewer is told how to see committed work: git diff HEAD is empty, git diff <base> is not", async () => {
    const ctx = await start(DEV_PROCESS, happyScript());
    await ctx.drive();
    await approveAll(ctx);
    const { baseCommit, worktree } = ctx.run.state;
    const review = ctx.d.agent.calls.find((c) => c.key === "review");
    assert.ok(
      review?.prompt.includes(`Your working directory is ${worktree}`) &&
        review.prompt.includes(`${ctx.run.state.repo} is the user's own checkout`),
      "the prompt itself names the worktree, since some providers drop the system prompt",
    );
    assert.match(
      review?.prompt ?? "",
      new RegExp(`All changes of this run so far: \`git diff ${baseCommit}\``),
    );
    assert.match(git(ctx.repo, "diff", "--stat", baseCommit, ctx.run.state.branch ?? ""), /src\/sum\.js/);
  });

  test("commit: false keeps a failing reproduction out of history: test and fix land in one commit", async () => {
    const yaml = `version: 1
agents:
  builder: { model: fake/scripted }
processes:
  bugfix:
    steps:
      - id: reproduce
        agent: builder
        commit: false
        goal: Reproduce.
        output: { command: string }
        checks: [{ runOutput: reproduce.command, expect: fail }]
      - id: fix
        agent: builder
        needs: [reproduce]
        goal: Fix.
        output: { commit: string }
        checks: [{ runOutput: reproduce.command }]
`;
    const ctx = await start(yaml, {
      reproduce: [
        {
          write: { "test/zero.test.js": SUM_TEST.replace('"sum"', '"repro"') },
          submit: { command: "node --test test/zero.test.js" },
        },
      ],
      fix: [{ write: { "src/sum.js": SUM_FIXED }, submit: { commit: "fix(sum): add instead of subtract" } }],
    });
    await ctx.drive();
    assert.equal(ctx.run.state.status, "done", ctx.run.state.blockReason);
    const branch = ctx.run.state.branch ?? "";
    assert.equal(git(ctx.repo, "log", "--format=%s", `main..${branch}`), "fix(sum): add instead of subtract");
    assert.equal(git(ctx.repo, "show", "--name-only", "--format=", branch), "src/sum.js\ntest/zero.test.js");
    const cert = await certify(ctx.d.config, ctx.run.store.dir, ctx.run.state);
    assert.ok(
      cert.findings.find((f) => f.check === "branch holds the verified tree")?.ok,
      JSON.stringify(cert.findings),
    );
  });

  test("a finished run removes its worktree, so the user can check out the run branch", async () => {
    const ctx = await start(DEV_PROCESS, happyScript());
    await ctx.drive();
    await approveAll(ctx);
    assert.equal(ctx.run.state.status, "done");
    assert.equal(existsSync(ctx.run.state.worktree), false);
    git(ctx.repo, "checkout", "-q", ctx.run.state.branch ?? "");
    assert.equal(git(ctx.repo, "rev-parse", "HEAD^{tree}"), ctx.run.state.final?.tree);
  });

  test("a step without work items uses the user's task in the default message", async () => {
    const yaml = `version: 1
agents:
  builder: { model: fake/scripted }
processes:
  fix:
    steps:
      - id: fix
        agent: builder
        goal: Fix whatever the task says, generically.
        output: { summary: string }
`;
    const ctx = await start(yaml, {
      fix: [{ write: { "src/sum.js": SUM_FIXED }, submit: { summary: "x" } }],
    });
    await ctx.drive();
    assert.equal(
      git(ctx.repo, "log", "-1", "--format=%s", ctx.run.state.branch ?? ""),
      "chore(workloop): Make sum() add.",
    );
  });

  test("commit message template: placeholders, first line of the goal, 72-char subject", () => {
    assert.equal(
      commitMessage("feat({step}): {goal}", { goal: "Add comments column\nmore detail", step: "build" }),
      "feat(build): Add comments column",
    );
    const long = commitMessage("chore(workloop): {goal}", { goal: "x".repeat(100) });
    assert.equal(long.length, 72);
    assert.ok(long.endsWith("…"));
  });
});

void PLAN;
