import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { guardProcessAgent, guardToolCall } from "../src/agents/guard.ts";
import { workloopHome } from "../src/engine/state.ts";
import { changesFiles, editsProcessFile, firstSentence, splitArgs } from "../src/pi-extension.ts";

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

test("process agents work only in the run's worktree, not in the user's checkout", async () => {
  // Real directories under /tmp, which macOS spells /private/tmp once resolved: both spellings must be caught.
  const root = await mkdtemp(path.join("/tmp", "workloop-scope-"));
  const repo = path.join(root, "cart");
  const workdir = path.join(root, "home", "runs", "r1", "worktree");
  await mkdir(repo, { recursive: true });
  await mkdir(workdir, { recursive: true });
  const scope = { workdir, repo: await realpath(repo) };
  const blocked = [
    ["bash", { command: `cd ${scope.repo} && cat >> test/cart.test.js <<'EOF'\nx\nEOF` }], // seen in a real run
    ["bash", { command: `ls ${repo}` }],
    ["write", { path: `${repo}/test/cart.test.js`, content: "x" }],
    ["edit", { path: `${scope.repo}/src/cart.js` }],
    ["read", { path: `${repo}/src/cart.js` }],
  ] as const;
  for (const [tool, input] of blocked)
    assert.match(
      guardProcessAgent(tool, input, scope) ?? "",
      /Work only in your working directory/,
      JSON.stringify(input),
    );
  const allowed = [
    ["bash", { command: "npm test && cat src/cart.js" }],
    ["bash", { command: `cd ${workdir} && npm test` }],
    ["bash", { command: `ls ${repo}-other` }],
    ["write", { path: "test/cart.test.js", content: "x" }],
    ["write", { path: `${workdir}/test/cart.test.js`, content: "x" }],
    ["read", { path: "/usr/share/dict/words" }],
  ] as const;
  for (const [tool, input] of allowed)
    assert.equal(guardProcessAgent(tool, input, scope), undefined, JSON.stringify(input));
});

test("one-line tool results end at a sentence or a word, never mid-word", () => {
  const started =
    "Started run 20261128-003132-0400 (process bugfix: reproduce → fix → review). It works in the background in a git worktree.";
  assert.equal(
    firstSentence(started),
    "Started run 20261128-003132-0400 (process bugfix: reproduce → fix → review).",
  );
  const long = "word ".repeat(40).trim();
  const short = firstSentence(long, 30);
  assert.ok(short.endsWith("word…") && short.length <= 31, short);
});

test("the conversation may edit the process file itself, and nothing else, in a repo with a process", () => {
  const repo = "/work/repo";
  assert.ok(editsProcessFile("edit", { path: "workloop.yaml" }, repo, repo));
  assert.ok(editsProcessFile("write", { path: "/work/repo/workloop.yaml" }, "/work/repo/src", repo));
  assert.ok(editsProcessFile("edit", { path: ".workloop/process.yaml" }, repo, repo));
  assert.ok(!editsProcessFile("edit", { path: "src/workloop.yaml" }, repo, repo));
  assert.ok(!editsProcessFile("edit", { path: "src/cart.js" }, repo, repo));
  assert.ok(!editsProcessFile("bash", { command: "echo x > workloop.yaml" }, repo, repo));
});

test("blockCommands: a process can forbid commands per agent (e.g. production credentials for the builder)", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "workloop-block-"));
  const researcher = {
    workdir: path.join(root, "wt"),
    repo: path.join(root, "repo"),
    blockCommands: [
      /\bwrangler\b/,
      /--force\b/,
      /\bdeploy\b/,
      /\b(cat|less|more|head|tail|grep|rg|sed|awk|xxd|base64|cp|mv)\b[^|;&]*\.envrc/,
      /(^|[;&|]\s*)(printenv|env|set|export)\s*($|[;&|])/,
    ],
  };
  const builder = { ...researcher, blockCommands: [/\.envrc/, /\bwrangler\b/, /\bd1:q\b/] };
  const ok = "source .envrc && pnpm d1:q \"SELECT COUNT(*) FROM orders WHERE created_at >= '2026-11-01'\"";
  assert.equal(guardProcessAgent("bash", { command: ok }, researcher), undefined);
  for (const command of [
    "source .envrc && npx wrangler d1 execute nutool-db --remote --command 'DELETE FROM orders'",
    'source .envrc && pnpm d1:q "SELECT * FROM webhook_log" --force',
    "cat .envrc",
    "grep TOKEN .envrc",
    "source .envrc && printenv",
    "source .envrc && env | grep CLOUD",
    "cd packages/api && pnpm deploy",
  ])
    assert.match(
      guardProcessAgent("bash", { command }, researcher) ?? "",
      /blocked for this agent by the process/,
      command,
    );
  assert.match(guardProcessAgent("bash", { command: ok }, builder) ?? "", /blockCommands/);
  assert.equal(guardProcessAgent("bash", { command: "pnpm vitest run --changed HEAD" }, builder), undefined);
});
