import type { Agent, OutputSpec } from "../process/spec.ts";

export interface AgentRequest {
  runId: string;
  stepId: string;
  itemId?: string;
  agentName: string;
  agent: Agent;
  cwd: string;
  /** The user's own checkout. The agent works only in `cwd`; tool calls that touch `repo` are blocked. */
  repo?: string;
  /** Appended to the agent's system prompt: its instructions plus the step contract. */
  system: string;
  prompt: string;
  output: OutputSpec;
  /** Earlier steps this step may send the run back to. Empty means no return tool. */
  returnTargets: string[];
  logFile: string;
  /** Aborting it stops the agent; the runner then returns { kind: "interrupted" }. */
  signal?: AbortSignal;
  /**
   * The runner hands over a way to put a human message into the agent's live session (undefined when
   * the session ends); the function returns false when the session cannot take it.
   */
  liveMessages?: (deliver: ((text: string) => boolean) | undefined) => void;
  /** Called with a short line for each tool the agent starts (live progress). */
  onActivity?: (line: string) => void;
  /** Other agents this one may consult; `ask` resolves to the answer, or to why there is none. */
  helpers?: { agents: string[]; ask(agent: string, question: string): Promise<string> };
  /** How the engine uses this call when it is not the step's own agent. */
  role?: "helper" | "slice-review";
}

export type AgentOutcome =
  | { kind: "submit"; output: Record<string, unknown> }
  | { kind: "return"; to: string; reason: string; evidence: string }
  | { kind: "ask"; question: string }
  | { kind: "none"; text: string }
  | { kind: "error"; message: string }
  | { kind: "interrupted" };

export interface AgentUsage {
  tokens: number;
  costUsd: number;
  /** False when the provider reported zero cost (e.g. a subscription bridge); cost budgets cannot meter it. */
  metered: boolean;
}

export type AgentResult = AgentOutcome & { usage: AgentUsage; model: string; ms: number };

/** The only thing the engine knows about agents. Pi and the scripted fake both implement it. */
export interface AgentRunner {
  readonly kind: "pi" | "fake";
  run(request: AgentRequest): Promise<AgentResult>;
}
