import { createHash } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Config } from "../process/spec.ts";
import { sha256 } from "../process/load.ts";
import { addWorktree, applyPatch, isAncestor, removeWorktree, revParse, treeHash } from "../workspace/git.ts";
import { type RunEvent, type RunState, readEventLines } from "./state.ts";

export interface Finding {
  check: string;
  ok: boolean;
  detail: string;
}

export interface Certificate {
  runId: string;
  verdict: "CERTIFIED" | "NOT CERTIFIED";
  agents: "pi" | "fake";
  process: string;
  configSha256: string;
  baseCommit: string;
  finalTree?: string;
  patchSha256?: string;
  findings: Finding[];
  certifiedAt: string;
}

/**
 * Conformance check: replays events.jsonl against the process definition, independent of
 * state.json, and rebuilds the final tree from final.patch. It proves the recorded run followed
 * the process; it does not prove the events were not forged by something with write access to
 * the run directory (agents run with the user's permissions; this is not a sandbox).
 */
export async function certify(config: Config, runDir: string, state: RunState): Promise<Certificate> {
  const findings: Finding[] = [];
  const add = (check: string, ok: boolean, detail: string) => findings.push({ check, ok, detail });
  const lines = await readEventLines(path.join(runDir, "events.jsonl"));

  let prev = "";
  let chainOk = lines.length > 0;
  const events: RunEvent[] = [];
  for (const [i, line] of lines.entries()) {
    const e = JSON.parse(line) as RunEvent & { prev: string };
    if (e.prev !== prev || e.seq !== i + 1) chainOk = false;
    prev = createHash("sha256").update(line).digest("hex");
    events.push(e);
  }
  add(
    "event log intact",
    chainOk,
    chainOk
      ? `${events.length} events, hash chain verified`
      : "hash chain broken: the log was edited, reordered or truncated",
  );

  const started = events.find((e) => e.type === "run_started");
  const proc = config.processes[state.processName];
  if (!started || !proc) {
    add("process known", false, "run_started event or process definition missing");
    return finalize(state, findings, runDir);
  }
  add(
    "same process file",
    started.configSha256 === state.configSha256,
    `config sha256 ${String(started.configSha256).slice(0, 12)}`,
  );
  const order = proc.steps.map((s) => s.id);
  add(
    "process steps unchanged",
    JSON.stringify(started.steps) === JSON.stringify(order),
    `run used ${JSON.stringify(started.steps)}, current process has ${JSON.stringify(order)}`,
  );

  // Replay order: a step may finish only when every earlier step finished (and was approved
  // when it needs approval) since the last time the run was sent back.
  const done = new Set<string>();
  const approved = new Set<string>();
  const violations: string[] = [];
  const lastChecks = new Map<string, RunEvent>();
  const attemptTree = new Map<string, string>();
  const sliceReviewed = new Map<string, string>();
  let agentCalls = 0;
  for (const e of events) {
    const key = e.item ? `${String(e.step)}#${String(e.item)}` : String(e.step);
    switch (e.type) {
      case "attempt_started":
        attemptTree.set(key, String(e.tree));
        break;
      case "agent_finished":
      case "side_agent_finished":
        agentCalls += 1;
        break;
      case "slice_review":
        if (e.proven === 0) sliceReviewed.set(key, String(e.tree));
        break;
      case "checks":
        lastChecks.set(key, e);
        break;
      case "unit_done": {
        const step = proc.steps.find((s) => s.id === e.step);
        const checks = lastChecks.get(key) as
          (RunEvent & { results: { ok: boolean }[]; tree: string }) | undefined;
        if (!e.item && step?.forEach) break;
        if (!checks || checks.tree !== e.tree || !checks.results.every((r) => r.ok))
          violations.push(`${key} finished without passing checks on its tree`);
        if (step?.reviewEach && !e.kept && sliceReviewed.get(key) !== e.tree)
          violations.push(`${key} finished without a clean slice review of its tree`);
        if (step?.readOnly && attemptTree.get(key) !== e.tree)
          violations.push(`${key} is read-only but its tree changed`);
        break;
      }
      case "step_done": {
        const idx = order.indexOf(String(e.step));
        for (const earlier of order.slice(0, idx)) {
          if (!done.has(earlier)) violations.push(`${String(e.step)} finished before ${earlier}`);
          const s = proc.steps.find((x) => x.id === earlier);
          if (s?.approval && !approved.has(earlier))
            violations.push(`${String(e.step)} finished before ${earlier} was approved`);
        }
        done.add(String(e.step));
        break;
      }
      case "approved":
        if (e.by !== "cli" && e.by !== "pi-ui")
          violations.push(`approval of ${String(e.step)} not from a human channel`);
        approved.add(String(e.step));
        break;
      case "backtrack":
      case "rejected": {
        const idx = order.indexOf(String(e.to));
        if (e.type === "backtrack") {
          const from = proc.steps.find((s) => s.id === String(e.from).split("#")[0]);
          const allowed = from?.canReturnTo.includes(String(e.to)) || from?.review?.fixStep === e.to;
          if (!allowed)
            violations.push(
              `${String(e.from)} returned to ${String(e.to)}, which the process does not allow`,
            );
        }
        for (const id of order.slice(idx)) {
          done.delete(id);
          approved.delete(id);
        }
        break;
      }
    }
  }
  const missing = order.filter((id) => !done.has(id));
  const unapproved = proc.steps.filter((s) => s.approval && !approved.has(s.id)).map((s) => s.id);
  if (state.status === "done") {
    if (missing.length) violations.push(`steps never completed: ${missing.join(", ")}`);
    if (unapproved.length) violations.push(`steps never approved: ${unapproved.join(", ")}`);
  }
  add(
    "followed the process",
    violations.length === 0,
    violations.length ? violations.join("; ") : `order ${order.join(" → ")} respected`,
  );
  add(
    "budget respected",
    config.budget.agentCalls === undefined || agentCalls <= config.budget.agentCalls,
    `${agentCalls} agent calls (budget ${config.budget.agentCalls ?? "none"})`,
  );

  const runDone = events.find((e) => e.type === "run_done") as
    | (RunEvent & { tree: string; patchSha256: string; branch?: string; head?: string; commits?: number })
    | undefined;
  if (!runDone) {
    add(
      "run finished",
      false,
      `status is ${state.status}${state.blockReason ? `: ${state.blockReason.split("\n")[0]}` : ""}`,
    );
    return finalize(state, findings, runDir);
  }
  const final = [...events].reverse().find((e) => e.type === "final_checks") as
    (RunEvent & { tree: string; results: { name: string; ok: boolean }[] }) | undefined;
  add(
    "final checks passed on final tree",
    Boolean(final && final.tree === runDone.tree && final.results.every((r) => r.ok)),
    final
      ? `${final.results.length} checks: ${final.results.map((r) => `${r.ok ? "✓" : "✗"} ${r.name}`).join(", ")}`
      : "no final checks recorded",
  );

  const patchFile = path.join(runDir, "final.patch");
  const patchText = await readFile(patchFile).catch(() => undefined);
  const patchOk = patchText !== undefined && sha256(patchText) === runDone.patchSha256;
  add(
    "final.patch matches the log",
    patchOk,
    patchOk ? `sha256 ${runDone.patchSha256.slice(0, 12)}` : "final.patch missing or modified after the run",
  );
  if (patchOk) {
    const replay = config.workspace.worktreeDir
      ? path.join(state.repo, config.workspace.worktreeDir, `workloop-replay-${state.runId}`)
      : path.join(runDir, "replay");
    await rm(replay, { recursive: true, force: true });
    try {
      await addWorktree(state.repo, replay, state.baseCommit);
      if (patchText.length) await applyPatch(replay, patchFile);
      const rebuilt = await treeHash(replay);
      add(
        "patch rebuilds the verified tree",
        rebuilt === runDone.tree,
        `base ${state.baseCommit.slice(0, 10)} + patch → ${rebuilt.slice(0, 12)}`,
      );
    } catch (error) {
      add("patch rebuilds the verified tree", false, (error as Error).message);
    } finally {
      await removeWorktree(state.repo, replay);
      await rm(replay, { recursive: true, force: true });
    }
  }
  if (runDone.branch && runDone.head) {
    const ref = await revParse(state.repo, `refs/heads/${runDone.branch}`).catch(() => "");
    const headTree = ref ? await revParse(state.repo, `${ref}^{tree}`).catch(() => "") : "";
    const fromBase = ref ? await isAncestor(state.repo, state.baseCommit, ref) : false;
    const ok = ref === runDone.head && headTree === runDone.tree && fromBase;
    add(
      "branch holds the verified tree",
      ok,
      !ref
        ? `branch ${runDone.branch} not found`
        : ref !== runDone.head
          ? `branch ${runDone.branch} moved after the run (${runDone.head.slice(0, 10)} → ${ref.slice(0, 10)})`
          : `${runDone.branch} @ ${ref.slice(0, 10)}, ${runDone.commits ?? "?"} commit(s) on ${state.baseCommit.slice(0, 10)}`,
    );
  }
  return finalize(state, findings, runDir, runDone.tree, runDone.patchSha256);
}

async function finalize(
  state: RunState,
  findings: Finding[],
  runDir: string,
  finalTree?: string,
  patchSha256?: string,
): Promise<Certificate> {
  if (state.agentKind === "fake")
    findings.push({ check: "real agents", ok: false, detail: "this run used the scripted fake agent" });
  const cert: Certificate = {
    runId: state.runId,
    verdict: findings.every((f) => f.ok) ? "CERTIFIED" : "NOT CERTIFIED",
    agents: state.agentKind,
    process: state.processName,
    configSha256: state.configSha256,
    baseCommit: state.baseCommit,
    finalTree,
    patchSha256,
    findings,
    certifiedAt: new Date().toISOString(),
  };
  await writeFile(path.join(runDir, "certificate.json"), `${JSON.stringify(cert, null, 2)}\n`);
  return cert;
}
