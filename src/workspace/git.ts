import { mkdtemp, rm, unlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { exec } from "./exec.ts";

async function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
  const result = await exec("git", args, {
    cwd,
    env: env ? { ...process.env, ...env } : process.env,
    timeoutSec: 300,
  });
  if (result.code !== 0)
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr.trim() || result.stdout.trim()}`);
  return result.stdout;
}

export async function repoRoot(cwd: string): Promise<string> {
  try {
    return (await git(cwd, ["rev-parse", "--show-toplevel"])).trim();
  } catch {
    throw new Error(`${cwd} is not inside a git repository. workloop works on a git worktree of your repo.`);
  }
}

export async function headCommit(repo: string): Promise<string> {
  try {
    return (await git(repo, ["rev-parse", "HEAD"])).trim();
  } catch {
    throw new Error("The repository has no commits yet. Commit once so workloop has a base to branch from.");
  }
}

export async function dirtyFiles(repo: string): Promise<string[]> {
  const out = await git(repo, ["status", "--porcelain"]);
  return out.split("\n").filter(Boolean);
}

/** Detached worktree at `base`, or a new branch at `base` when `branch` is given. */
export async function addWorktree(repo: string, dir: string, base: string, branch?: string): Promise<void> {
  await git(repo, ["worktree", "add", ...(branch ? ["-b", branch] : ["--detach"]), dir, base]);
}

export type CommitResult =
  | { kind: "committed"; commit: string; tree: string }
  | { kind: "nothing" }
  | { kind: "rejected"; output: string };

/**
 * Commits every change in the worktree with the repository's own hooks (pre-commit, commit-msg)
 * running as usual: a hook that rejects the commit is reported, not bypassed.
 */
export async function commitAll(dir: string, message: string): Promise<CommitResult> {
  await git(dir, ["add", "-A", "."]);
  const staged = await exec("git", ["diff", "--cached", "--quiet"], { cwd: dir, timeoutSec: 60 });
  if (staged.code === 0) return { kind: "nothing" };
  const result = await exec("git", ["commit", "-q", "-m", message], { cwd: dir, timeoutSec: 900 });
  if (result.code !== 0) {
    await git(dir, ["reset", "-q"]).catch(() => undefined);
    return { kind: "rejected", output: `${result.stdout}\n${result.stderr}`.trim() };
  }
  return { kind: "committed", commit: await revParse(dir, "HEAD"), tree: await revParse(dir, "HEAD^{tree}") };
}

/** Move HEAD (and the branch) back to `commit`, keeping every file as it is in the working tree. */
export async function resetTo(dir: string, commit: string): Promise<void> {
  await git(dir, ["reset", "-q", "--mixed", commit]);
}

/** Undo the last commit but keep its changes in the working tree. */
export async function uncommit(dir: string): Promise<void> {
  await git(dir, ["reset", "-q", "--mixed", "HEAD~1"]);
}

export async function revParse(dir: string, rev: string): Promise<string> {
  return (await git(dir, ["rev-parse", "--verify", "-q", rev])).trim();
}

/** Commits from base (exclusive) to head, oldest first. */
export async function commitsBetween(
  dir: string,
  base: string,
  head: string,
): Promise<{ commit: string; subject: string }[]> {
  const out = await git(dir, ["log", "--reverse", "--format=%H%x09%s", `${base}..${head}`]);
  return out
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [commit, ...subject] = line.split("\t");
      return { commit: commit ?? "", subject: subject.join("\t") };
    });
}

export async function isAncestor(dir: string, ancestor: string, rev: string): Promise<boolean> {
  return (
    (await exec("git", ["merge-base", "--is-ancestor", ancestor, rev], { cwd: dir, timeoutSec: 60 })).code ===
    0
  );
}

export async function removeWorktree(repo: string, dir: string): Promise<void> {
  await git(repo, ["worktree", "remove", "--force", dir]).catch(() => undefined);
  await git(repo, ["worktree", "prune"]).catch(() => undefined);
}

/**
 * Hash of the worktree's content as git would commit it, computed with a throwaway index so the
 * worktree's own index is never touched. The index is seeded from HEAD so files that are tracked
 * but match .gitignore stay tracked (an empty index would drop them). Equal hashes mean identical trees.
 */
export async function treeHash(dir: string): Promise<string> {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "workloop-index-"));
  const env = { GIT_INDEX_FILE: path.join(tmp, "index") };
  try {
    await git(dir, ["read-tree", "HEAD"], env);
    await git(dir, ["add", "-A", "."], env);
    return (await git(dir, ["write-tree"], env)).trim();
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

export interface FileChange {
  status: "A" | "M" | "D";
  path: string;
}

export async function changes(dir: string, from: string, to: string): Promise<FileChange[]> {
  const out = await git(dir, ["diff", "--no-renames", "--name-status", from, to]);
  return out
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [status, ...rest] = line.split("\t");
      const s = status === "A" || status === "D" ? status : "M";
      return { status: s, path: rest.join("\t") };
    });
}

export async function diffLines(dir: string, from: string, to: string): Promise<number> {
  const out = await git(dir, ["diff", "--no-renames", "--numstat", from, to]);
  let total = 0;
  for (const line of out.split("\n").filter(Boolean)) {
    const [added, removed] = line.split("\t");
    total += (Number(added) || 0) + (Number(removed) || 0);
  }
  return total;
}

export async function patch(dir: string, from: string, to: string): Promise<string> {
  return git(dir, ["diff", "--binary", "--no-renames", from, to]);
}

/** Content of a file in a tree or commit, or undefined when it does not exist there. */
export async function fileAt(dir: string, treeish: string, file: string): Promise<string | undefined> {
  const result = await exec("git", ["show", `${treeish}:${file}`], { cwd: dir, timeoutSec: 60 });
  return result.code === 0 ? result.stdout : undefined;
}

export async function listFiles(dir: string, treeish: string): Promise<string[]> {
  const out = await git(dir, ["ls-tree", "-r", "--name-only", treeish]);
  return out.split("\n").filter(Boolean);
}

/** Puts the worktree back to an earlier tree hash (used when a read-only step edits files). */
export async function restoreTree(dir: string, tree: string): Promise<void> {
  const current = await treeHash(dir);
  if (current === tree) return;
  for (const change of await changes(dir, tree, current)) {
    if (change.status === "A") await unlink(path.join(dir, change.path)).catch(() => undefined);
    else await git(dir, ["checkout", tree, "--", change.path]);
  }
  await git(dir, ["reset", "-q"]).catch(() => undefined);
}

/** Applies a patch to a directory; used by `workloop apply` and by certification replay. */
export async function applyPatch(dir: string, patchFile: string, check = false): Promise<void> {
  await git(dir, ["apply", "--binary", ...(check ? ["--check"] : []), patchFile]);
}
