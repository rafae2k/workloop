# Certification

Every run writes `events.jsonl`: each event carries the hash of the one before it. When the run finishes,
`certify` checks the run from that log alone, without trusting the run's state file, and writes
`certificate.json`.

## What it checks

| Check                             | Meaning                                                                                                                                                                      |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| event log intact                  | No event was edited, removed or reordered since it was written                                                                                                               |
| same process file                 | The process file today has the hash recorded when the run started                                                                                                            |
| process steps unchanged           | The steps the run followed are the ones in that file                                                                                                                         |
| followed the process              | Every step ran in order, passed its checks, and got approval where required. With `reviewEach`, each unit has a clean slice review of its final tree (a kept unit is exempt) |
| budget respected                  | Within the configured limits; calls to consulted agents and slice reviewers count                                                                                            |
| final checks passed on final tree | The last full verification passed on the finished tree                                                                                                                       |
| final.patch matches the log       | The patch is the one recorded at the end of the run                                                                                                                          |
| patch rebuilds the verified tree  | Applying the patch to the start commit gives exactly the verified tree                                                                                                       |
| branch holds the verified tree    | `workloop/<run>` still points at the verified commit                                                                                                                         |

A run passes only when every line passes: `CERTIFIED`. Change the branch after the run and the last line
reports it moved.

## What it does not prove

- **That the result is right.** It proves the process ran as written. A weak check certifies a weak
  result. In one of our test runs, mocked tests certified a wrong tax calculation; it was caught only
  after the builder was told to observe the real service.
- **That no one tampered.** The log is tamper-evident, not tamper-proof. Someone with access to the files
  can rewrite the whole chain. Keep the record somewhere you trust if that matters.
- **Who approved.** Approvals are recorded with their channel (the Pi dialog or the CLI), not with an
  authenticated identity.
- **Isolation.** workloop is not a sandbox. Agents and checks run as you, with your permissions. It blocks
  the obvious mistakes (touching your checkout, committing, pushing, approving), not a determined process.

## Cost

Token counts and costs come from Pi's model catalog. They are estimates. Subscription providers report
$0, so a `costUsd` budget cannot limit them; use `agentCalls`, `tokens` or `minutes` instead.
