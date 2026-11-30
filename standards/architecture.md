# Architecture

Architecture is the set of decisions that are expensive to change. With agents writing code at speed, a decision that is not enforced by a check erodes in days.

## Rules

1. **Every architectural decision ships with the check that enforces it.** "Routes do not touch the database" comes with an import rule that fails; "money is never a float" comes with a type and a lint rule; "the service answers in 300 ms" comes with a test or an alert. A decision without a check is a wish.
   Why: fitness functions, automated checks of architectural characteristics [1]. Agent harnesses that scale enforce layers mechanically [9].
   Enforced by: the design step's decisions name their check; later steps run it.

2. **Dependencies point one way.** Name the layers (for example types → domain → application → adapters → entry points) and allow imports only inward. Domain code does not import frameworks, HTTP, database clients or the clock.
   Why: ports and adapters [2]; functional core, imperative shell (see code-design).
   Enforced by: dependency-cruiser, import-linter, ArchUnit, Go's internal packages; no import cycles, no worse than before.

3. **Boundaries follow how the business changes.** Group code by domain capability (orders, billing, shipping), not by technical kind (controllers, services, models). A feature change should touch one area.
   Why: Conway's Law [3]: systems mirror the communication paths of whoever builds them; choose the boundaries on purpose.

4. **Start as a modular monolith.** Split into separate deployables only when a boundary is proven stable and there is a concrete reason (independent scaling, separate team, isolation of failure). A distributed monolith is worse than either.
   Why: Monolith First [4].

5. **Record decisions that are costly to reverse as ADRs.** One short file per decision: context, decision, consequences, status. Never edit an accepted ADR; supersede it.
   Why: Nygard [5]. Keep them next to the code so agents read them.

6. **Draw only what you will maintain.** A C4 context and container diagram for the system is usually enough; component diagrams go stale fast [6].

7. **Design docs argue trade-offs.** A design states goals and non-goals, the alternatives considered and why they lost, and what would make the decision wrong. Not the implementation detail [7].

8. **Replace systems incrementally.** New next to old, traffic moved piece by piece, old removed at the end, each step reversible [8].

9. **Configuration is environment, not code.** Anything that differs between environments (URLs, credentials, limits) comes from the environment and is validated at startup [10].

## For the design step

- List decisions with: choice, alternatives rejected, the facts they rest on, and the check that will enforce them (`enforcedBy`).
- Say which layer and which domain area each task touches. A task that touches many areas is a design smell.
- If a decision is expensive to reverse, include an ADR task.

## Review questions

- Which new decision has no check that would fail if a later change ignored it?
- Does any new import point outward (domain → framework, core → adapter) or create a cycle?
- Does the change scatter one feature across many areas, or mix two domains in one module?
- Is a new service, queue or database justified by a concrete need, or by fashion?
- Is any accepted ADR contradicted without being superseded?

## Sources

1. Ford, Parsons, Kua, Sadalage, Building Evolutionary Architectures (fitness functions) — https://evolutionaryarchitecture.com/
2. Alistair Cockburn, Hexagonal Architecture — https://alistair.cockburn.us/hexagonal-architecture/
3. Martin Fowler, Conway's Law — https://martinfowler.com/bliki/ConwaysLaw.html
4. Martin Fowler, Monolith First — https://martinfowler.com/bliki/MonolithFirst.html
5. Michael Nygard, Documenting Architecture Decisions — https://www.cognitect.com/blog/2011/11/15/documenting-architecture-decisions
6. Simon Brown, The C4 model — https://c4model.com/
7. Malte Ubl, Design Docs at Google — https://www.industrialempathy.com/posts/design-docs-at-google/
8. Martin Fowler, Strangler Fig — https://martinfowler.com/bliki/StranglerFigApplication.html
9. OpenAI, Harness engineering — https://openai.com/index/harness-engineering/
10. The Twelve-Factor App, Config — https://12factor.net/
11. Tools: dependency-cruiser https://github.com/sverweij/dependency-cruiser · import-linter https://import-linter.readthedocs.io/ · ArchUnit https://www.archunit.org/
