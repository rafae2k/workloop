// Runs workloop processes inside a chat session. The chat agent starts runs, relays the user's
// instructions and asks for decisions; the engine runs in the background of the same process,
// shows its steps live and wakes the conversation when a human is needed or the run ends.
// Nothing here depends on Pi's extension API; src/pi-extension.ts binds it.
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { AgentRunner } from "../agents/types.ts";
import { certify } from "../engine/certify.ts";
import {
  decide,
  drive,
  type EngineDeps,
  openRun,
  requestStop,
  type Run,
  sendToRun,
  startRun,
} from "../engine/engine.ts";
import { listRuns, type RunState, runsDirFor, workloopHome } from "../engine/state.ts";
import { checkEnvironment, findConfig, type LoadedConfig, loadConfig } from "../process/load.ts";
import type { Config, ProcessDef } from "../process/spec.ts";
import { applyPatch, patch, repoRoot, treeHash } from "../workspace/git.ts";

export interface ConversationUi {
  /** Lines shown above the input box; undefined clears them. */
  widget(lines: string[] | undefined): void;
  status(text: string | undefined): void;
  /** Post a message into the conversation; `wake` starts an agent turn so it reacts. */
  post(text: string, wake: boolean): void;
  /** A dialog only the human can answer. Returns false when declined or unavailable. */
  confirm(title: string, message: string): Promise<boolean>;
  /** Undefined when the user dismisses it. */
  select(title: string, options: string[]): Promise<string | undefined>;
  input(title: string, placeholder?: string): Promise<string | undefined>;
  readonly interactive: boolean;
}

export interface ControllerOptions {
  cwd: string;
  /** Builds the agent runner for a config (Pi in production, the scripted fake in tests). */
  agentFor: (config: Config) => AgentRunner;
  /** Models available to Pi; checked before a run starts. Omit to skip the check. */
  availableModels?: (repo: string, extensions: string[]) => Promise<string[]>;
  ui: () => ConversationUi | undefined;
}

interface Entry {
  run: Run;
  deps: EngineDeps;
  activity: string;
  driving?: Promise<void>;
}

export type MessageMode = "send" | "stop" | "resume";

export class ProcessController {
  private readonly options: ControllerOptions;
  private readonly entries = new Map<string, Entry>();
  private repo?: string;
  constructor(options: ControllerOptions) {
    this.options = options;
  }

  private async repoDir(): Promise<string> {
    this.repo ??= await repoRoot(this.options.cwd);
    return this.repo;
  }

  /** True when the repo has a process file (valid or not): then changes must go through a process. */
  async hasProcess(): Promise<boolean> {
    try {
      return findConfig(await this.repoDir()) !== undefined;
    } catch {
      return false;
    }
  }

  async config(): Promise<LoadedConfig> {
    return loadConfig(await this.repoDir());
  }

  /** Context for the chat agent, or undefined when the repo has no process file. */
  async describe(withRuns = true): Promise<string | undefined> {
    let loaded: LoadedConfig;
    try {
      loaded = await this.config();
    } catch (error) {
      if (String((error as Error).message).includes("file not found")) return undefined;
      return `The workloop process file in this repository is invalid; tell the user and fix it with the workloop skill:\n${(error as Error).message}`;
    }
    return describeConfig(loaded.config, withRuns ? [...this.entries.values()].map((e) => e.run.state) : []);
  }

  async start(task: string, processName?: string, from?: string): Promise<string> {
    const repo = await this.repoDir();
    const loaded = await this.config();
    if (this.options.availableModels) {
      const problems = checkEnvironment(
        loaded.config,
        await this.options.availableModels(repo, loaded.config.pi.extensions),
      );
      if (problems.length) return `Cannot start: ${problems.join("\n")}`;
    }
    const busy = [...this.entries.values()].find((e) => e.run.state.status === "running");
    if (busy)
      return `Run ${busy.run.state.runId} is still running. Stop it first (process_message mode=stop) or wait.`;
    const deps = this.depsFor(loaded);
    const run = await startRun(deps, { repo, task, processName, from });
    const entry: Entry = { run, deps, activity: "" };
    this.entries.set(run.state.runId, entry);
    this.drive(entry);
    const proc = loaded.config.processes[run.state.processName] as ProcessDef;
    const notes = run.state.notes.length ? `\nNote: ${run.state.notes.join("; ")}` : "";
    return (
      `Started run ${run.state.runId} (process ${run.state.processName}: ${proc.steps.map((s) => s.id).join(" → ")}). ` +
      `It works in the background in a git worktree; progress is shown above the input. ` +
      `You will get a message when it needs the user or finishes. Keep talking with the user meanwhile.${notes}`
    );
  }

