# AI Cost Guard

**A persistent, provider-independent spending guard for AI API integrations.**

Network timeouts can hide a charge. An automatic retry can incur a second charge. AI Cost Guard reserves a conservative cost estimate before a request, serializes budget decisions using SQLite, and refuses duplicate logical operations, including after a restart. Unknown outcomes keep their reservation until a trusted billing record resolves them.

Release candidate 0.1.0 · Node.js 24+ · no third-party runtime dependencies. The example uses a fake provider and requires no API key or internet connection.

## Quick start

Clone the repository or extract its source archive, then run:

```sh
npm test
npm run demo
```

For a real integration, use a persistent database file in a protected application directory. Using `:memory:` is only suitable for a demo or unit tests.

```js
import { CostGuard, GuardError } from './src/index.js';

const guard = new CostGuard({
  filename: 'ledger.sqlite',
  currency: 'USD',
  budgetMicros: 2_000_000 // 2 USD = 2,000,000 microunits
});

try {
  const response = await guard.run('opaque-logical-request-id', 200_000, async () => {
    // Replace this stub with one actual provider call.
    // Disable retries in the provider SDK; use provider-side idempotency if supported.
    return { value: 'simulated answer', costMicros: 12_500,
             receiptId: 'simulated-unique-billing-id' };
  });

  if (response.executed) console.log(response.value);
  else console.log('Already reserved or processed:', response.operation.state);
  console.log(guard.summary());
} catch (error) {
  if (error instanceof GuardError && error.code === 'BUDGET_EXCEEDED') {
    console.log('Request not started: no unreserved budget.');
  } else {
    // Do not resend a provider request on a timeout or unknown result.
    console.error('Operation needs inspection.');
  }
} finally {
  guard.close();
}
```

The same logical request must retain its **same opaque identifier and same maximum amount** across retries or restarts. A new identifier represents a new operation. Do not derive it from a prompt, identity, email, or other sensitive material.

## Lifecycle

| State | Cost counted | Duplicate behavior |
| --- | --- | --- |
| reserved | Maximum reserved | Suppressed |
| uncertain | Maximum reserved | Suppressed |
| settled | Actual known cost | Suppressed |
| not_charged | Zero, verified by authorized operator | Suppressed |

1. `reserve` executes in a short SQLite write transaction and commits before the caller starts the external request.
2. `run` invokes the caller's callback at most once for this key in this database.
3. A verified cost replaces its reservation. An exception or unknown cost retains the full reservation.
4. After a crash, an outstanding reservation is deliberately retained. An operator can call `markUncertain(key)` after determining that the original worker has stopped.
5. The operator must use an authoritative cost/receipt to call `settle(key, actualMicros, {receiptId})`. Do not guess missing costs or initiate a second external request to learn the first one's outcome.
6. Only when the provider confirms that the operation was **not charged and no longer in flight**, an authorized operator can call `confirmNotCharged(key, {confirmed:true})` on an uncertain operation. This does not allow the same logical key to execute again. If a later authoritative receipt proves that a previously confirmed non-charge was wrong, settle it with that unique receipt; the operation is flagged as correctedAfterRelease and the actual cost is counted. An authoritative receipt may also be attached later to an equal already-settled cost. Corrected charges cannot retroactively prevent external spending.

Costs use positive integer **microunits** for reservations and nonnegative integers for settlement (one currency unit = 1,000,000). Round the worst-case estimate conservatively upward before calling the guard. Use provider billing data to calculate actual cost; AI Cost Guard does not estimate token prices or convert currencies.

## API

| Method | Result |
| --- | --- |
| `new CostGuard({filename,budgetMicros,currency})` | Opens or initializes one durable ledger with immutable budget and currency |
| `reserve(key,maximumMicros)` | Atomic reservation; `created:false` for duplicates |
| `run(key,maximumMicros,callback)` | Reserves, executes the callback once if new, settles or retains reservation |
| `get(key)` | Operation metadata or null |
| `summary()` | Settled, reserved, available and over-budget microunits |
| `markUncertain(key)` | Marks a reserved operation uncertain without releasing funds |
| `settle(key,costMicros,{receiptId})` | Records authoritative cost; repeated equal settlement is idempotent |
| `confirmNotCharged(key,{confirmed:true})` | Explicit reconciliation to zero, after verified no-charge/no-in-flight |
| `close()` | Closes database connection |

## What it does not guarantee

- A provider can charge more than the maximum estimate, or bill outside this ledger. A real higher cost is recorded, not silently capped. Further new reservations are denied while the ledger is over budget.
- This is not a provider-side hard billing limit or distributed exactly-once protocol. The callback must initiate only one request and disable hidden SDK retries. Other apps using the same API key must use the same guard or have independent limits.
- It stores no prompts, response bodies, API keys, or error bodies. Raw operation and receipt identifiers are hashed. Hashing is not encryption or anonymization; use high-entropy identifiers. Do not store sensitive data in identifiers.
- Replies are intentionally not saved; callers implement their own authorized response store if necessary. A duplicate returns status, not the original AI reply.
- A local SQLite file is appropriate for processes sharing the same file on one host. Network filesystems, replicated/distributed databases, automated monthly resets, automatic billing integrations and multi-tenant infrastructure are not supported in v0.1.
- Unresolved operations require manual reconciliation. Never automatically release them on a timeout.
- The package is a local release candidate. Do not claim production certification or user adoption based on tests alone.

[Russian documentation](README.ru.md) · [Design](docs/design.md) · [Security notes](SECURITY.md) · [Changelog](CHANGELOG.md)

## Development

```sh
npm test
npm run demo
npm pack --dry-run --ignore-scripts
```

The test suite uses synthetic charges and includes races between independent worker connections, persistence, duplicate calls, budget enforcement, uncertain outcomes and receipt conflicts. No real API requests are made.

## Release status

Version 0.1.0 is licensed under [MIT](LICENSE). It is distributed from this source repository; it has not been published to the npm registry.
