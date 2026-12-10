import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { checkModels, parseConfigText } from "../src/process/load.ts";
import { ConfigError } from "../src/process/spec.ts";
import { validateOutput } from "../src/process/output.ts";
import { DEV_PROCESS } from "./helpers.ts";

function problems(yaml: string): string[] {
  try {
    parseConfigText(yaml, "process.yaml");
    return [];
  } catch (error) {
    assert.ok(error instanceof ConfigError, String(error));
    return error.problems;
  }
}

describe("config validation names the path and the valid options", () => {
  test("the dev fixture is valid", () => {
    assert.deepEqual(problems(DEV_PROCESS), []);
  });

  test("unknown model lists the provider's models", () => {
    const { config } = parseConfigText(DEV_PROCESS, "p.yaml");
    const found = checkModels(config, [
      "fake/scripted",
      "anthropic/claude-opus-5-5",
      "anthropic/claude-sonnet-5-5",
    ]);
    assert.deepEqual(found, []);
    config.agents.builder!.model = "anthropic/opus-5";
    const [problem] = checkModels(config, ["fake/scripted", "anthropic/claude-opus-5-5", "openai/gpt-6"]);
    assert.match(
      problem ?? "",
      /^agents\.builder\.model: "anthropic\/opus-5" is not available\. Models for anthropic: anthropic\/claude-opus-5-5$/,
    );
    config.agents.builder!.model = "nope/x";
    assert.match(
      checkModels(config, ["fake/scripted", "openai/gpt-6"])[0] ?? "",
      /Providers: fake, openai\. If the provider comes from a Pi extension, add it to pi\.extensions/,
    );
  });

  test("a step that needs an output no earlier step produces", () => {
    const yaml = DEV_PROCESS.replace(
      "needs: [research]\n        approval: true",
      "needs: [review]\n        approval: true",
    );
    assert.deepEqual(problems(yaml), [
      `processes.dev.steps[1].needs: "review" is not produced by an earlier step. Earlier steps: research`,
    ]);
  });

  test("unknown rule lists the defined rules", () => {
    const yaml = DEV_PROCESS.replace("- use: tests", "- use: lint");
    assert.deepEqual(problems(yaml), [
      `processes.dev.steps[2].checks[0].use: unknown rule "lint". Defined rules: tests`,
    ]);
  });

  test("unknown fields, bad enums and bad ids", () => {
    const yaml = DEV_PROCESS.replace(
      "builder: { model: fake/scripted }",
      "builder: { model: fake/scripted, thinking: max, temperature: 1 }",
    ).replace("id: research", "id: Research");
    const found = problems(yaml);
    assert.ok(
      found.includes(
        "agents.builder.temperature: unknown field. Valid fields: model, thinking, tools, skills, standards, mcp, blockCommands, canAsk, instructions",
      ),
      found.join("\n"),
    );
    assert.ok(
      found.some((p) =>
        p.startsWith(
          'agents.builder.thinking: got "max". Valid options: off, minimal, low, medium, high, xhigh',
        ),
      ),
    );
    assert.ok(found.some((p) => p.startsWith('processes.dev.steps[0].id: "Research" is not a valid id')));
  });

  test("cross references: agents, forEach, canReturnTo, review", () => {
    const yaml = DEV_PROCESS.replace("agent: builder", "agent: coder")
      .replace("forEach: design.tasks", "forEach: design.steps")
      .replace("canReturnTo: [research, design]", "canReturnTo: [review]")
      .replace("review: { fixStep: build, maxRounds: 2 }", "review: { fixStep: deploy }");
    const found = problems(yaml);
    assert.ok(
      found.includes(
        'processes.dev.steps[2].agent: unknown agent "coder". Defined agents: researcher, architect, builder, reviewer',
      ),
      found.join("\n"),
    );
    assert.ok(found.includes('processes.dev.steps[2].forEach: "design" has no list output "steps"'));
    assert.ok(
      found.includes(
        'processes.dev.steps[2].canReturnTo: "review" must be an earlier step. Earlier steps: research, design',
      ),
    );
    assert.ok(found.includes('processes.dev.steps[3].review.fixStep: "deploy" must be an earlier step'));
  });

  test("worktreeDir must stay inside the repo", () => {
    const yaml = DEV_PROCESS.replace(
      "version: 1\n",
      "version: 1\nworkspace: { worktreeDir: ../elsewhere }\n",
    );
    assert.deepEqual(problems(yaml), [
      'workspace.worktreeDir: must be a path inside the repo, like ".claude/worktrees", got "../elsewhere"',
    ]);
  });

  test("YAML syntax errors report the line", () => {
    const [problem] = problems("version: 1\nagents:\n  a: [unclosed\n");
    assert.match(problem ?? "", /^process\.yaml \(line \d+\): YAML syntax error/);
  });

  test("every shipped preset parses once its placeholders are filled", async () => {
    for (const preset of ["dev", "design", "analytics"]) {
      const raw = await readFile(path.join(import.meta.dirname, "..", "presets", `${preset}.yaml`), "utf8");
      const filled = raw
        .replaceAll("{{model}}", "p/m")
        .replaceAll('"{{test}}"', '"npm test"')
        .replaceAll('"{{verify}}"', '"npm test"')
        .replaceAll("{{setup}}", '"npm ci"');
      assert.deepEqual(problems(filled), [], preset);
    }
  });
});

describe("output validation", () => {
  const { config } = parseConfigText(DEV_PROCESS, "p.yaml");
  const design = config.processes.dev!.steps[1]!.output;
  test("accepts declared shape, rejects missing, wrong types, duplicates and extra fields", () => {
    assert.deepEqual(validateOutput(design, { tasks: [{ id: "T1", goal: "g", done: ["x"] }] }), []);
    assert.deepEqual(
      validateOutput(design, {
        tasks: [
          { id: "T1", goal: 3 },
          { id: "T1", goal: "g", done: [] },
        ],
        extra: 1,
      }),
      [
        "tasks[0].goal: expected string",
        "tasks[0].done: missing",
        'tasks[1].id: duplicate id "T1"',
        "extra: not a declared output field",
      ],
    );
  });
});

test("every example's workloop.yaml is valid", async () => {
  const dir = path.join(import.meta.dirname, "..", "examples");
  const names = (await readdir(dir, { withFileTypes: true }))
    .filter((e) => e.isDirectory())
    .map((e) => e.name);
  assert.ok(names.length >= 4, names.join(", "));
  for (const name of names) {
    const file = path.join(dir, name, "workloop.yaml");
    assert.doesNotThrow(() => parseConfigText(readFileSync(file, "utf8"), file), name);
  }
});

test("commit: false needs a later step that commits", () => {
  const yaml = `version: 1
agents:
  builder: { model: fake/scripted }
processes:
  p:
    steps:
      - { id: a, agent: builder, goal: A, commit: false }
      - { id: b, agent: builder, goal: B, readOnly: true }
`;
  assert.match(
    problems(yaml).join("\n"),
    /processes\.p\.steps\[0\]\.commit: commit: false needs a later step/,
  );
});

test("blockCommands must be valid regular expressions", () => {
  const yaml = DEV_PROCESS.replace(
    "builder: { model: fake/scripted",
    'builder: { model: fake/scripted, blockCommands: ["wrangler", "(unclosed"]',
  );
  assert.match(
    problems(yaml).join("\n"),
    /agents\.builder\.blockCommands\[1\]: not a valid regular expression/,
  );
});