  async status(runId?: string, step?: string): Promise<string> {
    const entry = await this.entry(runId);
    const { state } = entry.run;
    const proc = entry.deps.config.processes[state.processName];
    if (step) {
      const rec = state.steps[step];
      if (!rec) return `No step "${step}". Steps: ${proc?.steps.map((s) => s.id).join(", ")}`;
      return `${step} (${rec.status}) output:\n${truncate(JSON.stringify(rec.output ?? rec.previousOutput ?? null, null, 2), 8000)}`;
    }
    return [...renderRun(state, proc, entry.activity), "", pauseText(state, proc)].filter(Boolean).join("\n");
  }

  async message(text: string, mode: MessageMode, runId?: string): Promise<string> {
    const entry = await this.entry(runId);
    const { run } = entry;
    const status = run.state.status;
    if (mode === "resume") {
      if (status !== "paused" || run.state.pause?.kind !== "stopped")
        return `Run is ${status}; only a stopped run can be resumed.`;
      const ui = this.options.ui();
      if (!ui?.interactive) return "Resuming needs the interactive UI (or /workloop-resume).";
      if (!(await ui.confirm(`Resume run ${run.state.runId}?`, text || "Continue where it stopped.")))
        return "The user did not confirm resuming.";
      await decide(entry.deps, run, { kind: "resume", by: "pi-ui", message: text || undefined });
      this.drive(entry);
      return "Resumed.";
    }
    if (status === "done" || status === "blocked") return `Run is ${status}; start a new run instead.`;
    if (mode === "stop") {
      if (status !== "running") return `Run is ${status}; nothing to stop.`;
      // The reason for stopping is for the user, not an instruction for the agents (observed: an agent
      // given "pause to think" as an instruction stopped again to ask permission after resume).
      requestStop(run);
      return "Stopping: the agent working now is interrupted and the run pauses. Resume with mode=resume.";
    }
    if (status === "paused" && run.state.pause?.kind !== "stopped")
      return "The run is waiting for a decision; use process_decide (approve / reject with the instruction / answer).";
    return sendToRun(run, text) === "live"
      ? "Delivered to the agent working now; it adjusts its work without starting over."
      : "No agent is working right now; the next agent attempt gets it.";
  }

  async decide(
    decision: "approve" | "reject" | "answer",
    message: string | undefined,
    to: string | undefined,
    runId?: string,
  ): Promise<string> {
    const entry = await this.entry(runId);
    const { run } = entry;
    const pause = run.state.pause;
    if (run.state.status !== "paused" || !pause || pause.kind === "stopped")
      return `Run ${run.state.runId} is not waiting for a decision (status ${run.state.status}).`;
    const ui = this.options.ui();
    if (!ui?.interactive)
      return "Decisions need the interactive UI; ask the user to type /workloop-approve or /workloop-reject.";
    if (decision === "answer" && pause.kind !== "question")
      return `The run waits for approval of "${pause.step}", not an answer.`;
    if (decision !== "answer" && pause.kind !== "approval")
      return `The run waits for an answer to: ${pause.question}`;
    if ((decision === "reject" || decision === "answer") && !message)
      return `${decision} needs the user's message.`;
    const title =
      decision === "approve"
        ? `Approve "${pause.step}" and continue?`
        : decision === "reject"
          ? `Send the run back to "${to ?? pause.step}"?`
          : `Answer the agent's question?`;
    const body = decision === "approve" ? (message ?? "") : (message as string);
    if (!(await ui.confirm(title, body))) return "The user did not confirm; nothing changed.";
    return this.applyDecision(entry, decision, message, to);
  }

