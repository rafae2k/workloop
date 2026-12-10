// Process definition types and their runtime validation.
// The YAML file is untrusted input (often written by an LLM), so every field is checked
// and every error names the exact path and the valid options.

export type ScalarType = "string" | "number" | "boolean" | "string[]";
export interface FieldSpec {
  type: ScalarType | "list";
  optional: boolean;
  /** Item fields when type is "list". Items are flat objects of scalars. */
  items?: Record<string, { type: ScalarType; optional: boolean }>;
}
export type OutputSpec = Record<string, FieldSpec>;

export type BuiltinRule = "no-new-markdown" | "max-diff-lines" | "allowed-paths" | "assertions-not-decrease";
export const BUILTIN_RULES: readonly BuiltinRule[] = [
  "no-new-markdown",
  "max-diff-lines",
  "allowed-paths",
  "assertions-not-decrease",
];

export type Check =
  | {
      kind: "run";
      name: string;
      run: string;
      /** Take the command from an output field ("<step>.<field>") instead of `run`, e.g. a reproduction command. */
      fromOutput?: string;
      expect: "pass" | "fail";
      timeoutSec: number;
      message?: string;
    }
  | {
      kind: "builtin";
      name: string;
      builtin: BuiltinRule;
      limit?: number;
      paths?: string[];
      message?: string;
    }
  | { kind: "equal"; name: string; equal: [string, string]; message?: string };

export interface Step {
  id: string;
  agent: string;
  goal: string;
  needs: string[];
  output: OutputSpec;
  checks: Check[];
  readOnly: boolean;
  /**
   * false: leave this step's changes uncommitted so they land in the next step's commit, e.g. a
   * reproducing test that fails until the fix (a commit with a failing test would break bisect).
   */
  commit: boolean;
  approval: boolean;
  canReturnTo: string[];
  maxAttempts: number;
  /** Run the step once per item of a list field produced by an earlier step. */
  forEach?: { step: string; field: string };
  /** Reviewer step: proven findings send the run back to fixStep. */
  review?: { fixStep: string; maxRounds: number };
  /** Review each unit of this step right after its checks pass; proven findings go back to the same unit. */
  reviewEach?: { agent: string; maxRounds: number };
}

export interface Agent {
  model: string; // "provider/id"
  thinking: "off" | "minimal" | "low" | "medium" | "high" | "xhigh";
  tools: string[];
  skills: string[];
  /** Standards (standards/<name>.md or .workloop/standards/<name>.md) put in full into every prompt of this agent. */
  standards: string[];
  /** MCP servers from the user's Pi config whose tools this agent gets, e.g. ["exa"]. */
  mcp: string[];
  /** Regular expressions; a bash command matching any of them is blocked for this agent. */
  blockCommands: RegExp[];
  /** Agents this one may consult while it works (read-only, e.g. a researcher). */
  canAsk: string[];
  instructions: string;
}

/** Every limit is optional: a run can work all night. Loops stay bounded by maxAttempts, review rounds and backtracks. */
export interface Budget {
  agentCalls?: number;
  /** Active minutes; time paused waiting for the user does not count. */
  minutes?: number;
  /** Estimated by Pi's model catalog. Providers that report 0 (subscriptions) are not metered. */
  costUsd?: number;
  tokens?: number;
  /** How many times a run may be sent back to an earlier step (contradictions, review fixes, rejections). */
  backtracks: number;
}

export interface ProcessDef {
  description: string;
  /** false: skip workspace.setup for this process (read-only work that needs no install). */
  setup: boolean;
  steps: Step[];
}

export interface Config {
  version: 1;
  pi: { extensions: string[] };
  budget: Budget;
  /**
   * setup: commands run once in the fresh worktree. worktreeDir: where worktrees go, relative to the
   * repo root, for repos whose git hooks only allow worktrees inside the repo (default: next to the run records).
   */
  workspace: {
    setup: string[];
    worktreeDir?: string;
    /** Commit each verified unit of work on a run branch (default true). The repo's hooks run on each commit. */
    commits: boolean;
    /**
     * Message when the agent's output has no `commit` field. Placeholders: {goal} {step} {item} {run}.
     * The default follows Conventional Commits so commitlint-style hooks accept it.
     */
    commitMessage: string;
  };
  agents: Record<string, Agent>;
  rules: Record<string, Check>;
  processes: Record<string, ProcessDef>;
  defaultProcess: string;
}

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh"] as const;
const SCALARS: readonly ScalarType[] = ["string", "number", "boolean", "string[]"];
const ID = /^[a-z][a-z0-9-]*$/;

