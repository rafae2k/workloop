import { appendFile, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  createAgentSession,
  createMcpExtension,
  DefaultResourceLoader,
  defineTool,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type ExtensionFactory,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { Provider } from "@earendil-works/pi-ai";
import { type TSchema, Type } from "typebox";
import type { OutputSpec, ScalarType } from "../process/spec.ts";
import { type AgentScope, guardProcessAgent } from "./guard.ts";
import { loadMcpServers, mcpConfigFiles, mcpToolPattern, missingMcpServers, PI_AGENT_DIR } from "./mcp.ts";
import type { AgentOutcome, AgentRequest, AgentResult, AgentRunner } from "./types.ts";

const AGENT_DIR = PI_AGENT_DIR;
const CALL_TIMEOUT_MS = 45 * 60_000;
const MCP_LOG = path.join(AGENT_DIR, "workloop-mcp.log");

function scalarSchema(type: ScalarType): TSchema {
  if (type === "string") return Type.String();
  if (type === "number") return Type.Number();
  if (type === "boolean") return Type.Boolean();
  return Type.Array(Type.String());
}

export function outputSchema(spec: OutputSpec): TSchema {
  const props: Record<string, TSchema> = {};
  for (const [name, field] of Object.entries(spec)) {
    let schema: TSchema;
    if (field.type === "list") {
      const items: Record<string, TSchema> = {};
      for (const [k, v] of Object.entries(field.items ?? {}))
        items[k] = v.optional ? Type.Optional(scalarSchema(v.type)) : scalarSchema(v.type);
      schema = Type.Array(Type.Object(items));
    } else schema = scalarSchema(field.type);
    props[name] = field.optional ? Type.Optional(schema) : schema;
  }
  return Type.Object(props);
}

let runtime: Promise<ModelRuntime> | undefined;
function modelRuntime(): Promise<ModelRuntime> {
  runtime ??= ModelRuntime.create();
  return runtime;
}

const pathCache = new Map<string, Promise<string[]>>();

/**
 * Paths of the user's installed Pi extensions whose path contains one of `names`.
 * Discovery runs every extension factory, so it happens in a throwaway loader; agent sessions
 * then load only the selected paths (filtering a discovered list afterwards is not enough,
 * because the factories have already registered providers by then).
 */
function extensionPaths(cwd: string, names: string[]): Promise<string[]> {
  if (names.length === 0) return Promise.resolve([]);
  const key = `${cwd}\0${names.join(",")}`;
  let cached = pathCache.get(key);
  if (!cached) {
    cached = (async () => {
      const discovery = new DefaultResourceLoader({
        cwd,
        agentDir: AGENT_DIR,
        settingsManager: SettingsManager.create(cwd, AGENT_DIR),
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        noContextFiles: true,
        packageCommandOutput: "capture",
      });
      await discovery.reload();
      return discovery
        .getExtensions()
        .extensions.map((e) => String(e.path))
        .filter((p) => names.some((name) => p.includes(name)));
    })();
    pathCache.set(key, cached);
  }
  return cached;
}

function guardExtension(scope?: AgentScope) {
  return {
    name: "workloop-guard",
    hidden: true,
    factory: (pi: Parameters<ExtensionFactory>[0]) => {
      pi.on("tool_call", (event) => {
        const reason = guardProcessAgent(event.toolName, event.input as Record<string, unknown>, scope);
        return reason ? { block: true, reason } : undefined;
      });
    },
  };
}

/**
 * Pi's MCP extension, connected to exactly the agent's servers (not the user's whole config), with their
 * tools declared to the model. Their calls go through the same tool_call guard as every other tool.
 */
function mcpExtension(names: string[]): ExtensionFactory[] {
  if (!names.length) return [];
  const available = loadMcpServers(mcpConfigFiles(AGENT_DIR));
  const servers = names.flatMap((name) => {
    const found = available.get(name);
    return found
      ? [
          {
            name,
            source: found.source,
            scope: "extension" as const,
            config: { ...found.server, exposure: "direct" as const },
          },
        ]
      : [];
  });
  return [
    createMcpExtension({
      loadConfig: () => ({ servers, errors: [], autoEnableCodemode: false }),
      logPath: MCP_LOG,
    }),
  ];
}

async function loader(
  cwd: string,
  settingsManager: SettingsManager,
  extensions: string[],
  skills: string[],
  system?: string,
  scope?: AgentScope,
  mcp: string[] = [],
) {
  const resourceLoader = new DefaultResourceLoader({
    cwd,
    agentDir: AGENT_DIR,
    settingsManager,
    noExtensions: true,
    additionalExtensionPaths: await extensionPaths(cwd, extensions),
    extensionFactories: [guardExtension(scope), ...mcpExtension(mcp)],
    noPromptTemplates: true,
    noThemes: true,
    noSkills: skills.length === 0,
    packageCommandOutput: "capture",
    skillsOverride: (base) => ({ ...base, skills: base.skills.filter((s) => skills.includes(s.name)) }),
    ...(system ? { appendSystemPrompt: [system] } : {}),
  });
  await resourceLoader.reload();
  return resourceLoader;
}

/** Names of the extensions an agent session actually loaded (for the run log). */
export function loadedExtensions(resourceLoader: DefaultResourceLoader): string[] {
  return resourceLoader.getExtensions().extensions.map((e) => String(e.path));
}

/** Models usable right now, including ones registered by the configured Pi extensions. */
export async function availableModels(cwd: string, extensions: string[]): Promise<string[]> {
  const settingsManager = SettingsManager.create(cwd, AGENT_DIR);
  const resourceLoader = await loader(cwd, settingsManager, extensions, []);
  // A fresh runtime per probe, so providers registered by one probe's extensions don't leak into the next.
  const models = await ModelRuntime.create();
  const builtinProviders = new Set(models.getModels().map((m) => m.provider));
  const { session } = await createAgentSession({
    cwd,
    agentDir: AGENT_DIR,
    modelRuntime: models,
    resourceLoader,
    settingsManager,
    sessionManager: SessionManager.inMemory(cwd),
    tools: [],
  });
  session.dispose();
  // Extension providers (e.g. a subscription bridge) handle their own auth, so Pi does not list them
  // as "available"; count every model whose provider only exists because an extension registered it.
  const fromExtensions = models.getModels().filter((m) => !builtinProviders.has(m.provider));
  const all = [...(await models.getAvailable()), ...fromExtensions].map((m) => `${m.provider}/${m.id}`);
  return [...new Set(all)];
}

export type HostProviders = (providerId: string) => Provider | undefined;

/** One short line per tool call, e.g. "bash: pnpm vitest run x.test.ts" or "edit src/a.ts". */
const LIVE_MESSAGE =
  "[workloop] Message from the human while you work. Adjust the work you have done to it; undo only what it contradicts, and if you already submitted, submit again.";

export function describeToolCall(tool: string, args: Record<string, unknown> | undefined, cwd = ""): string {
  const a = args ?? {};
  const detail =
    typeof a.command === "string"
      ? a.command
      : typeof a.path === "string"
        ? a.path.split("/").filter(Boolean).slice(-2).join("/")
        : typeof a.pattern === "string"
          ? a.pattern
          : tool === "submit"
            ? "output"
            : "";
  const flat = (cwd ? detail.replaceAll(`${cwd}/`, "").replaceAll(cwd, ".") : detail).replace(/\s+/g, " ");
  return `${tool}${flat ? ` ${flat.length > 60 ? `${flat.slice(0, 59)}…` : flat}` : ""}`;
}

export class PiAgent implements AgentRunner {
  readonly kind = "pi" as const;
  private readonly extensions: string[];
  private readonly hostProvider?: HostProviders;
  /**
   * hostProvider: when workloop runs inside a Pi session, the providers that session already has
   * (e.g. a subscription bridge). Extensions like that register only once per process, so loading
   * them again for a sub-agent does nothing; their provider is reused instead.
   */
  constructor(extensions: string[], hostProvider?: HostProviders) {
    this.extensions = extensions;
    this.hostProvider = hostProvider;
  }

  async run(request: AgentRequest): Promise<AgentResult> {
    const started = Date.now();
    const usage = { tokens: 0, costUsd: 0, metered: false };
    const [provider, ...idParts] = request.agent.model.split("/");
    const modelId = idParts.join("/");
    await mkdir(path.dirname(request.logFile), { recursive: true });
    const log = (event: unknown) =>
      appendFile(request.logFile, `${JSON.stringify(event)}\n`).catch(() => undefined);

    let outcome: AgentOutcome | undefined;
    const terminal = (text: string) => ({ content: [{ type: "text" as const, text }], details: {} });
    const tools: ToolDefinition[] = [
      defineTool({
        name: "submit",
        label: "Submit step output",
        description:
          "Submit the output of this workloop step. Call exactly once, when the step is finished. Then stop.",
        parameters: outputSchema(request.output),
        async execute(_id, params) {
          if (outcome) return terminal("Already submitted. Stop now.");
          outcome = { kind: "submit", output: params as Record<string, unknown> };
          return terminal("Accepted. workloop will now run the checks. Stop here; do not call more tools.");
        },
      }),
      defineTool({
        name: "ask_human",
        label: "Ask the human",
        description:
          "Pause the run and ask the human one precise question that only they can answer. Then stop.",
        parameters: Type.Object({ question: Type.String() }),
        async execute(_id, params) {
          outcome ??= { kind: "ask", question: params.question };
          return terminal("Question recorded. Stop here.");
        },
      }),
    ];
    const helpers = request.helpers;
    if (helpers) {
      tools.push(
        defineTool({
          name: "ask_agent",
          label: "Ask another agent",
          description:
            "Consult another agent of this run with one precise question (a fact you need, with its source). " +
            "It works read-only and returns its answer. You keep working after it answers.",
          parameters: Type.Object({
            agent: Type.Union(helpers.agents.map((a) => Type.Literal(a))),
            question: Type.String({
              description: "One precise question, with the context needed to answer it",
            }),
          }),
          async execute(_id, params) {
            return terminal(await helpers.ask(params.agent, params.question));
          },
        }),
      );
    }
    if (request.returnTargets.length) {
      tools.push(
        defineTool({
          name: "return_to_step",
          label: "Return to an earlier step",
          description:
            "Send the run back to an earlier step because you found concrete evidence that its output is wrong. " +
            "Give the evidence (file:line, command output, API response). Then stop.",
          parameters: Type.Object({
            to: Type.Union(request.returnTargets.map((t) => Type.Literal(t))),
            reason: Type.String({ description: "What in the earlier output is wrong" }),
            evidence: Type.String({ description: "Concrete proof: file:line, command and its output" }),
          }),
          async execute(_id, params) {
            outcome ??= { kind: "return", to: params.to, reason: params.reason, evidence: params.evidence };
            return terminal("Recorded. workloop will reopen that step. Stop here.");
          },
        }),
      );
    }

    const settingsManager = SettingsManager.create(request.cwd, AGENT_DIR);
    const models = await modelRuntime();
    const hosted = this.hostProvider?.(provider ?? "");
    if (hosted && !models.getRegisteredProviderIds().includes(hosted.id))
      models.registerNativeProvider(hosted);
    const resourceLoader = await loader(
      request.cwd,
      settingsManager,
      hosted ? [] : this.extensions,
      request.agent.skills,
      request.system,
      request.repo
        ? { workdir: request.cwd, repo: request.repo, blockCommands: request.agent.blockCommands }
        : undefined,
      request.agent.mcp,
    );
    const { session } = await createAgentSession({
      cwd: request.cwd,
      agentDir: AGENT_DIR,
      modelRuntime: models,
      resourceLoader,
      settingsManager,
      sessionManager: SessionManager.inMemory(request.cwd),
      tools: [...request.agent.tools, ...tools.map((t) => t.name), ...request.agent.mcp.map(mcpToolPattern)],
      customTools: tools,
    });
    // Emits session_start, which extensions such as MCP wait for before they connect (observed: without
    // it the agent's MCP servers never connected and the researcher answered from memory).
    await session.bindExtensions({});
    const done = (o: AgentOutcome): AgentResult => ({
      ...o,
      usage,
      model: request.agent.model,
      ms: Date.now() - started,
    });
    try {
      const model = models.getModel(provider ?? "", modelId);
      if (!model)
        return done({
          kind: "error",
          message: `model ${request.agent.model} not found (run workloop validate)`,
        });
      await session.setModel(model);
      session.setThinkingLevel(request.agent.thinking);
      await log({
        type: "workloop_request",
        model: request.agent.model,
        tools: session.getActiveToolNames(),
        mcp: request.agent.mcp,
        extensions: loadedExtensions(resourceLoader),
        system: request.system,
        prompt: request.prompt,
      });

      let lastError: string | undefined;
      session.subscribe((event) => {
        if (event.type === "message_update") return;
        if (event.type === "message_end" && event.message.role === "assistant") {
          const u = event.message.usage;
          usage.tokens += u?.totalTokens ?? 0;
          usage.costUsd += u?.cost?.total ?? 0;
          if ((u?.cost?.total ?? 0) > 0) usage.metered = true;
          lastError =
            event.message.stopReason === "error"
              ? (event.message.errorMessage ?? "provider error")
              : undefined;
        }
        if (event.type === "tool_execution_start" && request.onActivity) {
          request.onActivity(
            describeToolCall(event.toolName, event.args as Record<string, unknown> | undefined, request.cwd),
          );
        }
        void log(event);
      });
      // A message that reaches the agent after it submitted makes the result stale: it must submit again.
      let liveSent = 0;
      session.subscribe((event) => {
        if (event.type === "message_start" && event.message.role === "user" && liveSent > 0) {
          const content = event.message.content;
          const body =
            typeof content === "string" ? content : content.map((c) => ("text" in c ? c.text : "")).join("");
          if (body.startsWith(LIVE_MESSAGE)) outcome = undefined;
        }
      });
      request.liveMessages?.((text) => {
        if (!session.isStreaming) return false;
        liveSent += 1;
        session.steer(`${LIVE_MESSAGE}\n${text}`).catch(() => undefined);
        return true;
      });
      const timer = setTimeout(() => void session.abort(), CALL_TIMEOUT_MS);
      const onAbort = () => void session.abort();
      if (request.signal?.aborted) return done({ kind: "interrupted" });
      request.signal?.addEventListener("abort", onAbort, { once: true });
      try {
        await session.prompt(request.prompt);
        if (request.signal?.aborted) return done({ kind: "interrupted" });
        // One nudge if the agent stopped without a terminal tool call.
        if (!outcome && !lastError)
          await session.prompt(
            "You stopped without calling `submit`. Call `submit` now with the step output.",
          );
      } finally {
        request.liveMessages?.(undefined);
        clearTimeout(timer);
        request.signal?.removeEventListener("abort", onAbort);
      }
      if (request.signal?.aborted) return done({ kind: "interrupted" });
      // An agent whose MCP server did not connect answers from memory instead (observed). Its output
      // must not count: fail loudly with where to look.
      const missing = missingMcpServers(
        request.agent.mcp,
        session.getAllTools().map((t) => t.name),
      );
      if (missing.length)
        return done({
          kind: "error",
          message: `MCP server(s) ${missing.join(", ")} did not connect, so the agent ran without their tools. See ${MCP_LOG}.`,
        });
      if (outcome) return done(outcome);
      if (lastError) return done({ kind: "error", message: lastError });
      return done({ kind: "none", text: session.getLastAssistantText() ?? "" });
    } catch (error) {
      return done({ kind: "error", message: (error as Error).message });
    } finally {
      // dispose() does not tell extensions the session ended; the MCP extension closes its
      // connections (and stdio server processes) only on session_shutdown.
      await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" }).catch(() => undefined);
      session.dispose();
    }
  }
}
