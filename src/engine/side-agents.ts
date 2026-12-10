import path from "node:path";
import type { AgentRequest, AgentResult } from "../agents/types.ts";
import type { OutputSpec, Step } from "../process/spec.ts";
import { readStandards } from "../process/standards.ts";
import { shell, tail } from "../workspace/exec.ts";
import { restoreTree, treeHash } from "../workspace/git.ts";
import type { EngineDeps, Run } from "./engine.ts";

/** Per attempt: a builder that keeps asking is not building. */
export const MAX_HELPER_CALLS = 8;

const ANSWER: OutputSpec = { answer: { type: "string", optional: false } };
const FINDINGS: OutputSpec = {
  findings: {
    type: "list",
    optional: false,
    items: {
      file: { type: "string", optional: false },
      line: { type: "number", optional: false },
      problem: { type: "string", optional: false },
      command: { type: "string", optional: false },
    },
  },
};

interface SideCall {
  role: "helper" | "slice-review";
  agentName: string;
  step: Step;
  itemId?: string;
  system: string;
  prompt: string;
  output: OutputSpec;
}

/**
 * Runs an agent that is not the step's own (a consulted helper, a slice reviewer). It is read-only:
 * a change to the tree is reverted. Calls may overlap; the bookkeeping after each one does not.
 */
async function runSideAgent(deps: EngineDeps, run: Run, call: SideCall): Promise<AgentResult> {
  const { state, store } = run;
  const agent = deps.config.agents[call.agentName];
  if (!agent) throw new Error(`unknown agent ${call.agentName}`);
  const before = await treeHash(state.worktree);
  state.usage.agentCalls += 1;
  const unit = call.itemId ? `${call.step.id}--${call.itemId}` : call.step.id;
  const logName = `${String(state.usage.agentCalls).padStart(3, "0")}-${unit}-${call.role}-${call.agentName}`;
  const request: AgentRequest = {
    runId: state.runId,
    stepId: call.step.id,
    itemId: call.itemId,
    agentName: call.agentName,
    agent,
    cwd: state.worktree,
    repo: state.repo,
    system: call.system,
    prompt: call.prompt,
    output: call.output,
    returnTargets: [],
    logFile: store.agentLog(logName),
    signal: run.current?.signal,
    role: call.role,
  };
  const result = await deps.agent.run(request);
  const bookkeeping = (run.sideQueue ?? Promise.resolve()).then(async () => {
    state.usage.tokens += result.usage.tokens;
    state.usage.costUsd += result.usage.costUsd;
    if (!result.usage.metered) state.usage.unmeteredCalls += 1;
    const changed = (await treeHash(state.worktree)) !== before;
    if (changed) await restoreTree(state.worktree, before);
    await store.event("side_agent_finished", {
      step: call.step.id,
      item: call.itemId,
      role: call.role,
      agent: call.agentName,
      outcome: result.kind,
      model: result.model,
      tokens: result.usage.tokens,
      costUsd: result.usage.costUsd,
      revertedChanges: changed,
      ms: result.ms,
      log: path.relative(store.dir, store.agentLog(logName)),
    });
  });
  run.sideQueue = bookkeeping.catch(() => undefined);
  await bookkeeping;
  return result;
}

function workspaceNote(run: Run): string {
  const { worktree, repo } = run.state;
  return `Your working directory is ${worktree}, a git worktree made for this run. Work only there, with relative paths. ${repo} is the user's own checkout: do not read or change it.`;
}

/** The `ask_agent` capability of an agent whose config lists `canAsk`. */
export function helpersFor(
  deps: EngineDeps,
  run: Run,
  step: Step,
  itemId: string | undefined,
  budgetProblem: () => string | undefined,
): AgentRequest["helpers"] {
  const names = deps.config.agents[step.agent]?.canAsk ?? [];
  if (names.length === 0) return undefined;
  let calls = 0;
  return {
    agents: names,
    async ask(name, question) {
      const helper = deps.config.agents[name];
      if (!helper || !names.includes(name))
        return `No such helper "${name}". Available: ${names.join(", ")}.`;
      if (++calls > MAX_HELPER_CALLS)
        return `Limit of ${MAX_HELPER_CALLS} helper calls for this attempt reached. Continue with what you know.`;
      const budget = budgetProblem();
      if (budget) return `Cannot consult ${name}: ${budget}.`;
      deps.log?.(`  ↳ ${step.id} asks ${name}`);
      const result = await runSideAgent(deps, run, {
        role: "helper",
        agentName: name,
        step,
        itemId,
        output: ANSWER,
        system: [
          `Another agent of a workloop run (step "${step.id}") is consulting you while it works. Answer its question and nothing else.`,
          "You are READ-ONLY: any file you change is reverted. Do not write reports or files.",
          "Finish by calling `submit` once with `answer`: the facts, each with a source the other agent can open (file:line, a command and its output, or a URL). Say what you could not establish.",
          ...(helper.instructions.trim() ? ["", "Your role:", helper.instructions.trim()] : []),
        ].join("\n"),
        prompt: `<workspace>\n${workspaceNote(run)}\n</workspace>\n\n<question>\n${question}\n</question>\n\n<run_task note="Context only; answer the question above.">\n${run.state.task}\n</run_task>`,
      });
      if (result.kind === "submit") return String(result.output.answer ?? "");
      if (result.kind === "ask")
        return `${name} could not answer without a human decision: ${result.question}`;
      if (result.kind === "error") return `${name} failed: ${result.message}`;
      return `${name} gave no answer (${result.kind}).`;
    },
  };
}

