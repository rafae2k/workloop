# js-bugfix

A tiny cart module with a bug, and a three-step bugfix process. The fastest way to see workloop work.

`cartTotal([{ priceCents: 250 }])` returns `NaN`: an item without `qty` should count as 1. The existing
tests pass, so nothing catches it yet.

## Try it

```bash
git clone https://github.com/rafae2k/workloop
cp -R workloop/examples/js-bugfix /tmp/cart && cd /tmp/cart
git init -q && git add -A && git commit -qm "cart module"
```

Set the two `model:` lines in `workloop.yaml` to a model from `pi --list-models`, commit, and start Pi:

```bash
git commit -qam "use my model"
pi
```

```text
> cartTotal returns NaN when an item has no qty. No qty means 1. Fix it.
```

About a minute later the run pauses at the review. Pick _"Approve and finish"_ in the choices. The fix is
then one commit on `workloop/<run>`:

```bash
git log --oneline --all
git show --stat workloop/<run>
```

## The process

| Step        | Agent    | Done when                                                              |
| ----------- | -------- | ---------------------------------------------------------------------- |
| `reproduce` | builder  | the test the agent wrote **fails** (not committed yet)                 |
| `fix`       | builder  | that test passes, `npm test` passes, no assertion removed, ≤ 100 lines |
| `review`    | reviewer | findings with a failing command go back to `fix`; then you approve     |
