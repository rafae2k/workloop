# Reliability and observability

A change is done when you can tell, in production, whether it works. If it breaks at 3 a.m., the logs and alerts should say what and where without a debugger.

## Rules

1. **One wide, structured event per unit of work.** For each request or job, emit one log line (or span) with everything about it: route, user or tenant ID, inputs that matter, outcome, error, duration, and the IDs of related records. Key-value, not prose. Query those instead of grepping scattered lines [1].

2. **Every log of a failure carries the cause and the context.** The error type, message, the operation, and the IDs needed to find the record. "Something went wrong" is not a log.

3. **Trace across boundaries.** Propagate a request or trace ID through calls, queues and jobs so one user action can be followed end to end. OpenTelemetry is the standard [2].

4. **Define what "working" means as an SLO** for user-facing paths (e.g. 99.5% of checkouts succeed within 2 s over 30 days) and alert on burning it, not on every error or CPU spike [3].

5. **Alerts are actionable.** Each one says what is broken for users and links to what to do. An alert nobody acts on is deleted or fixed.

6. **Fail fast and degrade.** Timeouts on every call, circuit breakers on dependencies that fail repeatedly, and a degraded answer (cached, partial, "try again later") instead of a hung request [4][5].

7. **Health checks test what matters.** Liveness says the process runs; readiness says it can serve (its database and critical dependencies answer). A service is deployed with both.

8. **Backups are proven by restores.** Restore regularly into a throwaway environment and check the data. An untested backup does not count [6].

9. **Incidents end in a blameless review with actions**: what happened, why the system allowed it, and the check, alert or test that prevents it next time [7].

## For the design step

- For each new flow: the wide event it emits (fields), the trace propagation, and the health and alert that would catch it failing.
- For each new dependency: its timeout, retry and degradation behavior.

## Review questions

- If this fails in production, which log line or trace tells you why, and does it have the record IDs?
- Is any error logged without its cause, or logged and then ignored?
- Is there a new remote call without a timeout or a degradation path?
- Does a new service or job have a health check and an alert when it stops?
- Does anything log secrets or personal data?

## Sources

1. Brandur Leach, Fast and flexible observability with canonical log lines (Stripe) — https://stripe.com/blog/canonical-log-lines
2. OpenTelemetry documentation — https://opentelemetry.io/docs/
3. Google SRE Book, Service Level Objectives — https://sre.google/sre-book/service-level-objectives/
4. Martin Fowler, Circuit Breaker — https://martinfowler.com/bliki/CircuitBreaker.html
5. Michael Nygard, Release It! (2nd ed.) — https://pragprog.com/titles/mnee2/release-it-second-edition/
6. Google SRE Book, Data Integrity — https://sre.google/sre-book/data-integrity/
7. Google SRE Book, Postmortem Culture — https://sre.google/sre-book/postmortem-culture/
