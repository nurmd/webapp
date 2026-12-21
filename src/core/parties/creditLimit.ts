import { formatINR } from '../utils/formatters.ts';
import { round2 } from '../gst/pricing.ts';
import { SYSTEM_WALK_IN_PARTY_ID } from '../utils/systemParties.ts';

export type CreditLimitStatus = 'OK' | 'WARN' | 'BLOCK';

export interface CreditLimitEvaluation {
  status: CreditLimitStatus;
  limit: number;
  projectedBalance: number;
  excess: number;
  usedPercent: number;
}

export interface EvaluateCreditLimitParams {
  creditLimit?: number;
  currentBalance: number;
  balanceDue: number;
  existingBillBalance?: number;
  partyId?: string;
}

/**
 * Evaluates a party's credit limit against the projected balance after a bill.
 * - Limits apply only when creditLimit > 0 and party is not the system walk-in customer.
 * - Only the unpaid (credit) portion counts: balanceDue <= 0 never triggers WARN/BLOCK.
 * - Negative currentBalance (customer advance) reduces projectedBalance.
 * - Editing an existing bill uses the delta (balanceDue - existingBillBalance).
 */
export function evaluateCreditLimit(params: EvaluateCreditLimitParams): CreditLimitEvaluation {
  const limit =
    typeof params.creditLimit === 'number' &&
    Number.isFinite(params.creditLimit) &&
    params.creditLimit > 0
      ? round2(params.creditLimit)
      : 0;
  const currentBalance =
    typeof params.currentBalance === 'number' && Number.isFinite(params.currentBalance)
      ? params.currentBalance
      : 0;
  const balanceDue =
    typeof params.balanceDue === 'number' && Number.isFinite(params.balanceDue)
      ? Math.max(0, params.balanceDue)
      : 0;
  const existingBillBalance =
    typeof params.existingBillBalance === 'number' && Number.isFinite(params.existingBillBalance)
      ? Math.max(0, params.existingBillBalance)
      : 0;

  const delta = balanceDue - existingBillBalance;
  const projectedBalance = round2(currentBalance + delta);

  if (params.partyId === SYSTEM_WALK_IN_PARTY_ID || limit <= 0) {
    return {
      status: 'OK',
      limit: 0,
      projectedBalance,
      excess: 0,
      usedPercent: 0,
    };
  }

  const usedPercent = projectedBalance > 0 ? round2((projectedBalance / limit) * 100) : 0;

  if (balanceDue <= 0) {
    return {
      status: 'OK',
      limit,
      projectedBalance,
      excess: 0,
      usedPercent,
    };
  }

  if (projectedBalance > limit) {
    return {
      status: 'BLOCK',
      limit,
      projectedBalance,
      excess: round2(projectedBalance - limit),
      usedPercent,
    };
  }

  if (projectedBalance > limit * 0.9) {
    return {
      status: 'WARN',
      limit,
      projectedBalance,
      excess: 0,
      usedPercent,
    };
  }

  return {
    status: 'OK',
    limit,
    projectedBalance,
    excess: 0,
    usedPercent,
  };
}

/**
 * Formats a concise human-readable warning or block message for credit-limit evaluations.
 * Returns undefined when status is OK.
 */
export function formatCreditLimitMessage(
  evalResult: CreditLimitEvaluation,
  partyName?: string
): string | undefined {
  if (evalResult.status === 'OK') return undefined;

  const prefix = partyName ? `${partyName}: ` : '';
  if (evalResult.status === 'BLOCK') {
    return `${prefix}Credit limit exceeded by ${formatINR(evalResult.excess)} (limit ${formatINR(evalResult.limit)}, projected ${formatINR(evalResult.projectedBalance)})`;
  }

  return `${prefix}Near credit limit: ${evalResult.usedPercent.toFixed(0)}% used (limit ${formatINR(evalResult.limit)}, projected ${formatINR(evalResult.projectedBalance)})`;
}
