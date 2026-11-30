import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { describe, test } from "node:test";
import { runChecks } from "../src/engine/checks.ts";
import type { Check } from "../src/process/spec.ts";
import { makeRepo } from "./helpers.ts";

const run = (command: string): Check => ({
  kind: "run",
  name: command,
  run: command,
  expect: "pass",
  timeoutSec: 30,
});

describe("checks", () => {
  test("a check command gets the base commit and the run's outputs, so it can compare against them", async () => {
    const repo = await makeRepo();
    const base = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
    const outputs = { design: { changes: [{ address: "oci_core_instance.vm", action: "update" }] } };
    const command =
      `test "$WORKLOOP_BASE_COMMIT" = "${base}" && ` +
      `node -e 'const o = JSON.parse(require("fs").readFileSync(process.env.WORKLOOP_OUTPUTS, "utf8")); ` +
      `process.exit(o.design.changes[0].address === "oci_core_instance.vm" ? 0 : 1)'`;

    const [result] = await runChecks([run(command)], {
      worktree: repo,
      baseCommit: base,
      startTree: base,
      outputs,
    });

    assert.equal(result?.ok, true, result?.detail);
  });

  test("the outputs file lives outside the worktree, so a check cannot fail for changing the tree", async () => {
    const repo = await makeRepo();
    const base = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
    const command = `node -e 'const p = require("path").resolve(process.env.WORKLOOP_OUTPUTS); process.exit(p.startsWith(process.cwd()) ? 1 : 0)'`;

    const [result] = await runChecks([run(command)], {
      worktree: repo,
      baseCommit: base,
      startTree: base,
      outputs: {},
    });

    assert.equal(result?.ok, true, result?.detail);
  });
});
