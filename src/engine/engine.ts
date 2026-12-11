import { writeFile } from "node:fs/promises";
import path from "node:path";
import type { AgentRunner } from "../agents/types.ts";
import { validateOutput } from "../process/output.ts";
import type { Check, Config, ProcessDef, Step } from "../process/spec.ts";
import { sha256 } from "../process/load.ts";
import { shell, tail } from "../workspace/exec.ts";
import {
  addWorktree,
  changes,
  commitAll,
  commitsBetween,
  dirtyFiles,
  headCommit,
  patch,
  removeWorktree,
  resetTo,
  restoreTree,
  revParse,
  treeHash,
  uncommit,
} from "../workspace/git.ts";
import { CheckMutatedTree, runChecks } from "./checks.ts";
import { helpersFor, proveFindings, reviewSlice } from "./side-agents.ts";
import { readStandards } from "../process/standards.ts";
import { promptFor, systemFor } from "./prompt.ts";
import {
  type CheckResult,
  type RunState,
  RunStore,
  type StepRecord,
  type UnitRecord,
  newRunId,
  runsDirFor,
} from "./state.ts";

export interface EngineDeps {
  config: Config;
  configSha256: string;
  agent: AgentRunner;
  log?: (line: string) => void;
  /** Live activity of the agent working on a unit (tool calls), for progress displays. */
  onActivity?: (unit: string, line: string) => void;
}

export interface Run {
  state: RunState;
  store: RunStore;
  /** Human messages no agent could take live; delivered to the next agent attempt. In memory only. */
  inbox?: string[];
  /** Human messages the working agent received in its live session, recorded when the attempt ends. */
  delivered?: string[];
  /** Hands a message to the step agent working now; false when it cannot take it. */
  live?: (text: string) => boolean;
  /** Aborts the agent attempt in progress (used to stop a run). */
  current?: AbortController;
  /** Set by a human to pause the run at the next safe point. */
  stopRequested?: boolean;
  /** Orders the bookkeeping of side agents (helpers, slice reviews) that ran at the same time. */
  sideQueue?: Promise<void>;
}

/** The step agent working now gets the message in its session, keeping its work; otherwise the next attempt does. */
export function sendToRun(run: Run, message: string): "live" | "queued" {
  if (run.live?.(message)) {
    (run.delivered ??= []).push(message);
    return "live";
  }
  (run.inbox ??= []).push(message);
  return "queued";
}

export function requestStop(run: Run): void {
  run.stopRequested = true;
  run.current?.abort();
}

/**
 * What a stopped attempt left in the worktree: saved as a patch, and told to the next attempt so it
 * keeps what serves the task and removes the rest (it did not write those files itself).
 */
async function leftBehind(run: Run, logName: string, before: string): Promise<string | undefined> {
  const { state, store } = run;
  const after = await treeHash(state.worktree);
  if (after === before) return undefined;
  const files = await changes(state.worktree, before, after);
  const file = path.join(store.dir, `stopped-${logName}.patch`);
  await writeFile(file, await patch(state.worktree, before, after));
  await store.event("left_behind", { files: files.length, patch: path.relative(store.dir, file) });
  const list = files.map((f) => `${f.status} ${f.path}`).join("\n");
  return `An earlier attempt was stopped before it finished and left these changes in the worktree (A added, M modified, D deleted):\n${list}\nKeep what serves the task; undo the rest, such as scratch files, debug code and half-done edits. Do not assume they are correct.`;
}

const MAX_MALFORMED = 3;

function processOf(config: Config, state: RunState): ProcessDef {
  const proc = config.processes[state.processName];
  if (!proc) throw new Error(`process "${state.processName}" is no longer defined in the config`);
  return proc;
}

function emptyStep(): StepRecord {
  return { status: "pending", attempts: 0, malformed: 0, reviewRounds: 0 };
}

