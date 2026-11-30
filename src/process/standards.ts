import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Config } from "./spec.ts";

/**
 * Standards are the rules a strong team holds its work to (testing, architecture, API design…), as short
 * Markdown files. An agent's `standards:` are put in full into its prompt on every attempt: a Pi skill is
 * only listed by name and the model decides whether to read it, which is not enough for rules that must hold.
 *
 * A repository can add its own in .workloop/standards/<name>.md; one with the same name as a built-in
 * standard replaces it.
 */
export const BUILTIN_STANDARDS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../standards",
);
export const REPO_STANDARDS_DIR = ".workloop/standards";

export interface Standard {
  name: string;
  source: "repository" | "workloop";
  text: string;
}

function namesIn(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".md") && f !== "README.md")
    .map((f) => f.slice(0, -3));
}

/** Every standard available to this repository; the repository's own win over built-in ones. */
export function listStandards(repoRoot: string): Standard[] {
  const repoDir = path.join(repoRoot, REPO_STANDARDS_DIR);
  const found = new Map<string, Standard>();
  for (const name of namesIn(BUILTIN_STANDARDS_DIR))
    found.set(name, {
      name,
      source: "workloop",
      text: readFileSync(path.join(BUILTIN_STANDARDS_DIR, `${name}.md`), "utf8"),
    });
  for (const name of namesIn(repoDir))
    found.set(name, {
      name,
      source: "repository",
      text: readFileSync(path.join(repoDir, `${name}.md`), "utf8"),
    });
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function readStandards(repoRoot: string, names: readonly string[]): Standard[] {
  if (names.length === 0) return [];
  const all = new Map(listStandards(repoRoot).map((s) => [s.name, s]));
  return names.map((name) => {
    const standard = all.get(name);
    if (!standard) throw new Error(`standard "${name}" not found`);
    return standard;
  });
}

export function checkStandards(config: Config, repoRoot: string): string[] {
  const available = listStandards(repoRoot).map((s) => s.name);
  const known = new Set(available);
  const problems: string[] = [];
  for (const [agentName, agent] of Object.entries(config.agents)) {
    for (const name of agent.standards) {
      if (known.has(name)) continue;
      problems.push(
        `agents.${agentName}.standards: "${name}" not found in ${REPO_STANDARDS_DIR}/ or workloop's standards. Available: ${available.join(", ") || "(none)"}`,
      );
    }
  }
  return problems;
}
