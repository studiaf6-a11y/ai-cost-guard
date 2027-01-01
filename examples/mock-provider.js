import { CostGuard } from '../src/index.js';

const guard = new CostGuard({filename: ':memory:', budgetMicros: 1_000_000, currency:'USD'});
let calls = 0;
async function simulatedAI() {
  calls++;
  return {value:'Hello from a simulated AI provider',costMicros:25_000,receiptId:'synthetic-receipt-1'};
}
try {
  const first = await guard.run('example-operation-1',100_000,simulatedAI);
  console.log('First call:',first);
  console.log('Duplicate:',await guard.run('example-operation-1',100_000,simulatedAI));
  try {
    await guard.run('example-operation-2',500_000,async()=>{
      calls++;
      throw new Error('Simulated network interruption; charge is unknown');
    });
  } catch { console.log('Interrupted call retained as uncertain.'); }
  console.log('Budget after interruption:',guard.summary());
  guard.settle('example-operation-2',50_000,{receiptId:'synthetic-receipt-2'});
  console.log('After later settlement:',guard.summary());
  console.log('Simulated provider invocations:',calls);
} finally { guard.close(); }
