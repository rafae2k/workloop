import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, test } from "node:test";
import { decide } from "../src/engine/engine.ts";
import { loadConfig, parseConfigText } from "../src/process/load.ts";
import { ConfigError } from "../src/process/spec.ts";
import { checkStandards, listStandards } from "../src/process/standards.ts";
import { DEV_PROCESS, happyScript, makeRepo, start } from "./helpers.ts";

async function runToEnd(ctx: Awaited<ReturnType<typeof start>>): Promise<void> {
  await ctx.drive();
  while (ctx.run.state.status === "paused") {
    await decide(ctx.d, ctx.run, { kind: "approve", by: "cli" });
    await ctx.drive();
  }
}

const withStandards = (names: string) =>
  DEV_PROCESS.replace(
    "builder: { model: fake/scripted }",
    `builder: { model: fake/scripted, standards: [${names}] }`,
  );

describe("standards", () => {
  test("an agent's standards are in its prompt on every attempt, the full text, not only a name", async () => {
    const ctx = await start(withStandards("testing"), happyScript());
    await runToEnd(ctx);
    const build = ctx.d.agent.calls.find((c) => c.key === "build#T1")?.prompt ?? "";
    const research = ctx.d.agent.calls.find((c) => c.key === "research")?.prompt ?? "";

    assert.match(build, /<standard name="testing" source="workloop">/);
    assert.match(build, /## Rules/);
    assert.doesNotMatch(research, /<standard /, "agents without standards get none");
  });

  test("a repository's own standard replaces the built-in one with the same name", async () => {
    const ctx = await start(withStandards("testing, team-naming"), happyScript(), {
      ".workloop/standards/testing.md": "# Testing\n\nOUR OWN TESTING RULES\n",
      ".workloop/standards/team-naming.md": "# Naming\n\nUse the domain's words.\n",
    });
    await runToEnd(ctx);
    const build = ctx.d.agent.calls.find((c) => c.key === "build#T1")?.prompt ?? "";

    assert.match(build, /<standard name="testing" source="repository">\n# Testing\n\nOUR OWN TESTING RULES/);
    assert.match(build, /<standard name="team-naming" source="repository">/);
    assert.doesNotMatch(build, /source="workloop"/);
  });

  test("an unknown standard fails validation and names the ones that exist", async () => {
    const repo = await makeRepo();
    const { config } = parseConfigText(withStandards("testing, tesing"), "workloop.yaml");

    const [problem, ...rest] = checkStandards(config, repo);

    assert.equal(rest.length, 0);
    assert.match(
      problem ?? "",
      /^agents\.builder\.standards: "tesing" not found in \.workloop\/standards\/ or workloop's standards\. Available: .*\btesting\b/,
    );
  });

  test("loading the process file reports unknown standards", async () => {
    const repo = await makeRepo();
    await writeFile(path.join(repo, "workloop.yaml"), withStandards("nope"));
    await assert.rejects(
      loadConfig(repo),
      (error) => error instanceof ConfigError && /"nope" not found/.test(error.problems.join("\n")),
    );
  });

  test("every built-in standard has the sections agents rely on", async () => {
    const repo = await makeRepo();
    await mkdir(path.join(repo, ".workloop"), { recursive: true });
    const builtIn = listStandards(repo).filter((s) => s.source === "workloop");
    assert.ok(builtIn.length >= 10, `expected the built-in library, found ${builtIn.length}`);
    for (const s of builtIn) {
      for (const section of ["## Rules", "## Review questions", "## Sources"])
        assert.match(s.text, new RegExp(`^${section}$`, "m"), `${s.name} lacks "${section}"`);
      assert.ok(
        s.text.split("\n").length <= 160,
        `${s.name} is over 160 lines; agents need the rules, not a book`,
      );
    }
  });
});
