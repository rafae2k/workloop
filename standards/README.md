# Standards

The rules a strong engineering and design team holds its work to, one short file per area. An agent's
`standards:` are put in full into its prompt on every attempt, so they apply whether or not the model
would have looked them up.

```yaml
agents:
  architect:
    standards: [architecture, system-design, code-design]
```

| Standard                          | Covers                                                              | In the presets           |
| --------------------------------- | ------------------------------------------------------------------- | ------------------------ |
| [architecture](architecture.md)   | decisions with checks, dependency direction, boundaries, ADRs       | architect, reviewer      |
| [system-design](system-design.md) | numbers first, idempotency, timeouts and retries, outbox, load      | architect                |
| [code-design](code-design.md)     | deep modules, parse at the boundary, illegal states, errors, naming | architect, builder, rev. |
| [api-design](api-design.md)       | compatibility, versioning, errors, pagination, events               | architect                |
| [data-changes](data-changes.md)   | expand/migrate/contract, backfills, verifying migrated data         | architect                |
| [refactoring](refactoring.md)     | pin behavior first, tidy apart from changes, smells and their moves | builder                  |
| [testing](testing.md)             | test-first, no weakened tests, mutation, properties, edges          | builder, reviewer        |
| [reliability](reliability.md)     | wide events, tracing, SLOs, health checks, restores                 | builder                  |
| [security](security.md)           | secrets, per-object authorization, injection, least privilege, LLMs | builder, reviewer        |
| [delivery](delivery.md)           | small batches, commits, flags, scope, done as commands              | architect, reviewer      |
| [ui-design](ui-design.md)         | states, heuristics, WCAG 2.2, design tokens, hierarchy              | design preset            |
| [infra-as-code](infra-as-code.md) | plan matches the design, moved blocks, no apply, open ingress       | (infra processes)        |

## How each standard is written

- **Rules**: one sentence each, then why (with a numbered source) and how it is enforced: a check that
  fails the step, an instruction to the design step, or a review question.
- **For the design step**: what a design must state for this area.
- **Review questions**: what a reviewer answers for every change. A "no" needs a file and line.
- **Sources**: every one opened and checked before it was cited.

Rules a model already follows without being told are left out: the point is what it would otherwise
miss, and how the process holds it to it. Each file stays under 160 lines (a test enforces this).

## Your own standards

Put `<name>.md` in `.workloop/standards/` in your repository. A file with the same name as a built-in
standard replaces it, so a team can tighten or adapt any of these. Keep the same sections.
