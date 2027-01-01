import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';

export class GuardError extends Error {
  constructor(code, message) { super(message); this.name = 'GuardError'; this.code = code; }
}
const fail = (code, message) => { throw new GuardError(code, message); };
const hash = value => createHash('sha256').update(value, 'utf8').digest('hex');
const digest = value => {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512 || !value.trim())
    fail('INVALID_KEY', 'Use a nonempty opaque identifier of at most 512 characters');
  return hash(value);
};
function amount(value, min = 0) {
  if (!Number.isSafeInteger(value) || value < min)
    fail('INVALID_AMOUNT', 'Amounts must be safe integer microunits');
  return value;
}
const publicRow = row => row ? Object.freeze({
  state: row.state, maximumMicros: row.maximum, actualMicros: row.actual,
  createdAt: row.created, updatedAt: row.updated,
  correctedAfterRelease: row.corrected_after_release === 1,
}) : null;
const safeNumber = n => {
  if (n > BigInt(Number.MAX_SAFE_INTEGER)) fail('TOTAL_OVERFLOW','Ledger total exceeds safe integer range; stop and audit');
  return Number(n);
};

export class CostGuard {
  #db; #budget; #currency; #closed = false;
  constructor({filename, budgetMicros, currency = 'USD'} = {}) {
    if (typeof filename !== 'string' || !filename || typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency))
      fail('INVALID_CONFIG','A database filename and three-letter uppercase currency are required');
    amount(budgetMicros,1);
    this.#budget = budgetMicros; this.#currency = currency;
    this.#db = new DatabaseSync(filename);
    try {
      this.#db.exec('PRAGMA busy_timeout = 5000; PRAGMA synchronous = FULL;');
      this.#transaction(() => {
        this.#db.exec(`
          CREATE TABLE IF NOT EXISTS guard_config (
            singleton INTEGER PRIMARY KEY CHECK(singleton=1), version INTEGER NOT NULL,
            budget INTEGER NOT NULL CHECK(budget>0), currency TEXT NOT NULL
          ) STRICT;
          CREATE TABLE IF NOT EXISTS guard_operations (
            key_hash TEXT PRIMARY KEY, maximum INTEGER NOT NULL CHECK(maximum>0),
            state TEXT NOT NULL CHECK(state IN ('reserved','uncertain','settled','not_charged')),
            actual INTEGER CHECK(actual>=0), receipt_hash TEXT UNIQUE,
            created INTEGER NOT NULL, updated INTEGER NOT NULL,
            corrected_after_release INTEGER NOT NULL DEFAULT 0 CHECK(corrected_after_release IN (0,1)),
            CHECK ((state='settled' AND actual IS NOT NULL) OR
              (state='not_charged' AND actual=0) OR
              (state IN ('reserved','uncertain') AND actual IS NULL)),
            CHECK (receipt_hash IS NULL OR state='settled')
          ) STRICT;
        `);
        this.#db.prepare('INSERT OR IGNORE INTO guard_config VALUES(1,1,?,?)').run(budgetMicros,currency);
        const row = this.#db.prepare('SELECT version,budget,currency FROM guard_config WHERE singleton=1').get();
        if (!row || row.version !== 1 || row.budget !== budgetMicros || row.currency !== currency)
          fail('CONFIG_MISMATCH','Existing ledger requires the same schema version, budget and currency');
      });
    } catch (e) { this.#db.close(); throw e; }
  }
  #transaction(fn) {
    this.#db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); this.#db.exec('COMMIT'); return result; }
    catch (e) { try { this.#db.exec('ROLLBACK'); } catch {} throw e; }
  }
  #row(id) { return this.#db.prepare('SELECT * FROM guard_operations WHERE key_hash=?').get(id); }
  #existing(id) { const row = this.#row(id); if (!row) fail('NOT_FOUND','No such operation'); return row; }
  #totals() {
    // Separate totals; never treat an uncertain outcome as free.
    const statement = this.#db.prepare(`
      SELECT COALESCE(SUM(CASE WHEN state='settled' THEN actual ELSE 0 END),0) AS settled,
      COALESCE(SUM(CASE WHEN state IN ('reserved','uncertain') THEN maximum ELSE 0 END),0) AS reserved
      FROM guard_operations
    `);
    statement.setReadBigInts(true);
    return statement.get();
  }
  summary() {
    const {settled,reserved} = this.#totals();
    const available = BigInt(this.#budget) - settled - reserved;
    return Object.freeze({currency:this.#currency,budgetMicros:this.#budget,
      settledMicros:safeNumber(settled),reservedMicros:safeNumber(reserved),
      availableMicros:safeNumber(available>0n?available:0n),
      overBudgetMicros:safeNumber(available<0n?-available:0n)});
  }
  get(key) { return publicRow(this.#row(digest(key))); }
  reserve(key, maximumMicros) {
    const id = digest(key); amount(maximumMicros,1);
    return this.#transaction(() => {
      const row = this.#row(id);
      if (row) {
        if (row.maximum !== maximumMicros) fail('IDEMPOTENCY_CONFLICT','Identifier already has a different reservation');
        return {created:false, operation:publicRow(row)};
      }
      const totals = this.#totals();
      if (totals.settled + totals.reserved + BigInt(maximumMicros) > BigInt(this.#budget))
        fail('BUDGET_EXCEEDED','Insufficient unreserved budget');
      const now = Date.now();
      this.#db.prepare("INSERT INTO guard_operations(key_hash,maximum,state,actual,receipt_hash,created,updated) VALUES(?,?,'reserved',NULL,NULL,?,?)").run(id,maximumMicros,now,now);
      return {created:true,operation:publicRow(this.#row(id))};
    });
  }
  markUncertain(key) {
    const id = digest(key);
    return this.#transaction(() => {
      const row = this.#existing(id);
      if (row.state === 'reserved')
        this.#db.prepare("UPDATE guard_operations SET state='uncertain',updated=? WHERE key_hash=?").run(Date.now(),id);
      return publicRow(this.#row(id));
    });
  }
  settle(key, costMicros, {receiptId} = {}) {
    const id = digest(key); amount(costMicros);
    const receipt = receiptId === undefined ? null : digest(receiptId);
    return this.#transaction(() => {
      const row = this.#existing(id);
      if (row.state === 'settled') {
        if (row.actual !== costMicros || (receipt && row.receipt_hash && receipt !== row.receipt_hash))
          fail('STATE_CONFLICT','Settlement conflicts with an existing recorded cost or receipt');
        if (receipt && !row.receipt_hash) {
          if (this.#db.prepare('SELECT 1 FROM guard_operations WHERE receipt_hash=?').get(receipt))
            fail('RECEIPT_CONFLICT','Receipt already belongs to another operation');
          this.#db.prepare('UPDATE guard_operations SET receipt_hash=?,updated=? WHERE key_hash=?').run(receipt,Date.now(),id);
        }
        return publicRow(this.#row(id));
      }
      if (row.state === 'not_charged' && !receipt)
        fail('STATE_CONFLICT','Correcting a verified non-charge requires an authoritative unique receipt');
      if (receipt && this.#db.prepare('SELECT 1 FROM guard_operations WHERE receipt_hash=?').get(receipt))
        fail('RECEIPT_CONFLICT','Receipt already belongs to another operation');
      this.#db.prepare("UPDATE guard_operations SET state='settled',actual=?,receipt_hash=?,updated=?,corrected_after_release=? WHERE key_hash=?")
        .run(costMicros,receipt,Date.now(),row.state === 'not_charged' ? 1 : 0,id);
      return publicRow(this.#row(id));
    });
  }
  confirmNotCharged(key, {confirmed} = {}) {
    if (confirmed !== true) fail('CONFIRMATION_REQUIRED','Explicit verified non-charge confirmation is required');
    const id = digest(key);
    return this.#transaction(() => {
      const row = this.#existing(id);
      if (row.state === 'not_charged') return publicRow(row);
      if (row.state !== 'uncertain') fail('STATE_CONFLICT','Only uncertain operations may be confirmed as not charged');
      this.#db.prepare("UPDATE guard_operations SET state='not_charged',actual=0,updated=? WHERE key_hash=?").run(Date.now(),id);
      return publicRow(this.#row(id));
    });
  }
  async run(key, maximumMicros, provider) {
    if (typeof provider !== 'function') fail('INVALID_PROVIDER','Provider callback required');
    const {created, operation} = this.reserve(key,maximumMicros);
    if (!created) return {executed:false,operation};
    try {
      const result = await provider();
      if (!result || typeof result !== 'object' || !Object.hasOwn(result,'costMicros'))
        fail('INVALID_PROVIDER_RESULT','Return {value, costMicros}; use null for unknown cost');
      const next = result.costMicros === null ? this.markUncertain(key) :
        this.settle(key,result.costMicros,{receiptId:result.receiptId});
      return {executed:true,value:result.value,operation:next};
    } catch (error) {
      // If the ledger is unavailable, the original committed reservation is still conservative.
      try { this.markUncertain(key); } catch {}
      throw error;
    }
  }
  close() {
    if (!this.#closed) { this.#db.close(); this.#closed = true; }
  }
}
