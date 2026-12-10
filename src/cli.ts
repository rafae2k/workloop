import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { type FakeScript, FakeAgent } from "./agents/fake.ts";
import { availableModels, PiAgent } from "./agents/pi.ts";
import type { AgentRunner } from "./agents/types.ts";
import { certify } from "./engine/certify.ts";
import { decide, drive, type EngineDeps, openRun, type Run, startRun } from "./engine/engine.ts";
import { listRuns, type RunState, runsDirFor } from "./engine/state.ts";
import { CONFIG_PATH, checkEnvironment, findConfig, type LoadedConfig, loadConfig } from "./process/load.ts";
import { type Config, ConfigError } from "./process/spec.ts";
import { applyPatch, dirtyFiles, removeWorktree, repoRoot } from "./workspace/git.ts";

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HELP = `workloop — define agent processes as data; the code enforces them and certifies every run.

Usage:
  workloop init [--preset dev|design|analytics]   write ${CONFIG_PATH}
  workloop validate                                      check the process file and models
  workloop run "<task>" [--process name] [--from run] [--file task.md] [--fake script.json]
  workloop status [run]                                  one table: step, state, evidence
  workloop approve [run]                                 approve the paused step and continue
  workloop reject [run] "<why>" [--to step]              send the run back with your reason
  workloop answer [run] "<text>"                         answer the agent's question and continue
  workloop resume [run]                                  continue an interrupted run
  workloop certify [run]                                 replay the log against the process
  workloop apply [run]                                   apply final.patch to your working tree (no commit)
  workloop list | clean <run>

[run] defaults to the latest run of this repository. Add --json for machine output.`;

interface Flags {
  process?: string;
  from?: string;
  file?: string;
  fake?: string;
  preset?: string;
  to?: string;
  json?: boolean;
  config?: string;
  force?: boolean;
  via?: string;
}

const out = (line = "") => process.stdout.write(`${line}\n`);

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      process: { type: "string" },
      from: { type: "string" },
      file: { type: "string" },
      fake: { type: "string" },
      preset: { type: "string" },
      to: { type: "string" },
      json: { type: "boolean" },
      config: { type: "string" },
      force: { type: "boolean" },
      via: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const flags = values as Flags & { help?: boolean };
  const [command, ...args] = positionals;
  if (!command || flags.help || command === "help") {
    out(HELP);
    return 0;
  }
  const repo = await repoRoot(process.cwd());
  // Label of the channel a human decision came through. It is recorded, not authenticated.
  const by = flags.via === "pi-ui" ? "pi-ui" : "cli";
  switch (command) {
    case "init":
      return init(repo, flags);
    case "validate":
      return validate(repo, flags);
    case "run":
      return run(repo, args, flags);
    case "status":
      return withRun(repo, args[0], async (r) => printStatus(await config(repo, flags), r.state, flags));
    case "resume":
      return withRun(repo, args[0], (r) => continueRun(repo, r, flags));
    case "approve":
      return human(repo, args[0], flags, { kind: "approve", by });
    case "reject": {
      const [id, message] = args.length >= 2 ? args : [undefined, args[0]];
      if (!message) throw new Error('usage: workloop reject [run] "<why>" [--to step]');
      return human(repo, id, flags, { kind: "reject", by, message, to: flags.to });
    }
    case "answer": {
      const [id, text] = args.length >= 2 ? args : [undefined, args[0]];
      if (!text) throw new Error('usage: workloop answer [run] "<text>"');
      return human(repo, id, flags, { kind: "answer", by, text });
    }
    case "certify":
      return withRun(repo, args[0], async (r) => {
        const cert = await certify((await config(repo, flags)).config, r.store.dir, r.state);
        if (flags.json) out(JSON.stringify(cert, null, 2));
        else {
          for (const f of cert.findings) out(`${f.ok ? "✓" : "✗"} ${f.check.padEnd(34)} ${f.detail}`);
          out(`\n${cert.verdict} — ${path.join(r.store.dir, "certificate.json")}`);
        }
        return cert.verdict === "CERTIFIED" ? 0 : 1;
      });
    case "apply":
      return withRun(repo, args[0], async (r) => {
        if (r.state.status !== "done")
          throw new Error(`run is ${r.state.status}; only finished runs have a final.patch`);
        const patchFile = path.join(r.store.dir, "final.patch");
        await applyPatch(repo, patchFile, true);
        await applyPatch(repo, patchFile);
        out(`Applied ${patchFile} to ${repo}. Nothing was committed; review with git diff.`);
        return 0;
      });
    case "list": {
      const ids = await listRuns(repo);
      for (const id of ids) {
        const r = await openRun(path.join(runsDirFor(repo), id)).catch(() => undefined);
        if (r)
          out(
            `${id}  ${r.state.status.padEnd(8)} ${r.state.agentKind === "fake" ? "[fake] " : ""}${r.state.processName}: ${r.state.task.split("\n")[0]?.slice(0, 70)}`,
          );
      }
      if (!ids.length) out("No runs yet for this repository.");
      return 0;
    }
    case "clean":
      return withRun(repo, args[0], async (r) => {
        await removeWorktree(repo, r.state.worktree);
        out(`Removed worktree ${r.state.worktree}. Run files kept in ${r.store.dir}.`);
        return 0;
      });
    default:
      out(`Unknown command "${command}".\n\n${HELP}`);
      return 2;
  }
}

