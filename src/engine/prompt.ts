import type { Agent, OutputSpec, ProcessDef, Step } from "../process/spec.ts";
import type { Standard } from "../process/standards.ts";
import { describeCheck } from "./checks.ts";

export function describeOutput(spec: OutputSpec): string {
  const fields = Object.entries(spec).map(([name, f]) => {
    if (f.type !== "list") return `${name}: ${f.type}${f.optional ? " (optional)" : ""}`;
    const items = Object.entries(f.items ?? {}).map(([k, v]) => `${k}: ${v.type}${v.optional ? "?" : ""}`);
    return `${name}: list of { ${items.join(", ")} }${f.optional ? " (optional)" : ""}`;
  });
  return fields.length
    ? fields.join("\n")
    : "(no fields; call submit with an empty object when the step is done)";
}

export function systemFor(agent: Agent, step: Step, proc: ProcessDef, returnTargets: string[]): string {
  const lines = [
    "You are one step of a process run by workloop. The process, not you, decides what happens next.",
    `Process steps in order: ${proc.steps.map((s) => s.id).join(" → ")}. You are running step "${step.id}".`,
    "Finish by calling the `submit` tool exactly once with the requested output. Your output goes in submit, not in files or chat.",
    'After you submit, workloop runs the checks listed in the task itself. Claims like "tests pass" are ignored; only the checks count.',
    "Do not create reports, summaries, plans or other documents as files unless the step goal asks for a specific file.",
  ];
  if (step.readOnly)
    lines.push("This step is READ-ONLY: if you modify files, workloop reverts them and the attempt fails.");
  if (step.review)
    lines.push(
      "workloop runs each finding's `command` from the repository root of your current working directory, after you submit. " +
        "It counts as proof only if it fails because of the problem; a command that cannot run (wrong path, missing program) proves nothing. " +
        "Use relative paths, and do not leave files modified.",
    );
  if (returnTargets.length)
    lines.push(
      `If you find concrete evidence that the output of an earlier step (${returnTargets.join(", ")}) is wrong, call \`return_to_step\` with that evidence instead of working around it. workloop will reopen that step.`,
    );
  if (agent.canAsk.length)
    lines.push(
      `When you lack a fact (how an API behaves, what the data looks like, which pattern the repo uses), consult another agent with \`ask_agent\` instead of guessing: ${agent.canAsk.join(", ")}. Ask one precise question per call; several calls can run at the same time. Use it when reading the code yourself would not answer it.`,
    );
  lines.push(
    "If you cannot continue without a decision only a human can make, call `ask_human` with one precise question.",
  );
  if (agent.instructions.trim()) lines.push("", "Your role:", agent.instructions.trim());
  return lines.join("\n");
}

export interface PromptInput {
  task: string;
  step: Step;
  attempt: number;
  inputs: Record<string, unknown>;
  item?: Record<string, unknown>;
  itemChecks?: string[];
  previousOutput?: unknown;
  feedback?: string;
  /** List fields of this step that a later step runs once per item (their `done` entries are executed). */
  workItemFields?: string[];
  /** Commit the run started from. Finished work is already committed, so `git diff HEAD` misses it. */
  baseCommit?: string;
  /** The run's worktree (the agent's working directory) and the user's checkout it must not touch. */
  workdir?: string;
  repo?: string;
  /** The agent's standards, in full. */
  standards?: Standard[];
  /** Outputs of the run this one continues from. */
  earlierRun?: { runId: string; process: string; task: string; outputs: Record<string, unknown> };
}

export function promptFor(input: PromptInput): string {
  const { step } = input;
  const parts = [
    `<task>\n${input.task}\n</task>`,
    `<step id="${step.id}" attempt="${input.attempt}" max_attempts="${step.maxAttempts}">\n${step.goal}\n</step>`,
  ];
  // In the user prompt, not only the system prompt: some provider bridges drop Pi's system prompt,
  // and the model then guesses the working directory from the host session.
  const where =
    input.workdir && input.repo
      ? `Your working directory is ${input.workdir}, a git worktree of the repository made for this run. Work only there, with relative paths. ${input.repo} is the user's own checkout: do not read or change it.\n`
      : "";
  if (input.baseCommit)
    parts.push(
      `<workspace>\n${where}This run started at commit ${input.baseCommit}. Work that passed its checks may already be committed, so \`git diff HEAD\` can miss it. All changes of this run so far: \`git diff ${input.baseCommit}\`.\n</workspace>`,
    );
  if (input.standards?.length)
    parts.push(
      [
        "<standards>",
        "The standards this team holds the work to. Apply the ones that bear on this step. Each rule names how it is enforced: " +
          "checks fail the step, review questions are asked of your work. If the task cannot be done without breaking one, " +
          "call `ask_human` instead of breaking it silently.",
        ...input.standards.map(
          (s) => `<standard name="${s.name}" source="${s.source}">\n${s.text.trim()}\n</standard>`,
        ),
        "</standards>",
      ].join("\n"),
    );
  if (input.earlierRun)
    parts.push(
      `<earlier_run id="${input.earlierRun.runId}" process="${input.earlierRun.process}" note="This run continues from it. Start from what it found; check a finding again only when this task depends on it and it may have changed.">\n<its_task>\n${input.earlierRun.task}\n</its_task>\n${JSON.stringify(input.earlierRun.outputs, null, 2)}\n</earlier_run>`,
    );
  if (input.item) parts.push(`<work_item>\n${JSON.stringify(input.item, null, 2)}\n</work_item>`);
  if (Object.keys(input.inputs).length)
    parts.push(
      `<inputs_from_earlier_steps>\n${JSON.stringify(input.inputs, null, 2)}\n</inputs_from_earlier_steps>`,
    );
  if (input.previousOutput !== undefined)
    parts.push(
      `<your_previous_output note="An earlier version of this step's output. Revise only what the new evidence changes.">\n${JSON.stringify(input.previousOutput, null, 2)}\n</your_previous_output>`,
    );
  const checks = [
    ...step.checks.map(describeCheck),
    ...(input.itemChecks ?? []).map((c) => `\`${c}\` must pass`),
  ];
  if (checks.length)
    parts.push(
      `<checks_run_after_you_submit>\n${checks.map((c) => `- ${c}`).join("\n")}\n</checks_run_after_you_submit>`,
    );
  let outputText = describeOutput(step.output);
  for (const field of input.workItemFields ?? []) {
    outputText +=
      `\n\nEach item of "${field}" becomes one work item of a later step.` +
      (step.output[field]?.items?.done
        ? ` Its "done" entries are EXECUTED as shell commands in the repo root after the item is built, and each must exit 0` +
          ` (for example "node --test test/orders.test.js" or "npm run typecheck"). Write commands, not descriptions.`
        : "");
  }
  parts.push(`<submit_output>\n${outputText}\n</submit_output>`);
  if (input.feedback) parts.push(`<feedback_from_workloop>\n${input.feedback}\n</feedback_from_workloop>`);
  return parts.join("\n\n");
}