  /** Shows the choices for the paused run; picking one is the human's decision, so no second dialog. */
  async choose(runId?: string): Promise<string> {
    const entry = await this.entry(runId);
    const { state } = entry.run;
    const pause = state.pause;
    if (state.status !== "paused" || !pause || pause.kind === "stopped")
      return `Run ${state.runId} is not waiting for a decision (status ${state.status}).`;
    const ui = this.options.ui();
    if (!ui?.interactive)
      return "Choices need the interactive UI; ask the user to type /workloop-approve or /workloop-reject.";
    const steps = entry.deps.config.processes[state.processName]?.steps ?? [];
    const next = steps[steps.findIndex((s) => s.id === pause.step) + 1]?.id;
    const approve = next ? `Approve and continue to ${next}` : "Approve and finish";
    const sendBack = "Send back with an instruction";
    const answer = "Answer the question";
    const other = "Something else (write in the chat)";
    const options = pause.kind === "approval" ? [approve, sendBack, other] : [answer, other];
    const title =
      pause.kind === "approval"
        ? `${pause.step} · waiting for your approval`
        : `${pause.step} · the agent asks: ${pause.question}`;
    const picked = await ui.select(title, options);
    if (picked === approve) return this.applyDecision(entry, "approve");
    if (picked === sendBack || picked === answer) {
      const text = (
        await ui.input(picked === answer ? "Your answer" : `Instruction for ${pause.step}`)
      )?.trim();
      if (text) return this.applyDecision(entry, picked === answer ? "answer" : "reject", text);
    }
    return "The user wants to write in the chat first. Wait for their message; when they decide, call process_decide again.";
  }

  /** For slash commands typed by the human: no dialog needed. */
  async humanDecision(
    decision: "approve" | "reject",
    message?: string,
    to?: string,
    runId?: string,
  ): Promise<string> {
    const entry = await this.entry(runId);
    if (entry.run.state.pause?.kind !== "approval")
      return `Run is not waiting for approval (status ${entry.run.state.status}).`;
    if (decision === "reject" && !message) return "Usage: /workloop-reject <why> (optionally --to <step>)";
    return this.applyDecision(entry, decision, message, to);
  }

  private async applyDecision(
    entry: Entry,
    decision: "approve" | "reject" | "answer",
    message?: string,
    to?: string,
  ) {
    const { run, deps } = entry;
    const step = run.state.pause?.step;
    if (decision === "approve") await decide(deps, run, { kind: "approve", by: "pi-ui" });
    else if (decision === "reject")
      await decide(deps, run, { kind: "reject", by: "pi-ui", message: message ?? "", to });
    else await decide(deps, run, { kind: "answer", by: "pi-ui", text: message ?? "" });
    this.drive(entry);
    return decision === "approve"
      ? `Approved "${step}". The run continues.`
      : `Sent back with the user's instruction. The run continues.`;
  }

