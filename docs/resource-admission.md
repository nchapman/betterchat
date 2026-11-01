# PDF and vision admission

Authenticated PDF exports and vision preparation now have independent,
process-local per-account budgets:

- One in-flight operation per account per resource type.
- At most 12 admitted starts in a rolling 60 seconds, using a monotonic clock.
- At most 4,096 tracked identities per budget. Only inactive identities with
  expired debt are removed; capacity pressure cannot evict live work or erase
  another account's rate debt.
- The existing two-child global limit per renderer/normalizer remains. One
  account cannot occupy both child slots of a resource type. There is no waiting
  queue or guarantee of immediate capacity when other accounts are active.

Vision acquires admission before asynchronous model discovery. Failures during
preparation consume an admitted attempt, but busy same-account rejections do not.
Request and child lifetimes hold separate lease references: abort/error can reject
an HTTP operation before process teardown, but the account slot stays occupied
until the child's **close** event. No-child failures release the request reference.
Standalone internal verification scripts may omit authenticated ownership; public
routes always supply the authenticated account.

Cheap conversation revision, running/storage state, command/message capacity, and
edit/retry eligibility checks happen before discovery, file hashing, or decoding.
Final acceptance repeats readiness checks after asynchronous preparation.
Accepted request-ID replay stays first and does not consume fresh admission or
repeat file/provider work, including after original deletion or capability changes.

429 responses include actionable messages and `Retry-After`: one second for an
active account, remaining rounded-up rate-window seconds, or 60 seconds when the
identity table is full. PDF admission failures preserve the `PDF_EXPORT_FAILED`
contract; the existing global PDF busy header remains two seconds. Cancellation
and global worker deadlines/input/output/V8 limits are unchanged.

## Evidence

```sh
mise exec -- pnpm check
mise exec -- pnpm exec vitest run src/server/services/resource-admission.test.ts \
  src/server/services/pdf-export.test.ts src/server/services/vision-normalizer.test.ts \
  src/server/chat/history.test.ts src/server/chat/vision-routes.test.ts
```

Tests cover rolling-window refill, bounded identity debt, actor independence,
reference-counted cleanup, real cancelled-child lease retention, real parallel
PDF generation by different accounts, same-account rejection, and independent
HTTP model discovery for different accounts. Stale/invalid-retry image requests
cause no HTTP discovery; revision and connection changes during held discovery
still reject before acceptance. Existing replay-after-deletion/capability-change
coverage remains passing.

The authenticated HTTP PDF regression first failed with `CHAT_ERROR` and missing
retry headers. It now verifies `PDF_EXPORT_FAILED`, retry guidance, real PDF bytes
for another account, and 12-start rate exhaustion. The HTTP busy case pre-acquires
an account lease deterministically; separate actual-child tests verify lifetime
and concurrency rather than relying on worker-start timing.

Review suggestions about this HTTP contract were fixed. Degraded model discovery
still reports unverified image capability rather than a distinct outage; it fails
closed and is documented in `vision.md`. Unrelated history-capacity test polish is
not part of this change.

These controls are **not** native RSS/OS isolation, distributed quotas, a global
HTTP request-rate limiter, or complete fair scheduling. Process restart clears
budgets. Authentication/endpoint policy, operator sandbox/reverse-proxy limits,
archive/import admission, and the remaining security acceptance gates still apply.