export class ConfigError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(`Invalid workloop config:\n${problems.map((p) => `  ✗ ${p}`).join("\n")}`);
    this.problems = problems;
  }
}

type Obj = Record<string, unknown>;

/** Collects problems with their paths instead of failing on the first one. */
class Reader {
  readonly problems: string[] = [];
  fail(path: string, message: string): void {
    this.problems.push(`${path}: ${message}`);
  }
  obj(value: unknown, path: string): Obj | undefined {
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Obj;
    this.fail(path, `expected a mapping, got ${describe(value)}`);
    return undefined;
  }
  keys(o: Obj, path: string, allowed: readonly string[]): void {
    for (const key of Object.keys(o)) {
      if (!allowed.includes(key))
        this.fail(`${path}.${key}`, `unknown field. Valid fields: ${allowed.join(", ")}`);
    }
  }
  str(value: unknown, path: string, fallback?: string): string {
    if (value === undefined && fallback !== undefined) return fallback;
    if (typeof value === "string" && value.trim() !== "") return value;
    this.fail(path, `expected a non-empty string, got ${describe(value)}`);
    return "";
  }
  num(value: unknown, path: string, fallback?: number): number {
    if (value === undefined && fallback !== undefined) return fallback;
    if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
    this.fail(path, `expected a positive number, got ${describe(value)}`);
    return fallback ?? 1;
  }
  bool(value: unknown, path: string, fallback: boolean): boolean {
    if (value === undefined) return fallback;
    if (typeof value === "boolean") return value;
    this.fail(path, `expected true or false, got ${describe(value)}`);
    return fallback;
  }
  strList(value: unknown, path: string): string[] {
    if (value === undefined) return [];
    if (Array.isArray(value) && value.every((v) => typeof v === "string")) return value as string[];
    this.fail(path, `expected a list of strings, got ${describe(value)}`);
    return [];
  }
  oneOf<T extends string>(value: unknown, path: string, options: readonly T[], fallback?: T): T {
    if (value === undefined && fallback !== undefined) return fallback;
    if (typeof value === "string" && (options as readonly string[]).includes(value)) return value as T;
    this.fail(path, `got ${describe(value)}. Valid options: ${options.join(", ")}`);
    return options[0] as T;
  }
  id(value: string, path: string): void {
    if (!ID.test(value)) this.fail(path, `"${value}" is not a valid id (lowercase letters, digits, dashes)`);
  }
}

function describe(value: unknown): string {
  if (value === undefined) return "nothing";
  if (value === null) return "null";
  if (Array.isArray(value)) return "a list";
  if (typeof value === "object") return "a mapping";
  return JSON.stringify(value);
}

function parseScalar(r: Reader, raw: unknown, path: string): { type: ScalarType; optional: boolean } {
  const text = r.str(raw, path);
  const optional = text.endsWith("?");
  const type = r.oneOf(optional ? text.slice(0, -1) : text, path, SCALARS);
  return { type, optional };
}

/** Output fields become tool parameters, and providers only accept plain names there. */
function fieldName(r: Reader, name: string, path: string): void {
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return;
  const hint = name.endsWith("?")
    ? ` To make it optional put the ? on the type: \`${name.slice(0, -1)}: string?\`, or \`optional: true\` on a list.`
    : "";
  r.fail(path, `"${name}" is not a valid field name (letters, digits, underscore).${hint}`);
}

function parseOutput(r: Reader, raw: unknown, path: string): OutputSpec {
  if (raw === undefined) return {};
  const o = r.obj(raw, path);
  if (!o) return {};
  const spec: OutputSpec = {};
  for (const [name, value] of Object.entries(o)) {
    const p = `${path}.${name}`;
    fieldName(r, name, p);
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const v = value as Obj;
      r.keys(v, p, ["list", "optional"]);
      const itemsObj = r.obj(v.list, `${p}.list`);
      const items: FieldSpec["items"] = {};
      for (const [field, t] of Object.entries(itemsObj ?? {})) {
        fieldName(r, field, `${p}.list.${field}`);
        items[field] = parseScalar(r, t, `${p}.list.${field}`);
      }
      spec[name] = { type: "list", optional: r.bool(v.optional, `${p}.optional`, false), items };
    } else {
      spec[name] = parseScalar(r, value, p);
    }
  }
  return spec;
}

