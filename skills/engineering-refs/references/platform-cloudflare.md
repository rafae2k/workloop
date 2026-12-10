# Platform: Cloudflare Workers, D1, Queues, Workflows, Durable Objects and SQLite's planner

This file applies to projects on that platform and helps with decisions about queues, workflow steps, Durable Objects, D1 indexes and retried writes, using only official Cloudflare and SQLite documentation; numeric limits are not repeated here, so look them up in the current docs.

## Queues: "at least once" delivery

- **Source**: Cloudflare, "Delivery guarantees", <https://developers.cloudflare.com/queues/reference/delivery-guarantees/>, checked on 2026-12-10.
- **What it teaches**: the default delivery is at least once, and in rare cases a message arrives more than once. Exactly once costs latency and throughput. When repeating does harm, generate a unique id when writing to the queue and use it as the primary key in the database or as the idempotency key at the destination.
- **When to use**: when designing any new consumer: the question is which key makes repetition harmless.
- **When not to use**: the page does not say how to deduplicate across queues or across different producers of the same fact. That is your own decision (for example a hash from the sender, or a workflow instance id).

## Queues: per-message ack, retry with delay

- **Source**: Cloudflare, "Batching, Retries and Delays", <https://developers.cloudflare.com/queues/configuration/batching-retries/>, checked on 2026-12-10.
- **What it teaches**: if one message in the batch fails, the whole batch is redelivered, unless the messages already handled were confirmed one by one with `ack()`. `retry({ delaySeconds })` postpones redelivery, and the `attempts` property can be used to compute a backoff. Without a dead letter queue, a message that exhausts its attempts is deleted. The page gives the delay limit as 24 hours.
- **When to use**: in every consumer that calls a provider or writes per message. Without an individual `ack()`, one bad message repeats the effect of the good ones.
- **When not to use**: do not use queue delay to space calls from one cron when the producer's `send` already accepts `delaySeconds`; delay at send.

## Queues: dead letter queue

- **Source**: Cloudflare, "Dead Letter Queues", <https://developers.cloudflare.com/queues/configuration/dead-letter-queues/>, checked on 2026-12-10.
- **What it teaches**: the dead letter queue is an ordinary queue, configured on the consumer, that receives the message when `max_retries` runs out. Without one, the message is deleted for good. The dead letter queue must be in the same jurisdiction as the source. A message in a dead letter queue with no active consumer is kept for 4 days and then deleted.
- **When to use**: on every new queue, and when reviewing the period: a dead letter queue with no consumer loses the message in 4 days, without warning.
- **When not to use**: do not serve the dead letter queue as a routine reprocessing queue; reprocessing is a reconciliation task, which enters by the same path as the original event.

## Workflows: step rules

- **Source**: Cloudflare, "Rules of Workflows", <https://developers.cloudflare.com/workflows/build/rules-of-workflows/>, checked on 2026-12-10.
- **What it teaches**: a step can be repeated, so it must be idempotent; before a call that is not, check whether the effect already happened (the example is checking the charge before charging). Steps should be small and talk to one service only, so each has its own retry and timeout. State outside `step.do` is lost when the engine hibernates, and code with side effects outside a step can run twice.
- **When to use**: in every workflow. The rule of "one service per step" is the one most often broken without anyone noticing.
- **When not to use**: do not split into steps what must be atomic in the database; that fits in a single batch.

## Durable Objects: one object per unit of coordination

- **Source**: Cloudflare, "Rules of Durable Objects", <https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/>, checked on 2026-12-10. Read up to the parent and child section.
- **What it teaches**: a Durable Object is a single, single-threaded instance, good for coordination and strong consistency. The right design is one object per "atom" of coordination (room, document, tenant). The page advises against a single global object for all traffic, because it becomes a bottleneck, and recommends deterministic ids for routing.
- **When to use**: when the decision requires serialization that D1 does not give (a slot, a counter). For configuration read on every request, the page points to KV.
- **When not to use**: as a substitute for a queue or an index. State that needs no coordination stays in D1.

## D1: indexes and query plan

- **Source**: Cloudflare, "Use indexes", <https://developers.cloudflare.com/d1/best-practices/use-indexes/>, checked on 2026-12-10.
- **What it teaches**: an index serves columns used in filters, uniqueness, joins and multi-column queries. Check its use with `EXPLAIN QUERY PLAN`. After creating an index, run `PRAGMA optimize` so the planner has statistics. D1 bills by rows read and written, not rows returned: a query that scans the table to return one row pays for the scan.
- **When to use**: in every new query on a large table.
- **When not to use**: the page treats indexes as a general remedy; the first step is to read the plan of the query that already exists, before creating an index.

## D1: retrying writes safely

- **Source**: Cloudflare, "Retry queries", <https://developers.cloudflare.com/d1/best-practices/retry-queries/>, checked on 2026-12-10.
- **What it teaches**: a write can be committed even after the application loses the response to a timeout or a dropped connection, so repeating an `INSERT` without a unique key or an `UPDATE` that adds can apply the change twice. The solution is a unique idempotency key per logical write, with `INSERT ... ON CONFLICT DO NOTHING` followed by a `SELECT` in the same `batch()`. Read-only queries are retried by D1 up to two more times.
- **When to use**: in any write the code repeats after an error (step retry, queue redelivery), especially an `UPDATE` that increments.
- **When not to use**: it does not apply to effects outside D1, where the key must be accepted by the provider.

## SQLite: how the planner uses indexes

- **Source**: SQLite, "Query Planning", <https://www.sqlite.org/queryplanner.html>, checked on 2026-12-10. Read section 1 and the start of section 2 (lookup and the start of sorting).
- **What it teaches**: the planner chooses the algorithm, but needs indexes that the programmer creates. A multi-column index serves terms joined by `AND`; the text suggests not having two indexes where one is a prefix of the other. An index that covers all the columns of the query avoids reading the table. With `OR`, each term needs an index, otherwise the full scan wins. Without `ANALYZE` statistics, the choice between two indexes is arbitrary.
- **When to use**: when designing a composite index and when understanding why the production plan differs from the local one.
- **When not to use**: the page does not cover `INDEXED BY`, partial indexes or D1's limitations; for those, the D1 documentation applies.

## SQLite: what the optimizer accepts as an index term

- **Source**: SQLite, "The SQLite Query Optimizer Overview", <https://www.sqlite.org/optoverview.html>, checked on 2026-12-10. Read sections 1 to 7, from `WHERE` clause analysis to the start of joins; section 8 onward was not read.
- **What it teaches**: the index is only used from the leftmost column, without gaps, and a column restricted only by an inequality prevents the use of the columns to its right. `OR` can become `IN` or a union of index scans. `LIKE` only uses an index with a literal pattern that does not start with a wildcard and with the right collation. Skip-scan is only used in a database that has been through `ANALYZE`.
- **When to use**: when deciding the column order of an index and when writing the `WHERE`.
- **When not to use**: join order and the choice among several indexes are in sections that were not read; do not draw conclusions about them from here.

## Not checked

- "Rules of Durable Objects": read up to the parent and child section; the rest of the page was not read.
- SQLite "Query Planning": read the lookup sections and the start of sorting; the sections on sorting with an index, `WITHOUT ROWID` and the end of the page were not read.