export async function startRun(
  deps: EngineDeps,
  options: { repo: string; task: string; processName?: string; from?: string },
): Promise<Run> {
  const processName = options.processName ?? deps.config.defaultProcess;
  const proc = deps.config.processes[processName];
  if (!proc)
    throw new Error(
      `unknown process "${processName}". Processes: ${Object.keys(deps.config.processes).join(", ")}`,
    );
  const from = options.from ? await earlierRun(options.repo, options.from) : undefined;
  const baseCommit = await headCommit(options.repo);
  const dirty = await dirtyFiles(options.repo);
  const runId = newRunId();
  const store = new RunStore(path.join(runsDirFor(options.repo), runId));
  await store.init();
  const worktreeDir = deps.config.workspace.worktreeDir;
  const worktree = worktreeDir ? path.join(options.repo, worktreeDir, `workloop-${runId}`) : store.worktree;
  const branch = deps.config.workspace.commits ? `workloop/${runId}` : undefined;
  try {
    await addWorktree(options.repo, worktree, baseCommit, branch);
  } catch (error) {
    throw new Error(
      `could not create the worktree at ${worktree}. If the repo's git hooks only allow worktrees in a specific ` +
        `folder, set workspace.worktreeDir (e.g. ".claude/worktrees").\n${(error as Error).message.split("\n").slice(-3).join("\n")}`,
    );
  }
  const now = new Date().toISOString();
  const state: RunState = {
    schema: 1,
    runId,
    agentKind: deps.agent.kind,
    repo: options.repo,
    worktree,
    baseCommit,
    branch,
    processName,
    configSha256: deps.configSha256,
    task: options.task,
    status: "running",
    cursor: { step: 0, item: 0 },
    steps: Object.fromEntries(proc.steps.map((s) => [s.id, emptyStep()])),
    feedback: {},
    backtracks: 0,
    usage: { agentCalls: 0, tokens: 0, costUsd: 0, unmeteredCalls: 0, activeMs: 0 },
    notes: dirty.length
      ? [
          `base is commit ${baseCommit.slice(0, 10)}; ${dirty.length} uncommitted change(s) in the repo were not included`,
        ]
      : [],
    setupDone: false,
    ...(from ? { from } : {}),
    createdAt: now,
    updatedAt: now,
  };
  await store.event("run_started", {
    runId,
    process: processName,
    steps: proc.steps.map((s) => s.id),
    configSha256: deps.configSha256,
    baseCommit,
    task: options.task,
    agentKind: deps.agent.kind,
    ...(from ? { from: from.runId } : {}),
  });
  await store.save(state);
  return { state, store };
}

/** What a finished or paused run found, to start another run from it instead of finding it again. */
async function earlierRun(repo: string, runId: string): Promise<NonNullable<RunState["from"]>> {
  const store = new RunStore(path.join(runsDirFor(repo), runId));
  const earlier = await store.load().catch(() => {
    throw new Error(`run "${runId}" not found for this repository (see workloop list)`);
  });
  const outputs = Object.fromEntries(
    Object.entries(earlier.steps)
      .filter(([, rec]) => rec.status === "done" && rec.output !== undefined)
      .map(([id, rec]) => [id, rec.output]),
  );
  if (Object.keys(outputs).length === 0)
    throw new Error(`run "${runId}" has no finished step to continue from`);
  return { runId, process: earlier.processName, task: earlier.task, outputs };
}

/** Runs until the state is no longer "running" (done, paused for a human, or blocked). */
export async function drive(deps: EngineDeps, run: Run): Promise<RunState> {
  while (run.state.status === "running") {
    if (run.stopRequested) {
      run.stopRequested = false;
      const step = processOf(deps.config, run.state).steps[run.state.cursor.step]?.id ?? "end";
      run.state.status = "paused";
      run.state.pause = { kind: "stopped", step };
      await run.store.event("paused", { kind: "stopped", step });
      await run.store.save(run.state);
      break;
    }
    const started = Date.now();
    await advance(deps, run);
    run.state.usage.activeMs += Date.now() - started;
    await run.store.save(run.state);
  }
  return run.state;
}

async function block(run: Run, reason: string): Promise<void> {
  run.state.status = "blocked";
  run.state.blockReason = reason;
  await run.store.event("blocked", { reason });
}

function budgetProblem(config: Config, state: RunState): string | undefined {
  const { budget } = config;
  const u = state.usage;
  if (budget.agentCalls !== undefined && u.agentCalls >= budget.agentCalls)
    return `agent call budget exhausted (${u.agentCalls}/${budget.agentCalls})`;
  if (budget.minutes !== undefined && u.activeMs >= budget.minutes * 60_000)
    return `time budget exhausted (${Math.round(u.activeMs / 60_000)}/${budget.minutes} min)`;
  if (budget.costUsd !== undefined && u.costUsd >= budget.costUsd)
    return `estimated cost budget exhausted ($${u.costUsd.toFixed(2)}/$${budget.costUsd})`;
  if (budget.tokens !== undefined && u.tokens >= budget.tokens)
    return `token budget exhausted (${u.tokens}/${budget.tokens})`;
  return undefined;
}

/** Marks steps from `target` through `upTo` stale and moves the cursor back, keeping old outputs as context. */
function rewind(state: RunState, proc: ProcessDef, target: number, upTo: number): void {
  for (let i = target; i <= upTo && i < proc.steps.length; i++) {
    const step = proc.steps[i] as Step;
    const rec = state.steps[step.id] ?? emptyStep();
    // The target step is redone on purpose. Later steps only follow a revised plan: what they
    // already built is kept when the plan repeats the item and its checks still pass.
    const finished = Object.entries(rec.items ?? {}).filter(([, r]) => r.status === "done");
    const kept = i > target ? { ...rec.previousItems, ...Object.fromEntries(finished) } : {};
    state.steps[step.id] = {
      status: "stale",
      attempts: 0,
      malformed: 0,
      reviewRounds: rec.reviewRounds,
      previousOutput: rec.output ?? rec.previousOutput,
      items: {},
      ...(Object.keys(kept).length ? { previousItems: kept } : {}),
    };
  }
  state.cursor = { step: target, item: 0 };
}

