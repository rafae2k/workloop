# API design

An API is a promise to code you do not control. Every observable behavior will be depended on, so decide what you promise.

## Rules

1. **Everything observable becomes a contract.** Field order, error text, timing, defaults: someone will rely on it. Document what is guaranteed and keep the rest out of reach.
   Why: Hyrum's Law [1].

2. **Change compatibly, or version.** Adding an optional field or a new endpoint is safe. Removing or renaming a field, changing a type or meaning, adding a required input, or tightening validation breaks clients. Breaking changes go behind a new version, with the old one kept until its callers are gone [2][3].
   Enforced by: a schema diff check (OpenAPI, protobuf, GraphQL) that fails on breaking changes.

3. **Resources and names follow one convention across the API.** Nouns for resources, standard methods (list, get, create, update, delete) before custom ones, consistent casing, plural collections, the same name for the same concept everywhere [4][5].

4. **Errors are structured and actionable.** A machine-readable type or code, a human message, the field that caused it, and the right status code. Use one error format for the whole API, e.g. RFC 9457 Problem Details [6]. Never leak stack traces or internal identifiers.

5. **Lists are paginated from day one.** Cursor-based for data that changes; a maximum page size; a stable sort. Adding pagination later is a breaking change.

6. **Mutations that can be retried accept an idempotency key** (see system-design) [7].

7. **Validate input completely at the edge** and reject unknown or malformed fields with a clear error, rather than ignoring them (see code-design: parse at the boundary).

8. **Time is UTC in ISO 8601 with offset; money is an integer of minor units plus a currency; IDs are opaque strings.** These three choices prevent most cross-system data bugs.

9. **Events are APIs too.** Published events and webhooks have a schema, a version, an ID for de-duplication, and the same compatibility rules [5].

## For the design step

- For each endpoint or event: its contract (inputs, outputs, errors), whether it is a breaking change, and its idempotency.
- If anything breaks compatibility, the migration plan for existing clients.

## Review questions

- Does this change remove, rename or retype anything a client can see? Is it versioned?
- Is there a new list endpoint without pagination or a maximum page size?
- Are errors in the API's standard format, with a code a client can branch on?
- Can a retried create or payment call do the work twice?
- Are time, money and IDs in the formats of rule 8?

## Sources

1. Hyrum Wright, Hyrum's Law — https://www.hyrumslaw.com/
2. Brandur Leach, APIs as infrastructure: future-proofing Stripe with versioning — https://stripe.com/blog/api-versioning
3. Microsoft REST API Guidelines — https://github.com/microsoft/api-guidelines
4. Google API Improvement Proposals (AIPs) — https://google.aip.dev/
5. Zalando RESTful API and Event Guidelines — https://opensource.zalando.com/restful-api-guidelines/
6. RFC 9457, Problem Details for HTTP APIs — https://www.rfc-editor.org/rfc/rfc9457
7. Brandur Leach, Designing robust and predictable APIs with idempotency — https://stripe.com/blog/idempotency
