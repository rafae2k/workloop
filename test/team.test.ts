import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, test } from "node:test";
import { certify } from "../src/engine/certify.ts";
import { decide, drive, startRun } from "../src/engine/engine.ts";
import { parseConfigText } from "../src/process/load.ts";
import { ConfigError } from "../src/process/spec.ts";
import { readEventLines } from "../src/engine/state.ts";
import { DEV_PROCESS, SUM_FIXED, SUM_SRC, deps, happyScript, start } from "./helpers.ts";

type Ctx = Awaited<ReturnType<typeof start>>;

async function events(ctx: Ctx): Promise<{ type: string; [k: string]: unknown }[]> {
  return (await readEventLines(path.join(ctx.run.store.dir, "events.jsonl"))).map((l) => JSON.parse(l));
}

async function runToEnd(ctx: Ctx): Promise<void> {
  await ctx.drive();
  while (ctx.run.state.status === "paused") {
    await decide(ctx.d, ctx.run, { kind: "approve", by: "cli" });
    await ctx.drive();
  }
}

const keys = (ctx: Ctx) => ctx.d.agent.calls.map((c) => c.key);
const followed = async (ctx: Ctx) =>
  (await certify(ctx.d.config, ctx.run.store.dir, ctx.run.state)).findings.find(
    (f) => f.check === "followed the process",
  );

const T1 = { id: "T1", goal: "fix sum", done: ["node --test test/sum.test.js"] };
const T2 = { id: "T2", goal: "add the guard", done: ["test -f src/guard.js"] };
const T2_REVISED = { id: "T2", goal: "add the guard as a plain module", done: ["test -f src/guard.js"] };
const BACK_TO_DESIGN = { to: "design", reason: "T2 cannot be done as planned", evidence: "src/sum.js:1" };

describe("a backtrack keeps the work that still stands", () => {
  test("an unchanged work item whose checks pass is not rebuilt", async () => {
    const script = happyScript();
    // The revised plan lists T1 with its fields in another order: still the same work item.
    script.design = [
      { submit: { tasks: [T1, T2] } },
      { submit: { tasks: [{ done: T1.done, goal: T1.goal, id: "T1" }, T2_REVISED] } },
    ];
    script["build#T2"] = [
      { return: BACK_TO_DESIGN },
      { write: { "src/guard.js": "export const guard = true;\n" }, submit: { summary: "guard" } },
    ];
    const ctx = await start(DEV_PROCESS, script);
    await runToEnd(ctx);
    assert.equal(ctx.run.state.status, "done", ctx.run.state.blockReason);
    assert.deepEqual(keys(ctx), [
      "research",
      "design",
      "build#T1",
      "build#T2",
      "design",
      "build#T2",
      "review",
    ]);
    const kept = (await events(ctx)).filter((e) => e.type === "unit_done" && e.kept);
    assert.deepEqual(
      kept.map((e) => e.item),
      ["T1"],
    );
    assert.ok((await followed(ctx))?.ok);
  });

  test("a work item the revised plan changed is rebuilt", async () => {
    const script = happyScript();
    script.design = [
      { submit: { tasks: [T1, T2] } },
      { submit: { tasks: [{ ...T1, goal: "fix sum another way" }, T2] } },
    ];
    script["build#T2"] = [
      { return: BACK_TO_DESIGN },
      { write: { "src/guard.js": "export const guard = true;\n" }, submit: { summary: "guard" } },
    ];
    const ctx = await start(DEV_PROCESS, script);
    await runToEnd(ctx);
    assert.equal(ctx.run.state.status, "done", ctx.run.state.blockReason);
    assert.equal(keys(ctx).filter((k) => k === "build#T1").length, 2);
  });

  test("an unchanged work item whose checks no longer pass is rebuilt", async () => {
    const script = happyScript();
    script.design = [{ submit: { tasks: [T1, T2] } }, { submit: { tasks: [T1, T2_REVISED] } }];
    script["build#T2"] = [
      { write: { "src/sum.js": SUM_SRC }, return: BACK_TO_DESIGN },
      { write: { "src/guard.js": "export const guard = true;\n" }, submit: { summary: "guard" } },
    ];
    const ctx = await start(DEV_PROCESS, script);
    await runToEnd(ctx);
    assert.equal(ctx.run.state.status, "done", ctx.run.state.blockReason);
    assert.equal(keys(ctx).filter((k) => k === "build#T1").length, 2);
    assert.equal((await events(ctx)).filter((e) => e.kept).length, 0);
  });

  test("a review that sends the run back to the build step rebuilds every item", async () => {
    const script = happyScript();
    script.review = [
      {
        submit: {
          findings: [{ file: "src/sum.js", line: 1, problem: "no guard", command: "test -f src/guard.js" }],
        },
      },
      { submit: { findings: [] } },
    ];
    script["build#T1"] = [
      { write: { "src/sum.js": SUM_FIXED }, submit: { summary: "fixed" } },
      { write: { "src/guard.js": "export const guard = true;\n" }, submit: { summary: "guard" } },
    ];
    const ctx = await start(DEV_PROCESS, script);
    await runToEnd(ctx);
    assert.equal(ctx.run.state.status, "done", ctx.run.state.blockReason);
    assert.equal(keys(ctx).filter((k) => k === "build#T1").length, 2);
  });
});

