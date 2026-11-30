# Data changes

Schema changes and data migrations are where a correct code change still breaks production: old code and new code run at the same time, and data outlives both.

## Rules

1. **Expand, migrate, contract.** Add the new column, table or field next to the old one (expand). Write to both and backfill (migrate). Switch reads. Remove the old one in a later release (contract). Each step is deployable and reversible on its own [1][2].

2. **Every migration works with the code before and after it.** During a deploy, old and new code run together. A migration that renames or drops something the old code uses breaks the running version.

3. **Backfills are jobs, not migrations.** Run them in batches, resumable from where they stopped, idempotent, throttled, with progress you can see. Never one statement that locks a large table [3].

4. **Verify the migrated data, don't assume it.** Before switching reads, compare old and new (counts, sums, a sample of rows) and record the result. Dual-read and compare where the risk is high [3].

5. **Destructive changes need a way back.** Before dropping or overwriting data, have a backup you have restored from, or keep the old data until the new path has run in production for a while.
   Why: a backup that has never been restored is not a backup [4].

6. **Constraints live in the database too.** NOT NULL, foreign keys, unique indexes and checks catch the bugs application code misses. Add them with the expand/contract steps (add as not-validated, backfill, validate).

7. **Migrations are versioned, ordered and in the repository**, applied by a tool, never by hand in a console. The schema in production can always be rebuilt from the repository [1].

## For the design step

- For each schema change: the expand, migrate and contract steps as separate tasks, and which release each ships in.
- For each backfill: batch size, how it resumes, and the query that verifies it.

## Review questions

- Would the currently deployed code still work after this migration runs?
- Does any statement lock or rewrite a large table in one go?
- Is a drop, rename or type change done in place instead of expand/contract?
- How is the migrated data checked before reads switch to it?
- If this goes wrong, what restores the data, and has that restore been tried?

## Sources

1. Pramod Sadalage, Martin Fowler, Evolutionary Database Design — https://martinfowler.com/articles/evodb.html
2. Danilo Sato, Parallel Change — https://martinfowler.com/bliki/ParallelChange.html
3. Jacqueline Xu, Online migrations at scale (Stripe) — https://stripe.com/blog/online-migrations
4. Google SRE Book, Data Integrity — https://sre.google/sre-book/data-integrity/