function parseCheck(r: Reader, raw: unknown, path: string, rules: Record<string, Check> | undefined): Check {
  const o = r.obj(raw, path) ?? {};
  const message = o.message === undefined ? undefined : r.str(o.message, `${path}.message`);
  if ("use" in o) {
    r.keys(o, path, ["use"]);
    const id = r.str(o.use, `${path}.use`);
    const found = rules?.[id];
    if (rules && !found) {
      const known = Object.keys(rules);
      r.fail(
        `${path}.use`,
        `unknown rule "${id}". Defined rules: ${known.length ? known.join(", ") : "(none)"}`,
      );
    }
    return found ?? { kind: "run", name: id, run: "false", expect: "pass", timeoutSec: 600 };
  }
  if ("run" in o) {
    r.keys(o, path, ["run", "name", "expect", "timeoutSec", "message"]);
    const run = r.str(o.run, `${path}.run`);
    return {
      kind: "run",
      name: o.name === undefined ? run : r.str(o.name, `${path}.name`),
      run,
      expect: r.oneOf(o.expect, `${path}.expect`, ["pass", "fail"] as const, "pass"),
      timeoutSec: r.num(o.timeoutSec, `${path}.timeoutSec`, 600),
      message,
    };
  }
  if ("builtin" in o) {
    r.keys(o, path, ["builtin", "limit", "paths", "message"]);
    const builtin = r.oneOf(o.builtin, `${path}.builtin`, BUILTIN_RULES);
    const check: Check = { kind: "builtin", name: builtin, builtin, message };
    if (builtin === "max-diff-lines") check.limit = r.num(o.limit, `${path}.limit`);
    else if (o.limit !== undefined) r.fail(`${path}.limit`, `only max-diff-lines takes a limit`);
    if (
      builtin === "allowed-paths" ||
      builtin === "no-new-markdown" ||
      builtin === "assertions-not-decrease"
    ) {
      check.paths = r.strList(o.paths, `${path}.paths`);
      if (builtin === "allowed-paths" && check.paths.length === 0)
        r.fail(`${path}.paths`, "allowed-paths needs at least one glob");
    }
    return check;
  }
  if ("equal" in o) {
    r.keys(o, path, ["equal", "message"]);
    const pair = r.strList(o.equal, `${path}.equal`);
    if (pair.length !== 2)
      r.fail(`${path}.equal`, "expected exactly two output paths like [query.total, verify.total]");
    return {
      kind: "equal",
      name: `equal ${pair.join(" = ")}`,
      equal: [pair[0] ?? "", pair[1] ?? ""],
      message,
    };
  }
  if ("runOutput" in o) {
    r.keys(o, path, ["runOutput", "name", "expect", "timeoutSec", "message"]);
    const ref = r.str(o.runOutput, `${path}.runOutput`);
    return {
      kind: "run",
      name: o.name === undefined ? `command from ${ref}` : r.str(o.name, `${path}.name`),
      run: "",
      fromOutput: ref,
      expect: r.oneOf(o.expect, `${path}.expect`, ["pass", "fail"] as const, "pass"),
      timeoutSec: r.num(o.timeoutSec, `${path}.timeoutSec`, 600),
      message,
    };
  }
  r.fail(
    path,
    "a check needs one of: run (shell command), runOutput (output field holding a command), builtin (rule name), use (rule id), equal (two output paths)",
  );
  return { kind: "run", name: "invalid", run: "false", expect: "pass", timeoutSec: 600 };
}