const WITH_HELPER = DEV_PROCESS.replace(
  "builder: { model: fake/scripted }",
  "builder: { model: fake/scripted, canAsk: [researcher] }",
);

describe("an agent consults another agent while it works", () => {
  test("the answer comes back, the call is logged and counted, and the helper cannot change files", async () => {
    const script = happyScript();
    script["build#T1"] = [
      {
        write: { "src/sum.js": SUM_FIXED },
        askAgents: [
          { agent: "researcher", question: "What does sum() do today?" },
          { agent: "architect", question: "not allowed" },
        ],
        submit: { summary: "fixed" },
      },
    ];
    script["helper:researcher"] = [
      { write: { "junk.txt": "left behind" }, submit: { answer: "It subtracts (src/sum.js:2)." } },
    ];
    const ctx = await start(WITH_HELPER, script);
    await runToEnd(ctx);
    assert.equal(ctx.run.state.status, "done", ctx.run.state.blockReason);
    assert.equal(ctx.d.agent.answers[0], "It subtracts (src/sum.js:2).");
    assert.match(ctx.d.agent.answers[1] ?? "", /No such helper "architect"\. Available: researcher/);
    const helperCall = ctx.d.agent.calls.find((c) => c.key === "helper:researcher");
    assert.match(helperCall?.prompt ?? "", /What does sum\(\) do today\?/);
    assert.match(helperCall?.system ?? "", /READ-ONLY/);
    const builderSystem = ctx.d.agent.calls.find((c) => c.key === "build#T1")?.system ?? "";
    assert.match(builderSystem, /ask_agent.*researcher/);
    const side = (await events(ctx)).filter((e) => e.type === "side_agent_finished");
    assert.equal(side.length, 1);
    assert.equal(side[0]?.revertedChanges, true);
    const patch = await readFile(path.join(ctx.run.store.dir, "final.patch"), "utf8");
    assert.doesNotMatch(patch, /junk\.txt/);
    assert.match(patch, /return a \+ b/, "the builder's own change survives the helper's revert");
    assert.equal(ctx.run.state.usage.agentCalls, 5);
  });

  test("a helper is refused once the run's budget is spent", async () => {
    const script = happyScript();
    script["build#T1"] = [
      {
        write: { "src/sum.js": SUM_FIXED },
        askAgents: [{ agent: "researcher", question: "anything" }],
        submit: { summary: "fixed" },
      },
    ];
    const ctx = await start(WITH_HELPER.replace("agentCalls: 30", "agentCalls: 3"), script);
    await runToEnd(ctx);
    assert.match(ctx.d.agent.answers[0] ?? "", /Cannot consult researcher: agent call budget exhausted/);
    assert.ok(!keys(ctx).includes("helper:researcher"));
  });

  test("canAsk must name another defined agent", () => {
    assert.throws(
      () => parseConfigText(WITH_HELPER.replace("canAsk: [researcher]", "canAsk: [nobody]"), "w.yaml"),
      (error: unknown) =>
        error instanceof ConfigError &&
        error.problems.some((p) =>
          p.startsWith('agents.builder.canAsk: "nobody" must be another defined agent'),
        ),
    );
  });
});

