import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { CostGuard, GuardError } from '../src/index.js';

function setup(t, config = {}) {
  const g = new CostGuard({filename: ':memory:', budgetMicros: 100, currency: 'USD', ...config});
  t.after(() => g.close()); return g;
}
const code = expected => e => e instanceof GuardError && e.code === expected;

test('settled cost replaces reservation and releases unused capacity', t => {
  const g = setup(t);
  assert.equal(g.reserve('req-1', 70).created, true);
  assert.deepEqual(g.summary(), {currency:'USD',budgetMicros:100,settledMicros:0,reservedMicros:70,availableMicros:30,overBudgetMicros:0});
  assert.equal(g.settle('req-1', 12).state, 'settled');
  assert.equal(g.summary().availableMicros, 88);
  assert.equal(g.settle('req-1', 12).actualMicros, 12);
});
test('refuses over-budget before invoking provider', async t => {
  const g = setup(t); let calls = 0;
  g.reserve('first', 80);
  await assert.rejects(g.run('second', 21, async () => { calls++; return {value:0, costMicros:0}; }), code('BUDGET_EXCEEDED'));
  assert.equal(calls, 0);
  assert.equal(g.get('second'), null);
});
test('same id never launches a duplicate call, even before first completes', async t => {
  const g = setup(t); let calls = 0, release;
  const gate = new Promise(r => release = r);
  const a = g.run('same', 20, async () => { calls++; await gate; return {value:'response',costMicros:5}; });
  const b = await g.run('same',20, async () => { calls++; return {value:'duplicate',costMicros:1}; });
  assert.equal(b.executed, false); assert.equal(b.operation.state, 'reserved');
  release();
  assert.equal((await a).value,'response');
  assert.equal((await g.run('same',20, async()=>{calls++;})).executed,false);
  assert.equal(calls,1);
});
test('reuse with conflicting maximum is rejected',t=>{
  const g=setup(t);g.reserve('req',10);
  assert.throws(()=>g.reserve('req',11),code('IDEMPOTENCY_CONFLICT'));
});
test('provider exception keeps reservation; no retry on duplicate',async t=>{
  const g=setup(t);let calls=0;
  await assert.rejects(g.run('timeout',80,async()=>{calls++;throw new Error('simulated timeout');}),/simulated timeout/);
  assert.equal(g.get('timeout').state,'uncertain');
  assert.equal(g.summary().reservedMicros,80);
  assert.equal((await g.run('timeout',80,async()=>{calls++;})).executed,false);
  assert.equal(calls,1);
  assert.throws(()=>g.reserve('other',21),code('BUDGET_EXCEEDED'));
});
test('unknown cost is not treated as zero',async t=>{
  const g=setup(t);
  const r=await g.run('unknown',50,async()=>({value:'ok',costMicros:null}));
  assert.equal(r.executed,true); assert.equal(r.operation.state,'uncertain');assert.equal(g.summary().reservedMicros,50);
  g.settle('unknown',7,{receiptId:'invoice-1'});assert.equal(g.summary().settledMicros,7);
});
test('invalid provider result remains reserved and becomes uncertain',async t=>{
  const g=setup(t);await assert.rejects(g.run('bad',40,async()=>({value:'ok',costMicros:1.5})),code('INVALID_AMOUNT'));
  assert.equal(g.get('bad').state,'uncertain');assert.equal(g.summary().reservedMicros,40);
});
test('settlement above reservation records the true cost and blocks further spend',t=>{
  const g=setup(t);g.reserve('first',20);g.settle('first',120);
  assert.equal(g.summary().settledMicros,120);
  assert.equal(g.summary().overBudgetMicros,20);assert.equal(g.summary().availableMicros,0);
  assert.throws(()=>g.reserve('next',1),code('BUDGET_EXCEEDED'));
});
test('receipt ID cannot be assigned to two operations; no partial mutation',t=>{
  const g=setup(t);g.reserve('one',20);g.reserve('two',20);
  g.settle('one',4,{receiptId:'unique'});
  assert.throws(()=>g.settle('two',4,{receiptId:'unique'}),code('RECEIPT_CONFLICT'));
  assert.equal(g.get('two').state,'reserved');assert.equal(g.summary().reservedMicros,20);
});
test('contradictory settled cost and receipt are rejected',t=>{
  const g=setup(t);g.reserve('x',10);g.settle('x',5,{receiptId:'a'});
  assert.throws(()=>g.settle('x',6),code('STATE_CONFLICT'));
  assert.throws(()=>g.settle('x',5,{receiptId:'b'}),code('STATE_CONFLICT'));
});
test('only explicit verified non-charge releases a failed operation',t=>{
  const g=setup(t);g.reserve('x',90);g.markUncertain('x');
  assert.throws(()=>g.confirmNotCharged('x'),code('CONFIRMATION_REQUIRED'));
  assert.equal(g.summary().reservedMicros,90);
  assert.equal(g.confirmNotCharged('x',{confirmed:true}).state,'not_charged');
  assert.equal(g.summary().availableMicros,100);
  assert.throws(()=>g.settle('x',1),code('STATE_CONFLICT'));
  assert.equal(g.reserve('x',90).created,false);
});
test('requires explicit uncertainty before mark as not charged; settled state unchanged',t=>{
  const g=setup(t);g.reserve('x',20);
  assert.throws(()=>g.confirmNotCharged('x',{confirmed:true}),code('STATE_CONFLICT'));
  g.settle('x',3);assert.equal(g.markUncertain('x').state,'settled');
});
test('rejects invalid keys, amounts, currency and unknown operation',t=>{
  const g=setup(t);
  for (const n of [-1,0,1.2,NaN,Infinity,'10',Number.MAX_SAFE_INTEGER+1]) assert.throws(()=>g.reserve('bad',n),code('INVALID_AMOUNT'));
  assert.throws(()=>g.reserve('',10),code('INVALID_KEY'));
  assert.throws(()=>g.settle('missing',0),code('NOT_FOUND'));
  assert.throws(()=>new CostGuard({filename:':memory:',budgetMicros:10,currency:'usd'}),code('INVALID_CONFIG'));
});
test('zero-cost settlement allowed',t=>{const g=setup(t);g.reserve('x',10);g.settle('x',0);assert.equal(g.summary().availableMicros,100);});
test('persists reservations and config across restart; duplicates cannot be retried',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'cost-guard-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const config={filename:join(dir,'ledger.sqlite'),budgetMicros:100,currency:'USD'};
  const a=new CostGuard(config);a.reserve('lost',80);a.close();
  assert.throws(()=>new CostGuard({...config,budgetMicros:101}),code('CONFIG_MISMATCH'));
  const b=new CostGuard(config);t.after(()=>b.close());
  assert.equal(b.get('lost').state,'reserved');
  assert.equal((await b.run('lost',80,async()=>{throw new Error('must not run');})).executed,false);
  b.markUncertain('lost');b.settle('lost',40);
  assert.equal(b.summary().settledMicros,40);
});
test('two processes/worker connections cannot reserve over the shared budget',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'cost-guard-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const config={filename:join(dir,'ledger.sqlite'),budgetMicros:100,currency:'USD'};
  const a=new CostGuard(config);
  t.after(()=>a.close());
  const moduleUrl=new URL('../src/index.js',import.meta.url).href;
  const source=`const {parentPort,workerData}=require('node:worker_threads'); (async()=>{const {CostGuard}=await import(workerData.url);const g=new CostGuard(workerData.config);try{const r=g.reserve(workerData.key,60);parentPort.postMessage(r.created?'ok':'duplicate');}catch(e){parentPort.postMessage(e.code);}finally{g.close();}})().catch(e=>{throw e});`;
  const worker=key=>new Promise((res,rej)=>{const w=new Worker(source,{eval:true,workerData:{url:moduleUrl,config,key}});w.once('message',res);w.once('error',rej);w.once('exit',c=>{if(c)rej(Error('worker '+c));});});
  const result=await Promise.all([worker('a'),worker('b')]);
  assert.deepEqual(result.sort(),['BUDGET_EXCEEDED','ok']);assert.equal(a.summary().reservedMicros,60);
});
test('duplicate reservations ignore budget exhausted by the existing operation',t=>{
  const g=setup(t);g.reserve('all',100);assert.equal(g.reserve('all',100).created,false);
});

test('late receipt can attach to the same settled cost without double counting',t=>{
  const g=setup(t);g.reserve('x',10);g.settle('x',5);
  g.settle('x',5,{receiptId:'late'});
  assert.equal(g.summary().settledMicros,5);
  g.reserve('y',10);
  assert.throws(()=>g.settle('y',3,{receiptId:'late'}),code('RECEIPT_CONFLICT'));
  assert.equal(g.get('y').state,'reserved');
});
test('late authoritative charge corrects an erroneous non-charge release',t=>{
  const g=setup(t);g.reserve('x',90);g.markUncertain('x');
  g.confirmNotCharged('x',{confirmed:true});
  g.reserve('y',95);
  assert.throws(()=>g.settle('x',80),code('STATE_CONFLICT'));
  const r=g.settle('x',80,{receiptId:'late-charge'});
  assert.equal(r.correctedAfterRelease,true);
  assert.equal(g.summary().settledMicros,80);assert.equal(g.summary().overBudgetMicros,75);
  assert.throws(()=>g.reserve('z',1),code('BUDGET_EXCEEDED'));
});