interface Unit {
  step: Step;
  rec: StepRecord;
  unit: UnitRecord;
  key: string;
  itemId?: string;
  item?: Record<string, unknown>;
}

function itemsOf(state: RunState, step: Step): Record<string, unknown>[] {
  if (!step.forEach) return [];
  const out = state.steps[step.forEach.step]?.output as Record<string, unknown> | undefined;
  const list = out?.[step.forEach.field];
  return Array.isArray(list) ? (list as Record<string, unknown>[]) : [];
}

function outputsSoFar(state: RunState, proc: ProcessDef): Record<string, unknown> {
  const outputs: Record<string, unknown> = {};
  for (const s of proc.steps) {
    const out = state.steps[s.id]?.output;
    if (out !== undefined) outputs[s.id] = out;
  }
  return outputs;
}

function formatFailures(results: CheckResult[], checks: Check[]): string {
  return results
    .filter((r) => !r.ok)
    .map((r) => {
      const message = checks.find((c) => c.name === r.name)?.message;
      return `✗ ${r.name}${message ? ` — ${message}` : ""}\n${r.detail}`;
    })
    .join("\n\n");
}

export async function advance(deps: EngineDeps, run: Run): Promise<void> {
  const { state, store } = run;
  const proc = processOf(deps.config, state);

  if (!state.setupDone && !proc.setup) {
    await store.event("setup", { skipped: true });
    state.setupDone = true;
    return;
  }
  if (!state.setupDone) {
    const before = await treeHash(state.worktree);
    for (const command of deps.config.workspace.setup) {
      deps.log?.(`setup: ${command}`);
      const result = await shell(command, state.worktree, 1800);
      await store.event("setup", { command, code: result.code, ms: result.ms });
      if (result.code !== 0)
        return block(
          run,
          `workspace setup failed: ${command}\n${tail(result.stderr || result.stdout, 1500)}`,
        );
    }
    if ((await treeHash(state.worktree)) !== before)
      return block(
        run,
        "workspace setup modified tracked files; use commands that only write ignored paths (e.g. a frozen lockfile)",
      );
    state.setupDone = true;
    return;
  }

  const budget = budgetProblem(deps.config, state);
  if (budget) return block(run, budget);

  const step = proc.steps[state.cursor.step];
  if (!step) return finish(deps, run, proc);
  const rec = (state.steps[step.id] ??= emptyStep());

  let unit: Unit = { step, rec, unit: rec, key: step.id };
  if (step.forEach) {
    const items = itemsOf(state, step);
    const item = items[state.cursor.item];
    if (!item) return completeStep(deps, run, step, rec);
    const itemId = String(item.id);
    rec.items ??= {};
    const unitRec = (rec.items[itemId] ??= { status: "pending", attempts: 0, malformed: 0 });
    unitRec.definition = canonical(item);
    unit = { step, rec, unit: unitRec, key: `${step.id}#${itemId}`, itemId, item };
    const previous = rec.previousItems?.[itemId];
    if (previous) {
      delete rec.previousItems?.[itemId];
      if (previous.definition === unitRec.definition && (await keepUnit(run, proc, unit, previous))) return;
    }
  }
  return attempt(deps, run, proc, unit);
}

/** Stable JSON: the same work item compares equal however the agent ordered its fields. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
}

function unitChecks(step: Step, item: Record<string, unknown> | undefined): Check[] {
  const done = Array.isArray(item?.done) ? item.done.filter((d): d is string => typeof d === "string") : [];
  return [
    ...step.checks,
    ...done.map((run): Check => ({ kind: "run", name: run, run, expect: "pass", timeoutSec: 900 })),
  ];
}

/**
 * After a backtrack, a unit whose work item did not change is not rebuilt: its checks run again on
 * the current tree and, when they pass, its earlier result stands. Returns false to build it anew.
 */
async function keepUnit(run: Run, proc: ProcessDef, u: Unit, previous: UnitRecord): Promise<boolean> {
  const { state, store } = run;
  const tree = await treeHash(state.worktree);
  // A test-first check (expect: fail) already held when the unit was built; it cannot hold again.
  const checks = unitChecks(u.step, u.item).filter((c) => !(c.kind === "run" && c.expect === "fail"));
  let results: CheckResult[];
  try {
    results = await runChecks(checks, {
      worktree: state.worktree,
      baseCommit: state.baseCommit,
      startTree: tree,
      outputs: { ...outputsSoFar(state, proc), [u.step.id]: previous.output },
    });
  } catch (error) {
    if (error instanceof CheckMutatedTree) return false;
    throw error;
  }
  if (results.some((r) => !r.ok)) return false;
  await store.event("checks", {
    step: u.step.id,
    item: u.itemId,
    tree,
    results: results.map((r) => ({ name: r.name, ok: r.ok, ms: r.ms })),
  });
  Object.assign(u.unit, { status: "done", output: previous.output, doneTree: tree, checks: results });
  await store.event("unit_done", { step: u.step.id, item: u.itemId, tree, kept: true });
  run.state.notes.push(`${u.key}: kept from before the backtrack (same work item, checks pass)`);
  state.cursor.item += 1;
  return true;
}