async function config(repo: string, flags: Pick<Flags, "config">): Promise<LoadedConfig> {
  return loadConfig(repo, flags.config);
}

function agentFor(cfg: Config, flags: Flags, script?: FakeScript): AgentRunner {
  if (script) return new FakeAgent(script);
  return new PiAgent(cfg.pi.extensions);
}

async function fakeScript(flags: Flags): Promise<FakeScript | undefined> {
  if (!flags.fake) return undefined;
  return JSON.parse(await readFile(flags.fake, "utf8")) as FakeScript;
}

function deps(loaded: LoadedConfig, agent: AgentRunner, flags: Flags): EngineDeps {
  return {
    config: loaded.config,
    configSha256: loaded.sha256,
    agent,
    log: flags.json ? undefined : (line) => out(`${agent.kind === "fake" ? "[fake] " : ""}${line}`),
  };
}

async function run(repo: string, args: string[], flags: Flags): Promise<number> {
  const loaded = await config(repo, flags);
  const task = flags.file ? await readFile(flags.file, "utf8") : args.join(" ").trim();
  if (!task) throw new Error('usage: workloop run "<task>" (or --file task.md)');
  const script = await fakeScript(flags);
  const d = deps(loaded, agentFor(loaded.config, flags, script), flags);
  const r = await startRun(d, { repo, task, processName: flags.process, from: flags.from });
  if (!flags.json)
    out(`run ${r.state.runId} · process ${r.state.processName} · worktree ${r.state.worktree}`);
  for (const note of r.state.notes) if (!flags.json) out(`note: ${note}`);
  await drive(d, r);
  return report(loaded, r, flags);
}

async function continueRun(repo: string, r: Run, flags: Flags): Promise<number> {
  const loaded = await config(repo, flags);
  if (loaded.sha256 !== r.state.configSha256 && !flags.force)
    throw new Error(
      `${path.relative(repo, loaded.file)} changed since this run started. Re-run with --force to continue under the new file (certification will flag it).`,
    );
  if (r.state.status === "blocked" && flags.force) {
    r.state.status = "running";
    delete r.state.blockReason;
    await r.store.event("resumed_after_block", { by: "cli" });
  }
  const script = await fakeScript(flags);
  if (r.state.agentKind === "fake" && !script)
    throw new Error("this run used the fake agent; pass --fake script.json to continue it");
  const d = deps(loaded, agentFor(loaded.config, flags, script), flags);
  await drive(d, r);
  return report(loaded, r, flags);
}

async function human(
  repo: string,
  id: string | undefined,
  flags: Flags,
  decision: Parameters<typeof decide>[2],
): Promise<number> {
  return withRun(repo, id, async (r) => {
    const loaded = await config(repo, flags);
    const script = await fakeScript(flags);
    const d = deps(
      loaded,
      agentFor(loaded.config, flags, script ?? (r.state.agentKind === "fake" ? {} : undefined)),
      flags,
    );
    await decide(d, r, decision);
    if (r.state.agentKind === "fake" && !script) {
      out("Decision recorded. This is a fake run; continue with: workloop resume --fake script.json");
      return 0;
    }
    return continueRun(repo, r, flags);
  });
}

async function report(loaded: LoadedConfig, r: Run, flags: Flags): Promise<number> {
  printStatus(loaded, r.state, flags);
  if (r.state.status === "done") return 0;
  return r.state.status === "paused" ? 0 : 1;
}

async function withRun(
  repo: string,
  id: string | undefined,
  fn: (r: Run) => Promise<number>,
): Promise<number> {
  const ids = await listRuns(repo);
  const match = id ? ids.filter((x) => x.startsWith(id) || x.endsWith(id)) : ids.slice(-1);
  if (match.length !== 1)
    throw new Error(
      id
        ? `no single run matches "${id}". Runs: ${ids.join(", ") || "(none)"}`
        : "no runs yet for this repository",
    );
  return fn(await openRun(path.join(runsDirFor(repo), match[0] as string)));
}

