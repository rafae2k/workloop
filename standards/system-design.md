# System design

How the parts behave together under load, failure and growth. Most production incidents are here, not in a single function.

## Rules

1. **Start from the numbers.** Before choosing components, write down expected volume (requests per second, rows, payload size), latency target, and how bad stale or lost data is. A design without numbers cannot be judged.

2. **Know where each piece of data lives and who owns it.** One system of record per entity. Copies (caches, read models, search indexes, warehouses) say how stale they may be and how they are rebuilt.
   Why: Kleppmann, Designing Data-Intensive Applications [1].

3. **Every operation that can be retried is idempotent.** Networks fail after the work is done but before the answer arrives, so callers retry. Use idempotency keys, upserts, or "already done" checks so the second call has the same effect as the first [2][3].
   Enforced by: a test that runs the operation twice and compares the end state.

4. **Every remote call has a timeout, bounded retries with backoff and jitter, and a plan for when it keeps failing.** No call waits forever; retries stop; failure degrades the feature instead of the system [4][5].
   Enforced by: review; a test that forces the dependency to fail or hang.

5. **Writes that must reach another system go through an outbox or a durable queue**, not "write the database, then call the API" in one request. If the process dies between the two, one side is wrong forever [6].

6. **Protect yourself from load.** Bound queues and concurrency; reject or shed load early with a clear error rather than slowing everything down; prevent retry storms from turning a small failure into an outage [7][8].

7. **Prefer boring, managed technology.** Each new datastore, queue or runtime is something to run, monitor, back up and upgrade. Add one only for a need the existing ones cannot meet.

8. **Consistency is a product decision.** Say what users may see during a partial failure (a pending state, an old value) and design the states for it, instead of hoping writes are atomic across systems.

9. **Background work is observable and resumable.** Jobs record progress, can be re-run safely (rule 3), and alert when they stop. A scheduled job that silently stops is the most common invisible failure.

## For the design step

- State the load numbers and the latency and freshness targets the design meets.
- For each new flow, list: the system of record, every remote call with its timeout and retry policy, and what happens when each one fails.
- Name the idempotency mechanism of every operation that can be retried.

## Review questions

- What happens if this request is sent twice? If the process dies halfway?
- Which remote call has no timeout, unbounded retries, or no failure path?
- Does a database write followed by an external call lose the second if the process crashes in between?
- What grows without bound (a queue, a table, a cache, an in-memory list)?
- Which new component could be replaced by one the system already runs?

## Sources

1. Martin Kleppmann, Designing Data-Intensive Applications — https://dataintensive.net/
2. Brandur Leach, Designing robust and predictable APIs with idempotency (Stripe) — https://stripe.com/blog/idempotency
3. Malcolm Featonby, Making retries safe with idempotent APIs (AWS) — https://aws.amazon.com/builders-library/making-retries-safe-with-idempotent-APIs/
4. Marc Brooker, Timeouts, retries, and backoff with jitter (AWS) — https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/
5. Michael Nygard, Release It! (2nd ed.) — https://pragprog.com/titles/mnee2/release-it-second-edition/
6. Chris Richardson, Transactional outbox — https://microservices.io/patterns/data/transactional-outbox.html
7. Google SRE Book, Handling Overload — https://sre.google/sre-book/handling-overload/
8. Google SRE Book, Addressing Cascading Failures — https://sre.google/sre-book/addressing-cascading-failures/
