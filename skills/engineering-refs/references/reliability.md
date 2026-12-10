# Reliability and operations

This file helps with decisions about service goals, overload, cascading failure, learning from incidents and observability.

## SLI, SLO and what to measure

- **Source**: Google SRE, "Service Level Objectives", <https://sre.google/sre-book/service-level-objectives/>, checked on 2026-12-10.
- **What it teaches**: an SLI is a well-defined quantitative measure of some aspect of the service (latency, error rate, throughput, availability) and an SLO is the target value for that SLI. When the ideal is hard to measure, a proxy is used, knowing that it is a proxy.
- **When to use**: when turning a goal into something that alerts. A goal with a number but no automatic indicator is still missing the indicator.
- **When not to use**: as a customer contract (SLA) or for a service without reliable measurement; a goal without an indicator is only text.

## Overload: degrade instead of falling over

- **Source**: Google SRE, "Handling Overload", <https://sre.google/sre-book/handling-overload/>, checked on 2026-12-10.
- **What it teaches**: no load balancing avoids overload forever, so the service should behave well under it: redirect, serve a degraded result (cheaper, less precise) and only then return an error. Capacity measured in "queries per second" misleads, because the cost of each query changes; the text prefers measuring in resources consumed, such as CPU.
- **When to use**: when sizing queue consumers, crons and anything that talks to a database, where the scarce resource is the time a query holds the database, not the count of requests.
- **When not to use**: the page covers a service with several replicas and a load balancer. Do not copy the mechanics; copy the principle of measuring real cost and having a degraded mode.

## Cascade, early rejection and retry with backoff

- **Source**: Google SRE, "Addressing Cascading Failures", <https://sre.google/sre-book/addressing-cascading-failures/>, checked on 2026-12-10. Read up to the load shedding section; the rest of the page was not read.
- **What it teaches**: a cascading failure is one that grows by feedback: a replica goes down from overload and pushes load onto the others. Slow responses exceed client deadlines, and clients repeat the call and increase the load. Prevention, in order: test the limit and the failure mode under load, serve a degraded result, refuse early and cheaply when overloaded, and bound queues. The page opens by recalling exponential backoff with jitter.
- **When to use**: in every retry that calls a provider or a database, and when choosing queue size and concurrency.
- **When not to use**: do not repeat what the queue already does. Postponement by `delaySeconds` and the attempt limit belong to the queue; backoff inside the code only where the call is synchronous.

## Blameless postmortem

- **Source**: Google SRE, "Postmortem Culture: Learning from Failure", <https://sre.google/sre-book/postmortem-culture/>, checked on 2026-12-10.
- **What it teaches**: a postmortem is the written record of the incident, its impact, what was done, the causes and the actions to prevent a repeat. The criteria for writing one should exist before the incident (data loss, rollback, on-call intervention, monitoring failure). Blameless: assume everyone acted well with the information they had, otherwise nobody reports the problem.
- **When to use**: event loss, data divergence in production, a reverted deploy, and when monitoring did not warn.
- **When not to use**: for an ordinary defect already covered by a test and fixed the same day. An incident with a report is for what teaches something the code does not prove.

## Stability patterns (Release It!)

- **Source**: Michael Nygard, Release It! Second Edition, publisher page, <https://pragprog.com/titles/mnee2/release-it-second-edition/>, checked on 2026-12-10. The page is only a synopsis and table of contents; the chapter text was not read.
- **What it teaches**: the synopsis says costly failures can be avoided by simple design changes. The table of contents gives the vocabulary: among the patterns, Timeouts, Circuit Breaker, Bulkheads, Fail Fast, Shed Load and Create Back Pressure; among the antipatterns, Integration Points, Cascading Failures, Slow Responses and Unbounded Result Sets. Nothing here describes how each one works; use the names as a checklist and read the book before implementing.
- **When to use**: when reviewing any new call to a provider: does it have a timeout? what happens after it fails several times? who does a slow response hold up?
- **When not to use**: as justification for a heavy pattern. A circuit breaker per process is enough for a dead credential; do not build shared breaker infrastructure without measuring.

## Canonical log lines

- **Source**: Brandur Leach, Stripe, "Fast and flexible observability with canonical log lines", <https://stripe.com/blog/canonical-log-lines>, checked on 2026-12-10.
- **What it teaches**: besides the normal logs, each request emits at the end a single line with its main characteristics (authentication, rate limit, queries, duration, status). This concentrates the information and makes queries and aggregations faster to write and to run. They also emit one per webhook sent and per tokenization, not only per API request.
- **When to use**: at every boundary that has a start and an end: HTTP request, queue message, cron, workflow step.
- **When not to use**: in place of a business event log (such as `order.processing`), which marks a fact in the middle of the flow. The canonical line summarizes the unit of work, it does not replace it.

## Wide structured events

- **Source**: Charity Majors, Honeycomb, "So You Want To Build An Observability Tool...", <https://www.honeycomb.io/blog/so-you-want-to-build-an-observability-tool>, checked on 2026-12-10.
- **What it teaches**: observability starts from the per-request event: a wide structured record, with no fixed schema, filled in during execution with everything that helps find that request later, and sent on exit or on failure. She argues that metrics aggregated at write time do not answer questions that were not foreseen, and that the right measure is the request end to end, not the availability of the component.
- **When to use**: when deciding what goes into the wide event. A new field that helps find an order (an order id, a source system) is cheap; one more field costs almost nothing. Also set the status from the real outcome: an event marked as success while the work was lost defeats the purpose.
- **When not to use**: the source describes the ideal tool, with its own sampling and querying. Do not copy the tool; take the shape of the event. Also use a stable business slug for the error field, not the name of the error class.

## Not checked

- Release It! (book): only the publisher page was opened, so nothing about how each pattern works is attributed to the book.
- Google SRE, "Addressing Cascading Failures": read up to the start of the load shedding section; the rest of the page was not read.
