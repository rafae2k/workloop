import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { describe, test } from "node:test";
import { type FakeScript, FakeAgent } from "../src/agents/fake.ts";
import { type ConversationUi, ProcessController } from "../src/conversation/controller.ts";
import { runsDirFor } from "../src/engine/state.ts";
import { DEV_PROCESS, FACT, PLAN, SUM_FIXED, happyScript, makeRepo, useTempHome } from "./helpers.ts";

class FakeUi implements ConversationUi {
  interactive = true;
  confirmAnswer = true;
  widgets: (string[] | undefined)[] = [];
  posts: { text: string; wake: boolean }[] = [];
  confirms: string[] = [];
  widget(lines: string[] | undefined) {
    this.widgets.push(lines);
  }
  status() {}
  post(text: string, wake: boolean) {
    this.posts.push({ text, wake });
  }
  async confirm(title: string) {
    this.confirms.push(title);
    return this.confirmAnswer;
  }
  picks: (string | undefined)[] = [];
  inputs: (string | undefined)[] = [];
  selects: { title: string; options: string[] }[] = [];
  async select(title: string, options: string[]) {
    this.selects.push({ title, options });
    const pick = this.picks.shift();
    return pick === undefined ? undefined : options.find((o) => o.startsWith(pick));
  }
  async input() {
    return this.inputs.shift();
  }
  lastWidget(): string {
    return (this.widgets.filter(Boolean).at(-1) ?? []).join("\n");
  }
}

async function setup(script: FakeScript) {
  await useTempHome();
  const repo = await makeRepo({ "workloop.yaml": DEV_PROCESS });
  const ui = new FakeUi();
  const agent = new FakeAgent(script);
  const controller = new ProcessController({ cwd: repo, agentFor: () => agent, ui: () => ui });
  return { repo, ui, agent, controller };
}

