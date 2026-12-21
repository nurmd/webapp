// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { LoanAccount, LoanTransaction } from '../models/loan.ts';

class TestStorage implements Storage {
  private store: Map<string, string> = new Map();
  get length(): number {
    return this.store.size;
  }
  clear(): void {
    this.store.clear();
  }
  getItem(key: string): string | null {
    return this.store.has(key) ? this.store.get(key)! : null;
  }
  key(index: number): string | null {
    return Array.from(this.store.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.store.delete(key);
  }
  setItem(key: string, value: string): void {
    this.store.set(key, String(value));
  }
}

Object.defineProperty(globalThis, 'localStorage', {
  value: new TestStorage(),
  writable: true,
  configurable: true,
});

vi.mock('../services/pouchdb.ts', () => ({
  pouch: {
    putDoc: vi.fn().mockResolvedValue(undefined),
    putDocStrict: vi.fn().mockResolvedValue(undefined),
    deleteDoc: vi.fn().mockResolvedValue(undefined),
    deleteDocStrict: vi.fn().mockResolvedValue(undefined),
    getAllDocs: vi.fn().mockResolvedValue([]),
    getAllTombstones: vi.fn().mockResolvedValue([]),
    putTombstone: vi.fn().mockResolvedValue(undefined),
    deleteTombstone: vi.fn().mockResolvedValue(undefined),
    getSyncState: vi.fn().mockReturnValue({ status: 'idle' }),
    syncNow: vi.fn().mockResolvedValue(undefined),
    startSync: vi.fn(),
    migrateFromLocalStorage: vi.fn().mockResolvedValue(undefined),
    subscribeDataChange: vi.fn().mockReturnValue(() => {}),
    getStoredRemoteUrl: vi.fn().mockReturnValue(''),
    getActiveDbName: vi.fn().mockReturnValue('gst_billing_db'),
  },
}));

import { db } from '../services/db.ts';
import { rbac } from '../services/rbac.ts';
import { getLoansSnapshot, getLoanTransactionsSnapshot } from '../core/store/useDataStore.ts';

function makeLoan(overrides: Partial<LoanAccount> = {}): LoanAccount {
  return {
    id: 'loan_1',
    lenderName: 'HDFC Bank Term Loan',
    accountNumber: 'LN-001',
    loanType: 'TERM_LOAN',
    sanctionAmount: 100000,
    disbursedDate: '2026-01-01',
    interestRateAnnual: 10.5,
    tenorMonths: 24,
    emiAmount: 4638,
    currentPrincipalOutstanding: 100000,
    status: 'ACTIVE',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeTxn(overrides: Partial<LoanTransaction> = {}): LoanTransaction {
  return {
    id: 'ltxn_1',
    loanId: 'loan_1',
    date: '2026-02-01',
    type: 'EMI_PAYMENT',
    principalPaid: 4000,
    interestPaid: 638,
    totalAmount: 4638,
    paymentMode: 'BANK_TRANSFER',
    remainingPrincipal: 96000,
    createdAt: '2026-02-01T10:00:00.000Z',
    ...overrides,
  };
}

describe('Loans & Advances Module MVP (loansModule.test.ts)', () => {
  beforeEach(() => {
    localStorage.clear();
    db.clearMemoryCache();
    vi.clearAllMocks();
  });

  afterEach(() => {
    localStorage.clear();
    db.clearMemoryCache();
  });

  it('1. saveLoan and getLoans persist trimmed loan and advance accounts and preserve createdAt', () => {
    db.saveLoan(
      makeLoan({
        id: 'loan_trim',
        lenderName: '  SBI Business Loan  ',
        accountNumber: ' 998877 ',
        loanType: 'ADVANCE_GIVEN',
        partyId: 'party_1',
        partyName: 'Alpha Traders',
        createdAt: '2026-01-15T00:00:00.000Z',
      })
    );

    const list1 = db.getLoans();
    expect(list1).toHaveLength(1);
    expect(list1[0].lenderName).toBe('SBI Business Loan');
    expect(list1[0].accountNumber).toBe('998877');
    expect(list1[0].loanType).toBe('ADVANCE_GIVEN');
    expect(list1[0].createdAt).toBe('2026-01-15T00:00:00.000Z');

    db.saveLoan({
      ...list1[0],
      notes: 'Updated note',
      createdAt: '2099-01-01T00:00:00.000Z',
    });

    const list2 = db.getLoans();
    expect(list2).toHaveLength(1);
    expect(list2[0].notes).toBe('Updated note');
    expect(list2[0].createdAt).toBe('2026-01-15T00:00:00.000Z');
  });

  it('2. saveLoanTransaction updates currentPrincipalOutstanding deterministically across EMI, prepayment, disbursement, and charges', () => {
    db.saveLoan(makeLoan({ id: 'loan_calc', sanctionAmount: 100000, currentPrincipalOutstanding: 100000 }));

    db.saveLoanTransaction(
      makeTxn({ id: 't1', loanId: 'loan_calc', date: '2026-02-01', type: 'EMI_PAYMENT', principalPaid: 10000, interestPaid: 800, totalAmount: 10800 })
    );
    expect(db.getLoans().find((l) => l.id === 'loan_calc')?.currentPrincipalOutstanding).toBe(90000);

    db.saveLoanTransaction(
      makeTxn({ id: 't2', loanId: 'loan_calc', date: '2026-03-01', type: 'PREPAYMENT', principalPaid: 25000, interestPaid: 0, totalAmount: 25000 })
    );
    expect(db.getLoans().find((l) => l.id === 'loan_calc')?.currentPrincipalOutstanding).toBe(65000);

    db.saveLoanTransaction(
      makeTxn({ id: 't3', loanId: 'loan_calc', date: '2026-03-10', type: 'DISBURSEMENT', principalPaid: 5000, interestPaid: 0, totalAmount: 5000 })
    );
    expect(db.getLoans().find((l) => l.id === 'loan_calc')?.currentPrincipalOutstanding).toBe(70000);

    db.saveLoanTransaction(
      makeTxn({ id: 't4', loanId: 'loan_calc', date: '2026-03-15', type: 'CHARGES', principalPaid: 0, interestPaid: 0, chargesPaid: 500, totalAmount: 500 })
    );
    expect(db.getLoans().find((l) => l.id === 'loan_calc')?.currentPrincipalOutstanding).toBe(70000);

    // Newest first ordering
    const txns = db.getLoanTransactions('loan_calc');
    expect(txns.map((t) => t.id)).toEqual(['t4', 't3', 't2', 't1']);
  });

  it('3. deleteLoan throws when transactions exist and succeeds when none exist', () => {
    db.saveLoan(makeLoan({ id: 'loan_del_ok' }));
    db.deleteLoan('loan_del_ok');
    expect(db.getLoans().some((l) => l.id === 'loan_del_ok')).toBe(false);

    db.saveLoan(makeLoan({ id: 'loan_del_blocked' }));
    db.saveLoanTransaction(makeTxn({ id: 't_block', loanId: 'loan_del_blocked' }));

    expect(() => db.deleteLoan('loan_del_blocked')).toThrow(
      'Cannot delete loan with recorded transactions'
    );
  });

  it('4. deleteLoanTransaction removes transaction and recalculates outstanding principal', () => {
    db.saveLoan(makeLoan({ id: 'loan_recalc', sanctionAmount: 50000, currentPrincipalOutstanding: 50000 }));
    db.saveLoanTransaction(makeTxn({ id: 'tr1', loanId: 'loan_recalc', principalPaid: 10000, totalAmount: 10500 }));
    db.saveLoanTransaction(makeTxn({ id: 'tr2', loanId: 'loan_recalc', principalPaid: 15000, totalAmount: 15500 }));

    expect(db.getLoans().find((l) => l.id === 'loan_recalc')?.currentPrincipalOutstanding).toBe(25000);

    db.deleteLoanTransaction('tr2');
    expect(db.getLoanTransactions('loan_recalc')).toHaveLength(1);
    expect(db.getLoans().find((l) => l.id === 'loan_recalc')?.currentPrincipalOutstanding).toBe(40000);
  });

  it('5. snapshot getters remain referentially stable and RBAC enforces OWNER/ACCOUNTANT access for loans', () => {
    db.saveLoan(makeLoan({ id: 'loan_snap' }));
    db.saveLoanTransaction(makeTxn({ id: 't_snap', loanId: 'loan_snap' }));

    const loansSnap1 = getLoansSnapshot();
    const loansSnap2 = getLoansSnapshot();
    expect(loansSnap1).toBe(loansSnap2);

    const txnsSnap1 = getLoanTransactionsSnapshot();
    const txnsSnap2 = getLoanTransactionsSnapshot();
    expect(txnsSnap1).toBe(txnsSnap2);

    expect(rbac.canAccessTab('loans', 'OWNER')).toBe(true);
    expect(rbac.canAccessTab('loans', 'ACCOUNTANT')).toBe(true);
    expect(rbac.canAccessTab('loans', 'CASHIER')).toBe(false);
    expect(rbac.canManageLoans('OWNER')).toBe(true);
    expect(rbac.canManageLoans('ACCOUNTANT')).toBe(true);
    expect(rbac.canManageLoans('CASHIER')).toBe(false);
  });
});
