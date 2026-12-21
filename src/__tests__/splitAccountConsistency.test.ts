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

Object.defineProperty(globalThis, 'localStorage', {
  value: new TestStorage(),
  writable: true,
  configurable: true,
});

vi.mock('../services/pouchdb.ts', () => ({
  pouch: {
    putDoc: vi.fn(async () => {}),
    deleteDoc: vi.fn(async () => {}),
    getAllDocs: vi.fn(async () => []),
    syncNow: vi.fn(async () => ({ ok: true })),
    subscribeState: vi.fn(() => () => {}),
    onDataChange: vi.fn(() => () => {}),
    notifyDataChange: vi.fn(),
    getState: vi.fn(() => ({ status: 'offline', remoteUrl: '', pendingChanges: 0 })),
    migrateFromLocalStorage: vi.fn(async () => {}),
  },
}));
import { db } from '../services/db.ts';
import type { BankAccount } from '../models/bankAccount.ts';
import type { Invoice, PaymentSplit } from '../models/invoice.ts';
import type { PurchaseBill } from '../models/purchase.ts';
import type { Voucher } from '../core/accounting/voucherTypes.ts';
import {
  resolveSplitAccount,
  BANK_TENDER_MODES,
} from '../core/accounting/paymentSplitUtils.ts';
import {
  createPaymentReceiptVoucher,
  createPaymentOutVoucher,
} from '../core/accounting/ledger.ts';
import {
  runSplitAccountConsistencyRepair,
  SPLIT_ACCOUNT_CONSISTENCY_MARKER_KEY,
} from '../services/db/splitAccountConsistencyRepair.ts';

