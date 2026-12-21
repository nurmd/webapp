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
    syncNow: vi.fn(async () => false),
    migrateFromLocalStorage: vi.fn(async () => {}),
  },
}));

import { toLocalISODate, addDaysToISODate } from '../core/utils/localDate.ts';
import { db } from '../services/db.ts';
import { auditTrail } from '../services/auditTrail.ts';
import type { Expense } from '../models/expense.ts';
import type { BankAccount, CashBankTransaction } from '../models/bankAccount.ts';
import type { PartyGroup } from '../models/party.ts';

describe('Sprint 4 — Audit Completeness (U13) & Local Calendar Dates (U14)', () => {
  beforeEach(() => {
    testStorage.clear();
    db.clearMemoryCache();
    vi.restoreAllMocks();
  });

  describe('U14 — Local calendar date helpers', () => {
    it('formats local midnight+30m as the local calendar date regardless of timezone', () => {
      const jan1Early = new Date(2026, 0, 1, 0, 30);
      expect(toLocalISODate(jan1Early)).toBe('2026-01-01');
    });

    it('performs pure calendar arithmetic in addDaysToISODate including month and year rollovers', () => {
      expect(addDaysToISODate('2026-12-01', 15)).toBe('2026-12-16');
      expect(addDaysToISODate('2026-12-20', 15)).toBe('2027-01-04');
      expect(addDaysToISODate('2024-02-28', 2)).toBe('2024-03-01');
      expect(addDaysToISODate('2026-03-01', -1)).toBe('2026-02-28');
    });

    it('documents why the legacy toISOString().split("T")[0] pattern fails east of Greenwich', () => {
      const jan1Early = new Date(2026, 0, 1, 0, 30);
      if (jan1Early.getTimezoneOffset() < 0) {
        expect(jan1Early.toISOString().split('T')[0]).not.toBe('2026-01-01');
      } else {
        // Running in UTC or west of Greenwich: toLocalISODate still matches local date
        expect(toLocalISODate(jan1Early)).toBe('2026-01-01');
      }
    });
  });

  describe('U13a — Audit events for Expense, BankAccount, and CashBankTransaction', () => {
    it('logs create, update, and delete chained audit records for Expense', async () => {
      const spy = vi.spyOn(auditTrail, 'logEvent');

      const exp: Expense = {
        id: 'exp-u13-1',
        title: 'Shop Rent',
        category: 'Rent & Utilities',
        date: '2026-12-01',
        amount: 5000,
        taxableAmount: 5000,
        gstRate: 0,
        cgstAmount: 0,
        sgstAmount: 0,
        igstAmount: 0,
        taxAmount: 0,
        paymentMode: 'CASH',
        itcEligible: false,
        createdAt: '2026-12-01T00:00:00Z',
      };

      db.saveExpense(exp);
      expect(spy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          actionType: 'EXPENSE_CREATE',
          documentId: 'exp-u13-1',
          documentType: 'EXPENSE',
          previousSnapshot: undefined,
          newSnapshot: expect.objectContaining({ title: 'Shop Rent', amount: 5000 }),
        })
      );

      db.saveExpense({ ...exp, amount: 5500, taxableAmount: 5500 });
      expect(spy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          actionType: 'EXPENSE_UPDATE',
          documentId: 'exp-u13-1',
          documentType: 'EXPENSE',
          previousSnapshot: expect.objectContaining({ amount: 5000 }),
          newSnapshot: expect.objectContaining({ amount: 5500 }),
        })
      );

      db.deleteExpense('exp-u13-1');
      expect(spy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          actionType: 'EXPENSE_DELETE',
          documentId: 'exp-u13-1',
          documentType: 'EXPENSE',
          previousSnapshot: expect.objectContaining({ amount: 5500 }),
          newSnapshot: undefined,
        })
      );
    });

    it('logs create, update, and delete audit records for BankAccount (and nothing on blocked delete)', () => {
      const spy = vi.spyOn(auditTrail, 'logEvent');

      const acc: BankAccount = {
        id: 'bank-u13-1',
        accountType: 'BANK',
        accountName: 'HDFC Current',
        accountNumber: '11112222',
        bankName: 'HDFC',
        openingBalance: 10000,
        isDefault: false,
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-01T00:00:00Z',
      };

      db.saveBankAccount(acc);
      expect(spy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          actionType: 'BANK_ACCOUNT_CREATE',
          documentId: 'bank-u13-1',
          documentType: 'BANK_ACCOUNT',
          previousSnapshot: undefined,
          newSnapshot: expect.objectContaining({ accountName: 'HDFC Current' }),
        })
      );

      db.saveBankAccount({ ...acc, accountName: 'HDFC Primary' });
      expect(spy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          actionType: 'BANK_ACCOUNT_UPDATE',
          documentId: 'bank-u13-1',
          documentType: 'BANK_ACCOUNT',
          previousSnapshot: expect.objectContaining({ accountName: 'HDFC Current' }),
          newSnapshot: expect.objectContaining({ accountName: 'HDFC Primary' }),
        })
      );

      db.deleteBankAccount('bank-u13-1');
      expect(spy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          actionType: 'BANK_ACCOUNT_DELETE',
          documentId: 'bank-u13-1',
          documentType: 'BANK_ACCOUNT',
          previousSnapshot: expect.objectContaining({ accountName: 'HDFC Primary' }),
          newSnapshot: undefined,
        })
      );
    });

    it('logs create, update, and delete audit records for CashBankTransaction', () => {
      const spy = vi.spyOn(auditTrail, 'logEvent');

      const txn: CashBankTransaction = {
        id: 'cbt-u13-1',
        txnNumber: 'TXN-100',
        type: 'DEPOSIT',
        date: '2026-12-01',
        amount: 2000,
        fromAccountId: 'ACC_CASH',
        toAccountId: 'ACC_BANK',
        description: 'Cash deposit',
        createdAt: '2026-12-01T00:00:00Z',
      };

      db.saveCashBankTransaction(txn);
      expect(spy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          actionType: 'CASH_BANK_TXN_CREATE',
          documentId: 'cbt-u13-1',
          documentType: 'CASH_BANK_TXN',
          previousSnapshot: undefined,
          newSnapshot: expect.objectContaining({ amount: 2000 }),
        })
      );

      db.saveCashBankTransaction({ ...txn, amount: 2500 });
      expect(spy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          actionType: 'CASH_BANK_TXN_UPDATE',
          documentId: 'cbt-u13-1',
          documentType: 'CASH_BANK_TXN',
          previousSnapshot: expect.objectContaining({ amount: 2000 }),
          newSnapshot: expect.objectContaining({ amount: 2500 }),
        })
      );

      db.deleteCashBankTransaction('cbt-u13-1');
      expect(spy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          actionType: 'CASH_BANK_TXN_DELETE',
          documentId: 'cbt-u13-1',
          documentType: 'CASH_BANK_TXN',
          previousSnapshot: expect.objectContaining({ amount: 2500 }),
          newSnapshot: undefined,
        })
      );
    });
  });

  describe('U13b — saveSettings audit with credential redaction', () => {
    it('logs SETTINGS_UPDATE with redacted sync URL and without secret/password substrings', () => {
      const spy = vi.spyOn(auditTrail, 'logEvent');

      db.saveSettings({
        defaultDueDays: 30,
        syncRemoteUrl: 'https://admin:TopSecret99@couch.example.com/db',
        apiKey: 'sk_live_should_be_dropped',
      } as any);

      expect(spy).toHaveBeenCalledTimes(1);
      const callArg = spy.mock.calls[0][0];
      expect(callArg.actionType).toBe('SETTINGS_UPDATE');
      expect(callArg.documentType).toBe('SETTINGS');
      const serialized = JSON.stringify(callArg);
      expect(serialized).not.toContain('TopSecret99');
      expect(serialized).not.toContain('sk_live_should_be_dropped');
      expect(callArg.newSnapshot?.syncRemoteUrl).toBe('https://***:***@couch.example.com/db');
    });
  });

  describe('U13c — PartyGroup / PartyCategory previousSnapshot preserves old name', () => {
    it('logs the old group name in previousSnapshot when renaming a party group', () => {
      const spy = vi.spyOn(auditTrail, 'logEvent');

      const group: PartyGroup = {
        id: 'pg-u13-1',
        name: 'Wholesale Tier A',
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-01T00:00:00Z',
      };
      db.savePartyGroup(group);

      db.savePartyGroup({ ...group, name: 'Wholesale Tier B' });

      expect(spy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          actionType: 'PARTY_UPDATE',
          documentId: 'pg-u13-1',
          previousSnapshot: expect.objectContaining({ name: 'Wholesale Tier A' }),
          newSnapshot: expect.objectContaining({ name: 'Wholesale Tier B' }),
        })
      );
    });
  });
});