async function attempt(deps: EngineDeps, run: Run, proc: ProcessDef, u: Unit): Promise<void> {
  const { state, store } = run;
  const { step, unit } = u;
  const agent = deps.config.agents[step.agent];
  if (!agent) return block(run, `step ${step.id} uses unknown agent ${step.agent}`);
  if (unit.attempts >= step.maxAttempts)
    return block(
      run,
      `${u.key} failed ${unit.attempts} attempts. Last feedback:\n${state.feedback[u.key] ?? "(none)"}`,
    );

  unit.attempts += 1;
  const tree = await treeHash(state.worktree);
  const headBefore = state.branch ? await revParse(state.worktree, "HEAD") : undefined;
  unit.startTree ??= tree;
  await store.event("attempt_started", { step: step.id, item: u.itemId, attempt: unit.attempts, tree });
  await store.save(state);

  const stepIndex = proc.steps.indexOf(step);
  const returnTargets = step.canReturnTo;
  const inputs = Object.fromEntries(step.needs.map((n) => [n, state.steps[n]?.output]));
  const checks = unitChecks(step, u.item);
  const itemChecks = checks.slice(step.checks.length).map((c) => c.name);
  const feedback = state.feedback[u.key] ?? (u.itemId ? state.feedback[step.id] : undefined);
  const messages = run.inbox?.splice(0) ?? [];
  if (messages.length)
    await store.event("human_message", {
      step: step.id,
      item: u.itemId,
      count: messages.length,
      delivered: "queued",
    });
  let humanNote = messages.length
    ? `Message from the human while you work (follow it):\n${messages.join("\n")}`
    : undefined;
  const fullFeedback = [feedback, humanNote].filter(Boolean).join("\n\n") || undefined;
  const logName = `${String(state.usage.agentCalls + 1).padStart(3, "0")}-${u.key.replace("#", "--")}-a${unit.attempts}`;
  deps.log?.(`▸ ${u.key} attempt ${unit.attempts}/${step.maxAttempts} (${step.agent})`);

  state.usage.agentCalls += 1;
  run.current = new AbortController();
  const result = await deps.agent.run({
    runId: state.runId,
    stepId: step.id,
    itemId: u.itemId,
    agentName: step.agent,
    agent,
    cwd: state.worktree,
    repo: state.repo,
    system: systemFor(agent, step, proc, returnTargets),
    helpers: helpersFor(deps, run, step, u.itemId, () => budgetProblem(deps.config, state)),
    prompt: promptFor({
      task: state.task,
      step,
      attempt: unit.attempts,
      inputs,
      item: u.item,
      itemChecks,
      previousOutput: u.itemId ? undefined : u.rec.previousOutput,
      feedback: fullFeedback,
      workItemFields: workItemFields(proc, step),
      baseCommit: state.baseCommit,
      workdir: state.worktree,
      repo: state.repo,
      standards: readStandards(state.repo, agent.standards),
      earlierRun: step.needs.length === 0 ? state.from : undefined,
    }),
    output: step.output,
    returnTargets,
    logFile: store.agentLog(logName),
    signal: run.current.signal,
    onActivity: deps.onActivity ? (line) => deps.onActivity?.(u.key, line) : undefined,
    liveMessages: (deliver) => {
      run.live = deliver;
    },
  });
  run.current = undefined;
  run.live = undefined;
  const live = run.delivered?.splice(0) ?? [];
  if (live.length) {
    await store.event("human_message", {
      step: step.id,
      item: u.itemId,
      count: live.length,
      delivered: "live",
    });
    humanNote = [humanNote, `Message from the human while you worked (follow it):\n${live.join("\n")}`]
      .filter(Boolean)
      .join("\n\n");
  }
  if (headBefore && (await revParse(state.worktree, "HEAD")) !== headBefore) {
    // The agent moved the branch itself (e.g. its own `git commit`). Undo the history, keep the files:
    // the work is committed by workloop after the checks, like any other.
    await resetTo(state.worktree, headBefore);
    await store.event("agent_moved_branch", { step: step.id, item: u.itemId });
    state.notes.push(
      `${u.key}: the agent made its own commit; workloop undid it and committed after the checks`,
    );
  }
  state.usage.tokens += result.usage.tokens;
  state.usage.costUsd += result.usage.costUsd;
  if (!result.usage.metered) state.usage.unmeteredCalls += 1;
  await store.event("agent_finished", {
    step: step.id,
    item: u.itemId,
    attempt: unit.attempts,
    outcome: result.kind,
    agentKind: deps.agent.kind,
    model: result.model,
    tokens: result.usage.tokens,
    costUsd: result.usage.costUsd,
    metered: result.usage.metered,
    ms: result.ms,
    log: path.relative(store.dir, store.agentLog(logName)),
  });

  if (result.kind === "interrupted") {
    // A human stopped the run: the attempt does not count, and the human's messages stay part of
    // this unit's feedback for the retry.
    unit.attempts -= 1;
    const left = step.readOnly ? undefined : await leftBehind(run, logName, tree);
    const kept = [feedback, humanNote, left].filter(Boolean).join("\n\n");
    if (kept) state.feedback[u.key] = kept;
    await store.event("interrupted", { step: step.id, item: u.itemId });
    if (step.readOnly) await restoreTree(state.worktree, tree);
    return;
  }
  if (humanNote) state.feedback[u.key] = humanNote;
  if (result.kind === "error") return block(run, `agent error in ${u.key}: ${result.message}`);

  const after = await treeHash(state.worktree);
  if (step.readOnly && after !== tree) {
    await restoreTree(state.worktree, tree);
    await store.event("readonly_violation", { step: step.id, item: u.itemId });
    state.feedback[u.key] =
      "You modified files in a read-only step. Your changes were reverted. Only read and inspect in this step.";
    return;
  }

  if (result.kind === "ask") {
    unit.attempts -= 1;
    state.status = "paused";
    state.pause = { kind: "question", step: u.key, question: result.question };
    await store.event("paused", { kind: "question", step: u.key, question: result.question });
    return;
  }

  if (result.kind === "return") {
    const target = proc.steps.findIndex((s) => s.id === result.to);
    if (!returnTargets.includes(result.to) || target < 0 || target >= stepIndex) {
      state.feedback[u.key] =
        `return_to_step "${result.to}" is not allowed here. Allowed: ${returnTargets.join(", ") || "(none)"}`;
      return;
    }
    if (state.backtracks >= deps.config.budget.backtracks)
      return block(
        run,
        `backtrack budget exhausted (${state.backtracks}); last request: return to ${result.to}: ${result.reason}`,
      );
    state.backtracks += 1;
    await store.event("backtrack", {
      from: u.key,
      to: result.to,
      reason: result.reason,
      evidence: result.evidence,
    });
    deps.log?.(`↩ ${u.key} → ${result.to}: ${result.reason}`);
    rewind(state, proc, target, stepIndex);
    state.feedback[result.to] =
      `Step "${u.key}" found evidence that your earlier output is wrong:\n${result.reason}\nEvidence:\n${result.evidence}\nRevise your output accordingly.`;
    return;
  }

  const problems =
    result.kind === "none"
      ? ["you ended without calling submit"]
      : [
          ...validateOutput(step.output, result.output),
          ...(await doneCommandProblems(proc, step, result.output, state.worktree)),
        ];
  if (problems.length) {
    unit.attempts -= 1;
    unit.malformed += 1;
    await store.event("output_invalid", { step: step.id, item: u.itemId, problems });
    if (unit.malformed >= MAX_MALFORMED)
      return block(
        run,
        `${u.key}: agent did not submit valid output ${unit.malformed} times: ${problems.join("; ")}`,
      );
    state.feedback[u.key] =
      `Your submission was rejected: ${problems.join("; ")}. Call submit again with the declared fields.`;
    return;
  }
  unit.malformed = 0;
  const output = (result as { output: Record<string, unknown> }).output;

  let results: CheckResult[];
  try {
    results = await runChecks(checks, {
      worktree: state.worktree,
      baseCommit: state.baseCommit,
      startTree: unit.startTree,
      outputs: { ...outputsSoFar(state, proc), [step.id]: output },
    });
  } catch (error) {
    if (error instanceof CheckMutatedTree) return block(run, error.message);
    throw error;
  }
  const checkedTree = await treeHash(state.worktree);
  await store.event("checks", {
    step: step.id,
    item: u.itemId,
    tree: checkedTree,
    results: results.map((r) => ({ name: r.name, ok: r.ok, ms: r.ms })),
  });
  if (results.some((r) => !r.ok)) {
    state.feedback[u.key] = `Checks failed after your last attempt:\n\n${formatFailures(results, checks)}`;
    deps.log?.(
      `  ✗ ${results
        .filter((r) => !r.ok)
        .map((r) => r.name)
        .join(", ")}`,
    );
    return;
  }

  if (step.review) {
    const handled = await handleReview(deps, run, proc, step, output);
    if (handled) return;
  }

  if (step.reviewEach) {
    run.current = new AbortController();
    const review = await reviewSlice(
      deps,
      run,
      step,
      { key: u.key, itemId: u.itemId, item: u.item, startTree: unit.startTree, tree: checkedTree },
      output,
    );
    run.current = undefined;
    if (review.kind === "failed") return block(run, review.reason);
    if (review.kind === "interrupted") {
      unit.attempts -= 1;
      return;
    }
    if (review.kind === "findings") {
      const rounds = unit.sliceReviewRounds ?? 0;
      if (rounds >= step.reviewEach.maxRounds)
        return block(
          run,
          `${u.key} still has ${review.proven.length} proven review finding(s) after ${rounds} fix round(s):\n${review.proven.join("\n\n")}`,
        );
      unit.sliceReviewRounds = rounds + 1;
      // A fix round is not a failed attempt: it must not use up the attempts meant for failing checks.
      unit.attempts -= 1;
      state.feedback[u.key] =
        `Your change passed the checks, but the reviewer found problems that workloop reproduced. Fix them:\n\n${review.proven.join("\n\n")}`;
      deps.log?.(`  ↩ ${u.key}: ${review.proven.length} proven review finding(s)`);
      return;
    }
  }

  if (state.branch && !step.readOnly && step.commit) {
    const committed = await commitUnit(deps, run, u, output, checkedTree);
    if (!committed) return;
  }

  unit.status = "done";
  unit.output = output;
  unit.doneTree = checkedTree;
  unit.checks = results;
  delete state.feedback[u.key];
  await store.event("unit_done", { step: step.id, item: u.itemId, tree: checkedTree });
  deps.log?.(`  ✓ ${u.key}`);
  if (u.itemId) {
    state.cursor.item += 1;
    return;
  }
  return completeStep(deps, run, step, u.rec);
}

