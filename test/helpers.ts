import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { type FakeScript, FakeAgent } from "../src/agents/fake.ts";
import { drive, type EngineDeps, type Run, startRun } from "../src/engine/engine.ts";
import { parseConfigText } from "../src/process/load.ts";

export const SUM_SRC = "export function sum(a, b) {\n  return a - b;\n}\n";
export const SUM_FIXED = "export function sum(a, b) {\n  return a + b;\n}\n";
export const SUM_TEST =
  'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { sum } from "../src/sum.js";\n\ntest("sum", () => {\n  assert.equal(sum(2, 3), 5);\n});\n';

/** A throwaway git repo with a deliberately broken sum() and a test that exposes it. */
export async function makeRepo(files: Record<string, string> = {}, forceAdd: string[] = []): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "workloop-test-repo-"));
  const all = {
    "package.json": '{ "type": "module" }\n',
    "src/sum.js": SUM_SRC,
    "test/sum.test.js": SUM_TEST,
    "README.md": "# fixture\n",
    ".gitignore": "out/\n",
    ...files,
  };
  for (const [file, content] of Object.entries(all)) {
    await mkdir(path.dirname(path.join(dir, file)), { recursive: true });
    await writeFile(path.join(dir, file), content);
  }
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("-c", "user.email=t@example.com", "-c", "user.name=t", "add", "-A");
  if (forceAdd.length) git("add", "-f", ...forceAdd);
  git("-c", "user.email=t@example.com", "-c", "user.name=t", "commit", "-qm", "base");
  return dir;
}

export async function useTempHome(): Promise<void> {
  process.env.WORKLOOP_HOME = await mkdtemp(path.join(os.tmpdir(), "workloop-test-home-"));
}

export const AGENTS = `
agents:
  researcher: { model: fake/scripted, tools: [read], instructions: "Find facts." }
  architect: { model: fake/scripted, tools: [read] }
  builder: { model: fake/scripted }
  reviewer: { model: fake/scripted, tools: [read, bash] }
`;

/** research → design (approval) → build (per task) → review (approval). */
export const DEV_PROCESS = `version: 1
budget: { agentCalls: 30, minutes: 30, backtracks: 3 }
rules:
  tests: { run: "node --test test/", message: "Fix the code, not the tests." }
${AGENTS}
processes:
  dev:
    steps:
      - id: research
        agent: researcher
        readOnly: true
        goal: Find facts.
        output:
          facts: { list: { id: string, claim: string, source: string } }
      - id: design
        agent: architect
        readOnly: true
        needs: [research]
        approval: true
        goal: Plan tasks.
        output:
          tasks: { list: { id: string, goal: string, done: "string[]" } }
      - id: build
        agent: builder
        needs: [research, design]
        forEach: design.tasks
        canReturnTo: [research, design]
        maxAttempts: 3
        goal: Build it.
        output:
          summary: string
        checks:
          - use: tests
          - builtin: no-new-markdown
      - id: review
        agent: reviewer
        readOnly: true
        approval: true
        review: { fixStep: build, maxRounds: 2 }
        goal: Review.
        output:
          findings: { list: { file: string, line: number, problem: string, command: string } }
`;

export const FACT = { facts: [{ id: "F1", claim: "sum() subtracts", source: "src/sum.js:2" }] };
export const PLAN = { tasks: [{ id: "T1", goal: "fix sum", done: ["node --test test/sum.test.js"] }] };

export function happyScript(): FakeScript {
  return {
    research: [{ submit: FACT }],
    design: [{ submit: PLAN }],
    "build#T1": [{ write: { "src/sum.js": SUM_FIXED }, submit: { summary: "fixed" } }],
    review: [{ submit: { findings: [] } }],
  };
}

export function deps(yaml: string, script: FakeScript): EngineDeps & { agent: FakeAgent } {
  const loaded = parseConfigText(yaml, "process.yaml");
  return { config: loaded.config, configSha256: loaded.sha256, agent: new FakeAgent(script) };
}

export async function start(
  yaml: string,
  script: FakeScript,
  files?: Record<string, string>,
  processName?: string,
  forceAdd: string[] = [],
) {
  await useTempHome();
  const repo = await makeRepo(files, forceAdd);
  const d = deps(yaml, script);
  const run: Run = await startRun(d, { repo, task: "Make sum() add.", processName });
  return { repo, d, run, drive: () => drive(d, run) };
}