function printStatus(loaded: LoadedConfig, state: RunState, flags: Flags): number {
  if (flags.json) {
    out(JSON.stringify(state, null, 2));
    return 0;
  }
  const proc = loaded.config.processes[state.processName];
  const fake = state.agentKind === "fake" ? "  [FAKE AGENT — not a model]" : "";
  out(`\nrun ${state.runId} · ${state.processName} · ${state.status.toUpperCase()}${fake}`);
  out(`${"STEP".padEnd(18)}${"STATE".padEnd(12)}EVIDENCE`);
  for (const [i, step] of (proc?.steps ?? []).entries()) {
    const rec = state.steps[step.id];
    const current = i === state.cursor.step && state.status !== "done";
    let label: string = rec?.status ?? "pending";
    if (current && state.status === "paused")
      label = state.pause?.kind === "approval" ? "approve?" : "question";
    else if (current && state.status === "blocked") label = "blocked";
    else if (current && label !== "done") label = "current";
    let evidence = "";
    if (step.forEach) {
      const items = Object.values(rec?.items ?? {});
      evidence = `${items.filter((x) => x.status === "done").length} item(s) done`;
    } else if (rec?.status === "done") {
      const n = rec.checks?.length ?? 0;
      evidence = n
        ? `${n} check(s) ✓ · tree ${rec.doneTree?.slice(0, 8)}`
        : step.readOnly
          ? `read-only ✓ · tree ${rec.doneTree?.slice(0, 8)}`
          : "no checks";
    } else if (rec?.attempts) evidence = `attempt ${rec.attempts}/${step.maxAttempts}`;
    out(`${step.id.padEnd(18)}${label.padEnd(12)}${evidence}`);
  }
  const u = state.usage;
  const cost =
    u.unmeteredCalls === u.agentCalls
      ? "cost not metered by provider"
      : `~$${u.costUsd.toFixed(2)} estimated by Pi${u.unmeteredCalls ? ` (+${u.unmeteredCalls} unmetered calls)` : ""}`;
  out(
    `\n${u.agentCalls} agent call(s) · ${u.tokens} tokens · ${cost} · ${Math.round(u.activeMs / 1000)}s active · ${state.backtracks} backtrack(s)`,
  );
  for (const note of state.notes.slice(-5)) out(`note: ${note}`);
  if (state.status === "paused" && state.pause) {
    const rec = state.steps[state.pause.step.split("#")[0] ?? ""];
    if (state.pause.kind === "approval") {
      out(
        `\nReview the output of "${state.pause.step}":\n${truncate(JSON.stringify(rec?.output, null, 2), 4000)}`,
      );
      out(`\n→ workloop approve        or   workloop reject "why" [--to step]`);
    } else out(`\nThe agent asks: ${state.pause.question}\n→ workloop answer "..."`);
  }
  if (state.status === "blocked")
    out(`\nBLOCKED: ${state.blockReason}\n→ fix the cause, then: workloop resume --force`);
  if (state.status === "done") out(`\n→ workloop certify   then   workloop apply`);
  return 0;
}

function truncate(text: string, max: number): string {
  return text.length > max
    ? `${text.slice(0, max)}\n… (${text.length - max} more chars; see workloop status --json)`
    : text;
}

/** Checks the process file and that every model exists in Pi. Throws ConfigError with every problem. */
export async function validate(
  repo: string,
  flags: Pick<Flags, "config">,
  print: (line: string) => void = out,
): Promise<number> {
  const loaded = await config(repo, flags);
  const available = await availableModels(repo, loaded.config.pi.extensions);
  const problems = checkEnvironment(loaded.config, available);
  if (problems.length) throw new ConfigError(problems);
  const procs = Object.entries(loaded.config.processes).map(
    ([n, p]) => `${n} (${p.steps.map((s) => s.id).join(" → ")})`,
  );
  print(`✓ ${path.relative(repo, loaded.file)} is valid`);
  print(
    `  agents: ${Object.entries(loaded.config.agents)
      .map(([n, a]) => `${n}=${a.model}`)
      .join(", ")}`,
  );
  print(`  processes: ${procs.join("; ")}`);
  return 0;
}

interface PiSettings {
  defaultProvider?: string;
  defaultModel?: string;
  packages?: (string | { source?: string })[];
}

async function piDefaults(repo: string): Promise<{ model: string; extensions: string[] }> {
  const file = path.join(
    process.env.PI_CODING_AGENT_DIR ?? path.join(os.homedir(), ".pi", "agent"),
    "settings.json",
  );
  const settings = JSON.parse(await readFile(file, "utf8").catch(() => "{}")) as PiSettings;
  const model =
    settings.defaultProvider && settings.defaultModel
      ? `${settings.defaultProvider}/${settings.defaultModel}`
      : "";
  const available = await availableModels(repo, []);
  if (!model) return { model: available[0] ?? "provider/model-id", extensions: [] };
  if (available.includes(model)) return { model, extensions: [] };
  // The default model may come from a Pi extension (e.g. a subscription bridge): find which one.
  for (const pkg of settings.packages ?? []) {
    const source = typeof pkg === "string" ? pkg : (pkg.source ?? "");
    const name = path.basename(source.replace(/^(npm|git):/, "").replace(/@[\d.]+$/, ""));
    if (name && (await availableModels(repo, [name])).includes(model)) return { model, extensions: [name] };
  }
  return { model: available[0] ?? model, extensions: [] };
}