export function commitMessage(template: string, values: Record<string, string>): string {
  const goal = (values.goal ?? "").split("\n")[0]?.replace(/\s+/g, " ").trim() ?? "";
  const filled = template.replace(/\{(goal|step|item|run)\}/g, (_, key: string) =>
    key === "goal" ? goal : (values[key] ?? ""),
  );
  const [subject = "", ...body] = filled.split("\n");
  const short = subject.length > 72 ? `${subject.slice(0, 71).trimEnd()}…` : subject;
  return [short.replace(/\s+$/, ""), ...body].join("\n");
}

/**
 * Commits a verified unit on the run branch. The repository's hooks run as they would for a person:
 * a rejected commit or a hook that rewrites files sends the unit back to the agent. Returns false
 * when the unit is not done yet.
 */
async function commitUnit(
  deps: EngineDeps,
  run: Run,
  u: Unit,
  output: Record<string, unknown>,
  checkedTree: string,
): Promise<boolean> {
  const { state, store } = run;
  const fromAgent =
    typeof output.commit === "string" && output.commit.trim() ? output.commit.trim() : undefined;
  const message =
    fromAgent ??
    commitMessage(deps.config.workspace.commitMessage, {
      // A work item's goal, else the user's task: the step goal is the same text for every run.
      goal: typeof u.item?.goal === "string" ? u.item.goal : state.task,
      step: u.step.id,
      item: u.itemId ?? "",
      run: state.runId,
    });
  const result = await commitAll(state.worktree, message);
  if (result.kind === "nothing") return true;
  if (result.kind === "rejected") {
    await store.event("commit_rejected", { step: u.step.id, item: u.itemId });
    state.feedback[u.key] =
      `Your change passed the checks, but the repository's git hooks rejected the commit (message: "${message}"). ` +
      `Fix what they report; do not bypass hooks.\n\n${tail(result.output, 2500)}`;
    deps.log?.(`  ✗ commit rejected by hooks`);
    return false;
  }
  if (result.tree !== checkedTree) {
    // A hook (e.g. a formatter that re-stages files) changed the content after it was verified.
    await uncommit(state.worktree);
    await store.event("commit_rejected", { step: u.step.id, item: u.itemId, reason: "hook changed files" });
    state.feedback[u.key] =
      "A git hook changed files while committing (for example a formatter). Its changes are kept in the worktree; " +
      "submit again so the checks run on the final content.";
    deps.log?.(`  ✗ commit hook changed files; re-verifying`);
    return false;
  }
  await store.event("committed", {
    step: u.step.id,
    item: u.itemId,
    commit: result.commit,
    tree: result.tree,
    message,
  });
  deps.log?.(`  ● commit ${result.commit.slice(0, 8)} ${message.split("\n")[0]}`);
  return true;
}

