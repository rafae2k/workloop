// Pi extension: run workloop processes from a normal Pi conversation.
// The chat agent picks a process and starts it; the engine runs in the background of this Pi
// process, shows its steps above the input box, and posts into the conversation when it needs
// you or finishes. You talk to the agent to redirect or stop the run; approvals happen in a
// dialog (or with /workloop-approve), never by the agent alone.
import path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Text, truncateToWidth } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { guardToolCall } from "./agents/guard.ts";
import { availableModels, PiAgent } from "./agents/pi.ts";
import { init, validate } from "./cli.ts";
import { type ConversationUi, ProcessController } from "./conversation/controller.ts";
import { CONFIG_PATH, LEGACY_CONFIG_PATH } from "./process/load.ts";
import { repoRoot } from "./workspace/git.ts";

/**
 * Process tools show one line in the chat (ctrl+o expands): the widget above the input already shows
 * the run, and the agent explains what matters. The full text still goes to the model.
 */
function compactResult(
  result: { content: Array<{ type: string; text?: string }> },
  options: { expanded: boolean },
) {
  const full = result.content.map((c) => c.text ?? "").join("\n");
  return new Text(options.expanded ? full : firstSentence(full), 0, 0);
}

/** The first sentence of the first line, cut at a word boundary: never mid-word. */
export function firstSentence(text: string, max = 120): string {
  const line = (text.split("\n")[0] ?? "").trim();
  const sentence = line.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? line;
  if (sentence.length <= max) return sentence;
  const cut = sentence.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 1))}…`;
}

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }], details: {} });

/** Split `/workloop-reject "too big" --to design` respecting quotes. */
export function splitArgs(input: string): string[] {
  const out: string[] = [];
  const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g;
  for (const m of input.matchAll(re))
    out.push(m[1] !== undefined ? m[1].replace(/\\"/g, '"') : (m[2] ?? m[3] ?? ""));
  return out;
}

export default function workloopExtension(pi: ExtensionAPI): void {
  let ctx: ExtensionContext | undefined;
  let controller: ProcessController | undefined;
  const remember = (c: ExtensionContext) => {
    ctx = c;
    controller ??= new ProcessController({
      cwd: c.cwd,
      // Sub-agents reuse the providers of this Pi session (see PiAgent's hostProvider).
      agentFor: (config) =>
        new PiAgent(config.pi.extensions, (id) => ctx?.modelRegistry.getRegisteredNativeProvider(id)),
      availableModels: async (repo) => [
        ...new Set([
          ...(ctx?.modelRegistry.getAll() ?? []).map((m) => `${m.provider}/${m.id}`),
          ...(await availableModels(repo, [])),
        ]),
      ],
      ui: () => (ctx ? uiFor(pi, ctx) : undefined),
    });
    return controller;
  };
  const safe = async (fn: () => Promise<string>) => {
    try {
      return text(await fn());
    } catch (error) {
      return text(`workloop error: ${(error as Error).message}`);
    }
  };

  // In a repo with processes, the conversation agent does not change files itself: work goes through
  // a process. Observed with a real model: given the tools and the instructions, it still edited the
  // repo directly, so this is enforced here rather than asked for in the prompt. The user can allow
  // direct edits for the session with /workloop-direct.
  let direct = false;
  pi.on("tool_call", async (event, c) => {
    const reason = guardToolCall(event.toolName, event.input as Record<string, unknown>);
    if (reason) return { block: true, reason };
    if (direct || !(await remember(c).hasProcess())) return undefined;
    const input = event.input as Record<string, unknown>;
    if (editsProcessFile(event.toolName, input, c.cwd, await repoRoot(c.cwd).catch(() => c.cwd)))
      return undefined;
    if (changesFiles(event.toolName, input))
      return {
        block: true,
        reason:
          "This repository has workloop processes: changes go through process_start (pick the process that fits), " +
          "not direct edits. If no process fits, tell the user; they can allow direct edits with /workloop-direct.",
      };
    return undefined;
  });

  pi.on("session_start", (_event, c) => {
    remember(c);
  });

  // The processes are told to the agent as a conversation message, not a system prompt section:
  // provider bridges (e.g. pi-claude-bridge) forward only whitelisted system prompt parts, and a
  // section was observed never to reach the model. Sent again only when the process file changes.
  let told: string | undefined;
  pi.on("before_agent_start", async (_event, c) => {
    const context = await remember(c)
      .describe(false)
      .catch(() => undefined);
    if (!context || context === told) return undefined;
    told = context;
    return { message: { customType: "workloop-context", content: context, display: false } };
  });

  pi.registerTool({
    renderResult: compactResult,
    name: "process_init",
    label: "Create workloop.yaml",
    description:
      "Create workloop.yaml at the repository root from a preset (dev also has bugfix; design; analytics), " +
      "filled with this repo's test commands and the user's default Pi model. Then edit it for the user's needs and call process_validate.",
    parameters: Type.Object({
      preset: Type.Optional(
        Type.Union([Type.Literal("dev"), Type.Literal("design"), Type.Literal("analytics")]),
      ),
    }),
    async execute(_id, params, _signal, _update, c) {
      return safe(async () => {
        const lines: string[] = [];
        await init(await repoRoot(c.cwd), { preset: params.preset }, (l) => lines.push(l));
        return lines.join("\n");
      });
    },
  });

  pi.registerTool({
    renderResult: compactResult,
    name: "process_validate",
    label: "Validate workloop.yaml",
    description:
      "Check workloop.yaml: structure, references between steps, and that every agent's model exists in Pi. " +
      "Each error names the exact field and the valid options. Run it after every change to the file.",
    parameters: Type.Object({}),
    async execute(_id, _params, _signal, _update, c) {
      return safe(async () => {
        const lines: string[] = [];
        await validate(await repoRoot(c.cwd), {}, (l) => lines.push(l));
        return lines.join("\n");
      });
    },
  });

  pi.registerTool({
    renderResult: compactResult,
    name: "process_start",
    label: "Start process",
    description:
      "Start a workloop process (from workloop.yaml) for a task. Returns at once; the run works in the background " +
      "and posts a [workloop] message when it needs the user or finishes.",
    promptSnippet: "process_start: run a task through one of the repository's processes",
    parameters: Type.Object({
      task: Type.String({ description: "The task in the user's words, plus the context they gave" }),
      process: Type.Optional(
        Type.String({ description: "Process name; default is the file's defaultProcess" }),
      ),
      from: Type.Optional(
        Type.String({
          description:
            "Id of an earlier run of this repository to continue from (e.g. a diagnosis): its outputs are given to the new run",
        }),
      ),
    }),
    async execute(_id, params, _signal, _update, c) {
      return safe(() => remember(c).start(params.task, params.process, params.from));
    },
  });

  pi.registerTool({
    renderResult: compactResult,
    name: "process_status",
    label: "Process status",
    description: "Show a run's steps and what is happening now, or the full output of one step.",
    parameters: Type.Object({
      run: Type.Optional(Type.String({ description: "Run id (default: latest)" })),
      step: Type.Optional(Type.String({ description: "Step id to show its full output" })),
    }),
    async execute(_id, params, _signal, _update, c) {
      return safe(() => remember(c).status(params.run, params.step));
    },
  });

  pi.registerTool({
    renderResult: compactResult,
    name: "process_message",
    label: "Message the run",
    description:
      "Pass the user's instruction to the running process. note: delivered at the next agent attempt. " +
      "redirect: interrupt the agent working now and retry with the instruction. stop: pause the run. resume: continue a stopped run (user confirms).",
    parameters: Type.Object({
      mode: Type.Union([
        Type.Literal("note"),
        Type.Literal("redirect"),
        Type.Literal("stop"),
        Type.Literal("resume"),
      ]),
      message: Type.Optional(Type.String({ description: "The user's instruction, in their words" })),
      run: Type.Optional(Type.String()),
    }),
    async execute(_id, params, _signal, _update, c) {
      return safe(() => remember(c).message(params.message ?? "", params.mode, params.run));
    },
  });

  pi.registerTool({
    renderResult: compactResult,
    name: "process_decide",
    label: "Decide",
    description:
      "Without a decision: show the user the choices for a paused run (approve, send back with an instruction, answer, or write in the chat) and apply what they pick. " +
      "With a decision: record what the user said in the chat: approve, reject (send back with their instruction, optionally to an earlier step), " +
      "or answer the agent's question; the user confirms in a dialog. Never pass a decision the user did not state.",
    parameters: Type.Object({
      decision: Type.Optional(
        Type.Union([Type.Literal("approve"), Type.Literal("reject"), Type.Literal("answer")]),
      ),
      message: Type.Optional(Type.String({ description: "For reject/answer: what the user said" })),
      to: Type.Optional(
        Type.String({ description: "For reject: step to go back to (default: the paused step)" }),
      ),
      run: Type.Optional(Type.String()),
    }),
    async execute(_id, params, _signal, _update, c) {
      const { decision } = params;
      return safe(() =>
        decision
          ? remember(c).decide(decision, params.message, params.to, params.run)
          : remember(c).choose(params.run),
      );
    },
  });

  pi.registerTool({
    renderResult: compactResult,
    name: "agent_spawn",
    label: "Spawn agents",
    description:
      "Run one or more of the agents defined in workloop.yaml directly, in parallel, each with its own task. " +
      "For research, exploration or second opinions outside a process. Returns their results.",
    parameters: Type.Object({
      agents: Type.Array(Type.Object({ agent: Type.String(), task: Type.String() }), {
        minItems: 1,
        maxItems: 4,
      }),
    }),
    async execute(_id, params, _signal, _update, c) {
      return safe(() => remember(c).spawn(params.agents));
    },
  });

  pi.registerTool({
    renderResult: compactResult,
    name: "process_finish",
    label: "Certify or apply",
    description:
      "certify: replay the run's log against the process. apply: put final.patch in the user's working tree (user confirms; no commit).",
    parameters: Type.Object({
      action: Type.Union([Type.Literal("certify"), Type.Literal("apply")]),
      run: Type.Optional(Type.String()),
    }),
    async execute(_id, params, _signal, _update, c) {
      return safe(() =>
        params.action === "certify" ? remember(c).certifyRun(params.run) : remember(c).apply(params.run),
      );
    },
  });

  const show = (body: string) =>
    pi.sendMessage({ customType: "workloop", content: body, display: true }, { triggerTurn: false });
  pi.registerCommand("workloop", {
    description: "Show the current workloop run",
    handler: async (_args, c) => show((await safe(() => remember(c).status())).content[0]?.text ?? ""),
  });
  pi.registerCommand("workloop-direct", {
    description: "Allow or forbid the conversation agent to edit files directly in this session (on/off)",
    handler: async (args) => {
      direct = (args ?? "").trim() !== "off";
      show(
        direct
          ? "Direct edits allowed for this session (outside any process)."
          : "Direct edits blocked: changes go through processes.",
      );
    },
  });
  pi.registerCommand("workloop-approve", {
    description: "Approve the paused step of the current run",
    handler: async (_args, c) =>
      show((await safe(() => remember(c).humanDecision("approve"))).content[0]?.text ?? ""),
  });
  pi.registerCommand("workloop-reject", {
    description: "Send the run back: /workloop-reject <why> [--to step]",
    handler: async (args, c) => {
      const argv = splitArgs(args ?? "");
      const toIndex = argv.indexOf("--to");
      const to = toIndex >= 0 ? argv[toIndex + 1] : undefined;
      const message = argv.filter((_, i) => i !== toIndex && i !== toIndex + 1).join(" ");
      show((await safe(() => remember(c).humanDecision("reject", message, to))).content[0]?.text ?? "");
    },
  });
}

/** Edits to the process file itself are allowed from the conversation: it is configuration the user reviews in git. */
export function editsProcessFile(
  tool: string,
  input: Record<string, unknown>,
  cwd: string,
  repo: string,
): boolean {
  if (tool !== "edit" && tool !== "write") return false;
  const file = path.resolve(cwd, String(input.path ?? input.file_path ?? ""));
  return [CONFIG_PATH, LEGACY_CONFIG_PATH].some((f) => file === path.join(repo, f));
}

const WRITING_BASH =
  /(^|[;&|]\s*)(sed\s+-i|perl\s+-pi|tee\b|mv\b|cp\b|rm\b|touch\b|mkdir\b|git\s+(apply|commit|checkout|reset|restore|stash|merge|rebase|am)\b|npm\s+(i|install|uninstall)\b|pnpm\s+(add|remove|install)\b)|[^<>&|2]>{1,2}\s*[^&\s]/;

/**
 * Edit/write always change files. For bash this is a pattern check for common writes; it is a guard
 * against the agent drifting out of the process, not a sandbox.
 */
export function changesFiles(tool: string, input: Record<string, unknown>): boolean {
  if (tool === "edit" || tool === "write") return true;
  if (tool !== "bash") return false;
  const command = String(input.command ?? "")
    .replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, "''")
    .replace(/2>&1|>\s*\/dev\/null|2>\s*\/dev\/null/g, "");
  return WRITING_BASH.test(command);
}

function uiFor(pi: ExtensionAPI, ctx: ExtensionContext): ConversationUi {
  return {
    interactive: ctx.hasUI,
    widget: (lines) => {
      if (!lines) return ctx.ui.setWidget("workloop", undefined);
      ctx.ui.setWidget("workloop", (_tui, theme) => ({
        invalidate() {},
        render: (width: number) =>
          [
            theme.fg("borderMuted", "─".repeat(width)),
            theme.bold(lines[0] ?? ""),
            ...lines.slice(1, -1),
            theme.fg("dim", lines.at(-1) ?? ""),
          ].map((l) => truncateToWidth(l, width)),
      }));
    },
    status: (t) => ctx.ui.setStatus("workloop", t),
    post: (body, wake) =>
      pi.sendMessage(
        // Hidden: it is for the agent, which then tells the user what matters in plain words.
        { customType: "workloop", content: body, display: false },
        { triggerTurn: wake, deliverAs: "followUp" },
      ),
    confirm: (title, message) => (ctx.hasUI ? ctx.ui.confirm(title, message) : Promise.resolve(false)),
    select: (title, options) => (ctx.hasUI ? ctx.ui.select(title, options) : Promise.resolve(undefined)),
    input: (title, placeholder) =>
      ctx.hasUI ? ctx.ui.input(title, placeholder) : Promise.resolve(undefined),
  };
}
