export type OperationState = 'reserved' | 'uncertain' | 'settled' | 'not_charged';
export interface Operation {
  readonly state: OperationState;
  readonly maximumMicros: number;
  readonly actualMicros: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly correctedAfterRelease: boolean;
}
export interface Summary {
  readonly currency: string;
  readonly budgetMicros: number;
  readonly settledMicros: number;
  readonly reservedMicros: number;
  readonly availableMicros: number;
  /** Settlements plus outstanding reservations above the configured limit. */
  readonly overBudgetMicros: number;
}
export interface CostGuardOptions {
  filename: string;
  budgetMicros: number;
  currency?: string;
}
export interface ProviderResult<T> {
  value: T;
  costMicros: number | null;
  receiptId?: string;
}
export class GuardError extends Error {
  code: string;
  constructor(code: string, message: string);
}
export class CostGuard {
  constructor(options: CostGuardOptions);
  summary(): Summary;
  get(key: string): Operation | null;
  reserve(key: string, maximumMicros: number): {created: boolean; operation: Operation};
  markUncertain(key: string): Operation;
  settle(key: string, costMicros: number, options?: {receiptId?: string}): Operation;
  confirmNotCharged(key: string, options: {confirmed: true}): Operation;
  run<T>(key: string, maximumMicros: number, provider: () => ProviderResult<T> | Promise<ProviderResult<T>>):
    Promise<{executed: false; operation: Operation} | {executed: true; value: T; operation: Operation}>;
  close(): void;
}
