import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Check } from "../process/spec.ts";
import { shell, tail } from "../workspace/exec.ts";
import { changes, diffLines, fileAt, listFiles, treeHash } from "../workspace/git.ts";
import type { CheckResult } from "./state.ts";

export interface CheckContext {
  worktree: string;
  baseCommit: string;
  /** Tree when the current step (or item) started; diff-size limits are measured from here. */
  startTree: string;
  /** Outputs by step id, including the output being checked. */
  outputs: Record<string, unknown>;
}

export class CheckMutatedTree extends Error {}

const DEFAULT_TEST_GLOBS = [
  "**/*.test.*",
  "**/*.spec.*",
  "**/test_*.py",
  "**/*_test.py",
  "**/*_test.go",
  "test/**",
  "tests/**",
];

function matches(file: string, globs: string[]): boolean {
  return globs.some((g) => path.matchesGlob(file, g));
}

async function runOne(check: Check, ctx: CheckContext): Promise<CheckResult> {
  const started = Date.now();
  const done = (ok: boolean, detail: string): CheckResult => ({
    name: check.name,
    ok,
    detail,
    ms: Date.now() - started,
  });

  if (check.kind === "run") {
    const command = check.fromOutput ? resolveOutput(ctx.outputs, check.fromOutput) : check.run;
    if (typeof command !== "string" || command.trim() === "")
      return done(false, `${check.fromOutput} is empty; it must hold a shell command`);
    const before = await treeHash(ctx.worktree);
    const result = await withOutputsFile(ctx.outputs, (outputsFile) =>
      shell(command, ctx.worktree, check.timeoutSec, {
        WORKLOOP_BASE_COMMIT: ctx.baseCommit,
        WORKLOOP_OUTPUTS: outputsFile,
      }),
    );
    const after = await treeHash(ctx.worktree);
    if (after !== before) {
      throw new CheckMutatedTree(
        `check "${check.name}" changed tracked files; checks must not modify the tree (write outputs to ignored paths)`,
      );
    }
    const passed = result.code === 0;
    const ok = check.expect === "pass" ? passed : !passed;
    const output = tail(`${result.stdout}\n${result.stderr}`.trim(), 2500);
    const why = result.timedOut
      ? `timed out after ${check.timeoutSec}s`
      : check.expect === "pass"
        ? `exit ${result.code}`
        : passed
          ? "expected this command to fail (test-first), but it passed"
          : `failed as expected (exit ${result.code})`;
    return done(ok, `${why}\n${output}`);
  }

  if (check.kind === "equal") {
    const [a, b] = check.equal.map((ref) => resolveOutput(ctx.outputs, ref));
    const ok = JSON.stringify(a) === JSON.stringify(b);
    return done(
      ok,
      ok
        ? "values match"
        : `${check.equal[0]} = ${JSON.stringify(a)} but ${check.equal[1]} = ${JSON.stringify(b)}`,
    );
  }

  const tree = await treeHash(ctx.worktree);
  switch (check.builtin) {
    case "max-diff-lines": {
      const lines = await diffLines(ctx.worktree, ctx.startTree, tree);
      const limit = check.limit ?? 0;
      return done(lines <= limit, `${lines} changed lines in this step (limit ${limit})`);
    }
    case "allowed-paths": {
      const outside = (await changes(ctx.worktree, ctx.baseCommit, tree)).filter(
        (c) => !matches(c.path, check.paths ?? []),
      );
      return done(
        outside.length === 0,
        outside.length
          ? `files outside ${check.paths?.join(", ")}: ${outside.map((c) => c.path).join(", ")}`
          : "all changes inside allowed paths",
      );
    }
    case "no-new-markdown": {
      const grown: string[] = [];
      for (const c of await changes(ctx.worktree, ctx.baseCommit, tree)) {
        if (!/\.(md|mdx|markdown)$/i.test(c.path) || c.status === "D" || matches(c.path, check.paths ?? []))
          continue;
        const before = (await fileAt(ctx.worktree, ctx.baseCommit, c.path)) ?? "";
        const after = (await fileAt(ctx.worktree, tree, c.path)) ?? "";
        if (after.split("\n").length > before.split("\n").length)
          grown.push(`${c.path} (${c.status === "A" ? "new" : "grew"})`);
      }
      return done(
        grown.length === 0,
        grown.length ? `markdown grew outside allowed paths: ${grown.join(", ")}` : "no markdown growth",
      );
    }
    case "assertions-not-decrease": {
      const globs = check.paths?.length ? check.paths : DEFAULT_TEST_GLOBS;
      const count = async (treeish: string) => {
        let total = 0;
        for (const file of (await listFiles(ctx.worktree, treeish)).filter((f) => matches(f, globs))) {
          const text = (await fileAt(ctx.worktree, treeish, file)) ?? "";
          total += (text.match(/\b(expect|assert\w*)\s*[.(]|\bassert\s/g) ?? []).length;
        }
        return total;
      };
      const [before, after] = [await count(ctx.baseCommit), await count(tree)];
      return done(after >= before, `assertions ${before} → ${after}`);
    }
  }
}

/**
 * Writes the run's outputs to a temporary JSON file outside the worktree, so a check can compare the
 * change against them (e.g. a plan against the resources the design declared) without touching the tree.
 */
async function withOutputsFile<T>(
  outputs: Record<string, unknown>,
  use: (file: string) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "workloop-check-"));
  const file = path.join(dir, "outputs.json");
  try {
    await writeFile(file, JSON.stringify(outputs));
    return await use(file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function resolveOutput(outputs: Record<string, unknown>, ref: string): unknown {
  const [step, ...rest] = ref.split(".");
  let value: unknown = outputs[step ?? ""];
  for (const key of rest)
    value = value && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined;
  return value;
}

/** Runs every check in order. A check that mutates the tree throws CheckMutatedTree. */
export async function runChecks(checks: Check[], ctx: CheckContext): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  for (const check of checks) results.push(await runOne(check, ctx));
  return results;
}

export function describeCheck(check: Check): string {
  if (check.kind === "run") {
    const what = check.fromOutput ? `the command you submit in ${check.fromOutput}` : `\`${check.run}\``;
    return check.expect === "fail" ? `${what} must FAIL (test-first)` : `${what} must pass`;
  }
  if (check.kind === "equal") return `${check.equal[0]} must equal ${check.equal[1]}`;
  if (check.builtin === "max-diff-lines") return `at most ${check.limit} changed lines in this step`;
  if (check.builtin === "allowed-paths") return `only change files matching ${check.paths?.join(", ")}`;
  if (check.builtin === "no-new-markdown")
    return `do not add or grow markdown files${check.paths?.length ? ` (except ${check.paths.join(", ")})` : ""}`;
  return "do not reduce the number of test assertions";
}
