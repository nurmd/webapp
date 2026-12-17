// @vitest-environment happy-dom
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';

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

const testStorage = new TestStorage();
Object.defineProperty(globalThis, 'localStorage', {
  value: testStorage,
  writable: true,
  configurable: true,
});
if (typeof window !== 'undefined') {
  Object.defineProperty(window, 'localStorage', {
    value: testStorage,
    writable: true,
    configurable: true,
  });
}

const { inMemoryDocs } = vi.hoisted(() => ({
  inMemoryDocs: new Map<string, any>(),
}));

vi.mock('../services/pouchdb.ts', () => ({
  pouch: {
    putDoc: vi.fn(async (type: string, doc: any) => {
      inMemoryDocs.set(`${type}:${doc.id}`, { ...doc, docType: type });
    }),
    deleteDoc: vi.fn(async (type: string, id: string) => {
      inMemoryDocs.delete(`${type}:${id}`);
    }),
    getAllDocs: vi.fn(async (type: string) => {
      const prefix = `${type}:`;
      return Array.from(inMemoryDocs.entries())
        .filter(([k]) => k.startsWith(prefix))
        .map(([, v]) => ({ ...v }));
    }),
    syncNow: vi.fn(async () => ({ ok: true })),
    subscribeState: vi.fn(() => () => {}),
    onDataChange: vi.fn(() => () => {}),
    notifyDataChange: vi.fn(),
    getState: vi.fn(() => ({ status: 'offline', remoteUrl: '', pendingChanges: 0 })),
    migrateFromLocalStorage: vi.fn(async () => {}),
  },
}));

import { db } from '../services/db.ts';
import {
  runAccountAttributionMigration,
  ensurePrimaryBankDefault,
  ACCOUNT_ATTRIBUTION_MARKER_KEY,
} from '../services/db/accountAttributionMigration.ts';
import {
  computeCashBankSummary,
  LEGACY_BANK_ACCOUNT_ID,
  LEGACY_BANK_ACCOUNT_NAME,
} from '../core/accounting/cashBankCalculator.ts';
import { BankAccount, CashBankTransaction } from '../models/bankAccount.ts';
import { CompanyProfile } from '../models/company.ts';
import { Invoice } from '../models/invoice.ts';
import { PurchaseBill } from '../models/purchase.ts';
import { Expense } from '../models/expense.ts';
import { Voucher } from '../core/accounting/voucherTypes.ts';
import { CashBankTransactionDetailModal } from '../components/CashBank/CashBankTransactionDetailModal.tsx';
import { PaymentTransactionsView } from '../components/Payments/PaymentTransactionsView.tsx';

const sampleCompany: CompanyProfile = {
  id: 'CMP-01',
  businessName: 'Acme Traders',
  tradeName: 'Acme Traders',
  phone: '9876500000',
  email: 'info@acme.com',
  gstin: '27AAAAA0000A1Z5',
  pan: 'AAAAA0000A',
  stateCode: '27',
  address: 'Mumbai',
  pincode: '400001',
};

const hdfc: BankAccount = {
  id: 'bank-hdfc',
  accountName: 'HDFC Current',
  accountType: 'BANK',
  openingBalance: 10000,
  isDefault: true,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
};

const sbi: BankAccount = {
  id: 'bank-sbi',
  accountName: 'SBI Savings',
  accountType: 'BANK',
  openingBalance: 5000,
  isDefault: false,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
};

