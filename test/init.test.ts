import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { detectCommands } from "../src/cli.ts";

async function repoWith(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "workloop-init-"));
  for (const [f, c] of Object.entries(files)) await writeFile(path.join(dir, f), c);
  return dir;
}

test("init detects setup, test and verify commands from the repo", async () => {
  const pnpmCheck = await repoWith({
    "package.json": JSON.stringify({
      scripts: { test: "vitest run", check: "pnpm typecheck && pnpm lint && pnpm knip" },
    }),
    "pnpm-lock.yaml": "",
  });
  assert.deepEqual(await detectCommands(pnpmCheck), {
    setup: ["pnpm install --frozen-lockfile --prefer-offline"],
    test: "pnpm test",
    verify: "pnpm check && pnpm test",
  });

  const npmFull = await repoWith({
    "package.json": JSON.stringify({ scripts: { test: "node --test", typecheck: "tsc", lint: "eslint ." } }),
    "package-lock.json": "{}",
  });
  assert.deepEqual(await detectCommands(npmFull), {
    setup: ["npm ci"],
    test: "npm test",
    verify: "npm run typecheck && npm run lint && npm test",
  });

  const checkWithTests = await repoWith({
    "package.json": JSON.stringify({ scripts: { test: "vitest", check: "tsc && vitest run" } }),
  });
  assert.equal((await detectCommands(checkWithTests)).verify, "npm run check");

  const python = await repoWith({ "pyproject.toml": "", "uv.lock": "" });
  assert.deepEqual(await detectCommands(python), {
    setup: ["uv sync --frozen"],
    test: "uv run pytest -q",
    verify: "uv run pytest -q",
  });
});
