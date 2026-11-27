import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse, YAMLParseError } from "yaml";
import { type Config, ConfigError, parseConfig } from "./spec.ts";

export const CONFIG_PATH = ".workloop/process.yaml";

export interface LoadedConfig {
  config: Config;
  file: string;
  /** sha256 of the raw file; recorded in every run so certification can tell which process was enforced. */
  sha256: string;
  raw: string;
}

export async function loadConfig(repoRoot: string, file = CONFIG_PATH): Promise<LoadedConfig> {
  const full = path.resolve(repoRoot, file);
  let raw: string;
  try {
    raw = await readFile(full, "utf8");
  } catch {
    throw new ConfigError([`${file}: file not found. Run "workloop init" to create one.`]);
  }
  return parseConfigText(raw, full);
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
