import { createHash, randomBytes } from "node:crypto";
import { appendFile, mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export interface CheckResult {
  name: string;
  ok: boolean;
  detail: string;
  ms: number;
}

export interface UnitRecord {
  status: "pending" | "done" | "stale";
  attempts: number;
  malformed: number;
  output?: unknown;
  /** Output from before a backtrack, shown to the agent so it revises instead of restarting. */
  previousOutput?: unknown;
  startTree?: string;
  doneTree?: string;
  checks?: CheckResult[];
  /** The work item this unit built, in canonical JSON: an unchanged item can be kept after a backtrack. */
  definition?: string;
  sliceReviewRounds?: number;
}

export interface StepRecord extends UnitRecord {
  items?: Record<string, UnitRecord>;
  /** Units finished before a backtrack to an earlier step; kept when the revised plan repeats the item and its checks still pass. */
  previousItems?: Record<string, UnitRecord>;
  reviewRounds: number;
}

export type RunStatus = "running" | "paused" | "done" | "blocked";

export interface RunState {
  schema: 1;
  runId: string;
  agentKind: "pi" | "fake";
  repo: string;
  worktree: string;
  baseCommit: string;
  /** Branch the run commits to (workloop/<runId>), when commits are on. Never pushed. */
  branch?: string;
  processName: string;
  configSha256: string;
  task: string;
  status: RunStatus;
  pause?: { kind: "approval" | "question" | "stopped"; step: string; question?: string };
  blockReason?: string;
  cursor: { step: number; item: number };
  steps: Record<string, StepRecord>;
  feedback: Record<string, string>;
  backtracks: number;
  usage: { agentCalls: number; tokens: number; costUsd: number; unmeteredCalls: number; activeMs: number };
  notes: string[];
  setupDone: boolean;
  /** An earlier run this one continues from (e.g. a diagnosis): its outputs go to the steps that need no earlier step. */
  from?: { runId: string; process: string; task: string; outputs: Record<string, unknown> };
  final?: { tree: string; patchSha256: string; checks: CheckResult[]; branch?: string; head?: string };
  createdAt: string;
  updatedAt: string;
}

export function workloopHome(): string {
  return process.env.WORKLOOP_HOME ?? path.join(os.homedir(), ".workloop");
}

export function runsDirFor(repo: string): string {
  const slug = `${path.basename(repo)}-${createHash("sha256").update(repo).digest("hex").slice(0, 8)}`;
  return path.join(workloopHome(), "runs", slug);
}

export function newRunId(now = new Date()): string {
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\..+/, "").replace("T", "-");
  return `${stamp}-${randomBytes(2).toString("hex")}`;
}

export interface RunEvent {
  seq: number;
  at: string;
  type: string;
  [key: string]: unknown;
}

/**
 * Files of one run. state.json is the resumable state; events.jsonl is the append-only log
 * that certification replays. Each event carries the hash of the previous one, so editing or
 * deleting a line is detectable (it is tamper-evident, not tamper-proof).
 */
export class RunStore {
  readonly dir: string;
  private lastHash = "";
  private seq = 0;
  constructor(dir: string) {
    this.dir = dir;
  }
  get statePath(): string {
    return path.join(this.dir, "state.json");
  }
  get eventsPath(): string {
    return path.join(this.dir, "events.jsonl");
  }
  get worktree(): string {
    return path.join(this.dir, "worktree");
  }
  agentLog(name: string): string {
    return path.join(this.dir, "agents", `${name}.jsonl`);
  }

  async init(): Promise<void> {
    await mkdir(path.join(this.dir, "agents"), { recursive: true });
    await this.loadChain();
  }

  async save(state: RunState): Promise<void> {
    state.updatedAt = new Date().toISOString();
    const tmp = `${this.statePath}.tmp`;
    await writeFile(tmp, `${JSON.stringify(state, null, 2)}\n`);
    await rename(tmp, this.statePath);
  }

  async load(): Promise<RunState> {
    const data = JSON.parse(await readFile(this.statePath, "utf8")) as unknown;
    return assertRunState(data, this.statePath);
  }

  async event(type: string, fields: Record<string, unknown> = {}): Promise<RunEvent> {
    const event = { seq: ++this.seq, at: new Date().toISOString(), type, ...fields, prev: this.lastHash };
    const line = JSON.stringify(event);
    this.lastHash = createHash("sha256").update(line).digest("hex");
    await appendFile(this.eventsPath, `${line}\n`);
    return event;
  }

  private async loadChain(): Promise<void> {
    const lines = await readEventLines(this.eventsPath);
    const last = lines.at(-1);
    if (!last) return;
    this.lastHash = createHash("sha256").update(last).digest("hex");
    this.seq = (JSON.parse(last) as RunEvent).seq;
  }
}

export async function readEventLines(file: string): Promise<string[]> {
  try {
    return (await readFile(file, "utf8")).split("\n").filter(Boolean);
  } catch {
    return [];
  }
}

function assertRunState(data: unknown, file: string): RunState {
  const s = data as Partial<RunState> | null;
  const ok =
    s &&
    s.schema === 1 &&
    typeof s.runId === "string" &&
    typeof s.worktree === "string" &&
    typeof s.baseCommit === "string" &&
    typeof s.processName === "string" &&
    (s.agentKind === "pi" || s.agentKind === "fake") &&
    ["running", "paused", "done", "blocked"].includes(String(s.status)) &&
    s.cursor &&
    typeof s.cursor.step === "number" &&
    s.steps &&
    typeof s.steps === "object" &&
    s.usage &&
    typeof s.usage.agentCalls === "number";
  if (!ok) throw new Error(`${file} is not a valid workloop run state`);
  return s as RunState;
}

export async function listRuns(repo: string): Promise<string[]> {
  try {
    return (await readdir(runsDirFor(repo))).sort();
  } catch {
    return [];
  }
}