const hdfcBank: BankAccount = {
  id: 'ACC_BANK_1791014360861',
  accountName: 'HDFC BE',
  accountType: 'BANK',
  openingBalance: 0,
  isDefault: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const sbiBank: BankAccount = {
  id: 'ACC_BANK_SBI_001',
  accountName: 'SBI',
  accountType: 'BANK',
  openingBalance: 0,
  isDefault: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const accounts: BankAccount[] = [hdfcBank, sbiBank];

function makeInvoice(overrides: Partial<Invoice> = {}): Invoice {
  return {
    id: 'INV-TEST-1',
    invoiceNumber: 'INV/26-27/0001',
    invoiceType: 'B2CS',
    date: '2026-11-01',
    partyId: 'CUST-1',
    partyName: 'Aarav Traders',
    partyAddress: '',
    partyStateCode: '18',
    placeOfSupplyStateCode: '18',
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
    amountInWords: 'One Thousand Rupees Only',
    paymentStatus: 'PAID',
    paymentMode: 'CASH',
    paidAmount: 1000,
    balanceAmount: 0,
    createdAt: '2026-11-01T10:00:00.000Z',
    updatedAt: '2026-11-01T10:00:00.000Z',
    ...overrides,
  };
}

function makePurchase(overrides: Partial<PurchaseBill> = {}): PurchaseBill {
  return {
    id: 'PUR-TEST-1',
    billNumber: 'PUR/26-27/0001',
    purchaseType: 'BILL',
    date: '2026-11-01',
    supplierId: 'SUP-1',
    supplierName: 'Tara Hardware',
    items: [],
    totalGrossAmount: 500,
    totalDiscount: 0,
    totalTaxableAmount: 500,
    totalCgst: 0,
    totalSgst: 0,
    totalIgst: 0,
    totalCess: 0,
    totalTax: 0,
    roundOff: 0,
    grandTotal: 500,
    supplierAddress: '',
    supplierStateCode: '18',
    placeOfSupplyStateCode: '18',
    isIntraState: true,
    itcEligibility: 'ELIGIBLE_INPUTS',
    isRcm: false,
    paymentStatus: 'PAID',
    paymentMode: 'CASH',
    paidAmount: 500,
    balanceAmount: 0,
    createdAt: '2026-11-01T10:00:00.000Z',
    updatedAt: '2026-11-01T10:00:00.000Z',
    ...overrides,
  };
}

describe('Split Account Consistency — resolver, save-time invariant, and repair', () => {
  beforeEach(() => {
    localStorage.clear();
    db.saveBankAccount(hdfcBank);
    db.saveBankAccount(sbiBank);
  });

  describe('resolveSplitAccount', () => {
    it('forces CASH splits to ACC_CASH / Cash-in-hand even when a bank accountId is passed', () => {
      const resolved = resolveSplitAccount(
        { id: 's1', mode: 'CASH', amount: 1695, accountId: hdfcBank.id, accountName: 'HDFC BE' },
        accounts
      );
      expect(resolved.accountId).toBe('ACC_CASH');
      expect(resolved.accountName).toBe('Cash-in-hand');

      const resolvedEmpty = resolveSplitAccount({ id: 's2', mode: 'CASH', amount: 100 }, accounts);
      expect(resolvedEmpty.accountId).toBe('ACC_CASH');
      expect(resolvedEmpty.accountName).toBe('Cash-in-hand');
    });

    it('keeps valid BANK accounts and falls back to default bank (never ACC_CASH) for every bank mode', () => {
      for (const mode of BANK_TENDER_MODES) {
        const withSbi = resolveSplitAccount(
          { id: 's-ok', mode, amount: 500, accountId: sbiBank.id },
          accounts
        );
        expect(withSbi.accountId).toBe(sbiBank.id);
        expect(withSbi.accountName).toBe('SBI');

        const withCashAcc = resolveSplitAccount(
          { id: 's-cash', mode, amount: 500, accountId: 'ACC_CASH', accountName: 'Cash-in-hand' },
          accounts
        );
        expect(withCashAcc.accountId).toBe(hdfcBank.id);
        expect(withCashAcc.accountName).toBe('HDFC BE');

        const withMissingAcc = resolveSplitAccount(
          { id: 's-missing', mode, amount: 500, accountId: 'ACC_DELETED' },
          accounts
        );
        expect(withMissingAcc.accountId).toBe(hdfcBank.id);
        expect(withMissingAcc.accountName).toBe('HDFC BE');

        const withNoBankList = resolveSplitAccount(
          { id: 's-nobank', mode, amount: 500, accountId: 'ACC_CASH', accountName: 'Cash-in-hand' },
          []
        );
        expect(withNoBankList.accountId).toBe('ACC_BANK');
        expect(withNoBankList.accountId).not.toBe('ACC_CASH');
      }
    });

    it('leaves CREDIT and CREDIT_NOTE splits untouched', () => {
      const credit: PaymentSplit = { id: 'sc', mode: 'CREDIT', amount: 200 };
      expect(resolveSplitAccount(credit, accounts)).toEqual(credit);

      const cn: PaymentSplit = { id: 'scn', mode: 'CREDIT_NOTE', amount: 120 };
      expect(resolveSplitAccount(cn, accounts)).toEqual(cn);
    });
  });

  describe('Save-time invariant across invoices, purchases, and vouchers', () => {
    it('normalizes mismatched splits on db.saveInvoice and db.savePurchase', () => {
      const inv = makeInvoice({
        id: 'INV-SAVE-NORM',
        paymentMode: 'SPLIT',
        paymentSplits: [
          { id: 's1', mode: 'CASH', amount: 600, accountId: hdfcBank.id, accountName: 'HDFC BE' },
          { id: 's2', mode: 'UPI', amount: 400, accountId: 'ACC_CASH', accountName: 'Cash-in-hand' },
        ],
      });
      db.saveInvoice(inv);
      const savedInv = db.getInvoices().find((i) => i.id === inv.id)!;
      expect(savedInv.paymentSplits?.[0].accountId).toBe('ACC_CASH');
      expect(savedInv.paymentSplits?.[0].accountName).toBe('Cash-in-hand');
      expect(savedInv.paymentSplits?.[1].accountId).toBe(hdfcBank.id);
      expect(savedInv.paymentSplits?.[1].accountName).toBe('HDFC BE');

      const pur = makePurchase({
        id: 'PUR-SAVE-NORM',
        paymentMode: 'SPLIT',
        paymentSplits: [
          { id: 'p1', mode: 'CASH', amount: 200, accountId: sbiBank.id, accountName: 'SBI' },
          { id: 'p2', mode: 'NET_BANKING', amount: 300, accountId: 'ACC_CASH', accountName: 'Cash-in-hand' },
        ],
      });
      db.savePurchase(pur);
      const savedPur = db.getPurchases().find((p) => p.id === pur.id)!;
      expect(savedPur.paymentSplits?.[0].accountId).toBe('ACC_CASH');
      expect(savedPur.paymentSplits?.[1].accountId).toBe(hdfcBank.id);
    });

    it('derives voucher entries and narration consistently in createPaymentReceiptVoucher and createPaymentOutVoucher', () => {
      const rcpt = createPaymentReceiptVoucher({
        receiptNumber: 'RCPT-NORM-1',
        date: '2026-11-01',
        customerId: 'CUST-1',
        customerName: 'Aarav Traders',
        bankAccountId: hdfcBank.id,
        bankAccountName: hdfcBank.accountName,
        paymentSplits: [
          { mode: 'CASH', amount: 300, accountId: hdfcBank.id, accountName: 'HDFC BE' },
          { mode: 'UPI', amount: 700, accountId: 'ACC_CASH', accountName: 'Cash-in-hand' },
        ],
      });
      const cashEntry = rcpt.entries.find((e) => e.debit === 300);
      const upiEntry = rcpt.entries.find((e) => e.debit === 700);
      expect(cashEntry?.accountId).toBe('ACC_CASH');
      expect(cashEntry?.narration).toContain('via CASH');
      expect(upiEntry?.accountId).toBe(hdfcBank.id);
      expect(upiEntry?.narration).toContain('via UPI');

      const pymt = createPaymentOutVoucher({
        voucherNumber: 'PYMT-NORM-1',
        date: '2026-11-01',
        supplierId: 'SUP-1',
        supplierName: 'Tara Hardware',
        bankAccountId: sbiBank.id,
        bankAccountName: sbiBank.accountName,
        paymentSplits: [
          { mode: 'CASH', amount: 250, accountId: sbiBank.id, accountName: 'SBI' },
          { mode: 'BANK', amount: 250, accountId: 'ACC_CASH', accountName: 'Cash-in-hand' },
        ],
      });
      const outCash = pymt.entries.find((e) => e.credit === 250 && e.accountId === 'ACC_CASH');
      const outBank = pymt.entries.find((e) => e.credit === 250 && e.accountId === sbiBank.id);
      expect(outCash?.narration).toContain('via CASH');
      expect(outBank?.narration).toContain('via BANK');
    });
  });

  describe('runSplitAccountConsistencyRepair', () => {
    it('repairs all 4 production inconsistency shapes, preserves amounts and consistent docs, and is idempotent', () => {
      // Seed inconsistent documents directly into storage (simulating legacy pre-invariant data)
      const inv1225 = makeInvoice({
        id: 'INV-1225',
        invoiceNumber: 'INV/26-27/1225',
        grandTotal: 1695,
        paidAmount: 1695,
        paymentMode: 'CASH',
        paymentSplits: [
          { id: 's-1225', mode: 'CASH', amount: 1695, accountId: hdfcBank.id, accountName: 'HDFC BE' },
        ],
      });
      const vch1225: Voucher = {
        id: 'VCH-1225',
        voucherNumber: 'VCH-RCPT-INV-INV/26-27/1225',
        voucherType: 'RECEIPT',
        date: '2026-11-01',
        sourceDocumentId: inv1225.id,
        sourceDocumentType: 'INVOICE',
        totalAmount: 1695,
        narration: 'Payment received from Aarav Traders via CASH',
        entries: [
          { accountId: hdfcBank.id, accountName: 'HDFC BE', debit: 1695, credit: 0, narration: 'Payment received via CASH' },
          { accountId: 'CUST-1', accountName: 'Aarav Traders', debit: 0, credit: 1695 },
        ],
        createdAt: '2026-11-01T10:00:00.000Z',
      };

      const inv1170 = makeInvoice({
        id: 'INV-1170',
        invoiceNumber: 'INV/26-27/1170',
        grandTotal: 850,
        paidAmount: 850,
        paymentMode: 'CASH',
        paymentSplits: [
          { id: 's-1170', mode: 'CASH', amount: 850, accountId: sbiBank.id, accountName: 'SBI' },
        ],
      });
      const vch1170: Voucher = {
        id: 'VCH-1170',
        voucherNumber: 'VCH-RCPT-INV-INV/26-27/1170',
        voucherType: 'RECEIPT',
        date: '2026-11-01',
        sourceDocumentId: inv1170.id,
        sourceDocumentType: 'INVOICE',
        totalAmount: 850,
        narration: 'Payment received via UPI',
        entries: [
          { accountId: sbiBank.id, accountName: 'SBI', debit: 850, credit: 0, narration: 'Payment received via UPI' },
          { accountId: 'CUST-1', accountName: 'Aarav Traders', debit: 0, credit: 850 },
        ],
        createdAt: '2026-11-01T10:00:00.000Z',
      };

      const inv0111 = makeInvoice({
        id: 'INV-0111',
        invoiceNumber: 'INV/26-27/0111',
        grandTotal: 420,
        paidAmount: 420,
        paymentMode: 'NET_BANKING',
        paymentSplits: [
          { id: 's-0111', mode: 'NET_BANKING', amount: 420, accountId: 'ACC_CASH', accountName: 'Cash-in-hand' },
        ],
      });
      const vch0111: Voucher = {
        id: 'VCH-0111',
        voucherNumber: 'VCH-RCPT-INV-INV/26-27/0111',
        voucherType: 'RECEIPT',
        date: '2026-11-01',
        sourceDocumentId: inv0111.id,
        sourceDocumentType: 'INVOICE',
        totalAmount: 420,
        narration: 'Payment received via NET_BANKING',
        entries: [
          { accountId: 'ACC_CASH', accountName: 'Cash-in-hand', debit: 420, credit: 0, narration: 'Payment received via NET_BANKING' },
          { accountId: 'CUST-1', accountName: 'Aarav Traders', debit: 0, credit: 420 },
        ],
        createdAt: '2026-11-01T10:00:00.000Z',
      };

      const inv0011 = makeInvoice({
        id: 'INV-0011',
        invoiceNumber: 'INV/26-27/0011',
        grandTotal: 300,
        paidAmount: 300,
        paymentMode: 'UPI',
        paymentSplits: [
          { id: 's-0011', mode: 'UPI', amount: 300, accountId: 'ACC_CASH', accountName: 'Cash-in-hand' },
        ],
      });
      const vch0011: Voucher = {
        id: 'VCH-0011',
        voucherNumber: 'VCH-RCPT-INV-INV/26-27/0011',
        voucherType: 'RECEIPT',
        date: '2026-11-01',
        sourceDocumentId: inv0011.id,
        sourceDocumentType: 'INVOICE',
        totalAmount: 300,
        narration: 'Payment received via UPI',
        entries: [
          { accountId: hdfcBank.id, accountName: 'HDFC BE', debit: 300, credit: 0, narration: 'Payment received via UPI' },
          { accountId: 'CUST-1', accountName: 'Aarav Traders', debit: 0, credit: 300 },
        ],
        createdAt: '2026-11-01T10:00:00.000Z',
      };

      const consistentInv = makeInvoice({
        id: 'INV-CONSISTENT',
        invoiceNumber: 'INV/26-27/0999',
        grandTotal: 500,
        paidAmount: 500,
        paymentMode: 'CASH',
        paymentSplits: [
          { id: 's-ok', mode: 'CASH', amount: 500, accountId: 'ACC_CASH', accountName: 'Cash-in-hand' },
        ],
        updatedAt: '2026-09-01T00:00:00.000Z',
      });

      db.set('gst_invoices', [inv1225, inv1170, inv0111, inv0011, consistentInv]);
      db.set('gst_vouchers', [vch1225, vch1170, vch0111, vch0011]);

      const report1 = runSplitAccountConsistencyRepair();
      expect(report1).toEqual({ skipped: false, invoices: 4, purchases: 0, vouchers: 2 });
      expect(localStorage.getItem(SPLIT_ACCOUNT_CONSISTENCY_MARKER_KEY)).toBeTruthy();

      const afterInvs = db.getInvoices();
      const after1225 = afterInvs.find((i) => i.id === 'INV-1225')!;
      expect(after1225.paymentMode).toBe('BANK');
      expect(after1225.paymentSplits?.[0]).toMatchObject({
        mode: 'BANK',
        amount: 1695,
        accountId: hdfcBank.id,
      });

      const after1170 = afterInvs.find((i) => i.id === 'INV-1170')!;
      expect(after1170.paymentMode).toBe('UPI');
      expect(after1170.paymentSplits?.[0]).toMatchObject({
        mode: 'UPI',
        amount: 850,
        accountId: sbiBank.id,
      });

      const after0111 = afterInvs.find((i) => i.id === 'INV-0111')!;
      expect(after0111.paymentMode).toBe('CASH');
      expect(after0111.paymentSplits?.[0]).toMatchObject({
        mode: 'CASH',
        amount: 420,
        accountId: 'ACC_CASH',
      });

      const after0011 = afterInvs.find((i) => i.id === 'INV-0011')!;
      expect(after0011.paymentMode).toBe('UPI');
      expect(after0011.paymentSplits?.[0]).toMatchObject({
        mode: 'UPI',
        amount: 300,
        accountId: hdfcBank.id,
      });

      // Consistent invoice was not touched (same updatedAt)
      const afterConsistent = afterInvs.find((i) => i.id === 'INV-CONSISTENT')!;
      expect(afterConsistent.updatedAt).toBe('2026-09-01T00:00:00.000Z');

      // Voucher entry narrations updated, amounts and accounts untouched
      const afterVouchers = db.getVouchers();
      const afterVch1225 = afterVouchers.find((v) => v.id === 'VCH-1225')!;
      expect(afterVch1225.entries[0].accountId).toBe(hdfcBank.id);
      expect(afterVch1225.entries[0].debit).toBe(1695);
      expect(afterVch1225.entries[0].narration).toBe('Payment received via BANK');
      expect(afterVch1225.narration).toBe('Payment received from Aarav Traders via BANK');

      const afterVch0111 = afterVouchers.find((v) => v.id === 'VCH-0111')!;
      expect(afterVch0111.entries[0].accountId).toBe('ACC_CASH');
      expect(afterVch0111.entries[0].debit).toBe(420);
      expect(afterVch0111.entries[0].narration).toBe('Payment received via CASH');
      expect(afterVch0111.narration).toBe('Payment received via CASH');

      // Second run is a no-op
      const report2 = runSplitAccountConsistencyRepair();
      expect(report2).toEqual({ skipped: true, invoices: 0, purchases: 0, vouchers: 0 });
    });
  });
});