const REVIEW_EACH = (maxRounds: number) =>
  DEV_PROCESS.replace(
    "        goal: Build it.",
    `        reviewEach: { agent: reviewer, maxRounds: ${maxRounds} }\n        goal: Build it.`,
  );
const NO_GUARD = {
  findings: [
    { file: "src/sum.js", line: 1, problem: "no guard", command: "test -f src/guard.js" },
    { file: "src/sum.js", line: 2, problem: "style", command: "true" },
  ],
};

describe("each unit is reviewed before it is committed", () => {
  test("a proven finding goes back to the same unit; a clean review lets it through", async () => {
    const script = happyScript();
    script["build#T1"] = [
      { write: { "src/sum.js": SUM_FIXED }, submit: { summary: "fixed" } },
      { write: { "src/guard.js": "export const guard = true;\n" }, submit: { summary: "guard" } },
    ];
    script["slice-review:reviewer"] = [{ submit: NO_GUARD }, { submit: { findings: [] } }];
    const ctx = await start(REVIEW_EACH(2), script);
    await runToEnd(ctx);
    assert.equal(ctx.run.state.status, "done", ctx.run.state.blockReason);
    assert.deepEqual(keys(ctx), [
      "research",
      "design",
      "build#T1",
      "slice-review:reviewer",
      "build#T1",
      "slice-review:reviewer",
      "review",
    ]);
    const retry = ctx.d.agent.calls.filter((c) => c.key === "build#T1")[1]?.prompt ?? "";
    assert.match(retry, /reproduce: test -f src\/guard\.js/);
    assert.doesNotMatch(retry, /style/, "an unproven finding is a note, not work");
    assert.ok(ctx.run.state.notes.some((n) => n.includes("unproven slice review note (build#T1)")));
    const reviewPrompt = ctx.d.agent.calls.find((c) => c.key === "slice-review:reviewer")?.prompt ?? "";
    assert.match(reviewPrompt, /git diff [0-9a-f]{40}/);
    assert.match(reviewPrompt, /"goal": "fix sum"/);
    assert.equal(ctx.run.state.backtracks, 0, "a slice review does not spend the backtrack budget");
    assert.ok((await followed(ctx))?.ok);
  });

  test("findings that survive the fix rounds block the run with the proof", async () => {
    const script = happyScript();
    script["slice-review:reviewer"] = [{ submit: NO_GUARD }];
    const ctx = await start(REVIEW_EACH(1), script);
    await runToEnd(ctx);
    assert.equal(ctx.run.state.status, "blocked");
    assert.match(
      ctx.run.state.blockReason ?? "",
      /build#T1 still has 1 proven review finding\(s\) after 1 fix round/,
    );
    assert.match(ctx.run.state.blockReason ?? "", /test -f src\/guard\.js/);
  });

  test("a reviewer that does not finish blocks the run instead of passing the unit", async () => {
    const script = happyScript();
    script["slice-review:reviewer"] = [{ error: "provider down" }];
    const ctx = await start(REVIEW_EACH(2), script);
    await runToEnd(ctx);
    assert.equal(ctx.run.state.status, "blocked");
    assert.match(
      ctx.run.state.blockReason ?? "",
      /slice review of build#T1 by reviewer did not finish \(error: provider down\)/,
    );
  });

  test("certification refuses a unit that finished without its slice review", async () => {
    const script = happyScript();
    script["slice-review:reviewer"] = [{ submit: { findings: [] } }];
    const ctx = await start(REVIEW_EACH(2), script);
    await runToEnd(ctx);
    assert.ok((await followed(ctx))?.ok);
    const stricter = parseConfigText(REVIEW_EACH(2), "w.yaml").config;
    const plain = await start(DEV_PROCESS, happyScript());
    await runToEnd(plain);
    const cert = await certify(stricter, plain.run.store.dir, plain.run.state);
    assert.match(
      cert.findings.find((f) => f.check === "followed the process")?.detail ?? "",
      /build#T1 finished without a clean slice review/,
    );
  });

  test("reviewEach is rejected on read-only steps and for unknown agents", () => {
    const bad = DEV_PROCESS.replace(
      "        goal: Find facts.",
      "        reviewEach: { agent: nobody }\n        goal: Find facts.",
    );
    assert.throws(
      () => parseConfigText(bad, "w.yaml"),
      (error: unknown) =>
        error instanceof ConfigError &&
        error.problems.some((p) => p.includes('reviewEach.agent: unknown agent "nobody"')) &&
        error.problems.some((p) => p.includes("reviewEach is for steps that change files")),
    );
  });
});

