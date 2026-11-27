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
export function guardProcessAgent(toolName: string, input: Record<string, unknown>): string | undefined {
  const base = guardToolCall(toolName, input);
  if (base) return base;
  if (
    toolName === "bash" &&
    GIT_HISTORY.test(String(input.command ?? "").replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, "''"))
  )
    return "workloop commits your work on the run branch after the checks pass. Do not commit, push, reset or switch branches; just change the files and submit.";
  return undefined;
}