function parseAgent(r: Reader, raw: unknown, path: string): Agent {
  const o = r.obj(raw, path) ?? {};
  r.keys(o, path, [
    "model",
    "thinking",
    "tools",
    "skills",
    "standards",
    "mcp",
    "blockCommands",
    "canAsk",
    "instructions",
  ]);
  const model = r.str(o.model, `${path}.model`);
  if (model && !model.includes("/")) r.fail(`${path}.model`, `use "provider/model-id", got "${model}"`);
  return {
    model,
    thinking: r.oneOf(o.thinking, `${path}.thinking`, THINKING_LEVELS, "medium"),
    tools:
      o.tools === undefined
        ? ["read", "grep", "find", "ls", "bash", "edit", "write"]
        : r.strList(o.tools, `${path}.tools`),
    skills: r.strList(o.skills, `${path}.skills`),
    standards: r.strList(o.standards, `${path}.standards`),
    mcp: r.strList(o.mcp, `${path}.mcp`),
    blockCommands: r.strList(o.blockCommands, `${path}.blockCommands`).flatMap((source, i) => {
      try {
        return [new RegExp(source)];
      } catch (error) {
        r.fail(`${path}.blockCommands[${i}]`, `not a valid regular expression: ${(error as Error).message}`);
        return [];
      }
    }),
    canAsk: r.strList(o.canAsk, `${path}.canAsk`),
    instructions: o.instructions === undefined ? "" : r.str(o.instructions, `${path}.instructions`),
  };
}

function parseStep(r: Reader, raw: unknown, path: string, rules: Record<string, Check>): Step {
  const o = r.obj(raw, path) ?? {};
  r.keys(o, path, [
    "id",
    "agent",
    "goal",
    "needs",
    "output",
    "checks",
    "readOnly",
    "commit",
    "approval",
    "canReturnTo",
    "maxAttempts",
    "forEach",
    "review",
    "reviewEach",
  ]);
  const id = r.str(o.id, `${path}.id`);
  r.id(id, `${path}.id`);
  const step: Step = {
    id,
    agent: r.str(o.agent, `${path}.agent`),
    goal: r.str(o.goal, `${path}.goal`),
    needs: r.strList(o.needs, `${path}.needs`),
    output: parseOutput(r, o.output, `${path}.output`),
    checks: Array.isArray(o.checks)
      ? o.checks.map((c, i) => parseCheck(r, c, `${path}.checks[${i}]`, rules))
      : o.checks === undefined
        ? []
        : (r.fail(`${path}.checks`, "expected a list"), []),
    readOnly: r.bool(o.readOnly, `${path}.readOnly`, false),
    commit: r.bool(o.commit, `${path}.commit`, true),
    approval: r.bool(o.approval, `${path}.approval`, false),
    canReturnTo: r.strList(o.canReturnTo, `${path}.canReturnTo`),
    maxAttempts: r.num(o.maxAttempts, `${path}.maxAttempts`, 3),
  };
  if (o.forEach !== undefined) {
    const text = r.str(o.forEach, `${path}.forEach`);
    const [s, f] = text.split(".");
    if (!s || !f) r.fail(`${path}.forEach`, `expected "<step>.<list field>", got "${text}"`);
    else step.forEach = { step: s, field: f };
  }
  if (o.review !== undefined) {
    const rv = r.obj(o.review, `${path}.review`) ?? {};
    r.keys(rv, `${path}.review`, ["fixStep", "maxRounds"]);
    step.review = {
      fixStep: r.str(rv.fixStep, `${path}.review.fixStep`),
      maxRounds: r.num(rv.maxRounds, `${path}.review.maxRounds`, 2),
    };
  }
  if (o.reviewEach !== undefined) {
    const rv = r.obj(o.reviewEach, `${path}.reviewEach`) ?? {};
    r.keys(rv, `${path}.reviewEach`, ["agent", "maxRounds"]);
    step.reviewEach = {
      agent: r.str(rv.agent, `${path}.reviewEach.agent`),
      maxRounds: r.num(rv.maxRounds, `${path}.reviewEach.maxRounds`, 2),
    };
  }
  return step;
}

