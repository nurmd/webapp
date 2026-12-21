// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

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

vi.mock('../services/pouchdb.ts', () => ({
  DEFAULT_COUCHDB_REMOTE_URL: '',
  DEFAULT_LOCAL_DB_NAME: 'vyapar_fintech_store',
  DEMO_LOCAL_DB_NAME: 'vyapar_demo',
  POUCH_PERSIST_KEYS: {
    ACTIVE_LOCAL_DB: 'gst_active_local_db',
    SYNC_REMOTE_URL: 'gst_sync_remote_url',
    DEMO_MODE: 'gst_demo_mode',
    PRE_DEMO_DB: 'gst_pre_demo_db',
    PRE_DEMO_REMOTE: 'gst_pre_demo_remote',
    LAST_HYDRATED_DB: 'gst_last_hydrated_db',
    PENDING_DEMO_LOAD: 'gst_pending_demo_load',
  },
  pouch: {
    putDoc: vi.fn(async () => {}),
    deleteDoc: vi.fn(async () => {}),
    getAllDocs: vi.fn(async () => []),
    getAllTombstones: vi.fn(async () => []),
    subscribeState: vi.fn(() => () => {}),
    subscribeSync: vi.fn(() => () => {}),
    subscribeDataChange: vi.fn(() => () => {}),
    onDataChange: vi.fn(() => () => {}),
    notifyDataChange: vi.fn(),
    getState: vi.fn(() => ({ status: 'offline', pendingChanges: 0 })),
    getStoredRemoteUrl: vi.fn(() => ''),
    migrateFromLocalStorage: vi.fn(async () => {}),
  },
}));

import {
  findPartyDeleteBlock,
  findBankAccountDeleteBlock,
  describeDeleteBlock,
  EntityReferencedError,
} from '../core/accounting/referenceGuards.ts';
import { db } from '../services/db.ts';
import { STORAGE_KEYS } from '../services/db/storageEngine.ts';
import { auditTrail } from '../services/auditTrail.ts';
import type { Party } from '../models/party.ts';
import type { BankAccount } from '../models/bankAccount.ts';
import type { Invoice } from '../models/invoice.ts';
import type { PurchaseBill } from '../models/purchase.ts';
import type { Expense } from '../models/expense.ts';
import type { Voucher } from '../core/accounting/voucherTypes.ts';
import type { LoanAccount, LoanTransaction } from '../models/loan.ts';
import type { CashBankTransaction } from '../models/bankAccount.ts';
import type { SalaryPayment } from '../models/employee.ts';

