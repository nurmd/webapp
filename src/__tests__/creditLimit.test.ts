// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { evaluateCreditLimit, formatCreditLimitMessage } from '../core/parties/creditLimit.ts';
import { SYSTEM_WALK_IN_PARTY_ID } from '../core/utils/systemParties.ts';

describe('creditLimit pure domain module', () => {
  it('returns OK when no limit is configured (undefined or 0)', () => {
    expect(
      evaluateCreditLimit({ creditLimit: undefined, currentBalance: 50000, balanceDue: 25000 })
    ).toMatchObject({ status: 'OK', limit: 0, projectedBalance: 75000, excess: 0, usedPercent: 0 });

    expect(
      evaluateCreditLimit({ creditLimit: 0, currentBalance: 50000, balanceDue: 25000 })
    ).toMatchObject({ status: 'OK', limit: 0, projectedBalance: 75000, excess: 0, usedPercent: 0 });
  });

  it('never blocks or warns for the system walk-in party', () => {
    const result = evaluateCreditLimit({
      partyId: SYSTEM_WALK_IN_PARTY_ID,
      creditLimit: 1000,
      currentBalance: 5000,
      balanceDue: 10000,
    });
    expect(result.status).toBe('OK');
    expect(formatCreditLimitMessage(result, 'Walk-in Customer')).toBeUndefined();
  });

  it('returns OK at or below 90% of credit limit', () => {
    const under = evaluateCreditLimit({ creditLimit: 50000, currentBalance: 30000, balanceDue: 10000 });
    expect(under.status).toBe('OK');
    expect(under.projectedBalance).toBe(40000);
    expect(under.usedPercent).toBe(80);
    expect(formatCreditLimitMessage(under)).toBeUndefined();

    const exact90 = evaluateCreditLimit({ creditLimit: 50000, currentBalance: 40000, balanceDue: 5000 });
    expect(exact90.status).toBe('OK');
    expect(exact90.projectedBalance).toBe(45000);
    expect(exact90.usedPercent).toBe(90);
  });

  it('returns WARN strictly between 90% and 100% of credit limit', () => {
    const warn = evaluateCreditLimit({ creditLimit: 50000, currentBalance: 40000, balanceDue: 7500 });
    expect(warn.status).toBe('WARN');
    expect(warn.projectedBalance).toBe(47500);
    expect(warn.excess).toBe(0);
    expect(warn.usedPercent).toBe(95);
    const msg = formatCreditLimitMessage(warn, 'Sharma Hardware');
    expect(msg).toContain('Sharma Hardware');
    expect(msg).toContain('95%');
  });

  it('returns WARN (not BLOCK) when projected balance is exactly at the limit', () => {
    const atLimit = evaluateCreditLimit({ creditLimit: 50000, currentBalance: 40000, balanceDue: 10000 });
    expect(atLimit.status).toBe('WARN');
    expect(atLimit.projectedBalance).toBe(50000);
    expect(atLimit.excess).toBe(0);
    expect(atLimit.usedPercent).toBe(100);
  });

  it('returns BLOCK with exact excess when projected balance exceeds credit limit', () => {
    const blocked = evaluateCreditLimit({ creditLimit: 50000, currentBalance: 45000, balanceDue: 6200 });
    expect(blocked.status).toBe('BLOCK');
    expect(blocked.projectedBalance).toBe(51200);
    expect(blocked.excess).toBe(1200);
    expect(blocked.usedPercent).toBe(102.4);
    const msg = formatCreditLimitMessage(blocked, 'Verma Traders');
    expect(msg).toContain('Verma Traders');
    expect(msg).toContain('Credit limit exceeded by');
    expect(msg).toContain('1,200.00');
  });

  it('uses delta when editing an existing bill instead of double-counting the old balance', () => {
    // Party already owes 48,000 which includes an existing bill of 20,000.
    // Editing that bill to 21,000 only adds 1,000 delta -> projected 49,000 (WARN, not BLOCK).
    const editOk = evaluateCreditLimit({
      creditLimit: 50000,
      currentBalance: 48000,
      balanceDue: 21000,
      existingBillBalance: 20000,
    });
    expect(editOk.status).toBe('WARN');
    expect(editOk.projectedBalance).toBe(49000);

    // Increasing that bill to 25,000 adds 5,000 delta -> projected 53,000 (BLOCK, excess 3,000).
    const editBlocked = evaluateCreditLimit({
      creditLimit: 50000,
      currentBalance: 48000,
      balanceDue: 25000,
      existingBillBalance: 20000,
    });
    expect(editBlocked.status).toBe('BLOCK');
    expect(editBlocked.projectedBalance).toBe(53000);
    expect(editBlocked.excess).toBe(3000);
  });

  it('offsets projection when party has a negative balance (advance)', () => {
    const withAdvance = evaluateCreditLimit({
      creditLimit: 10000,
      currentBalance: -5000,
      balanceDue: 12000,
    });
    expect(withAdvance.projectedBalance).toBe(7000);
    expect(withAdvance.status).toBe('OK');
  });

  it('never blocks or warns when bill balanceDue is 0 (fully paid)', () => {
    const fullyPaid = evaluateCreditLimit({
      creditLimit: 10000,
      currentBalance: 15000,
      balanceDue: 0,
    });
    expect(fullyPaid.status).toBe('OK');
    expect(formatCreditLimitMessage(fullyPaid)).toBeUndefined();
  });
});
