import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { guardProcessAgent, guardToolCall } from "../src/agents/guard.ts";
import { workloopHome } from "../src/engine/state.ts";
import { changesFiles, splitArgs } from "../src/pi-extension.ts";

test("agents cannot make human decisions or edit run records", () => {
  const runDir = path.join(workloopHome(), "runs", "repo-1234", "20260101-000000-abcd");
  assert.match(guardToolCall("bash", { command: "workloop approve" }) ?? "", /human decisions/);
  assert.match(
    guardToolCall("bash", { command: "cd x && node bin/workloop.js reject 'no'" }) ?? "",
    /human decisions/,
  );
  assert.match(
    guardToolCall("bash", { command: `echo {} >> ${runDir}/events.jsonl` }) ?? "",
    /written only by workloop/,
  );
  assert.match(
    guardToolCall("write", { path: `${runDir}/state.json`, content: "{}" }) ?? "",
    /written only by workloop/,
  );
  assert.equal(guardToolCall("bash", { command: `cd ${runDir}/worktree && npm test` }), undefined);
  assert.equal(guardToolCall("write", { path: `${runDir}/worktree/src/state.json` }), undefined);
  assert.equal(guardToolCall("bash", { command: "workloop status" }), undefined);
});

test("/workloop arguments keep quoted task text together", () => {
  assert.deepEqual(splitArgs(`run "fix the \\"sum\\" bug" --process bugfix`), [
    "run",
    'fix the "sum" bug',
    "--process",
    "bugfix",
  ]);
  assert.deepEqual(splitArgs("reject 'too big' --to design"), ["reject", "too big", "--to", "design"]);
});

test("the conversation agent's file-changing tool calls are detected", () => {
  for (const command of [
    "sed -i '' s/a/b/ x.js",
    "echo hi > a.txt",
    "cat a >> b",
    "git apply p.patch",
    "rm -rf src",
    "pnpm add zod",
    "x && mv a b",
  ])
    assert.ok(changesFiles("bash", { command }), command);
  for (const command of [
    "npm test 2>&1 | tail -15",
    "grep -rn qty src",
    "ls > /dev/null",
    "git diff",
    "node -e 'console.log(1>0)'",
    "cat src/a.js",
  ])
    assert.ok(!changesFiles("bash", { command }), command);
  assert.ok(changesFiles("edit", { path: "a" }));
  assert.ok(!changesFiles("read", { path: "a" }));
});

test("process agents cannot change git history; everyday commands still work", () => {
  for (const command of [
    "git commit -qm x",
    "git add a && git commit -m 'x'",
    "git -c user.name=x commit",
    "git push origin HEAD",
    "git reset --hard",
    "git checkout -b x",
    "git stash",
  ])
    assert.match(guardProcessAgent("bash", { command }) ?? "", /workloop commits your work/, command);
  for (const command of [
    "git status",
    "git diff HEAD",
    "git log --oneline -3",
    "git show HEAD:src/a.js",
    "echo 'git commit'",
  ])
    assert.equal(guardProcessAgent("bash", { command }), undefined, command);
  assert.equal(
    guardToolCall("bash", { command: "git commit -m x" }),
    undefined,
    "the user's own Pi agent is not restricted",
  );
});