describe('Sprint 3 — Referential Delete Guards (U6, U7)', () => {
  beforeEach(() => {
    testStorage.clear();
    db.clearMemoryCache();
  });

  describe('Pure reference detection: findPartyDeleteBlock', () => {
    const party: Party = {
      id: 'party-ref-1',
      name: 'Bharat Traders',
      type: 'CUSTOMER',
      phone: '9999999999',
      billingAddress: 'MG Road',
      stateCode: '27',
      openingBalance: 0,
      openingBalanceType: 'TO_RECEIVE',
      currentBalance: 0,
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
    };

    it('returns null when party is completely unreferenced', () => {
      const block = findPartyDeleteBlock(party, {
        invoices: [],
        purchases: [],
        vouchers: [],
        loans: [],
        cashBankTxns: [],
      });
      expect(block).toBeNull();
    });

    it('detects invoices.partyId (including cancelled invoices)', () => {
      const inv = { id: 'inv-1', partyId: party.id, isCancelled: true } as Invoice;
      const block = findPartyDeleteBlock(party, { invoices: [inv] });
      expect(block).toEqual({
        entity: 'party',
        name: 'Bharat Traders',
        total: 1,
        reasons: [{ label: 'invoices', count: 1 }],
      });
    });

    it('detects purchases.supplierId', () => {
      const pur = { id: 'pur-1', supplierId: party.id } as PurchaseBill;
      const block = findPartyDeleteBlock(party, { purchases: [pur] });
      expect(block?.reasons).toEqual([{ label: 'purchases', count: 1 }]);
    });

    it('detects vouchers.partyId and vouchers.entries[].accountId', () => {
      const vTop = { id: 'v-1', partyId: party.id, entries: [] } as unknown as Voucher;
      const vEntry = {
        id: 'v-2',
        entries: [{ accountId: party.id, accountName: party.name, debit: 100, credit: 0 }],
      } as unknown as Voucher;
      const block = findPartyDeleteBlock(party, { vouchers: [vTop, vEntry] });
      expect(block?.reasons).toEqual([{ label: 'vouchers', count: 2 }]);
    });

    it('detects loans.partyId', () => {
      const loan = { id: 'loan-1', partyId: party.id } as LoanAccount;
      const block = findPartyDeleteBlock(party, { loans: [loan] });
      expect(block?.reasons).toEqual([{ label: 'loans', count: 1 }]);
    });

    it('detects cashBankTxns.partyId and cashBankTxns.entries[].partyId', () => {
      const tTop = { id: 'cb-1', partyId: party.id } as unknown as CashBankTransaction;
      const tEntry = {
        id: 'cb-2',
        entries: [{ accountId: 'ACC_CASH', accountName: 'Cash', partyId: party.id, debit: 50, credit: 0 }],
      } as unknown as CashBankTransaction;
      const block = findPartyDeleteBlock(party, { cashBankTxns: [tTop, tEntry] });
      expect(block?.reasons).toEqual([{ label: 'cash/bank transactions', count: 2 }]);
    });
  });

  describe('Pure reference detection: findBankAccountDeleteBlock', () => {
    const account: BankAccount = {
      id: 'bank-hdfc-1',
      accountType: 'BANK',
      accountName: 'HDFC Current',
      accountNumber: '123456',
      ifscCode: 'HDFC0001',
      bankName: 'HDFC Bank',
      openingBalance: 10000,
      isDefault: false,
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
    };

    it('returns null when bank account is completely unreferenced', () => {
      const block = findBankAccountDeleteBlock(account, {
        cashBankTxns: [],
        expenses: [],
        purchases: [],
        invoices: [],
        vouchers: [],
        loans: [],
        loanTransactions: [],
        salaryPayments: [],
      });
      expect(block).toBeNull();
    });

    it('detects cashBankTxns.fromAccountId, toAccountId, and entries account fields', () => {
      const txns = [
        { id: 't1', fromAccountId: account.id },
        { id: 't2', toAccountId: account.id },
        { id: 't3', entries: [{ accountId: account.id }] },
        { id: 't4', entries: [{ fromAccountId: account.id }] },
        { id: 't5', entries: [{ toAccountId: account.id }] },
      ] as unknown as CashBankTransaction[];
      const block = findBankAccountDeleteBlock(account, { cashBankTxns: txns });
      expect(block?.reasons).toEqual([{ label: 'cash/bank transactions', count: 5 }]);
    });

    it('detects expenses.bankAccountId and expenses.cashAccountId', () => {
      const expenses = [
        { id: 'e1', bankAccountId: account.id },
        { id: 'e2', cashAccountId: account.id },
      ] as Expense[];
      const block = findBankAccountDeleteBlock(account, { expenses });
      expect(block?.reasons).toEqual([{ label: 'expenses', count: 2 }]);
    });

    it('detects purchases.bankAccountId and purchases.cashAccountId', () => {
      const purchases = [
        { id: 'p1', bankAccountId: account.id },
        { id: 'p2', cashAccountId: account.id },
      ] as PurchaseBill[];
      const block = findBankAccountDeleteBlock(account, { purchases });
      expect(block?.reasons).toEqual([{ label: 'purchases', count: 2 }]);
    });

    it('detects invoices.bankAccountId, invoices.cashAccountId, and invoices.paymentSplits[].accountId', () => {
      const invoices = [
        { id: 'i1', bankAccountId: account.id },
        { id: 'i2', cashAccountId: account.id },
        { id: 'i3', paymentSplits: [{ id: 's1', mode: 'BANK', amount: 100, accountId: account.id }] },
      ] as Invoice[];
      const block = findBankAccountDeleteBlock(account, { invoices });
      expect(block?.reasons).toEqual([{ label: 'invoices', count: 3 }]);
    });

    it('detects vouchers.entries[].accountId', () => {
      const vouchers = [
        { id: 'v1', entries: [{ accountId: account.id, accountName: account.accountName, debit: 100, credit: 0 }] },
      ] as unknown as Voucher[];
      const block = findBankAccountDeleteBlock(account, { vouchers });
      expect(block?.reasons).toEqual([{ label: 'vouchers', count: 1 }]);
    });

    it('detects loanTransactions.bankAccountId (disbursement/payment)', () => {
      const loanTransactions = [{ id: 'lt1', loanId: 'l1', bankAccountId: account.id }] as LoanTransaction[];
      const block = findBankAccountDeleteBlock(account, { loanTransactions });
      expect(block?.reasons).toEqual([{ label: 'loan transactions', count: 1 }]);
    });

    it('detects salaryPayments.bankAccountId and salaryPayments.cashAccountId', () => {
      const salaryPayments = [
        { id: 'sp1', bankAccountId: account.id },
        { id: 'sp2', cashAccountId: account.id },
      ] as SalaryPayment[];
      const block = findBankAccountDeleteBlock(account, { salaryPayments });
      expect(block?.reasons).toEqual([{ label: 'salary payments', count: 2 }]);
    });
  });

  describe('describeDeleteBlock wording', () => {
    it('contains the entity name and each reason count', () => {
      const msg = describeDeleteBlock({
        entity: 'party',
        name: 'Sharma Supplies',
        total: 5,
        reasons: [
          { label: 'invoices', count: 3 },
          { label: 'vouchers', count: 2 },
        ],
      });
      expect(msg).toContain('Sharma Supplies');
      expect(msg).toContain('3');
      expect(msg).toContain('2');
      expect(msg).toContain('5');
    });
  });

  describe('Storage enforcement: db.deleteParty', () => {
    it('throws EntityReferencedError on a party referenced by an invoice and leaves parties, tombstones, and audit trail unchanged', () => {
      const party: Party = {
        id: 'party-live-1',
        name: 'Live Customer',
        type: 'CUSTOMER',
        phone: '9999999999',
        billingAddress: 'Addr',
        stateCode: '27',
        openingBalance: 0,
        openingBalanceType: 'TO_RECEIVE',
        currentBalance: 0,
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-01T00:00:00Z',
      };
      db.saveParty(party);
      db.saveInvoice({
        id: 'inv-ref-1',
        invoiceNumber: 'INV-REF-1',
        invoiceType: 'B2CS',
        date: '2026-12-01',
        partyId: party.id,
        partyName: party.name,
        partyAddress: 'Addr',
        partyStateCode: '27',
        placeOfSupplyStateCode: '27',
        isIntraState: true,
        items: [],
        totalGrossAmount: 100,
        totalDiscount: 0,
        totalTaxableAmount: 100,
        totalCgst: 0,
        totalSgst: 0,
        totalIgst: 0,
        totalCess: 0,
        totalTax: 0,
        roundOff: 0,
        grandTotal: 100,
        amountInWords: 'One Hundred',
        paidAmount: 0,
        balanceAmount: 100,
        paymentStatus: 'UNPAID',
        paymentMode: 'CREDIT',
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-01T00:00:00Z',
      });

      const tombstonesBefore = testStorage.getItem(STORAGE_KEYS.TOMBSTONES);
      const logSpy = vi.spyOn(auditTrail, 'logEvent');

      expect(() => db.deleteParty(party.id)).toThrow(EntityReferencedError);
      expect(db.getParties().some((p) => p.id === party.id)).toBe(true);
      expect(testStorage.getItem(STORAGE_KEYS.TOMBSTONES)).toBe(tombstonesBefore);
      expect(logSpy).not.toHaveBeenCalled();
    });

    it('deletes an unreferenced party and logs an audit event', () => {
      const party: Party = {
        id: 'party-free-1',
        name: 'Free Party',
        type: 'CUSTOMER',
        phone: '9999999999',
        billingAddress: 'Addr',
        stateCode: '27',
        openingBalance: 0,
        openingBalanceType: 'TO_RECEIVE',
        currentBalance: 0,
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-01T00:00:00Z',
      };
      db.saveParty(party);
      const logSpy = vi.spyOn(auditTrail, 'logEvent');

      db.deleteParty(party.id);
      expect(db.getParties().some((p) => p.id === party.id)).toBe(false);
      expect(logSpy).toHaveBeenCalledWith(expect.objectContaining({ actionType: 'PARTY_DELETE', documentId: party.id }));
    });
  });

  describe('Storage enforcement: db.deleteBankAccount', () => {
    function makeBank(id: string): BankAccount {
      return {
        id,
        accountType: 'BANK',
        accountName: `Bank ${id}`,
        accountNumber: '9999',
        ifscCode: 'SBIN0001',
        bankName: 'SBI',
        openingBalance: 0,
        isDefault: false,
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-01T00:00:00Z',
      };
    }

    it('blocks deletion on a cash-bank transfer, an expense, and a loan disbursement', () => {
      const bTxn = makeBank('bank-cb');
      const bExp = makeBank('bank-exp');
      const bLoan = makeBank('bank-loan');
      db.saveBankAccount(bTxn);
      db.saveBankAccount(bExp);
      db.saveBankAccount(bLoan);

      db.saveCashBankTransaction({
        id: 'cbt-1',
        txnNumber: 'TXN-1',
        type: 'TRANSFER',
        date: '2026-12-01',
        amount: 500,
        fromAccountId: bTxn.id,
        toAccountId: 'ACC_CASH',
        description: 'Transfer',
        createdAt: '2026-12-01T00:00:00Z',
      });

      db.saveExpense({
        id: 'exp-1',
        title: 'Power bill',
        category: 'Electricity & Water',
        date: '2026-12-01',
        amount: 200,
        taxableAmount: 200,
        gstRate: 0,
        cgstAmount: 0,
        sgstAmount: 0,
        igstAmount: 0,
        taxAmount: 0,
        paymentMode: 'BANK_TRANSFER',
        bankAccountId: bExp.id,
        itcEligible: false,
        createdAt: '2026-12-01T00:00:00Z',
      });

      db.set(STORAGE_KEYS.LOAN_TXNS, [
        {
          id: 'ltxn-1',
          loanId: 'loan-1',
          date: '2026-12-01',
          type: 'DISBURSEMENT',
          principalPaid: 0,
          interestPaid: 0,
          totalAmount: 10000,
          remainingPrincipal: 10000,
          paymentMode: 'BANK',
          bankAccountId: bLoan.id,
          createdAt: '2026-12-01T00:00:00Z',
        } satisfies LoanTransaction,
      ]);

      expect(() => db.deleteBankAccount(bTxn.id)).toThrow(EntityReferencedError);
      expect(() => db.deleteBankAccount(bExp.id)).toThrow(EntityReferencedError);
      expect(() => db.deleteBankAccount(bLoan.id)).toThrow(EntityReferencedError);
      expect(db.getBankAccounts().some((b) => b.id === bTxn.id)).toBe(true);
      expect(db.getBankAccounts().some((b) => b.id === bExp.id)).toBe(true);
      expect(db.getBankAccounts().some((b) => b.id === bLoan.id)).toBe(true);
    });

    it('still prevents deleting ACC_CASH and deletes an unreferenced bank account', () => {
      const bFree = makeBank('bank-free');
      db.saveBankAccount(bFree);

      db.deleteBankAccount('ACC_CASH');
      expect(db.getBankAccounts().some((b) => b.id === 'ACC_CASH')).toBe(true);

      db.deleteBankAccount(bFree.id);
      expect(db.getBankAccounts().some((b) => b.id === bFree.id)).toBe(false);
    });
  });
});
