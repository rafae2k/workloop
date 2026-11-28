import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  checkMcpServers,
  loadMcpServers,
  mcpToolPattern,
  missingMcpServers,
  toServerConfig,
} from "../src/agents/mcp.ts";
import { parseConfigText } from "../src/process/load.ts";
import { DEV_PROCESS } from "./helpers.ts";

test("servers are read from Pi's mcp.json first, then the adapter's file; adapter-only fields are dropped", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "workloop-mcp-"));
  const pi = path.join(dir, "mcp.json");
  const adapter = path.join(dir, "mcp-adapter.json");
  await writeFile(pi, JSON.stringify({ mcpServers: { exa: { url: "https://pi.example/exa" } } }));
  await writeFile(
    adapter,
    JSON.stringify({
      mcpServers: {
        exa: { type: "http", url: "https://adapter.example/exa", directTools: true },
        local: { command: "node", args: ["server.js"], env: { A: "1" }, directTools: true },
        off: { command: "x", enabled: false },
        broken: { command: "x", args: "not-a-list" },
      },
    }),
  );
  const found = loadMcpServers([pi, adapter, path.join(dir, "missing.json")]);
  assert.deepEqual([...found.keys()].sort(), ["exa", "local"]);
  assert.deepEqual(found.get("exa"), { server: { type: "http", url: "https://pi.example/exa" }, source: pi });
  assert.deepEqual(found.get("local")?.server, {
    type: "stdio",
    command: "node",
    args: ["server.js"],
    env: { A: "1" },
  });
});

test("a malformed config file is skipped, not fatal", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "workloop-mcp-"));
  const bad = path.join(dir, "mcp.json");
  await writeFile(bad, "{ not json");
  assert.equal(loadMcpServers([bad]).size, 0);
  assert.equal(toServerConfig({ headers: { a: "b" } }), undefined, "needs url or command");
});

test("agents get only their servers' tools; unknown servers are reported with where they were looked for", () => {
  const yaml = DEV_PROCESS.replace(
    "researcher: { model: fake/scripted",
    "researcher: { model: fake/scripted, mcp: [exa, nope]",
  );
  const { config } = parseConfigText(yaml, "workloop.yaml");
  assert.deepEqual(config.agents.researcher?.mcp, ["exa", "nope"]);
  assert.deepEqual(config.agents.builder?.mcp, []);
  assert.equal(mcpToolPattern("exa"), "mcp__exa__*");
  const problems = checkMcpServers(config.agents, new Map([["exa", {}]]), ["/a/mcp.json"]);
  assert.deepEqual(problems, [
    'agents.researcher.mcp: server "nope" is not configured. Looked in /a/mcp.json. Configured: exa',
  ]);
});

test("a server with no tools in the session counts as not connected", () => {
  const tools = ["read", "submit", "mcp__exa__web_search_exa", "mcp__exam__x"];
  assert.deepEqual(missingMcpServers(["exa", "context7"], tools), ["context7"]);
  assert.deepEqual(missingMcpServers(["ex"], tools), ["ex"], "a server name prefix does not count");
});