function workItemFields(proc: ProcessDef, step: Step): string[] {
  return proc.steps.filter((s) => s.forEach?.step === step.id).map((s) => s.forEach?.field ?? "");
}

/**
 * `done` entries of work items are executed later, so they must be commands. A first word that
 * is not an executable (e.g. "COLUMNS includes ...") is rejected now, while the planner can fix it.
 */
async function doneCommandProblems(
  proc: ProcessDef,
  step: Step,
  output: Record<string, unknown>,
  cwd: string,
): Promise<string[]> {
  const problems: string[] = [];
  for (const field of workItemFields(proc, step)) {
    const items = Array.isArray(output[field]) ? (output[field] as Record<string, unknown>[]) : [];
    for (const item of items) {
      for (const command of Array.isArray(item.done) ? item.done : []) {
        if (typeof command !== "string") continue;
        const word =
          command
            .trim()
            .replace(/^(\w+=\S*\s+)+/, "")
            .split(/\s+/)[0] ?? "";
        const found = /^[\w./-]+$/.test(word) && (await shell(`command -v ${word}`, cwd, 30)).code === 0;
        if (!found)
          problems.push(
            `${field}[id=${String(item.id)}].done: "${command.slice(0, 80)}" is not a shell command ("${word}" is not an executable)`,
          );
      }
    }
  }
  return problems;
}