/** Cross-references between steps, agents and outputs. Order matters: a step may only use earlier steps. */
function checkReferences(r: Reader, config: Config): void {
  const agentNames = Object.keys(config.agents);
  for (const [name, agent] of Object.entries(config.agents)) {
    for (const other of agent.canAsk) {
      if (!config.agents[other] || other === name)
        r.fail(
          `agents.${name}.canAsk`,
          `"${other}" must be another defined agent. Defined agents: ${agentNames.join(", ")}`,
        );
    }
  }
  for (const [name, proc] of Object.entries(config.processes)) {
    const seen = new Map<string, Step>();
    const ids = proc.steps.map((s) => s.id);
    proc.steps.forEach((step, i) => {
      if (!step.commit && !proc.steps.slice(i + 1).some((later) => !later.readOnly && later.commit))
        r.fail(
          `processes.${name}.steps[${i}].commit`,
          "commit: false needs a later step that changes files and commits, or this step's changes would never be committed",
        );
      const p = `processes.${name}.steps[${i}]`;
      if (seen.has(step.id)) r.fail(`${p}.id`, `duplicate step id "${step.id}"`);
      if (step.agent && !config.agents[step.agent])
        r.fail(
          `${p}.agent`,
          `unknown agent "${step.agent}". Defined agents: ${agentNames.join(", ") || "(none)"}`,
        );
      for (const need of step.needs) {
        if (!seen.has(need))
          r.fail(
            `${p}.needs`,
            `"${need}" is not produced by an earlier step. Earlier steps: ${[...seen.keys()].join(", ") || "(none)"}`,
          );
      }
      for (const target of step.canReturnTo) {
        if (!seen.has(target))
          r.fail(
            `${p}.canReturnTo`,
            `"${target}" must be an earlier step. Earlier steps: ${[...seen.keys()].join(", ") || "(none)"}`,
          );
      }
      if (step.forEach) {
        const src = seen.get(step.forEach.step);
        const field = src?.output[step.forEach.field];
        if (!src) r.fail(`${p}.forEach`, `"${step.forEach.step}" is not an earlier step`);
        else if (!field || field.type !== "list")
          r.fail(`${p}.forEach`, `"${step.forEach.step}" has no list output "${step.forEach.field}"`);
        else if (!field.items?.id || !field.items?.goal)
          r.fail(
            `${p}.forEach`,
            `items of ${step.forEach.step}.${step.forEach.field} need "id" and "goal" fields`,
          );
      }
      if (step.review) {
        if (!seen.has(step.review.fixStep))
          r.fail(`${p}.review.fixStep`, `"${step.review.fixStep}" must be an earlier step`);
        const findings = step.output.findings;
        if (!findings || findings.type !== "list" || !findings.items?.command)
          r.fail(
            `${p}.output.findings`,
            `a review step needs output findings: { list: { file, line, problem, command } }`,
          );
        if (!step.readOnly) r.fail(`${p}.readOnly`, "a review step must be readOnly: true");
      }
      if (step.reviewEach) {
        if (!config.agents[step.reviewEach.agent])
          r.fail(
            `${p}.reviewEach.agent`,
            `unknown agent "${step.reviewEach.agent}". Defined agents: ${agentNames.join(", ") || "(none)"}`,
          );
        if (step.readOnly || step.review)
          r.fail(
            `${p}.reviewEach`,
            "reviewEach is for steps that change files, not readOnly or review steps",
          );
      }
      for (const check of step.checks) {
        if (check.kind === "run" && check.fromOutput) {
          const [s, f] = check.fromOutput.split(".");
          const src = s === step.id ? step : seen.get(s ?? "");
          if (!src || !f || src.output[f]?.type !== "string")
            r.fail(
              `${p}.checks`,
              `runOutput "${check.fromOutput}" must be a string output "<step>.<field>" of this or an earlier step`,
            );
        }
        if (check.kind !== "equal") continue;
        for (const ref of check.equal) {
          const [s, f] = ref.split(".");
          const src = s === step.id ? step : seen.get(s ?? "");
          if (!src || !f || !src.output[f])
            r.fail(
              `${p}.checks`,
              `equal path "${ref}" must be "<step>.<output field>" of this or an earlier step`,
            );
        }
      }
      seen.set(step.id, step);
    });
    if (proc.steps.length === 0) r.fail(`processes.${name}.steps`, "a process needs at least one step");
    void ids;
  }
  if (!config.processes[config.defaultProcess])
    r.fail(
      "defaultProcess",
      `"${config.defaultProcess}" is not a process. Processes: ${Object.keys(config.processes).join(", ")}`,
    );
}

