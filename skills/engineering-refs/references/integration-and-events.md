# Integration and events

This file helps with decisions about message delivery, duplicate handling, failure paths and consistency in a flow like webhook → queue → durable workflow → database with eventual consistency.

## Idempotent Receiver

- **Source**: Bobby Woolf and Gregor Hohpe, Enterprise Integration Patterns, "Idempotent Receiver", <https://www.enterpriseintegrationpatterns.com/patterns/messaging/IdempotentReceiver.html>, checked on 2026-12-10.
- **What it teaches**: the sender may send once and the receiver may receive twice. The receiver must have the same effect with one copy or with several. Two ways: discard the duplicate explicitly, or define the message so that repeating it changes nothing.
- **When to use**: in every consumer of a queue or event stream, when the sender can resend and the queue delivers "at least once".
- **When not to use**: when the operation is already idempotent by nature, such as `UPDATE ... SET status = X` by key. A dedup table in that case only adds state to maintain.

## Idempotent Consumer

- **Source**: Chris Richardson, microservices.io, "Pattern: Idempotent Consumer", <https://microservices.io/patterns/communication-style/idempotent-consumer.html>, checked on 2026-12-10.
- **What it teaches**: with an "at least once" broker, the consumer has to be idempotent. The proposed form is to store the id of the processed message in the database, in the same transaction as the effect, with a primary key that makes the second insert fail. The other option is to keep the id on the entity the consumer creates or updates.
- **When to use**: a workflow step or handler that writes to the database and can run again (step retry, queue redelivery). The key is the id of the fact, not of the attempt.
- **When not to use**: an effect on an external provider, which the database cannot see. "Already done" stored in the database and the call to the provider are two operations; for that case, check with the provider before the effect.

## Dead Letter Channel

- **Source**: Bobby Woolf and Gregor Hohpe, Enterprise Integration Patterns, "Dead Letter Channel", <https://www.enterpriseintegrationpatterns.com/patterns/messaging/DeadLetterChannel.html>, checked on 2026-12-10.
- **What it teaches**: when the messaging system cannot or should not deliver a message, it can move it to a channel of its own, keeping where it came from. The page shows the SQS case: the message returns to the queue on each failure, the receive count goes up and, at the limit, it goes to the dead letter queue.
- **When to use**: every queue whose consumer can fail permanently. The page does not say this, but a dead letter queue needs a consumer or alert that makes the dead message visible.
- **When not to use**: as a way to "handle" an expected error, such as an invalid payload. That is an explicit discard with a log, not a dead letter.

## Transactional Outbox

- **Source**: Chris Richardson, microservices.io, "Pattern: Transactional outbox", <https://microservices.io/patterns/data/transactional-outbox.html>, checked on 2026-12-10.
- **What it teaches**: write the message to a table, in the same transaction that changes the data, and let a separate process (the relay) publish it to the broker. This avoids 2PC and guarantees the message goes out if, and only if, the transaction committed. Cost pointed out: it is easy to forget to publish.
- **When to use**: every event published as a result of a change to the canonical data model. The fact is born as a row in an events table and is published later, with a job that republishes rows not yet marked as dispatched.
- **When not to use**: when losing the publication does no harm (a metric, a secondary notice). A logged error is enough there.

## Saga

- **Source**: Chris Richardson, microservices.io, "Pattern: Saga", <https://microservices.io/patterns/data/saga.html>, checked on 2026-12-10.
- **What it teaches**: an operation that crosses more than one data owner becomes a sequence of local transactions. If a step fails by business rule, the steps already done are undone by compensating transactions. It can be choreographed (events) or orchestrated. Costs: no automatic rollback and no isolation.
- **When to use**: a change that touches several systems (for example an external ERP, a payment gateway and the local database) in durable steps and needs a way back.
- **When not to use**: whatever fits in a single database transaction or batch. Also a step with no possible compensation (a charge already captured): there the right design is to check before the effect.

## Dual writes

- **Source**: Martin Kleppmann, "Using logs to build a solid data infrastructure (or: why dual writes are a bad idea)", <https://martin.kleppmann.com/2015/05/27/logs-for-data-infrastructure.html>, checked on 2026-12-10. The author wrote Designing Data-Intensive Applications.
- **What it teaches**: application code writing the same fact to two places, one after the other, has two problems. Two clients writing at the same time can arrive in different orders in each store, the divergence stays and nobody gets an error. And a failure in the middle leaves the two sides different. He says this is not "eventual consistency": the difference does not resolve itself. The way out is a single ordered write (a log), with the rest derived from it.
- **When to use**: when you hear "also write it to X" inside the same handler, or when a cron that fixes divergence writes directly to the model.
- **When not to use**: the source proposes Kafka and change data capture. When the log is already the queue plus the database, it is not worth building new infrastructure for this.

## Data derived from immutable facts

- **Source**: Martin Kleppmann, "Stream processing, Event sourcing, Reactive, CEP… and making sense of it all", <https://martin.kleppmann.com/2015/01/29/stream-processing-event-sourcing-reactive-cep.html>, checked on 2026-12-10.
- **What it teaches**: the input event is a simple, immutable fact that only records that something happened, and what you read in the database is a view derived from those facts. Keeping the events allows recomputing the view later, in a different way.
- **When to use**: when deciding what is source and what is projection. The raw webhook is the fact; rows derived from a cache and metric tables are derived data and should be rebuildable without loss.
- **When not to use**: when the provider is the only source and the raw event is not stored. Rebuilding there means reading the provider again, which is reconciliation, not replay.

## Not checked

- Martin Kleppmann, Designing Data-Intensive Applications (book, <https://dataintensive.net/>): the book page was not opened. The "Dual writes" and "Data derived from immutable facts" entries cite only articles by the author that were opened, and nothing here is attributed to the book.