/** Proven findings (their command fails) go back to the fix step; unproven ones become notes. */
async function handleReview(
  deps: EngineDeps,
  run: Run,
  proc: ProcessDef,
  step: Step,
  output: Record<string, unknown>,
): Promise<boolean> {
  const { state, store } = run;
  const review = step.review;
  if (!review) return false;
  const findings = (Array.isArray(output.findings) ? output.findings : []) as Record<string, unknown>[];
  const { proven, unproven } = await proveFindings(state.worktree, findings);
  state.notes.push(...unproven.map((n) => `unproven review note: ${n}`));
  await store.event("review", { step: step.id, proven: proven.length, unproven: unproven.length });
  if (proven.length === 0) return false;

  const rec = state.steps[step.id] ?? emptyStep();
  if (rec.reviewRounds >= review.maxRounds)
    return block(
      run,
      `review still has ${proven.length} proven finding(s) after ${rec.reviewRounds} fix round(s)`,
    ).then(() => true);
  if (state.backtracks >= deps.config.budget.backtracks)
    return block(run, `backtrack budget exhausted with ${proven.length} proven review finding(s)`).then(
      () => true,
    );
  state.backtracks += 1;
  const target = proc.steps.findIndex((s) => s.id === review.fixStep);
  const rounds = rec.reviewRounds + 1;
  rewind(state, proc, target, proc.steps.indexOf(step));
  (state.steps[step.id] as StepRecord).reviewRounds = rounds;
  state.feedback[review.fixStep] =
    `The reviewer found problems that were reproduced by workloop. Fix them:\n\n${proven.join("\n\n")}`;
  await store.event("backtrack", {
    from: step.id,
    to: review.fixStep,
    reason: `${proven.length} proven review finding(s)`,
    evidence: "",
  });
  deps.log?.(`↩ review → ${review.fixStep}: ${proven.length} proven finding(s)`);
  return true;
}

async function completeStep(deps: EngineDeps, run: Run, step: Step, rec: StepRecord): Promise<void> {
  const { state, store } = run;
  rec.status = "done";
  rec.doneTree = await treeHash(state.worktree);
  if (step.forEach) {
    rec.output = {
      items: Object.fromEntries(Object.entries(rec.items ?? {}).map(([id, r]) => [id, r.output])),
    };
    await store.event("unit_done", { step: step.id, tree: rec.doneTree });
  }
  await store.event("step_done", { step: step.id, tree: rec.doneTree });
  if (step.approval) {
    state.status = "paused";
    state.pause = { kind: "approval", step: step.id };
    await store.event("paused", { kind: "approval", step: step.id });
    deps.log?.(`⏸ waiting for human approval of "${step.id}"`);
    return;
  }
  state.cursor = { step: state.cursor.step + 1, item: 0 };
}

