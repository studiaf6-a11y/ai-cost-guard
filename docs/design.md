# Design and threat model

This is a new domain-independent implementation of concepts previously exercised in AI integrations: conservative reservations, audit of ambiguous charges and durable operation state. It contains no customer site code, deployment configuration, prompts, financial records or credentials.

## Invariants

- The SQLite ledger is the authoritative admission-control decision for its configured currency and budget; reservation is committed before the provider call starts.
- BEGIN IMMEDIATE serializes admission and settlement across connections to the same local database. No external operation executes within the SQLite transaction.
- Settled costs plus unresolved reservations participate in admission.
- A logical identifier is permanent; it never becomes a new request again. Reusing an identifier with a different maximum is rejected.
- Unknown and interrupted requests remain reserved. Recovery is a read of provider billing evidence, never automatic re-execution.
- A provider receipt may belong to one ledger operation only, regardless of retries.
- Costs include actual known overruns. No artificial cap on a settled charge.

## Deployment boundaries

One local database per currency and budget scope. Use a protected directory and secure backups. Protect and restrict the application API that invokes administrative functions. Keep the database across process restarts. Never delete or restore a stale ledger to obtain additional spend capacity; reconcile outstanding requests from provider receipts before disaster recovery. Concurrency guarantees depend on SQLite's supported locking and durable filesystem semantics. Network filesystems and multi-host deployments are outside the supported scope. No third-party dependencies and no outbound connections in the library.

The provider adapter must ensure that its one callback performs only one paid logical operation. SDK retries, fan-out calls and separate billing paths require explicit accounting; do not assume the callback is atomic with the provider. Use native provider-side idempotency if available. The tool intentionally does not store generated content or provide a response cache.

The database contains hashes of identifiers, amounts, timestamps and states. Protect the file and SQLite journals, including backups. No prompt or raw API response is accepted for storage. Hashes of low-entropy identifiers remain guessable; pass random opaque IDs.

An operator must not change an active reservation's state based on elapsed time. Only after establishing the original process is no longer calling the provider, investigate a reserved operation. A non-charge confirmation is an explicit administrative assertion; misuse can permit overspending. Treat settlement evidence as trusted, not model-generated. Receipt identifiers must be unique within the entire ledger (namespace them by provider if needed). Disputed or invalid evidence remains unresolved and reserved. An authoritative unique late receipt can correct an erroneous not-charged assertion, records the actual cost and flags correctedAfterRelease; it cannot undo the intervening reservations. A previously settled cost can acquire a late receipt if the cost matches and the receipt is not already assigned.

## Out-of-scope
Provider pricing, billing APIs, currency changes, automatic expiry, distributed worker orchestration, quota rotation, persistent response bodies, cost prediction, customer data and production deployment.
