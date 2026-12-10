# Delivery

This file helps with decisions about batch size, integration, review speed, scope cutting and how to release changes safely.

## Working in small batches

- **Source**: DORA, "Working in small batches", <https://dora.dev/capabilities/working-in-small-batches/>, checked on 2026-12-10.
- **What it teaches**: Breaking work into independent, short units shortens the feedback loop and makes problems easier to find and fix. It helps avoid the sunk-cost fallacy. The page states that small batches also contain the instability that AI adoption brings.
- **When to use**: When planning any iteration or task, especially when agents generate a lot of code at a time.
- **When not to use**: When a slice leaves the system incoherent (a migration and code that only work together). Then the slice needs compatibility in both directions (our conclusion).

## Trunk-based development: integrate in hours, not weeks

- **Source**: DORA, "Trunk-based development", <https://dora.dev/capabilities/trunk-based-development/>, checked on 2026-12-10.
- **What it teaches**: The developer splits work into small batches and integrates into the trunk at least once a day, with branches that live a few hours. Long branches cause large merges, stabilization and code freezes. If CI breaks, whoever broke it fixes it at once or reverts within minutes.
- **When to use**: When deciding how long a branch may live and what to do when the main branch is red.
- **When not to use**: The page describes pushing directly to the trunk. If you integrate through pull requests, that still works; what carries over is the batch size and the rule of fixing or reverting quickly.

## Fast automated tests

- **Source**: DORA, "Test automation", <https://dora.dev/capabilities/test-automation/>, checked on 2026-12-10.
- **What it teaches**: Quality comes from fast feedback from tests across the whole cycle, with fast and reliable automated suites inside the delivery pipeline. The page recommends keeping the suite fast: feedback in under ten minutes, on the local machine and in CI.
- **When to use**: When changing the gate, test routing or timeouts, as a yardstick for what is acceptable.
- **When not to use**: As a reason to cut tests. The yardstick is feedback time, not the number of cases.

## Small and complete pull requests

- **Source**: Google, "Small CLs", eng-practices, <https://google.github.io/eng-practices/review/developer/small-cls.html>, checked on 2026-12-10.
- **What it teaches**: The right change is one thing, with its tests, and everything the reviewer needs to understand it is in it. It is reviewed faster, reviewed better and reverted with less pain. As a rule of thumb the page cites about 100 lines as reasonable and 1000 as too large, but the limit is the reviewer's. A very small change is also bad if it hides the usage: a new API comes with a use of it in the same change.
- **When to use**: When slicing work and when deciding whether to ask for a pull request to be split.
- **When not to use**: Google's numbers as a hard rule. Your own ceiling may differ and measure something else.

## Fast review

- **Source**: Google, "Speed of Code Reviews", eng-practices, <https://google.github.io/eng-practices/review/reviewer/speed.html>, checked on 2026-12-10.
- **What it teaches**: Slow review lowers team velocity and code quality, because it adds pressure to accept worse code. The ceiling is one business day to respond, and a fast response matters more than finishing the review quickly. Someone in the middle of focused work is not interrupted.
- **When to use**: When agreeing how long a second developer or an independent review may take.
- **When not to use**: To skip review on risky changes. The page is about response time, not depth.

## Appetite: the budget comes before the design

- **Source**: Ryan Singer, _Shape Up_, ch. 3 "Set Boundaries", <https://basecamp.com/shapeup/1.2-chapter-03>, checked on 2026-12-10.
- **What it teaches**: The appetite is how much time and attention the idea deserves, set before the design. An estimate starts from the design and ends in a number; an appetite starts from a number and ends in a design. Fixed time, variable scope.
- **When to use**: At the start of any iteration, before discussing the solution, and to decide whether something is a task or a larger piece of work.
- **When not to use**: The book's six-week cycles and team size. Only the budget before the design carries over (our opinion).

## Scope hammering: cutting scope is not lowering quality

- **Source**: Ryan Singer, _Shape Up_, ch. 14 "Decide When to Stop", <https://basecamp.com/shapeup/3.5-chapter-14>, checked on 2026-12-10.
- **What it teaches**: Scope grows on its own, so the team gets the tool and the authority to cut it at any time. Each new item goes through questions (can we ship without it? how many customers hit this case?). What is left is split into must-have and nice-to-have, and the nice-to-have is marked with a tilde (~): do it if time remains, cut it if not.
- **When to use**: During execution, when finding an edge case or cleanup along the way.
- **When not to use**: To cut tests or the proof of an invariant. That is not nice-to-have.

## Feature flags with gradual rollout

- **Source**: Anthony Cameron, "Using Betas to Deploy New Features Safely", Shopify Engineering, 2021-02-12, <https://shopify.engineering/using-betas-to-deploy-new-features-safely>, checked on 2026-12-10.
- **What it teaches**: The flag separates deploy from activation, reduces the blast radius of an error (rollout by percentage or by customer) and gives instant rollback. It warns that data written by the new path may not roll back, that tests may cover only the old path, and that changing the rollout should be treated and announced like a deploy.
- **When to use**: A change that touches a supplier or customer data and needs to be turned on for a few before everyone.
- **When not to use**: As a switch that stays forever. A flag needs an owner and an end date.

## Canary and ownership by the person who ships

- **Source**: Kate Neely and others, "Software Release Culture at Shopify", Shopify Engineering, 2020-04-15, <https://shopify.engineering/software-release-culture-shopify>, checked on 2026-12-10.
- **What it teaches**: After merge the code goes to a canary that receives 5% of traffic, and with no alert from the automated analysis it proceeds to production. The author owns the whole release, with no release manager and no release window. There is a single emergency path (`/shipit --emergency`) for a fix or a rollback.
- **When to use**: When discussing how to reduce the risk of a manual deploy.
- **When not to use**: A canary only helps if a metric can decide on its own. Without one it is just a delay (our reading of the text).

## Not checked

- DORA, "Continuous delivery": opened and read the start, but not cited.
- Google eng-practices, "What to look for in a code review" and "The Standard of Code Review": read the start of the first, not cited.
- Shopify, "Successfully Merging the Work of 1000+ Developers": not opened.
- _Shape Up_: only chapters 3 and 14 and parts of 12 and 5; the rest of the book was not read.
- A sentence from a 2018 Shopify post about not using a canary appeared only as a search snippet, without opening the page; not used.
