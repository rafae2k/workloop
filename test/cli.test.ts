import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { init } from "../src/cli.ts";
import { checkEnv } from "../src/workspace/exec.ts";
import { DEV_PROCESS, happyScript, makeRepo } from "./helpers.ts";

const BIN = path.join(import.meta.dirname, "..", "bin", "workloop.js");
const run = promisify(execFile);

async function workloop(
  cwd: string,
  home: string,
  ...args: string[]
): Promise<{ code: number; out: string }> {
  try {
    const r = await run(process.execPath, [BIN, ...args], {
      cwd,
      env: { ...checkEnv(), WORKLOOP_HOME: home },
    });
    return { code: 0, out: r.stdout + r.stderr };
  } catch (error) {
    const e = error as { code: number; stdout: string; stderr: string };
    return { code: e.code, out: e.stdout + e.stderr };
  }
}

test("CLI end to end with the fake agent: run, approve, status, certify, apply", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "workloop-cli-home-"));
  const repo = await makeRepo({ "workloop.yaml": DEV_PROCESS });
  const scriptFile = path.join(home, "script.json");
  await writeFile(scriptFile, JSON.stringify(happyScript()));

  const started = await workloop(repo, home, "run", "Make sum() add.", "--fake", scriptFile);
  assert.equal(started.code, 0, started.out);
  assert.match(started.out, /\[FAKE AGENT — not a model\]/);
  assert.match(started.out, /design +approve\?/);
  assert.match(started.out, /"goal": "fix sum"/, "the plan is shown for approval");

  const first = await workloop(repo, home, "approve", "--fake", scriptFile);
  assert.match(first.out, /review +approve\?/, first.out);
  const second = await workloop(repo, home, "approve", "--fake", scriptFile);
  assert.equal(second.code, 0, second.out);
  assert.match(second.out, /DONE/);

  const status = await workloop(repo, home, "status");
  assert.match(status.out, /build +done +1 item\(s\) done/);

  const cert = await workloop(repo, home, "certify");
  assert.equal(cert.code, 1, "fake runs are never certified");
  assert.match(cert.out, /✓ followed the process/);
  assert.match(cert.out, /✓ patch rebuilds the verified tree/);
  assert.match(cert.out, /✗ real agents +this run used the scripted fake agent/);

  const applied = await workloop(repo, home, "apply");
  assert.equal(applied.code, 0, applied.out);
  assert.equal(
    await readFile(path.join(repo, "src/sum.js"), "utf8"),
    "export function sum(a, b) {\n  return a + b;\n}\n",
  );
});

test("the process file is workloop.yaml at the root; .workloop/process.yaml is still read when it is absent", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "workloop-cli-home-"));
  // A broken legacy file must be the one reported: proves it is the file that was read.
  const legacy = await makeRepo({
    ".workloop/process.yaml": DEV_PROCESS.replace("- use: tests", "- use: lint"),
  });
  const r = await workloop(legacy, home, "run", "x", "--fake", "/dev/null");
  assert.equal(r.code, 3, r.out);
  assert.match(r.out, /unknown rule "lint"/);
  const fresh = await makeRepo({});
  const init = await workloop(fresh, home, "init");
  assert.equal(init.code, 0, init.out);
  assert.match(init.out, /✓ wrote workloop\.yaml/);
  assert.match(await readFile(path.join(fresh, "workloop.yaml"), "utf8"), /processes:/);
});

test("CLI reports config errors with exit code 3 and the exact path", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "workloop-cli-home-"));
  const repo = await makeRepo({
    "workloop.yaml": DEV_PROCESS.replace("- use: tests", "- use: lint"),
  });
  const r = await workloop(repo, home, "run", "x", "--fake", "/dev/null");
  assert.equal(r.code, 3);
  assert.match(
    r.out,
    /✗ processes\.dev\.steps\[2\]\.checks\[0\]\.use: unknown rule "lint"\. Defined rules: tests/,
  );
});

test("CLI outside a git repo explains what is needed", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "workloop-nogit-"));
  await mkdir(dir, { recursive: true });
  const r = await workloop(dir, dir, "status");
  assert.equal(r.code, 1);
  assert.match(r.out, /is not inside a git repository/);
});

test("init can be called from the Pi extension: output goes to the caller, not stdout", async () => {
  const repo = await makeRepo({});
  const lines: string[] = [];
  await init(repo, { preset: "dev" }, (l) => lines.push(l));
  assert.match(lines[0] ?? "", /^✓ wrote workloop\.yaml \(preset dev/);
  await assert.rejects(
    init(repo, {}, () => {}),
    /workloop\.yaml already exists/,
  );
});