describe("conversation: a chat session drives processes", () => {
  test("the system prompt section lists the processes and how to use them; no file means no section", async () => {
    const { controller } = await setup(happyScript());
    const section = (await controller.describe()) ?? "";
    assert.match(section, /- dev \(default\)/);
    assert.match(section, /research → design\[you approve\] → build\(per task\) → review\[you approve\]/);
    assert.match(section, /Never decide or approve for the user/);
    await useTempHome();
    const empty = new ProcessController({
      cwd: await makeRepo(),
      agentFor: () => new FakeAgent({}),
      ui: () => undefined,
    });
    assert.equal(await empty.describe(), undefined);
  });

  test("start returns at once; the run pauses, wakes the chat with the output, and the widget shows the steps", async () => {
    const { controller, ui } = await setup(happyScript());
    const reply = await controller.start("Make sum() add.");
    assert.match(reply, /^Started run .* \(process dev: research → design → build → review\)/);
    const state = await controller.settled();
    assert.equal(state.pause?.step, "design");
    const post = ui.posts.at(-1);
    assert.equal(post?.wake, true);
    assert.match(
      post?.text ?? "",
      /PAUSED[\s\S]*Waiting for the user to approve "design"[\s\S]*"goal": "fix sum"/,
    );
    assert.match(
      ui.lastWidget(),
      /^⏸ dev · waiting for your approval in design.*\n {2}✓ research {2}⏸ design {2}· build {2}· review\n {2}\d+ agent calls? · \d+s$/,
    );
    assert.ok(
      ui.widgets.every((w) => !/▸ dev · design[^\n]*\n[^\n]*\n {2}research ·/.test((w ?? []).join("\n"))),
      "the previous step's activity is not shown under the next step",
    );
  });

  test("decisions need the human's dialog: declined changes nothing, confirmed continues to the end", async () => {
    const { controller, ui } = await setup(happyScript());
    await controller.start("Make sum() add.");
    await controller.settled();
    ui.confirmAnswer = false;
    assert.match(await controller.decide("approve", undefined, undefined), /did not confirm/);
    assert.equal((await controller.settled()).pause?.step, "design");
    ui.interactive = false;
    assert.match(await controller.decide("approve", undefined, undefined), /need the interactive UI/);
    ui.interactive = true;
    ui.confirmAnswer = true;
    assert.match(await controller.decide("approve", undefined, undefined), /Approved "design"/);
    assert.equal((await controller.settled()).pause?.step, "review");
    assert.match(
      ui.posts.at(-1)?.text ?? "",
      /Waiting for the user to approve "review"[\s\S]*Changes so far:\n```diff[\s\S]*\+  return a \+ b;/,
      "the pause message carries the diff, so the chat agent needs no extra status call",
    );
    await controller.humanDecision("approve");
    const done = await controller.settled();
    assert.equal(done.status, "done");
    const last = ui.posts.at(-1)?.text ?? "";
    assert.match(
      last,
      /DONE[\s\S]*✓ followed the process[\s\S]*NOT CERTIFIED[\s\S]*final\.patch[\s\S]*```diff[\s\S]*\+  return a \+ b;/,
    );
    assert.deepEqual(ui.confirms, ['Approve "design" and continue?', 'Approve "design" and continue?']);
  });

  test("the choices dialog applies the user's pick without a second dialog; writing in the chat changes nothing", async () => {
    const { controller, ui, agent } = await setup(happyScript());
    await controller.start("Make sum() add.");
    await controller.settled();
    ui.picks.push("Something");
    assert.match(await controller.choose(), /write in the chat first/);
    assert.deepEqual(ui.selects[0]?.options, [
      "Approve and continue to build",
      "Send back with an instruction",
      "Something else (write in the chat)",
    ]);
    ui.picks.push("Send back");
    ui.inputs.push("  ");
    assert.match(await controller.choose(), /write in the chat first/, "an empty instruction sends nothing");
    assert.equal((await controller.settled()).pause?.step, "design");
    ui.picks.push("Approve");
    assert.match(await controller.choose(), /Approved "design"/);
    assert.equal((await controller.settled()).pause?.step, "review");
    ui.picks.push("Send back");
    ui.inputs.push("Also handle strings");
    await controller.choose();
    await controller.settled();
    assert.match(
      agent.calls.at(-1)?.prompt ?? "",
      /A human rejected the result of "review":\nAlso handle strings/,
    );
    assert.deepEqual(ui.confirms, []);
  });

  test("reject sends the run back with the user's words", async () => {
    const script = happyScript();
    script.design = [{ submit: PLAN }, { submit: PLAN }];
    const { controller, agent } = await setup(script);
    await controller.start("Make sum() add.");
    await controller.settled();
    await controller.decide("reject", "Also handle strings", "design");
    await controller.settled();
    assert.match(
      agent.calls.at(-1)?.prompt ?? "",
      /A human rejected the result of "design":\nAlso handle strings/,
    );
  });

  test("send reaches the agent working now in its session: no restart, no extra attempt", async () => {
    const script = happyScript();
    script.research = [{ waitMs: 300, submit: FACT }];
    const { controller, agent } = await setup(script);
    await controller.start("Make sum() add.");
    while (agent.calls.length === 0) await new Promise((r) => setTimeout(r, 20));
    assert.match(
      await controller.message("Look at src/sum.js first", "send"),
      /Delivered to the agent working now/,
    );
    const state = await controller.settled();
    assert.equal(state.pause?.step, "design");
    assert.equal(agent.calls.filter((c) => c.key === "research").length, 1);
    assert.deepEqual(agent.live, [{ key: "research", text: "Look at src/sum.js first" }]);
    assert.equal(state.steps.research?.attempts, 1);
    const events = await readFile(path.join(runsDirFor(state.repo), state.runId, "events.jsonl"), "utf8");
    assert.match(events, /"type":"human_message".*"delivered":"live"/);
  });

  test("send with no agent working goes to the next attempt", async () => {
    const script = happyScript();
    script.research = [{ waitMs: 10_000, submit: FACT }, { submit: FACT }];
    const { controller, agent } = await setup(script);
    await controller.start("Make sum() add.");
    while (agent.calls.length === 0) await new Promise((r) => setTimeout(r, 20));
    await controller.message("", "stop");
    await controller.settled();
    assert.match(await controller.message("Keep the diff tiny", "send"), /next agent attempt gets it/);
    await controller.message("", "resume");
    await controller.settled();
    assert.match(agent.calls[1]?.prompt ?? "", /Keep the diff tiny/);
  });

  test("a stopped attempt's leftovers are saved as a patch and the next attempt is told to clean them up", async () => {
    const script = happyScript();
    script["build#T1"] = [
      {
        draft: { "scratch.txt": "debug", "src/sum.js": "half done" },
        waitMs: 10_000,
        submit: { summary: "x" },
      },
      { write: { "src/sum.js": SUM_FIXED }, delete: ["scratch.txt"], submit: { summary: "fixed" } },
    ];
    const { controller, agent } = await setup(script);
    await controller.start("Make sum() add.");
    await controller.settled();
    await controller.humanDecision("approve");
    while (!agent.calls.some((c) => c.key === "build#T1")) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 100));
    await controller.message("", "stop");
    const stopped = await controller.settled();
    const dir = path.join(runsDirFor(stopped.repo), stopped.runId);
    const saved = (await readdir(dir)).filter((f) => f.startsWith("stopped-"));
    assert.equal(saved.length, 1);
    assert.match(await readFile(path.join(dir, saved[0] ?? ""), "utf8"), /scratch\.txt[\s\S]*\+debug/);
    await controller.message("", "resume");
    const after = await controller.settled();
    assert.equal(after.pause?.step, "review");
    const retry = agent.calls.filter((c) => c.key === "build#T1")[1]?.prompt ?? "";
    assert.match(
      retry,
      /stopped before it finished and left these changes[\s\S]*A scratch\.txt[\s\S]*M src\/sum\.js/,
    );
    assert.equal(after.steps.build?.items?.T1?.attempts, 1, "the stopped attempt does not count");
  });

  test("stop pauses the run; resume (confirmed) continues with the user's message", async () => {
    const script = happyScript();
    script.research = [{ waitMs: 10_000, submit: FACT }, { submit: FACT }];
    const { controller, agent, ui } = await setup(script);
    await controller.start("Make sum() add.");
    while (agent.calls.length === 0) await new Promise((r) => setTimeout(r, 20));
    await controller.message("User wants to pause and think", "stop");
    const stopped = await controller.settled();
    assert.equal(stopped.pause?.kind, "stopped");
    assert.match(ui.posts.at(-1)?.text ?? "", /Stopped by the user before "research"/);
    assert.match(ui.lastWidget(), /⏸ dev · stopped by you before research/);
    assert.match(await controller.message("Use the README too", "resume"), /Resumed/);
    const after = await controller.settled();
    assert.equal(after.pause?.step, "design");
    assert.match(agent.calls[1]?.prompt ?? "", /Use the README too/);
    assert.doesNotMatch(
      agent.calls[1]?.prompt ?? "",
      /pause and think/,
      "the stop reason is not sent to agents",
    );
  });

  test("agent_spawn runs configured agents in parallel and labels fake results", async () => {
    const { controller } = await setup({
      "spawn-1": [{ waitMs: 200, submit: { result: "sum subtracts (src/sum.js:2)" } }],
      "spawn-2": [{ waitMs: 200, submit: { result: "one test exists" } }],
    });
    const started = Date.now();
    const out = await controller.spawn([
      { agent: "researcher", task: "What does sum do?" },
      { agent: "reviewer", task: "Which tests exist?" },
    ]);
    assert.ok(Date.now() - started < 380, "agents ran in parallel");
    assert.match(out, /### researcher \[fake\]: What does sum do\?\nsum subtracts \(src\/sum\.js:2\)/);
    assert.match(out, /### reviewer \[fake\]: Which tests exist\?\none test exists/);
    assert.match(await controller.spawn([{ agent: "nobody", task: "x" }]), /Unknown agent\(s\): nobody/);
  });

  test("a second run cannot start while one is running", async () => {
    const script = happyScript();
    script.research = [{ waitMs: 500, submit: FACT }];
    const { controller } = await setup(script);
    await controller.start("one");
    assert.match(await controller.start("two"), /is still running/);
    await controller.settled();
  });
});

void SUM_FIXED;
