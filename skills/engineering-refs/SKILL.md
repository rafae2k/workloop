---
name: engineering-refs
description: Curated engineering references with checked sources — design patterns, refactoring and code smells, architecture, integration and events, reliability, testing, delivery, security, UI, and the Cloudflare platform. Use before a design decision, when choosing or reviewing a pattern, when reducing a large file, or when a decision needs a source instead of an opinion.
---

# Engineering references

Short entries, each with a source that was opened and checked on the date written, what it teaches, when to use it and when not to. They live in `references/` next to this file. Read only the file the decision needs.

| The decision is about                                                           | Read                                   |
| ------------------------------------------------------------------------------- | -------------------------------------- |
| shape of a module, where validation goes, which pattern                         | `references/code-design.md`            |
| reducing a large file, a smell, refactoring without changing behavior           | `references/refactoring-and-smells.md` |
| which layer owns the code, ports and adapters, vendor vocabulary, service layer | `references/architecture.md`           |
| webhooks, queues, idempotency, ordering, outbox, saga, dead letters             | `references/integration-and-events.md` |
| timeouts, retries, overload, logs, objectives, postmortems                      | `references/reliability.md`            |
| what to test, test doubles, acceptance test first, mutation testing             | `references/testing.md`                |
| size of a change, review, shaping, flags, rollout                               | `references/delivery.md`               |
| secrets, authorization, sensitive data in logs, agents with tools               | `references/security.md`               |
| a screen: states, accessibility, hierarchy, labels                              | `references/ui.md`                     |
| Cloudflare Workers, D1, Queues, Workflows, Durable Objects, SQLite's planner    | `references/platform-cloudflare.md`    |

## Using an entry

- A decision that applies a pattern names the entry it rests on (file and entry title).
- "When not to use" is part of the entry: check it before applying the pattern.
- The repository's own rules (its AGENTS.md, its standards) win over this library when they differ.

## When no entry fits

Do not stretch an entry to cover a case it does not describe. Look the answer up at the source, in this order, and cite what you opened:

1. Official documentation of the platform, library or API involved.
2. The author's own site for a named pattern: martinfowler.com, refactoring.com, enterpriseintegrationpatterns.com, microservices.io, sre.google, dora.dev, google.github.io/eng-practices, owasp.org, w3.org/WAI.
3. The repository's history: how it solved the same problem before.

Blog posts and answers without a named author are a last resort and are said to be so. Never cite from memory.

Then report the gap in your step output (the topic, the source you opened, the decision it served) so the entry can be added here once, for every repository. Do not add files to this library yourself.