test("an output field named with ? is rejected with how to make it optional", () => {
  const bad = DEV_PROCESS.replace("          summary: string", "          summary?: string");
  assert.throws(
    () => parseConfigText(bad, "w.yaml"),
    (error: unknown) =>
      error instanceof ConfigError &&
      error.problems.some(
        (p) => p.includes('"summary?" is not a valid field name') && p.includes("summary: string?"),
      ),
  );
});

describe("read-only work and runs that continue from another", () => {
  const FAILING_SETUP = DEV_PROCESS.replace("version: 1\n", 'version: 1\nworkspace: { setup: ["exit 1"] }\n');

  test("a process with setup: false does not run workspace.setup", async () => {
    const withSetup = await start(FAILING_SETUP, happyScript());
    await runToEnd(withSetup);
    assert.equal(withSetup.run.state.status, "blocked");
    assert.match(withSetup.run.state.blockReason ?? "", /workspace setup failed/);

    const skipped = await start(
      FAILING_SETUP.replace("  dev:\n", "  dev:\n    setup: false\n"),
      happyScript(),
    );
    await runToEnd(skipped);
    assert.equal(skipped.run.state.status, "done", skipped.run.state.blockReason);
    assert.ok((await events(skipped)).some((e) => e.type === "setup" && e.skipped === true));
  });

  test("a run started from another gets its outputs in the steps that need no earlier step", async () => {
    const first = await start(DEV_PROCESS, happyScript());
    await first.drive();
    assert.equal(first.run.state.pause?.step, "design");

    const d = deps(DEV_PROCESS, happyScript());
    const second = await startRun(d, { repo: first.repo, task: "Now fix it.", from: first.run.state.runId });
    await drive(d, second);
    const prompts = Object.fromEntries(d.agent.calls.map((c) => [c.key, c.prompt]));
    assert.match(
      prompts.research ?? "",
      new RegExp(`<earlier_run id="${first.run.state.runId}" process="dev"`),
    );
    assert.match(prompts.research ?? "", /sum\(\) subtracts/);
    assert.match(prompts.research ?? "", /Make sum\(\) add\./, "the earlier run's task is shown");
    assert.doesNotMatch(
      prompts.design ?? "",
      /<earlier_run/,
      "later steps get it through the first step's output",
    );
    const started = (await readEventLines(path.join(second.store.dir, "events.jsonl"))).map((l) =>
      JSON.parse(l),
    )[0];
    assert.equal(started.from, first.run.state.runId);
  });

  test("starting from a run that does not exist or found nothing is refused", async () => {
    const ctx = await start(DEV_PROCESS, happyScript());
    const d = deps(DEV_PROCESS, happyScript());
    await assert.rejects(startRun(d, { repo: ctx.repo, task: "x", from: "nope" }), /run "nope" not found/);
    await assert.rejects(
      startRun(d, { repo: ctx.repo, task: "x", from: ctx.run.state.runId }),
      /has no finished step to continue from/,
    );
  });
});
