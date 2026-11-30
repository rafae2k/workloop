import { spawn } from "node:child_process";

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  ms: number;
}

const MAX_CAPTURE = 2_000_000;

export function exec(
  command: string,
  args: string[],
  options: { cwd: string; env?: NodeJS.ProcessEnv; timeoutSec?: number; input?: string },
): Promise<ExecResult> {
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout.on("data", (d: Buffer) => {
      if (stdout.length < MAX_CAPTURE) stdout += d.toString();
    });
    child.stderr.on("data", (d: Buffer) => {
      if (stderr.length < MAX_CAPTURE) stderr += d.toString();
    });
    const timer = options.timeoutSec
      ? setTimeout(() => {
          timedOut = true;
          try {
            if (child.pid) process.kill(-child.pid, "SIGKILL");
          } catch {
            child.kill("SIGKILL");
          }
        }, options.timeoutSec * 1000)
      : undefined;
    child.on("error", (error) => {
      stderr += String(error);
    });
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code: code ?? (timedOut ? 124 : 1), stdout, stderr, timedOut, ms: Date.now() - started });
    });
    child.stdin.end(options.input ?? "");
  });
}

/** Runs a shell command line, as written in the process file. */
export function shell(
  commandLine: string,
  cwd: string,
  timeoutSec: number,
  extraEnv: Record<string, string> = {},
): Promise<ExecResult> {
  return exec("/bin/sh", ["-c", commandLine], { cwd, timeoutSec, env: { ...checkEnv(), ...extraEnv } });
}

/**
 * Environment for checks: the user's environment minus variables that change how a nested
 * tool reports results (a parent test runner's context would make `node --test` exit 0).
 */
export function checkEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, CI: "1", FORCE_COLOR: "0" };
  for (const key of Object.keys(env)) if (key.startsWith("NODE_TEST")) delete env[key];
  return env;
}

export function tail(text: string, chars = 3000): string {
  return text.length <= chars ? text : `…${text.slice(-chars)}`;
}
