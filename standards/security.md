# Security

Most vulnerabilities are ordinary code mistakes at trust boundaries. Assume every input is hostile and every secret will leak if it can.

## Rules

1. **No secrets in code, logs, URLs, error messages or prompts.** Secrets come from the environment or a secret store, are validated at startup, and are never printed.
   Enforced by: a secret scanner on the diff (gitleaks, trivy) [5].

2. **Authorize every request on the server, per object.** Check that this user may do this action on this record, every time, not only that they are logged in. Broken access control is A01, the top risk, in the OWASP Top 10:2025 [1].
   Enforced by: a test per endpoint that another user's ID is refused.

3. **Never build queries, commands or markup by concatenating input.** Parameterized queries, argument arrays for processes, templating that escapes by default. Same for paths: resolve and check they stay inside the allowed directory [1][3].

4. **Parse and bound all input at the edge** (see code-design): type, length, range, format, and allowed values. Reject what does not match.

5. **Least privilege.** Each service, job, token and agent gets only the permissions it needs. Read-only credentials for anything that only reads.

6. **Dependencies are pinned and scanned.** Lock files committed; known-vulnerable versions fail the build; new dependencies are justified [4].

7. **Sensitive data is minimized.** Collect only what is needed, mask it in logs, encrypt it at rest and in transit, and know where every copy is.

8. **LLM output and retrieved content are untrusted input.** Do not let model output reach queries, shell commands, file paths or HTML unparsed. Content an agent reads (web pages, issues, documents) may contain instructions; it does not get the authority of the user [6].

9. **Security decisions follow a standard.** Use the OWASP ASVS level that fits the system as the checklist for authentication, sessions, access control and cryptography; do not invent crypto or auth [2].

## For the design step

- Name the trust boundaries the change crosses and who may do each new action.
- List new secrets and where they come from; new dependencies and why.

## Review questions

- Can a user reach another user's record by changing an ID?
- Is any input concatenated into SQL, a shell command, a path, or HTML?
- Does any secret or personal data reach a log, an error, a URL or the repository?
- Does a new token or service account have more permission than it uses?
- Does model or fetched content flow into a command, query or file path without parsing?

## Sources

1. OWASP Top 10:2025, A01 Broken Access Control — https://top10.owasp.org/2025/A01_2025-Broken_Access_Control/
2. OWASP Application Security Verification Standard (ASVS) — https://owasp.org/www-project-application-security-verification-standard/
3. OWASP Cheat Sheet Series — https://cheatsheetseries.owasp.org/
4. SLSA, Supply-chain Levels for Software Artifacts — https://slsa.dev/
5. Gitleaks — https://github.com/gitleaks/gitleaks · Trivy — https://trivy.dev/
6. OWASP Top 10 for LLM Applications — https://genai.owasp.org/llm-top-10/