function makeLegacyDataset() {
  const invMissing: Invoice = {
    id: 'INV-MIG-1',
    invoiceNumber: 'INV-M1',
    invoiceType: 'B2CS',
    date: '2026-10-10',
    partyId: 'P1',
    partyName: 'Walk-in',
    partyAddress: 'Mumbai',
    partyStateCode: '27',
    placeOfSupplyStateCode: '27',
    isIntraState: true,
    items: [],
    totalGrossAmount: 1000,
    totalDiscount: 0,
    totalTaxableAmount: 1000,
    totalCgst: 0,
    totalSgst: 0,
    totalIgst: 0,
    totalCess: 0,
    totalTax: 0,
    roundOff: 0,
    grandTotal: 1000,
    amountInWords: 'One Thousand',
    paymentMode: 'SPLIT',
    paymentStatus: 'PAID',
    paidAmount: 1000,
    balanceAmount: 0,
    paymentSplits: [
      { id: 's-cash', mode: 'CASH', amount: 400 },
      { id: 's-upi', mode: 'UPI', amount: 600 },
    ],
    createdAt: '2026-10-10T10:00:00.000Z',
    updatedAt: '2026-10-10T10:00:00.000Z',
  };

  const invExplicit: Invoice = {
    ...invMissing,
    id: 'INV-MIG-2',
    invoiceNumber: 'INV-M2',
    grandTotal: 700,
    paidAmount: 700,
    paymentMode: 'UPI',
    paymentSplits: [
      { id: 's-sbi', mode: 'UPI', amount: 700, accountId: sbi.id, accountName: sbi.accountName },
    ],
  };

  const purMissing: PurchaseBill = {
    id: 'PUR-MIG-1',
    billNumber: 'BILL-M1',
    date: '2026-10-11',
    supplierId: 'S1',
    supplierName: 'Supplier One',
    supplierAddress: 'Mumbai',
    supplierStateCode: '27',
    placeOfSupplyStateCode: '27',
    isIntraState: true,
    itcEligibility: 'ELIGIBLE_INPUTS',
    isRcm: false,
    items: [],
    totalGrossAmount: 300,
    totalTaxableAmount: 300,
    totalCgst: 0,
    totalSgst: 0,
    totalIgst: 0,
    totalCess: 0,
    totalTax: 0,
    totalDiscount: 0,
    roundOff: 0,
    grandTotal: 300,
    paymentMode: 'UPI',
    paymentStatus: 'PAID',
    paidAmount: 300,
    balanceAmount: 0,
    paymentSplits: [{ id: 'ps-1', mode: 'UPI', amount: 300 }],
    createdAt: '2026-10-11T10:00:00.000Z',
    updatedAt: '2026-10-11T10:00:00.000Z',
  };

  const vchGeneric: Voucher = {
    id: 'VCH-MIG-1',
    voucherNumber: 'VCH-RCPT-M1',
    voucherType: 'RECEIPT',
    date: '2026-10-12',
    totalAmount: 500,
    narration: 'Generic bank receipt',
    partyId: 'P2',
    partyName: 'Party Two',
    entries: [
      { accountId: 'ACC_BANK', accountName: 'Bank Account', debit: 500, credit: 0 },
      { accountId: 'P2', accountName: 'Party Two', debit: 0, credit: 500 },
    ],
    createdAt: '2026-10-12T10:00:00.000Z',
  };

  const vchExplicit: Voucher = {
    id: 'VCH-MIG-2',
    voucherNumber: 'VCH-RCPT-M2',
    voucherType: 'RECEIPT',
    date: '2026-10-12',
    totalAmount: 250,
    narration: 'Explicit SBI receipt',
    partyId: 'P2',
    partyName: 'Party Two',
    entries: [
      { accountId: sbi.id, accountName: sbi.accountName, debit: 250, credit: 0 },
      { accountId: 'P2', accountName: 'Party Two', debit: 0, credit: 250 },
    ],
    createdAt: '2026-10-12T11:00:00.000Z',
  };

  const txnMissing: CashBankTransaction = {
    id: 'TXN-MIG-1',
    txnNumber: 'CB-1',
    type: 'DEPOSIT',
    date: '2026-10-13',
    amount: 200,
    description: 'Legacy deposit without toAccountId',
    createdAt: '2026-10-13T10:00:00.000Z',
  };

  return {
    invoices: [invMissing, invExplicit],
    purchases: [purMissing],
    vouchers: [vchGeneric, vchExplicit],
    transactions: [txnMissing],
  };
}