/** Best guess at the repo's own commands; the user (or their agent) corrects them in the file. */
export async function detectCommands(
  repo: string,
): Promise<{ setup: string[]; test: string; verify: string }> {
  const has = (f: string) => existsSync(path.join(repo, f));
  const missing = 'echo "set this command in workloop.yaml" && exit 1';
  if (has("package.json")) {
    const pkg = JSON.parse(await readFile(path.join(repo, "package.json"), "utf8")) as {
      scripts?: Record<string, string>;
    };
    const pm = has("pnpm-lock.yaml")
      ? "pnpm"
      : has("yarn.lock")
        ? "yarn"
        : has("bun.lock") || has("bun.lockb")
          ? "bun"
          : "npm";
    const setup =
      pm === "pnpm"
        ? "pnpm install --frozen-lockfile --prefer-offline"
        : pm === "yarn"
          ? "yarn install --frozen-lockfile"
          : pm === "bun"
            ? "bun install --frozen-lockfile"
            : has("package-lock.json")
              ? "npm ci"
              : "npm install --no-package-lock";
    const scripts = pkg.scripts ?? {};
    const run = (name: string) => (pm === "npm" ? `npm run ${name}` : `${pm} ${name}`);
    const test = scripts.test ? (pm === "npm" ? "npm test" : `${pm} test`) : missing;
    const steps = scripts.check ? [run("check")] : ["typecheck", "lint"].filter((s) => scripts[s]).map(run);
    // A `check` script often runs typecheck/lint but not tests; add the tests unless it already does.
    const checkRunsTests = /\b(test|vitest|jest|mocha)\b/.test(scripts.check ?? "");
    const verify = [...steps, ...(checkRunsTests || !scripts.test ? [] : [test])].join(" && ") || test;
    return { setup: [setup], test, verify };
  }
  if (has("pyproject.toml") || has("setup.py")) {
    const setup = has("uv.lock") ? ["uv sync --frozen"] : [];
    const test = has("uv.lock") ? "uv run pytest -q" : "python -m pytest -q";
    return { setup, test, verify: test };
  }
  if (has("go.mod")) return { setup: [], test: "go test ./...", verify: "go vet ./... && go test ./..." };
  if (has("Cargo.toml"))
    return { setup: [], test: "cargo test", verify: "cargo clippy -- -D warnings && cargo test" };
  return { setup: [], test: missing, verify: missing };
}

/** Writes workloop.yaml from a preset, with this repo's commands and the user's default Pi model. */
export async function init(
  repo: string,
  flags: Pick<Flags, "preset" | "force">,
  print: (line: string) => void = out,
): Promise<number> {
  const preset = flags.preset ?? "dev";
  const presetFile = path.join(PACKAGE_ROOT, "presets", `${preset}.yaml`);
  if (!existsSync(presetFile))
    throw new Error(`unknown preset "${preset}". Presets: dev (also has bugfix), design, analytics`);
  const existing = findConfig(repo);
  if (existing && !flags.force) throw new Error(`${existing} already exists (use --force to overwrite)`);
  const target = path.join(repo, existing ?? CONFIG_PATH);
  const { model, extensions } = await piDefaults(repo);
  const commands = await detectCommands(repo);
  const text = (await readFile(presetFile, "utf8"))
    .replaceAll("{{model}}", model)
    .replaceAll('"{{test}}"', JSON.stringify(commands.test))
    .replaceAll('"{{verify}}"', JSON.stringify(commands.verify))
    .replaceAll("{{setup}}", commands.setup.map((c) => JSON.stringify(c)).join(", "))
    .replace("extensions: []", `extensions: ${JSON.stringify(extensions)}`);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, text);
  print(
    `✓ wrote ${path.relative(repo, target)} (preset ${preset}, model ${model}${extensions.length ? `, Pi extension ${extensions.join(", ")}` : ""})`,
  );
  print(`  Edit it (or ask your agent to), then validate it`);
  const dirty = await dirtyFiles(repo);
  if (dirty.length)
    print(
      `  Note: runs start from the last commit. Commit ${path.relative(repo, target)} and your work first.`,
    );
  return 0;
}

export async function cli(argv: string[]): Promise<number> {
  try {
    return await main(argv);
  } catch (error) {
    process.stderr.write(
      `${error instanceof ConfigError ? error.message : `error: ${(error as Error).message}`}\n`,
    );
    return error instanceof ConfigError ? 3 : 1;
  }
}
