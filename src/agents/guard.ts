import { realpathSync } from "node:fs";
import path from "node:path";
import { workloopHome } from "../engine/state.ts";

const RUN_FILES = /(events\.jsonl|state\.json|final\.patch|certificate\.json)/;
const HUMAN_COMMANDS = /\bworkloop(\.js)?\s+(approve|reject|answer)\b/;

/**
 * Blocks agent tool calls that would make a human decision or edit workloop's own records.
 * This raises the bar for an agent that tries to approve itself; it is not a sandbox: an agent
 * with bash runs with your permissions and could still find another way.
 */
export function guardToolCall(toolName: string, input: Record<string, unknown>): string | undefined {
  const home = workloopHome();
  if (toolName === "bash") {
    const command = String(input.command ?? "");
    if (HUMAN_COMMANDS.test(command))
      return "workloop approve/reject/answer are human decisions. Ask the user to run them.";
    if (command.includes(home) && RUN_FILES.test(command))
      return "workloop run records are written only by workloop.";
    if (/\.workloop\/runs\//.test(command) && RUN_FILES.test(command))
      return "workloop run records are written only by workloop.";
  }
  if (toolName === "write" || toolName === "edit") {
    const file = path.resolve(String(input.path ?? input.file_path ?? ""));
    if (
      file.startsWith(path.join(home, "runs")) &&
      RUN_FILES.test(path.basename(file)) &&
      !file.includes(`${path.sep}worktree${path.sep}`)
    )
      return "workloop run records are written only by workloop.";
  }
  return undefined;
}

const GIT_HISTORY =
  /\bgit\b(\s+-[cC]\s+\S+)*\s+(commit|push|pull|fetch|merge|rebase|reset|revert|cherry-pick|am|tag|stash|switch|checkout\s+-[bB]|branch\s+(-[dDfmM]|--delete|--force|--move)|update-ref|worktree)\b/;

/**
 * Extra rule for agents inside a process: workloop owns the run branch, committing only after the
 * checks pass. Observed: a builder ran `git commit` itself before any check ran.
 */
export interface AgentScope {
  /** The run's worktree: the only place the agent works. */
  workdir: string;
  /** The user's own checkout of the repository: off limits. */
  repo: string;
  /** The agent's `blockCommands`: bash commands matching any of them are blocked. */
  blockCommands?: RegExp[];
}

/** The ways a path may be spelled: as given, resolved (/tmp → /private/tmp on macOS), and without /private. */
function spellings(p: string): string[] {
  const forms = new Set([p]);
  try {
    forms.add(realpathSync(p));
  } catch {
    // a path that does not exist yet has only the given spelling
  }
  for (const f of [...forms]) if (f.startsWith("/private/")) forms.add(f.slice("/private".length));
  return [...forms].sort((a, b) => b.length - a.length);
}

function insideAny(file: string, roots: string[]): boolean {
  return roots.some((root) => file === root || file.startsWith(root + path.sep));
}

/**
 * Observed: with a provider that drops Pi's system prompt, a builder learned the user's checkout path
 * and wrote its test there instead of in the run's worktree, so the checks never saw it.
 */
function outsideWorkdir(toolName: string, input: Record<string, unknown>, scope: AgentScope): boolean {
  const work = spellings(scope.workdir);
  const repo = spellings(scope.repo);
  if (["write", "edit", "read"].includes(toolName)) {
    const raw = String(input.path ?? input.file_path ?? "");
    if (!path.isAbsolute(raw)) return false;
    const file = path.resolve(raw);
    return insideAny(file, repo) && !insideAny(file, work);
  }
  if (toolName === "bash") {
    let command = String(input.command ?? "");
    for (const w of work) command = command.split(w).join("<workdir>");
    return repo.some((r) =>
      new RegExp(`${r.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w.-])`).test(command),
    );
  }
  return false;
}

export function guardProcessAgent(
  toolName: string,
  input: Record<string, unknown>,
  scope?: AgentScope,
): string | undefined {
  const base = guardToolCall(toolName, input);
  if (base) return base;
  const command = toolName === "bash" ? String(input.command ?? "") : "";
  const blockedBy = scope?.blockCommands?.find((re) => re.test(command));
  if (blockedBy)
    return `This command is blocked for this agent by the process (blockCommands: /${blockedBy.source}/). Find another way, or ask_human if you really need it.`;
  if (scope && outsideWorkdir(toolName, input, scope))
    return `Work only in your working directory ${scope.workdir}, a copy of the repository made for this run; use relative paths. ${scope.repo} is the user's own checkout: do not read or change it.`;
  if (
    toolName === "bash" &&
    GIT_HISTORY.test(String(input.command ?? "").replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, "''"))
  )
    return "workloop commits your work on the run branch after the checks pass. Do not commit, push, reset or switch branches; just change the files and submit.";
  return undefined;
}
