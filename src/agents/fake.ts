import { appendFile, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { shell } from "../workspace/exec.ts";
import type { AgentRequest, AgentResult, AgentRunner } from "./types.ts";

/**
 * Scripted agent for tests and dry runs. It is not a model: it writes the files and returns the
 * outcomes listed in the script, in order, per step key ("step" or "step#item"). Runs that use it
 * are recorded with agentKind "fake" and can never be certified.
 */
export interface FakeAction {
  write?: Record<string, string>;
  /** Written before `waitMs`, so a stopped attempt leaves them behind. */
  draft?: Record<string, string>;
  delete?: string[];
  submit?: Record<string, unknown>;
  return?: { to: string; reason: string; evidence: string };
  ask?: string;
  /** End without submitting (malformed turn). The optional text simulates a false claim like "tests pass". */
  none?: string;
  error?: string;
  /** Throw from inside the agent call, simulating a crashed process. */
  crash?: boolean;
  /** Simulate long work: wait this many ms, returning "interrupted" if the run aborts the call meanwhile. */
  waitMs?: number;
  /** Run a shell command in the worktree, like an agent's bash tool (no guard: tests the engine's own checks). */
  shell?: string;
  /** Consult other agents first, like the ask_agent tool; the answers are recorded in `answers`. */
  askAgents?: { agent: string; question: string }[];
  /** Pretend usage, to exercise token and cost budgets. */
  usage?: { tokens: number; costUsd: number };
}

export type FakeScript = Record<string, FakeAction[]>;

export class FakeAgent implements AgentRunner {
  readonly kind = "fake" as const;
  readonly calls: { key: string; prompt: string; system: string }[] = [];
  readonly answers: string[] = [];
  /** Human messages received in a live session, per step key. */
  readonly live: { key: string; text: string }[] = [];
  private readonly script: FakeScript;
  private readonly cursor = new Map<string, number>();

  constructor(script: FakeScript) {
    this.script = script;
  }

  async run(request: AgentRequest): Promise<AgentResult> {
    const own = request.itemId ? `${request.stepId}#${request.itemId}` : request.stepId;
    const key = request.role ? `${request.role}:${request.agentName}` : own;
    this.calls.push({ key, prompt: request.prompt, system: request.system });
    const list = this.script[key] ?? (request.role ? [] : (this.script[request.stepId] ?? []));
    const index = this.cursor.get(key) ?? 0;
    this.cursor.set(key, index + 1);
    const action = list[Math.min(index, list.length - 1)];
    const usage = {
      tokens: action?.usage?.tokens ?? 0,
      costUsd: action?.usage?.costUsd ?? 0,
      metered: Boolean(action?.usage?.costUsd),
    };
    const base = { usage, model: "fake/scripted", ms: 0 };
    await mkdir(path.dirname(request.logFile), { recursive: true });
    await appendFile(
      request.logFile,
      `${JSON.stringify({ fake: true, key, index, action: action ?? null })}\n`,
    );
    if (!action) return { ...base, kind: "error", message: `fake script has no action for ${key}` };
    if (action.crash) throw new Error(`simulated crash in ${key}`);
    request.onActivity?.(`fake: ${Object.keys(action).join(", ")}`);
    await writeFiles(request.cwd, action.draft);
    if (action.waitMs) {
      request.liveMessages?.((text) => {
        this.live.push({ key, text });
        return true;
      });
      const interrupted = await new Promise<boolean>((resolve) => {
        if (request.signal?.aborted) return resolve(true);
        const timer = setTimeout(() => resolve(false), action.waitMs);
        request.signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          resolve(true);
        });
      });
      request.liveMessages?.(undefined);
      if (interrupted) return { ...base, kind: "interrupted" };
    }
    await writeFiles(request.cwd, action.write);
    for (const file of action.delete ?? []) await rm(path.join(request.cwd, file), { force: true });
    for (const ask of action.askAgents ?? [])
      this.answers.push((await request.helpers?.ask(ask.agent, ask.question)) ?? "(no helpers)");
    if (action.shell) await shell(action.shell, request.cwd, 120);
    if (action.error) return { ...base, kind: "error", message: action.error };
    if (action.ask) return { ...base, kind: "ask", question: action.ask };
    if (action.return) return { ...base, kind: "return", ...action.return };
    if (action.submit) return { ...base, kind: "submit", output: action.submit };
    return { ...base, kind: "none", text: action.none ?? "" };
  }
}

async function writeFiles(dir: string, files: Record<string, string> | undefined): Promise<void> {
  for (const [file, content] of Object.entries(files ?? {})) {
    const full = path.join(dir, file);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, content);
  }
}