  /** Runs configured agents directly, in parallel, outside any process (not certified). */
  async spawn(tasks: { agent: string; task: string }[]): Promise<string> {
    const repo = await this.repoDir();
    const loaded = await this.config();
    const unknown = tasks.filter((t) => !loaded.config.agents[t.agent]).map((t) => t.agent);
    if (unknown.length)
      return `Unknown agent(s): ${unknown.join(", ")}. Agents: ${Object.keys(loaded.config.agents).join(", ")}`;
    const runner = this.options.agentFor(loaded.config);
    const dir = path.join(workloopHome(), "spawns", new Date().toISOString().replace(/[:.]/g, "-"));
    await mkdir(dir, { recursive: true });
    const ui = this.options.ui();
    ui?.status(`workloop: ${tasks.length} agent(s) working`);
    const results = await Promise.all(
      tasks.map(async (t, i) => {
        const agent = loaded.config.agents[t.agent] as Config["agents"][string];
        const result = await runner.run({
          runId: "spawn",
          stepId: `spawn-${i + 1}`,
          agentName: t.agent,
          agent,
          cwd: repo,
          system: [
            "You were spawned by the main conversation agent for one task. Do it, then call `submit` with your result.",
            "Your result goes back to the main agent; be concise and cite sources (file:line, command output).",
            agent.instructions ? `Your role:\n${agent.instructions}` : "",
          ]
            .filter(Boolean)
            .join("\n"),
          prompt: t.task,
          output: { result: { type: "string", optional: false } },
          returnTargets: [],
          logFile: path.join(dir, `${i + 1}-${t.agent}.jsonl`),
          onActivity: (line) => ui?.status(`workloop: ${t.agent} · ${line.slice(0, 80)}`),
        });
        const body =
          result.kind === "submit"
            ? String(result.output.result)
            : result.kind === "ask"
              ? `(asks) ${result.question}`
              : result.kind === "none"
                ? result.text
                : result.kind === "error"
                  ? `(error) ${result.message}`
                  : `(${result.kind})`;
        return `### ${t.agent}${runner.kind === "fake" ? " [fake]" : ""}: ${t.task.slice(0, 80)}\n${body}`;
      }),
    );
    ui?.status(undefined);
    return `${results.join("\n\n")}\n\n(Spawned outside a process: not checked or certified. Logs: ${dir})`;
  }

  async certifyRun(runId?: string): Promise<string> {
    const entry = await this.entry(runId);
    const cert = await certify(entry.deps.config, entry.run.store.dir, entry.run.state);
    return [...cert.findings.map((f) => `${f.ok ? "✓" : "✗"} ${f.check}: ${f.detail}`), cert.verdict].join(
      "\n",
    );
  }

  async apply(runId?: string): Promise<string> {
    const entry = await this.entry(runId);
    const { state, store } = entry.run;
    if (state.status !== "done") return `Run is ${state.status}; only finished runs have a final.patch.`;
    const ui = this.options.ui();
    const patchFile = path.join(store.dir, "final.patch");
    if (
      !ui?.interactive ||
      !(await ui.confirm(
        "Apply the run's final.patch to your working tree?",
        `${patchFile}\nNothing is committed.`,
      ))
    )
      return "Not applied (the user did not confirm).";
    await applyPatch(state.repo, patchFile, true);
    await applyPatch(state.repo, patchFile);
    return `Applied ${patchFile} to ${state.repo}. Nothing was committed; review with git diff.`;
  }

  /** Waits for the background drive of a run (tests and shutdown). */
  async settled(runId?: string): Promise<RunState> {
    const entry = await this.entry(runId);
    await entry.driving;
    return entry.run.state;
  }

  private depsFor(loaded: LoadedConfig): EngineDeps {
    const deps: EngineDeps = {
      config: loaded.config,
      configSha256: loaded.sha256,
      agent: this.options.agentFor(loaded.config),
      log: (line) => {
        // A new attempt starts: the previous agent's last tool call no longer describes what is happening.
        if (line.startsWith("▸")) {
          const entry = [...this.entries.values()].find((e) => e.deps === deps);
          if (entry) entry.activity = "";
        }
        this.render();
      },
      onActivity: (unit, line) => {
        const entry = [...this.entries.values()].find((e) => e.deps === deps);
        if (entry) entry.activity = `${unit} · ${line}`;
        this.render();
      },
    };
    return deps;
  }

  private drive(entry: Entry): void {
    this.render();
    entry.driving = drive(entry.deps, entry.run)
      .then(() => this.announce(entry))
      .catch((error: Error) => {
        entry.run.state.status = "blocked";
        entry.run.state.blockReason = `engine error: ${error.message}`;
        void entry.run.store.save(entry.run.state);
        this.announce(entry);
      });
  }

