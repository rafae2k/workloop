# Security

This file helps with decisions about object-level authorization, secrets, logging and agent tools (MCP).

## Object-level authorization (BOLA)

- **Source**: OWASP API Security Project, "API1:2023 Broken Object Level Authorization", <https://owasp.org/API-Security/editions/2023/en/0xa1-broken-object-level-authorization/>, checked on 2026-12-10.
- **What it teaches**: Every endpoint that receives an object id and acts on it must check that the caller may act on that object. Comparing the session user id with the parameter covers only part of the cases. The flaw is at the object: the user has the right to the endpoint but swaps the id.
- **When to use**: In every route, tool and entrypoint that receives the id of an order, subscription, customer, address or any other object.
- **When not to use**: Do not confuse it with missing function permission (BFLA), which is a different problem: who may call the endpoint.

## IDOR: a hard-to-guess id is not access control

- **Source**: OWASP Cheat Sheet Series, "Insecure Direct Object Reference Prevention", <https://cheatsheetseries.owasp.org/cheatsheets/Insecure_Direct_Object_Reference_Prevention_Cheat_Sheet.html>, checked on 2026-12-10.
- **What it teaches**: IDOR is object + reference + missing check. The id can be in the URL, in the body or be a file name. A complex id (GUID) does not remove the need for the check. To test, create user A and user B, each with objects, and try to access B's objects while authenticated as A.
- **When to use**: When writing the authorization test for any new route or tool.
- **When not to use**: The text assumes end users. For internal staff tools, the equivalent question is "does this object belong to the customer given", as in the previous entry.

## Object properties: do not return or accept more than needed

- **Source**: OWASP API Security Project, "API3:2023 Broken Object Property Level Authorization", <https://owasp.org/API-Security/editions/2023/en/0xa3-broken-object-property-level-authorization/>, checked on 2026-12-10.
- **What it teaches**: An API is vulnerable when it returns a sensitive property the user should not read, or lets the user change a property they should not (the old mass assignment). One of the examples adds a price field to the body of a legitimate approval.
- **When to use**: In responses of entrypoints that serve a back office and a customer portal, and in every body that becomes a write.
- **When not to use**: Strict schemas (rejecting unknown fields) on third-party webhook input, which may add fields: it would reject a valid payload (our conclusion).

## Secrets: one place, least privilege, rotation

- **Source**: OWASP Cheat Sheet Series, "Secrets Management", <https://cheatsheetseries.owasp.org/cheatsheets/Secrets_Management_Cheat_Sheet.html>, checked on 2026-12-10.
- **What it teaches**: Centralize storage, grant access with least privilege, separate who administers from who consumes, and automate delivery and rotation, instead of leaving secrets in code and configuration files. Dynamic, short-lived secrets reduce the damage of a leak.
- **When to use**: When creating a new binding or secret, and when reviewing who can read local environment files and the platform's secret store.
- **When not to use**: The page covers vaults and dynamic secrets at scale. If you already have one secret store, what carries over is the rule of not keeping secrets anywhere else.

## What never goes into the log

- **Source**: OWASP Cheat Sheet Series, "Logging", section "Data to exclude", <https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html>, checked on 2026-12-10.
- **What it teaches**: Some data should not go straight into the log: access tokens, session values, passwords, keys, connection strings and sensitive personal data. It should be removed, masked, hashed or encrypted before writing.
- **When to use**: When adding a new log, an external call record or an error response.
- **When not to use**: It does not replace central masking. Masking should live in one place, not in each adapter.

## Prompt injection: third-party text becomes instructions

- **Source**: OWASP Gen AI Security Project, "LLM01:2025 Prompt Injection", <https://genai.owasp.org/llmrisk/llm01-prompt-injection/>, checked on 2026-12-10.
- **What it teaches**: Input can change the model's behavior, even when invisible to humans. In indirect injection, the instruction comes from external content (a site, a file). The impact depends on the business context and on how much agency the architecture gave the model.
- **When to use**: If a read tool exposed to the model returns text written by customers or suppliers, that text reaches the model as input. What to do with it is a design decision.
- **When not to use**: As a substitute for limiting agency (next entry). The page says RAG and fine-tuning do not fully solve injection.

## Excessive agency: what the tool can do on its own

- **Source**: OWASP Gen AI Security Project, "LLM06:2025 Excessive Agency", <https://genai.owasp.org/llmrisk/llm062025-excessive-agency/>, checked on 2026-12-10.
- **What it teaches**: The damage comes from too much function, permission or autonomy, whether the trigger is hallucination or injection. The prevention list: fewer extensions and fewer functions, nothing open-ended like "run a command", minimum permissions, human approval for high-impact actions, and authorization in the downstream system (complete mediation) instead of trusting the model. Logging and rate limiting only reduce the damage.
- **When to use**: When creating or changing an agent tool, especially one that writes.
- **When not to use**: The text also covers execution in the end user's context. Check how identity is delegated before assuming that part applies.

## Not checked

- OWASP Top 10 (web) and the other entries of the API Top 10 and the LLM Top 10: not opened.
- LLM01: read the definition, types and impacts, but not the prevention section.
- Secrets cheat sheet: read the introduction and the start of section 2, not the following sections (rotation, auditing, CI).
- Logging cheat sheet: read the introduction and the data-to-exclude section.
- IDOR and BOLA: read the start of each page, without the end (how to prevent).