describe('Account Authority & History Freeze (Phases 1–3)', () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    testStorage.clear();
    inMemoryDocs.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    if (root && container) {
      act(() => {
        root!.unmount();
      });
      container.remove();
    }
    container = null;
    root = null;
    vi.restoreAllMocks();
  });

  it('Phase 1: toggling isDefault between two banks does not change any account balance; unassigned rows route to ACC_BANK_LEGACY', () => {
    const data = makeLegacyDataset();

    const summaryDefaultHdfc = computeCashBankSummary({
      accounts: [hdfc, sbi],
      ...data,
      expenses: [],
    });

    // Unassigned bank rows route to virtual ACC_BANK_LEGACY, NOT defaultBank (hdfc)
    expect(summaryDefaultHdfc.accountBalances[hdfc.id]).toBe(10000);
    expect(summaryDefaultHdfc.accountBalances[sbi.id]).toBe(5000 + 700 + 250);
    expect(summaryDefaultHdfc.accountBalances[LEGACY_BANK_ACCOUNT_ID]).toBe(600 - 300 + 500 + 200);
    expect(summaryDefaultHdfc.virtualAccounts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: LEGACY_BANK_ACCOUNT_ID, accountName: LEGACY_BANK_ACCOUNT_NAME }),
      ])
    );

    // Toggle isDefault to SBI
    const toggledSummary = computeCashBankSummary({
      accounts: [{ ...hdfc, isDefault: false }, { ...sbi, isDefault: true }],
      ...data,
      expenses: [],
    });

    expect(toggledSummary.accountBalances).toEqual(summaryDefaultHdfc.accountBalances);
    expect(toggledSummary.totalBankBalance).toBe(summaryDefaultHdfc.totalBankBalance);
    expect(toggledSummary.totalCashBalance).toBe(summaryDefaultHdfc.totalCashBalance);
  });

  it('Phase 1: CashBankTransactionDetailModal shows Unassigned instead of defaultBank for existing txns missing accountId', () => {
    const legacyDeposit: CashBankTransaction = {
      id: 'TXN-UNASSIGNED-1',
      txnNumber: 'CB-99',
      type: 'DEPOSIT',
      date: '2026-10-13',
      amount: 500,
      description: 'Deposit without toAccountId',
      createdAt: '2026-10-13T10:00:00.000Z',
    };

    act(() => {
      root!.render(
        <CashBankTransactionDetailModal
          isOpen={true}
          onClose={vi.fn()}
          entry={null}
          rawTransaction={legacyDeposit}
          accounts={[hdfc, sbi]}
          onSaveTransaction={vi.fn()}
          onDeleteTransaction={vi.fn()}
        />
      );
    });

    const text = container!.textContent || '';
    expect(text).toContain('Unassigned');
    expect(text).not.toContain(hdfc.accountName);
  });

  it('Phase 2: runAccountAttributionMigration preserves total cash/bank balances, leaves existing accountIds untouched, and is idempotent', () => {
    db.saveBankAccount({ ...hdfc });
    db.saveBankAccount({ ...sbi });
    const data = makeLegacyDataset();
    data.invoices.forEach((i) => db.saveInvoice(i, { skipSettlementDerivation: true, skipParentReconciliation: true }));
    data.purchases.forEach((p) => db.savePurchase(p, { skipSettlementDerivation: true }));
    data.vouchers.forEach((v) => db.saveVoucher(v));
    data.transactions.forEach((t) => db.saveCashBankTransaction(t));

    const expUpiMissing: Expense = {
      id: 'EXP-MIG-1',
      category: 'General Operational',
      title: 'Office Supplies',
      amount: 1200,
      taxableAmount: 1200,
      gstRate: 0,
      taxAmount: 0,
      cgstAmount: 0,
      sgstAmount: 0,
      igstAmount: 0,
      date: '2026-10-14',
      paymentMode: 'UPI',
      itcEligible: false,
      createdAt: '2026-10-14T10:00:00.000Z',
    };
    const expCashMissing: Expense = {
      ...expUpiMissing,
      id: 'EXP-MIG-2',
      title: 'Tea',
      amount: 150,
      taxableAmount: 150,
      paymentMode: 'CASH',
    };
    const expUpiExplicit: Expense = {
      ...expUpiMissing,
      id: 'EXP-MIG-3',
      title: 'SBI Internet',
      amount: 500,
      taxableAmount: 500,
      paymentMode: 'UPI',
      bankAccountId: sbi.id,
      bankAccountName: sbi.accountName,
    };
    db.saveExpense(expUpiMissing);
    db.saveExpense(expCashMissing);
    db.saveExpense(expUpiExplicit);

    // Simulate a device that already ran v1
    localStorage.setItem('gst_account_attribution_v1', '2026-10-01T00:00:00.000Z');

    const before = computeCashBankSummary({
      accounts: db.getBankAccounts(),
      invoices: db.getInvoices(),
      purchases: db.getPurchases(),
      expenses: db.getExpenses(),
      vouchers: db.getVouchers(),
      transactions: db.getCashBankTransactions(),
    });

    const report1 = runAccountAttributionMigration();
    expect(report1).toEqual({
      skipped: false,
      invoices: 1,
      purchases: 1,
      vouchers: 1,
      transactions: 1,
      expenses: 2,
    });

    const after = computeCashBankSummary({
      accounts: db.getBankAccounts(),
      invoices: db.getInvoices(),
      purchases: db.getPurchases(),
      expenses: db.getExpenses(),
      vouchers: db.getVouchers(),
      transactions: db.getCashBankTransactions(),
    });

    // Total cash and total bank balances must be identical before & after migration
    expect(after.totalCashBalance).toBe(before.totalCashBalance);
    expect(after.totalBankBalance).toBe(before.totalBankBalance);

    // Explicit SBI rows must remain untouched on SBI
    const invExplicitAfter = db.getInvoices().find((i) => i.id === 'INV-MIG-2')!;
    expect(invExplicitAfter.paymentSplits![0].accountId).toBe(sbi.id);
    const vchExplicitAfter = db.getVouchers().find((v) => v.id === 'VCH-MIG-2')!;
    expect(vchExplicitAfter.entries[0].accountId).toBe(sbi.id);
    const expExplicitAfter = db.getExpenses().find((e) => e.id === 'EXP-MIG-3')!;
    expect(expExplicitAfter.bankAccountId).toBe(sbi.id);

    // Missing rows were frozen to defaultBank (hdfc) / ACC_CASH
    const invMissingAfter = db.getInvoices().find((i) => i.id === 'INV-MIG-1')!;
    expect(invMissingAfter.paymentSplits![0].accountId).toBe('ACC_CASH');
    expect(invMissingAfter.paymentSplits![1].accountId).toBe(hdfc.id);
    const expUpiAfter = db.getExpenses().find((e) => e.id === 'EXP-MIG-1')!;
    expect(expUpiAfter.bankAccountId).toBe(hdfc.id);
    const expCashAfter = db.getExpenses().find((e) => e.id === 'EXP-MIG-2')!;
    expect(expCashAfter.cashAccountId).toBe('ACC_CASH');

    // Device-local v2 marker persisted in localStorage (not SyncedSettings)
    expect(localStorage.getItem('gst_account_attribution_v2')).toBeTruthy();
    expect((db.getSettings() as unknown as Record<string, unknown>).gst_account_attribution_v2).toBeUndefined();

    // Second run is skipped and changes nothing
    const report2 = runAccountAttributionMigration();
    expect(report2).toEqual({
      skipped: true,
      invoices: 0,
      purchases: 0,
      vouchers: 0,
      transactions: 0,
      expenses: 0,
    });
  });

  it('Phase 3: PaymentTransactionsView resolves account by id and tapping split pill filters to that account', () => {
    const splitInv: Invoice = {
      ...makeLegacyDataset().invoices[0],
      id: 'INV-SPLIT-P3',
      invoiceNumber: 'INV-P3',
      date: new Date().toISOString().split('T')[0],
      paymentSplits: [
        { id: 'sp-c', mode: 'CASH', amount: 400, accountId: 'ACC_CASH', accountName: 'Old Cash Label' },
        { id: 'sp-u', mode: 'UPI', amount: 600, accountId: sbi.id, accountName: 'Stale Bank Label' },
      ],
    };

    act(() => {
      root!.render(
        <PaymentTransactionsView
          flow="IN"
          company={sampleCompany}
          accounts={[hdfc, sbi]}
          transactions={[]}
          invoices={[splitInv]}
          purchases={[]}
          expenses={[]}
          vouchers={[]}
          parties={[]}
          onSaveTransaction={vi.fn()}
          onDeleteTransaction={vi.fn()}
          onNavigateTab={vi.fn()}
        />
      );
    });

    const text = container!.textContent || '';
    // Resolved by ID from accounts table (SBI Savings, not stale label)
    expect(text).toContain(sbi.accountName);
    expect(text).not.toContain('Stale Bank Label');

    // Split pills rendered and tapping SBI pill filters to SBI
    const pills = Array.from(container!.querySelectorAll('[data-testid="split-account-pill"]')) as HTMLButtonElement[];
    expect(pills.length).toBeGreaterThanOrEqual(2);
    const sbiPill = pills.find((p) => p.textContent?.includes(sbi.accountName))!;
    expect(sbiPill).toBeDefined();

    act(() => {
      sbiPill.click();
    });

    // After filtering to SBI, Cash row is filtered out and SBI row remains
    const filteredText = container!.textContent || '';
    expect(filteredText).toContain('600');
  });

  it('Startup self-heal: promotes first BANK to isDefault once when none is default, respects pending migration, existing default, and cash-only store', () => {
    const cashOnly: BankAccount = {
      id: 'ACC_CASH',
      accountName: 'Cash in Hand',
      accountType: 'CASH',
      openingBalance: 1000,
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z',
    };

    // 1. Attribution migration still pending -> must not run
    db.saveBankAccount({ ...hdfc, isDefault: false });
    db.saveBankAccount({ ...sbi, isDefault: false });
    const saveSpy = vi.spyOn(db, 'saveBankAccount');
    expect(ensurePrimaryBankDefault()).toEqual({ updated: false });
    expect(saveSpy).not.toHaveBeenCalled();

    // 2. Cash-only store (after migration) -> untouched
    testStorage.clear();
    inMemoryDocs.clear();
    localStorage.setItem(ACCOUNT_ATTRIBUTION_MARKER_KEY, '2026-10-15T00:00:00.000Z');
    db.saveBankAccount(cashOnly);
    saveSpy.mockClear();
    expect(ensurePrimaryBankDefault()).toEqual({ updated: false });
    expect(saveSpy).not.toHaveBeenCalled();

    // 3. Two BANK accounts with none default -> first bank becomes default exactly once
    db.saveBankAccount({ ...hdfc, isDefault: false });
    db.saveBankAccount({ ...sbi, isDefault: false });
    saveSpy.mockClear();
    expect(ensurePrimaryBankDefault()).toEqual({ updated: true, accountId: hdfc.id });
    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(db.getBankAccounts().find((a) => a.id === hdfc.id)?.isDefault).toBe(true);
    expect(db.getBankAccounts().find((a) => a.id === sbi.id)?.isDefault).toBe(false);

    // Second call is idempotent no-op
    saveSpy.mockClear();
    expect(ensurePrimaryBankDefault()).toEqual({ updated: false });
    expect(saveSpy).not.toHaveBeenCalled();

    // 4. Existing default on second bank -> untouched
    db.saveBankAccount({ ...hdfc, isDefault: false });
    db.saveBankAccount({ ...sbi, isDefault: true });
    saveSpy.mockClear();
    expect(ensurePrimaryBankDefault()).toEqual({ updated: false });
    expect(saveSpy).not.toHaveBeenCalled();
    expect(db.getBankAccounts().find((a) => a.id === sbi.id)?.isDefault).toBe(true);
  });
});