  private async announce(entry: Entry): Promise<void> {
    entry.activity = "";
    this.render();
    const { state } = entry.run;
    const proc = entry.deps.config.processes[state.processName];
    let text = `[workloop] Run ${state.runId} (${state.processName}) is ${state.status.toUpperCase()}.\n${pauseText(state, proc)}`;
    if (state.status === "done") {
      text += `\n${await this.certifyRun(state.runId).catch((e: Error) => `certification failed: ${e.message}`)}`;
      const patchFile = path.join(entry.run.store.dir, "final.patch");
      const diff = await readFile(patchFile, "utf8").catch(() => "");
      text += `\nfinal.patch (${patchFile}):\n\`\`\`diff\n${truncate(diff, 6000)}\n\`\`\``;
      if (state.final?.branch)
        text += `\nBranch: ${state.final.branch} (commits on ${state.baseCommit.slice(0, 10)}; not pushed). The user can merge it or open a PR.`;
      text += "\nTell the user in a few lines what changed; offer process_apply.";
    }
    if (state.status === "paused" && state.pause?.kind === "approval") {
      const diff = await treeHash(state.worktree)
        .then((tree) => patch(state.worktree, state.baseCommit, tree))
        .catch(() => "");
      if (diff) text += `\nChanges so far:\n\`\`\`diff\n${truncate(diff, 6000)}\n\`\`\``;
    }
    this.options.ui()?.post(text, true);
  }

  private render(): void {
    const ui = this.options.ui();
    if (!ui) return;
    const live = [...this.entries.values()].filter(
      (e) => e.run.state.status === "running" || e.run.state.status === "paused",
    );
    const entry = live.at(-1);
    if (!entry) {
      ui.widget(undefined);
      ui.status(undefined);
      return;
    }
    const proc = entry.deps.config.processes[entry.run.state.processName];
    ui.widget(renderRun(entry.run.state, proc, entry.activity));
    ui.status(undefined);
  }

  private async entry(runId?: string): Promise<Entry> {
    const known = [...this.entries.values()];
    const found = runId
      ? known.find((e) => e.run.state.runId.startsWith(runId) || e.run.state.runId.endsWith(runId))
      : known.at(-1);
    if (found) return found;
    // Runs from an earlier session are read from disk.
    const repo = await this.repoDir();
    const ids = await listRuns(repo);
    const id = runId ? ids.find((x) => x.startsWith(runId) || x.endsWith(runId)) : ids.at(-1);
    if (!id) throw new Error(runId ? `no run "${runId}"` : "no runs yet in this repository");
    const run = await openRun(path.join(runsDirFor(repo), id));
    const entry: Entry = { run, deps: this.depsFor(await this.config()), activity: "" };
    this.entries.set(run.state.runId, entry);
    return entry;
  }
}

export function describeConfig(config: Config, runs: RunState[]): string {
  const procs = Object.entries(config.processes).map(([name, p]) => {
    const steps = p.steps
      .map((s) => `${s.id}${s.forEach ? "(per task)" : ""}${s.approval ? "[you approve]" : ""}`)
      .join(" → ");
    return `- ${name}${name === config.defaultProcess ? " (default)" : ""}: ${p.description || "(no description)"}\n  steps: ${steps}`;
  });
  const agents = Object.entries(config.agents).map(
    ([n, a]) =>
      `${n} (${a.model}, tools: ${a.tools.join(" ")}${a.mcp.length ? `, MCP: ${a.mcp.join(" ")}` : ""})`,
  );
  const active = runs.filter((r) => r.status === "running" || r.status === "paused");
  return [
    "This repository defines work processes in workloop.yaml. The process is enforced by code: it spawns the agents for each step, runs the checks, sends work back when evidence contradicts an earlier step, and pauses for the user's decisions.",
    "",
    "Processes:",
    ...procs,
    "",
    `Agents you can spawn directly with agent_spawn (in parallel, for questions or exploration outside a process): ${agents.join("; ")}.`,
    "",
    "How to work:",
    "- When the user asks for work that fits a process, pick the process, say which one in one line, and call process_start with the task in the user's words plus the context they gave. Do not do that work yourself: file changes from this conversation are blocked unless the user runs /workloop-direct.",
    "- While a run works, keep talking. Show progress with process_status when asked. Pass the user's instructions, and findings that change the work (for example from agent_spawn), to the run with process_message mode send: the agent working now gets it in its session and keeps its work. stop pauses the run; resume continues it, and the agent cleans up what a stopped attempt left behind.",
    "- A [workloop] message is hidden from the user and already holds the step output and the diff: do not call process_status for it. When it says a run paused, explain in a few short lines what the user must decide (show the key parts of the step output), then call process_decide without a decision: it shows the user the choices. Do not list the choices yourself. If the user picks writing in the chat, talk it through; when their message says what they want, call process_decide with it (they confirm in a dialog), and if it could mean either approve or send back, call process_decide without a decision again. Never decide or approve for the user.",
    "- When a run finishes, summarize what changed and the checks in a few lines, and offer process_apply.",
    "- If no process fits, say so, then either do it directly or offer to add a process (skill: workloop).",
    active.length
      ? `\nActive runs: ${active.map((r) => `${r.runId} ${r.processName} ${r.status}`).join(", ")}`
      : "",
  ].join("\n");
}

