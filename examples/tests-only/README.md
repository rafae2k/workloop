# tests-only

Add tests to existing code without touching the code itself, and prove it.

The `allowed-paths` check fails any attempt that changes a file other than `*.test.ts` and `*.test.js`, so the certified
result contains test files only. The reviewer's job is to find tests that would pass even if the code
were broken, and prove it with a command.

Use it as `workloop.yaml` in a repository that uses vitest, or swap `related-tests` for your runner
(`jest --findRelatedTests`, `pytest`, …). Then ask Pi: _"write tests for src/pricing.ts"_.
