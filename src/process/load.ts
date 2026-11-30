import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse, YAMLParseError } from "yaml";
import { checkMcpServers, loadMcpServers, mcpConfigFiles, PI_AGENT_DIR } from "../agents/mcp.ts";
import { type Config, ConfigError, parseConfig } from "./spec.ts";
import { checkStandards } from "./standards.ts";

/** The process file, at the repository root, like tsconfig.json or lefthook.yml. */
export const CONFIG_PATH = "workloop.yaml";
/** Older location, still read when workloop.yaml does not exist. */
export const LEGACY_CONFIG_PATH = ".workloop/process.yaml";

/** The process file this repository uses (relative path), or undefined when it has none. */
export function findConfig(repoRoot: string): string | undefined {
  return [CONFIG_PATH, LEGACY_CONFIG_PATH].find((file) => existsSync(path.join(repoRoot, file)));
}

export interface LoadedConfig {
  config: Config;
  file: string;
  /** sha256 of the raw file; recorded in every run so certification can tell which process was enforced. */
  sha256: string;
  raw: string;
}

export async function loadConfig(
  repoRoot: string,
  file = findConfig(repoRoot) ?? CONFIG_PATH,
): Promise<LoadedConfig> {
  const full = path.resolve(repoRoot, file);
  let raw: string;
  try {
    raw = await readFile(full, "utf8");
  } catch {
    throw new ConfigError([`${file}: file not found. Run "workloop init" to create one.`]);
  }
  const loaded = parseConfigText(raw, full);
  const problems = checkStandards(loaded.config, repoRoot);
  if (problems.length) throw new ConfigError(problems);
  return loaded;
}

export function parseConfigText(raw: string, file: string): LoadedConfig {
  let data: unknown;
  try {
    data = parse(raw);
  } catch (error) {
    const where = error instanceof YAMLParseError && error.linePos ? ` (line ${error.linePos[0].line})` : "";
    throw new ConfigError([
      `${path.basename(file)}${where}: YAML syntax error: ${(error as Error).message.split("\n")[0]}`,
    ]);
  }
  return { config: parseConfig(data), file, sha256: sha256(raw), raw };
}

/** Problems that depend on the user's Pi install (models, MCP servers), checked apart from the static schema. */
export function checkEnvironment(config: Config, models: readonly string[]): string[] {
  const files = mcpConfigFiles(PI_AGENT_DIR);
  return [...checkModels(config, models), ...checkMcpServers(config.agents, loadMcpServers(files), files)];
}

/** Model existence depends on the user's Pi install, so it is checked separately from the static schema. */
export function checkModels(config: Config, available: readonly string[]): string[] {
  const problems: string[] = [];
  const set = new Set(available);
  for (const [name, agent] of Object.entries(config.agents)) {
    if (set.has(agent.model)) continue;
    const provider = agent.model.split("/")[0] ?? "";
    const sameProvider = available.filter((m) => m.startsWith(`${provider}/`));
    const hint = sameProvider.length
      ? `Models for ${provider}: ${sameProvider.slice(0, 12).join(", ")}${sameProvider.length > 12 ? ", …" : ""}`
      : `No models for provider "${provider}". Providers: ${[...new Set(available.map((m) => m.split("/")[0]))].join(", ")}. ` +
        `If the provider comes from a Pi extension, add it to pi.extensions.`;
    problems.push(`agents.${name}.model: "${agent.model}" is not available. ${hint}`);
  }
  return problems;
}

export function sha256(text: string | Buffer): string {
  return createHash("sha256").update(text).digest("hex");
}
