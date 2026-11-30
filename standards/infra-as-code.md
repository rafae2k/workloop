# Infrastructure as code

The plan is the test. A one-line edit can replace a server or delete a network; only the plan shows it.

## Rules

1. **The plan changes exactly what the design declared.** The design lists every resource the plan will create, update, delete or replace, by address. Any other change, and any replace or delete not listed, fails.
   Enforced by: a check that reads the plan as JSON and compares it with the design's list.

2. **Renames and moves use `moved` blocks (or `state mv` in a reviewed step), never delete-and-create.** Changing a resource's name or module path otherwise destroys and recreates it [1].

3. **Agents never apply.** They read state and run plans with read-only credentials; a human applies the reviewed plan. After apply, a new plan must be empty (no drift).

4. **State is remote, locked and backed up.** Local state on one machine means one disk failure loses control of the infrastructure [2].

5. **Nothing is open to the internet unless it is the product.** No ingress from 0.0.0.0/0 or ::/0 on management ports; services go through a proxy, tunnel or load balancer.
   Enforced by: a plan check or a scanner (trivy, tflint) that fails on open ingress [4][5].

6. **Pin versions.** Providers, modules and container images use fixed versions (never `latest`); upgrades are their own reviewed change.

7. **Secrets never enter code, state outputs or plan files you keep.** Plans and state can contain secrets: keep them out of git and out of logs.

8. **Every stateful resource has a restore path that has been tested**: databases, volumes, buckets. Prefer update in place over replace for anything with data.

9. **Services are born observable**: a health check, logs and an alert ship with the service, not later (see reliability).

10. **Follow the language's style**: formatted (`fmt`), validated, resources named for what they are, variables typed and described [3].

## For the design step

- `changes`: every resource address and its action (create, update, delete, replace). Explain every replace and delete.
- For each stateful resource touched: how its data survives, and how it is restored.

## Review questions

- Does the plan replace or delete anything with data? Was it declared and justified?
- Is a rename done with a `moved` block?
- Does any rule open ingress from anywhere, or any image use an unpinned tag?
- Does a new service have a health check, backup and alert?
- Could any secret end up in git, a plan file, an output or a log?

## Sources

1. OpenTofu, Refactoring (moved blocks) — https://opentofu.org/docs/language/modules/develop/refactoring/
2. OpenTofu, Remote State — https://opentofu.org/docs/language/state/remote/
3. HashiCorp, Terraform Style Guide — https://developer.hashicorp.com/terraform/language/style
4. Trivy (IaC misconfiguration scanning) — https://trivy.dev/
5. TFLint — https://github.com/terraform-linters/tflint
6. Google SRE Book, Data Integrity — https://sre.google/sre-book/data-integrity/