export interface Proof {
  proven: string[];
  unproven: string[];
}

/**
 * A proof must fail because of the problem, not because the command itself is broken: a missing
 * program (126/127) or a failed `cd` proves nothing.
 */
function couldNotRun(code: number, stderr: string): boolean {
  return code === 126 || code === 127 || /\bcd: [^\n]*(no such file|not a directory|can't cd)/i.test(stderr);
}

/** Runs each finding's command: a finding is proven only when its command fails in the worktree. */
export async function proveFindings(worktree: string, findings: Record<string, unknown>[]): Promise<Proof> {
  const proven: string[] = [];
  const unproven: string[] = [];
  for (const f of findings) {
    const label = `${String(f.file)}:${String(f.line)} ${String(f.problem)}`;
    const command = typeof f.command === "string" ? f.command.trim() : "";
    if (!command || /^(false|exit\s+[1-9]\d*|true)$/.test(command)) {
      unproven.push(label);
      continue;
    }
    const before = await treeHash(worktree);
    const result = await shell(command, worktree, 300);
    if ((await treeHash(worktree)) !== before) {
      await restoreTree(worktree, before);
      unproven.push(`${label} (proof command modified files; ignored)`);
    } else if (couldNotRun(result.code, result.stderr)) {
      unproven.push(`${label} (proof command could not run: ${tail(result.stderr.trim(), 200)})`);
    } else if (result.code !== 0) {
      proven.push(
        `${label}\nreproduce: ${command}\n${tail(`${result.stdout}\n${result.stderr}`.trim(), 1200)}`,
      );
    } else {
      unproven.push(`${label} (proof command passed)`);
    }
  }
  return { proven, unproven };
}

export type SliceReview =
  | { kind: "clean" }
  | { kind: "findings"; proven: string[] }
  | { kind: "interrupted" }
  | { kind: "failed"; reason: string };

/** Reviews one finished unit before it is committed. Unproven findings become run notes. */
export async function reviewSlice(
  deps: EngineDeps,
  run: Run,
  step: Step,
  unit: { key: string; itemId?: string; item?: Record<string, unknown>; startTree: string; tree: string },
  builderOutput: Record<string, unknown>,
): Promise<SliceReview> {
  const review = step.reviewEach;
  if (!review) return { kind: "clean" };
  const reviewer = deps.config.agents[review.agent];
  if (!reviewer) return { kind: "failed", reason: `unknown agent ${review.agent}` };
  deps.log?.(`  ⌕ ${unit.key} reviewed by ${review.agent}`);
  const standards = readStandards(run.state.repo, reviewer.standards);
  const result = await runSideAgent(deps, run, {
    role: "slice-review",
    agentName: review.agent,
    step,
    itemId: unit.itemId,
    output: FINDINGS,
    system: [
      `You review one unit of work of a workloop run (step "${step.id}") before it is committed. It already passed the step's checks.`,
      "You are READ-ONLY: any file you change is reverted.",
      "Report only problems this change causes that are reachable with the inputs of this work item: wrong behavior, a broken decision, a missed requirement. No style.",
      "Finish by calling `submit` once with `findings` (an empty list when the change is sound). workloop runs each finding's `command` from the repository root; it counts only if it fails because of the problem. Use relative paths.",
      ...(reviewer.instructions.trim() ? ["", "Your role:", reviewer.instructions.trim()] : []),
    ].join("\n"),
    prompt: [
      `<task>\n${run.state.task}\n</task>`,
      `<workspace>\n${workspaceNote(run)}\nThe change under review is uncommitted: \`git diff ${unit.startTree}\` shows it, and \`git status --short\` lists new files.\n</workspace>`,
      ...(unit.item ? [`<work_item>\n${JSON.stringify(unit.item, null, 2)}\n</work_item>`] : []),
      `<author_output>\n${JSON.stringify(builderOutput, null, 2)}\n</author_output>`,
      ...(standards.length
        ? [
            `<standards>\n${standards.map((s) => `<standard name="${s.name}">\n${s.text.trim()}\n</standard>`).join("\n")}\n</standards>`,
          ]
        : []),
    ].join("\n\n"),
  });
  if (result.kind === "interrupted") return { kind: "interrupted" };
  if (result.kind !== "submit")
    return {
      kind: "failed",
      reason: `slice review of ${unit.key} by ${review.agent} did not finish (${result.kind}${result.kind === "error" ? `: ${result.message}` : ""})`,
    };
  const findings = (Array.isArray(result.output.findings) ? result.output.findings : []) as Record<
    string,
    unknown
  >[];
  const { proven, unproven } = await proveFindings(run.state.worktree, findings);
  run.state.notes.push(...unproven.map((n) => `unproven slice review note (${unit.key}): ${n}`));
  await run.store.event("slice_review", {
    step: step.id,
    item: unit.itemId,
    tree: unit.tree,
    proven: proven.length,
    unproven: unproven.length,
  });
  return proven.length ? { kind: "findings", proven } : { kind: "clean" };
}
