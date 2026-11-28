// MCP servers for process agents. An agent lists server names (`mcp: [exa]`); workloop looks them up in
// the user's Pi config and gives the agent only those servers, with their tools declared directly.
// Nothing else from the user's MCP setup reaches the agent.
import { existsSync, readFileSync } from "node:fs";
import type { McpServerConfig } from "@earendil-works/pi-coding-agent";
import os from "node:os";
import path from "node:path";

/** Pi's agent directory: settings, auth and MCP config. */
export const PI_AGENT_DIR = process.env.PI_CODING_AGENT_DIR ?? path.join(os.homedir(), ".pi", "agent");

export type { McpServerConfig };

/**
 * Config files read, first match wins: Pi's own `mcp.json`, then the pi-mcp-adapter extension's file.
 * Both use the `mcpServers` shape; extra fields (an adapter's `directTools`, …) are dropped.
 */
export function mcpConfigFiles(agentDir: string): string[] {
  return [path.join(agentDir, "mcp.json"), path.join(agentDir, "mcp-adapter.json")];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
const stringMap = (v: unknown): v is Record<string, string> =>
  isRecord(v) && Object.values(v).every((x) => typeof x === "string");

/** One `mcpServers` entry as a connection config, or undefined when its fields have the wrong types. */
export function toServerConfig(raw: unknown): McpServerConfig | undefined {
  if (!isRecord(raw) || raw.enabled === false) return undefined;
  const timeout = typeof raw.timeout === "number" ? { timeout: raw.timeout } : {};
  if (typeof raw.url === "string") {
    if (raw.headers !== undefined && !stringMap(raw.headers)) return undefined;
    return {
      type: "http",
      url: raw.url,
      ...(raw.headers ? { headers: raw.headers } : {}),
      ...(isRecord(raw.oauth) ? { oauth: raw.oauth } : {}),
      ...timeout,
    };
  }
  if (typeof raw.command === "string") {
    if (raw.args !== undefined && !strings(raw.args)) return undefined;
    if (raw.env !== undefined && !stringMap(raw.env)) return undefined;
    return {
      type: "stdio",
      command: raw.command,
      ...(raw.args ? { args: raw.args } : {}),
      ...(raw.env ? { env: raw.env } : {}),
      ...(typeof raw.cwd === "string" ? { cwd: raw.cwd } : {}),
      ...timeout,
    };
  }
  return undefined;
}

/** Every usable server in the config files, by name. Unreadable files and malformed entries are skipped. */
export function loadMcpServers(files: string[]): Map<string, { server: McpServerConfig; source: string }> {
  const found = new Map<string, { server: McpServerConfig; source: string }>();
  for (const file of files) {
    if (!existsSync(file)) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      continue;
    }
    const servers = isRecord(parsed) && isRecord(parsed.mcpServers) ? parsed.mcpServers : {};
    for (const [name, raw] of Object.entries(servers)) {
      const server = found.has(name) ? undefined : toServerConfig(raw);
      if (server) found.set(name, { server, source: file });
    }
  }
  return found;
}

/** Tool-name patterns that expose one server's tools, as Pi names them (`mcp__<server>__<tool>`). */
export function mcpToolPattern(server: string): string {
  return `mcp__${server}__*`;
}

/** Problems with the servers agents ask for: each names the agent, the server and where it was looked for. */
export function checkMcpServers(
  agents: Record<string, { mcp: string[] }>,
  available: ReadonlyMap<string, unknown>,
  files: string[],
): string[] {
  const problems: string[] = [];
  for (const [name, agent] of Object.entries(agents))
    for (const server of agent.mcp)
      if (!available.has(server))
        problems.push(
          `agents.${name}.mcp: server "${server}" is not configured. Looked in ${files.join(", ")}. ` +
            `Configured: ${[...available.keys()].join(", ") || "(none)"}`,
        );
  return problems;
}

/** Servers of `wanted` with no tool among `tools`: they did not connect, or expose nothing. */
export function missingMcpServers(wanted: string[], tools: string[]): string[] {
  return wanted.filter((server) => !tools.some((t) => t.startsWith(`mcp__${server}__`)));
}