/** Re-runs every pass-expected check on the final tree, then writes final.patch. */
async function finish(deps: EngineDeps, run: Run, proc: ProcessDef): Promise<void> {
  const { state, store } = run;
  const seen = new Set<string>();
  const checks: Check[] = [];
  const add = (c: Check) => {
    const key = c.kind === "run" ? (c.fromOutput ? `output:${c.fromOutput}` : `run:${c.run}`) : c.name;
    if (seen.has(key)) return;
    seen.add(key);
    checks.push(c);
  };
  for (const step of proc.steps) {
    for (const c of step.checks) {
      if (c.kind === "run" && c.expect === "fail") continue;
      if (c.kind === "builtin" && c.builtin === "max-diff-lines") continue;
      add(c);
    }
    for (const item of itemsOf(state, step)) {
      for (const d of Array.isArray(item.done) ? item.done : []) {
        if (typeof d === "string") add({ kind: "run", name: d, run: d, expect: "pass", timeoutSec: 900 });
      }
    }
  }
  let results: CheckResult[];
  try {
    results = await runChecks(checks, {
      worktree: state.worktree,
      baseCommit: state.baseCommit,
      startTree: state.baseCommit,
      outputs: outputsSoFar(state, proc),
    });
  } catch (error) {
    if (error instanceof CheckMutatedTree) return block(run, error.message);
    throw error;
  }
  const tree = await treeHash(state.worktree);
  await store.event("final_checks", { tree, results: results.map((r) => ({ name: r.name, ok: r.ok })) });
  if (results.some((r) => !r.ok))
    return block(run, `final verification failed on the finished tree:\n${formatFailures(results, checks)}`);
  let head: string | undefined;
  if (state.branch) {
    head = await revParse(state.worktree, "HEAD");
    const headTree = await revParse(state.worktree, "HEAD^{tree}");
    if (headTree !== tree)
      return block(
        run,
        `the run branch ${state.branch} does not contain the verified tree (uncommitted changes in the worktree)`,
      );
  }
  const diff = await patch(state.worktree, state.baseCommit, tree);
  await writeFile(path.join(store.dir, "final.patch"), diff);
  state.final = { tree, patchSha256: sha256(diff), checks: results, branch: state.branch, head };
  state.status = "done";
  const commits = head ? (await commitsBetween(state.worktree, state.baseCommit, head)).length : 0;
  await store.event("run_done", {
    tree,
    patchSha256: state.final.patchSha256,
    patchBytes: diff.length,
    branch: state.branch,
    head,
    commits,
  });
  // The result lives on the branch and in final.patch. Removing the worktree frees the branch for
  // `git checkout` in the user's repo (git refuses a branch checked out in another worktree).
  await removeWorktree(state.repo, state.worktree).catch(() => undefined);
  deps.log?.(`✓ done — ${path.join(store.dir, "final.patch")}`);
}

export type HumanSource = "cli" | "pi-ui";

/** Records a human decision on a paused run. Only the CLI and Pi's interactive confirm dialog call this. */
export async function decide(
  deps: EngineDeps,
  run: Run,
  decision:
    | { kind: "approve"; by: HumanSource }
    | { kind: "reject"; by: HumanSource; message: string; to?: string }
    | { kind: "answer"; by: HumanSource; text: string }
    | { kind: "resume"; by: HumanSource; message?: string },
): Promise<void> {
  const { state, store } = run;
  const pause = state.pause;
  if (state.status !== "paused" || !pause)
    throw new Error(`run ${state.runId} is not waiting for a human (status: ${state.status})`);
  const proc = processOf(deps.config, state);
  if (decision.kind === "resume" || pause.kind === "stopped") {
    if (pause.kind !== "stopped")
      throw new Error(`run is waiting for a decision on "${pause.step}", not stopped`);
    const message =
      decision.kind === "resume" ? decision.message : decision.kind === "answer" ? decision.text : undefined;
    if (decision.kind !== "resume" && decision.kind !== "answer")
      throw new Error("the run is stopped; resume it");
    if (message) (run.inbox ??= []).push(message);
    await store.event("resumed", { step: pause.step, by: decision.by });
  } else if (decision.kind === "answer") {
    if (pause.kind !== "question")
      throw new Error(`run is waiting for approval of "${pause.step}", not for an answer`);
    state.feedback[pause.step] = `Question you asked: ${pause.question}\nHuman answer: ${decision.text}`;
    await store.event("answered", { step: pause.step, by: decision.by });
  } else if (pause.kind !== "approval") {
    throw new Error(`run is waiting for an answer to: ${pause.question}`);
  } else if (decision.kind === "approve") {
    await store.event("approved", { step: pause.step, by: decision.by });
    state.cursor = { step: state.cursor.step + 1, item: 0 };
  } else {
    const targetId = decision.to ?? pause.step;
    const target = proc.steps.findIndex((s) => s.id === targetId);
    const current = proc.steps.findIndex((s) => s.id === pause.step);
    if (target < 0 || target > current)
      throw new Error(
        `cannot reject back to "${targetId}". Use one of: ${proc.steps
          .slice(0, current + 1)
          .map((s) => s.id)
          .join(", ")}`,
      );
    if (state.backtracks >= deps.config.budget.backtracks)
      throw new Error("backtrack budget exhausted; start a new run");
    state.backtracks += 1;
    await store.event("rejected", {
      step: pause.step,
      to: targetId,
      by: decision.by,
      message: decision.message,
    });
    rewind(state, proc, target, current);
    state.feedback[targetId] = `A human rejected the result of "${pause.step}":\n${decision.message}`;
  }
  state.status = "running";
  delete state.pause;
  await store.save(state);
}

export async function openRun(dir: string): Promise<Run> {
  const store = new RunStore(dir);
  await store.init();
  return { state: await store.load(), store };
}
