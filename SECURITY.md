# Security

This release candidate is local-only and not a production security certification. Never include API keys, tokens, customer records, prompts, database files or generated responses in issue reports. Use synthetic data for reproduction.

Use GitHub private vulnerability reporting for responsible disclosure if enabled. Otherwise, open a minimal issue requesting a private channel without including vulnerability details. Do not post exploit details publicly before an agreed remediation.

Use supported Node.js releases, a trusted local filesystem and a dedicated protected SQLite directory. The caller implements authentication and authorization for the reconciliation methods. Never expose them directly to untrusted users or to model-generated instructions.

Unknown outcomes must be retained for later billing reconciliation. An operator should confirm no charge only from authoritative evidence and after verifying no external request is still in flight. Idempotency is local to the same ledger and does not guarantee provider-side exactly-once behavior.
