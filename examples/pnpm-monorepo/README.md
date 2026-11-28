# pnpm-monorepo

A process for a large TypeScript monorepo, written for one in daily use. It shows how to handle what
large repositories usually have:

- **A slow suite with known failures.** Checks run the tests related to the change
  (`vitest run --changed HEAD`) instead of the full suite, which would fail at the starting commit and
  block every run.
- **Git hooks.** The repo's pre-commit and commit-msg hooks run on every workloop commit, so builders
  write Conventional Commit subjects.
- **Hooks that only allow worktrees inside the repo.** `workspace.worktreeDir: .claude/worktrees`.
- **Three processes**: `dev` (research, design, build per task, review), `bugfix` and `test-coverage`.