/** First line: what the run needs now; then the steps on one line; the counters always come last. */
export function renderRun(state: RunState, proc: ProcessDef | undefined, activity: string): string[] {
  const steps = proc?.steps ?? [];
  const current = state.status === "done" ? undefined : steps[state.cursor.step];
  const at = current?.id ?? "";
  const icon = { running: "▸", paused: "⏸", blocked: "✗", done: "✓" }[state.status] ?? "·";
  const headline =
    state.status === "paused"
      ? state.pause?.kind === "approval"
        ? `waiting for your approval in ${at}`
        : state.pause?.kind === "question"
          ? `the agent in ${at} asks you a question`
          : `stopped by you before ${at}`
      : state.status === "blocked"
        ? `blocked in ${at}`
        : state.status === "done"
          ? "done"
          : `${at} · ${current?.agent ?? ""}`;
  const fake = state.agentKind === "fake" ? " [FAKE AGENT]" : "";
  const lines = [`${icon} ${state.processName} · ${headline}${fake}`];
  const row = steps.map((step) => {
    const rec = state.steps[step.id];
    const mark = step === current ? icon : rec?.status === "done" ? "✓" : rec?.status === "stale" ? "↺" : "·";
    const items = Object.values(rec?.items ?? {});
    const progress =
      step.forEach && items.length
        ? ` ${items.filter((r) => r.status === "done").length}/${items.length}`
        : "";
    return `${mark} ${step.id}${progress}`;
  });
  lines.push(`  ${row.join("  ")}`);
  if (state.status === "running" && activity) lines.push(`  ${activity.slice(0, 110)}`);
  const calls = state.usage.agentCalls;
  const backtracks = state.backtracks
    ? ` · ${state.backtracks} backtrack${state.backtracks === 1 ? "" : "s"}`
    : "";
  lines.push(
    `  ${calls} agent call${calls === 1 ? "" : "s"} · ${duration(state.usage.activeMs)}${backtracks}`,
  );
  return lines;
}

function duration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.round(seconds / 60)} min`;
}

function pauseText(state: RunState, proc: ProcessDef | undefined): string {
  if (state.status === "blocked") return `Blocked: ${state.blockReason}`;
  if (state.status !== "paused" || !state.pause) return "";
  const { pause } = state;
  if (pause.kind === "question") return `The agent in "${pause.step}" asks the user: ${pause.question}`;
  if (pause.kind === "stopped")
    return `Stopped by the user before "${pause.step}". Resume with process_message mode=resume.`;
  const rec = state.steps[pause.step];
  const step = proc?.steps.find((s) => s.id === pause.step);
  const notes = state.notes.length ? `\nNotes: ${state.notes.slice(-3).join("; ")}` : "";
  return `Waiting for the user to approve "${pause.step}"${step?.goal ? ` (${step.goal})` : ""}. Output:\n${truncate(JSON.stringify(rec?.output ?? null, null, 2), 6000)}${notes}`;
}

function truncate(text: string, max: number): string {
  return text.length > max
    ? `${text.slice(0, max)}\n… (${text.length - max} more chars; use process_status with step)`
    : text;
}