export function parseConfig(raw: unknown): Config {
  const r = new Reader();
  const o = r.obj(raw, "(root)") ?? {};
  r.keys(o, "(root)", [
    "version",
    "pi",
    "budget",
    "workspace",
    "agents",
    "rules",
    "processes",
    "defaultProcess",
  ]);
  if (o.version !== 1) r.fail("version", `expected 1, got ${describe(o.version)}`);

  const pi = o.pi === undefined ? {} : (r.obj(o.pi, "pi") ?? {});
  r.keys(pi, "pi", ["extensions"]);
  const budgetRaw = o.budget === undefined ? {} : (r.obj(o.budget, "budget") ?? {});
  r.keys(budgetRaw, "budget", ["agentCalls", "minutes", "costUsd", "tokens", "backtracks"]);
  const workspace = o.workspace === undefined ? {} : (r.obj(o.workspace, "workspace") ?? {});
  r.keys(workspace, "workspace", ["setup", "worktreeDir", "commits", "commitMessage"]);
  const worktreeDir =
    workspace.worktreeDir === undefined ? undefined : r.str(workspace.worktreeDir, "workspace.worktreeDir");
  if (worktreeDir && (worktreeDir.startsWith("/") || worktreeDir.split(/[\\/]/).includes("..")))
    r.fail(
      "workspace.worktreeDir",
      `must be a path inside the repo, like ".claude/worktrees", got "${worktreeDir}"`,
    );

  const agents: Record<string, Agent> = {};
  for (const [name, a] of Object.entries(r.obj(o.agents, "agents") ?? {})) {
    r.id(name, `agents.${name}`);
    agents[name] = parseAgent(r, a, `agents.${name}`);
  }
  const rules: Record<string, Check> = {};
  for (const [name, c] of Object.entries(o.rules === undefined ? {} : (r.obj(o.rules, "rules") ?? {}))) {
    r.id(name, `rules.${name}`);
    const check = parseCheck(r, c, `rules.${name}`, undefined);
    rules[name] = { ...check, name };
  }
  const processes: Record<string, ProcessDef> = {};
  for (const [name, p] of Object.entries(r.obj(o.processes, "processes") ?? {})) {
    r.id(name, `processes.${name}`);
    const po = r.obj(p, `processes.${name}`) ?? {};
    r.keys(po, `processes.${name}`, ["description", "setup", "steps"]);
    const steps = Array.isArray(po.steps)
      ? po.steps
      : (r.fail(`processes.${name}.steps`, "expected a list of steps"), []);
    processes[name] = {
      description: po.description === undefined ? "" : r.str(po.description, `processes.${name}.description`),
      setup: r.bool(po.setup, `processes.${name}.setup`, true),
      steps: steps.map((s, i) => parseStep(r, s, `processes.${name}.steps[${i}]`, rules)),
    };
  }
  const config: Config = {
    version: 1,
    pi: { extensions: r.strList(pi.extensions, "pi.extensions") },
    budget: {
      agentCalls:
        budgetRaw.agentCalls === undefined ? undefined : r.num(budgetRaw.agentCalls, "budget.agentCalls"),
      minutes: budgetRaw.minutes === undefined ? undefined : r.num(budgetRaw.minutes, "budget.minutes"),
      costUsd: budgetRaw.costUsd === undefined ? undefined : r.num(budgetRaw.costUsd, "budget.costUsd"),
      tokens: budgetRaw.tokens === undefined ? undefined : r.num(budgetRaw.tokens, "budget.tokens"),
      backtracks: r.num(budgetRaw.backtracks, "budget.backtracks", 4),
    },
    workspace: {
      setup: r.strList(workspace.setup, "workspace.setup"),
      worktreeDir,
      commits: r.bool(workspace.commits, "workspace.commits", true),
      commitMessage:
        workspace.commitMessage === undefined
          ? "chore(workloop): {goal}"
          : r.str(workspace.commitMessage, "workspace.commitMessage"),
    },
    agents,
    rules,
    processes,
    defaultProcess: r.str(o.defaultProcess, "defaultProcess", Object.keys(processes)[0] ?? ""),
  };
  if (r.problems.length === 0) checkReferences(r, config);
  if (r.problems.length > 0) throw new ConfigError(r.problems);
  return config;
}
