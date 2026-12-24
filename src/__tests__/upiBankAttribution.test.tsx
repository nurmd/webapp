// @vitest-environment happy-dom
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

import { describe, it, expect, beforeEach, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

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
import { BankAccount } from '../models/bankAccount.ts';
import { CompanyProfile } from '../models/company.ts';
import { Party } from '../models/party.ts';
import { Invoice } from '../models/invoice.ts';
import { PurchaseBill } from '../models/purchase.ts';
import { useInvoiceActions } from '../hooks/useInvoiceActions.ts';
import { usePurchaseActions } from '../hooks/usePurchaseActions.ts';
import { usePartyActions } from '../hooks/usePartyActions.ts';
import { resolveAccountForSplit } from '../core/accounting/ledger.ts';
import {
  computeCashBankSummary,
  LEGACY_BANK_ACCOUNT_ID,
} from '../core/accounting/cashBankCalculator.ts';

const sampleCompany: CompanyProfile = {
  id: 'CMP-01',
  businessName: 'Acme Traders',
  phone: '9876500000',
  email: 'info@acme.com',
  gstin: '27AAAAA0000A1Z5',
  pan: 'AAAAA0000A',
  stateCode: '27',
  address: 'Mumbai',
  pincode: '400001',
  isGstEnabled: true,
};

const defaultBank: BankAccount = {
  id: 'BANK-HDFC-1',
  accountName: 'HDFC Primary',
  bankName: 'HDFC Bank',
  accountNumber: '111122223333',
  ifscCode: 'HDFC0000001',
  accountType: 'BANK',
  openingBalance: 0,
  isDefault: true,
  createdAt: '2026-12-24T09:00:00.000Z',
  updatedAt: '2026-12-24T09:00:00.000Z',
};

const secondaryBank: BankAccount = {
  id: 'BANK-ICICI-2',
  accountName: 'ICICI Secondary',
  bankName: 'ICICI Bank',
  accountNumber: '444455556666',
  ifscCode: 'ICIC0000002',
  accountType: 'BANK',
  openingBalance: 0,
  isDefault: false,
  createdAt: '2026-12-24T09:00:00.000Z',
  updatedAt: '2026-12-24T09:00:00.000Z',
};

const customerParty: Party = {
  id: 'PARTY-CUST-1',
  name: 'Rohan Traders',
  type: 'CUSTOMER',
  phone: '9876543210',
  stateCode: '27',
  billingAddress: 'Mumbai',
  currentBalance: 0,
  createdAt: '2026-12-24T09:00:00.000Z',
  updatedAt: '2026-12-24T09:00:00.000Z',
};

const supplierParty: Party = {
  id: 'PARTY-SUPP-1',
  name: 'Shree Distributors',
  type: 'SUPPLIER',
  phone: '9876543211',
  stateCode: '27',
  billingAddress: 'Mumbai',
  currentBalance: 0,
  createdAt: '2026-12-24T09:00:00.000Z',
  updatedAt: '2026-12-24T09:00:00.000Z',
};

function renderHook<T>(useHookFn: () => T): { result: { current: T } } {
  const result = { current: undefined as unknown as T };
  function Harness() {
    result.current = useHookFn();
    return null;
  }
  const container = document.createElement('div');
  const root = createRoot(container);
  act(() => {
    root.render(<Harness />);
  });
  return { result };
}

describe('UPI bank attribution regression', () => {
  beforeEach(() => {
    testStorage.clear();
    inMemoryDocs.clear();
    db.saveCompany(sampleCompany);
    db.saveBankAccount(defaultBank);
    db.saveBankAccount(secondaryBank);
    db.saveParty(customerParty);
    db.saveParty(supplierParty);
  });

  it('attributes new invoice UPI split (without accountId) to default bank and avoids Legacy Bank', () => {
    const showToast = vi.fn();
    const { result } = renderHook(() => useInvoiceActions({ showToast }));

    const newInvoice: Invoice = {
      id: 'INV-UPI-1',
      invoiceNumber: 'INV-1001',
      invoiceType: 'B2CS',
      date: '2026-12-24',
      partyId: customerParty.id,
      partyName: customerParty.name,
      partyAddress: 'Mumbai',
      partyStateCode: '27',
      placeOfSupplyStateCode: '27',
      isIntraState: true,
      items: [
        {
          id: 'line-1',
          itemId: 'ITEM-1',
          name: 'Widget',
          hsnSacCode: '8471',
          unit: 'PCS',
          quantity: 1,
          unitPrice: 1000,
          gstRate: 0,
          taxableAmount: 1000,
          cgstAmount: 0,
          sgstAmount: 0,
          igstAmount: 0,
          cessAmount: 0,
          totalAmount: 1000,
        },
      ],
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
      paidAmount: 1000,
      balanceAmount: 0,
      paymentStatus: 'PAID',
      paymentMode: 'UPI',
      paymentSplits: [{ id: 's-upi', mode: 'UPI', amount: 1000 }],
      createdAt: '2026-12-24T10:00:00.000Z',
      updatedAt: '2026-12-24T10:00:00.000Z',
    };

    act(() => {
      result.current.handleSaveInvoice(newInvoice);
    });

    const persistedInv = db.getInvoices().find((i) => i.id === 'INV-UPI-1')!;
    expect(persistedInv.paymentSplits?.[0].accountId).toBe(defaultBank.id);

    const receiptVoucher = db
      .getVouchers()
      .find((v) => v.voucherType === 'RECEIPT' && v.sourceDocumentId === 'INV-UPI-1')!;
    expect(receiptVoucher).toBeDefined();

    const bankDebit = receiptVoucher.entries.find((e) => e.debit > 0);
    expect(bankDebit?.accountId).toBe(defaultBank.id);
    expect(bankDebit?.accountId).not.toBe('ACC_BANK');

    const summary = computeCashBankSummary({
      accounts: db.getBankAccounts(),
      vouchers: db.getVouchers(),
      invoices: db.getInvoices(),
      purchases: db.getPurchases(),
      expenses: db.getExpenses(),
      transactions: db.getCashBankTransactions(),
    });

    expect(summary.accountBalances[defaultBank.id]).toBe(1000);
    expect(summary.accountBalances[LEGACY_BANK_ACCOUNT_ID]).toBeUndefined();
    expect(summary.virtualAccounts?.some((a) => a.id === LEGACY_BANK_ACCOUNT_ID)).toBeFalsy();
  });

  it('attributes new purchase bill UPI split (without accountId) to default bank and avoids Legacy Bank', () => {
    const showToast = vi.fn();
    const { result } = renderHook(() => usePurchaseActions({ showToast }));

    const newBill: PurchaseBill = {
      id: 'PUR-UPI-1',
      billNumber: 'PB-2001',
      purchaseType: 'BILL',
      date: '2026-12-24',
      supplierId: supplierParty.id,
      supplierName: supplierParty.name,
      supplierAddress: 'Mumbai',
      supplierStateCode: '27',
      placeOfSupplyStateCode: '27',
      isIntraState: true,
      itcEligibility: 'ELIGIBLE_INPUTS',
      isRcm: false,
      items: [
        {
          id: 'pline-1',
          itemId: 'ITEM-1',
          name: 'Raw Material',
          hsnSacCode: '8471',
          unit: 'PCS',
          quantity: 1,
          unitPrice: 750,
          gstRate: 0,
          taxableAmount: 750,
          cgstAmount: 0,
          sgstAmount: 0,
          igstAmount: 0,
          cessAmount: 0,
          totalAmount: 750,
        },
      ],
      totalGrossAmount: 750,
      totalDiscount: 0,
      totalTaxableAmount: 750,
      totalCgst: 0,
      totalSgst: 0,
      totalIgst: 0,
      totalCess: 0,
      totalTax: 0,
      roundOff: 0,
      grandTotal: 750,
      paidAmount: 750,
      balanceAmount: 0,
      paymentStatus: 'PAID',
      paymentMode: 'UPI',
      paymentSplits: [{ id: 's-upi', mode: 'UPI', amount: 750 }],
      createdAt: '2026-12-24T10:05:00.000Z',
      updatedAt: '2026-12-24T10:05:00.000Z',
    };

    act(() => {
      result.current.handleSavePurchase(newBill);
    });

    const paymentVoucher = db
      .getVouchers()
      .find((v) => v.voucherType === 'PAYMENT' && v.sourceDocumentId === 'PUR-UPI-1')!;
    expect(paymentVoucher).toBeDefined();

    const bankCredit = paymentVoucher.entries.find((e) => e.credit > 0);
    expect(bankCredit?.accountId).toBe(defaultBank.id);
    expect(bankCredit?.accountId).not.toBe('ACC_BANK');

    const summary = computeCashBankSummary({
      accounts: db.getBankAccounts(),
      vouchers: db.getVouchers(),
      invoices: db.getInvoices(),
      purchases: db.getPurchases(),
      expenses: db.getExpenses(),
      transactions: db.getCashBankTransactions(),
    });

    expect(summary.accountBalances[defaultBank.id]).toBe(-750);
    expect(summary.accountBalances[LEGACY_BANK_ACCOUNT_ID]).toBeUndefined();
    expect(summary.virtualAccounts?.some((a) => a.id === LEGACY_BANK_ACCOUNT_ID)).toBeFalsy();
  });

  it('attributes single UPI party payment without bankAccountId to default bank, while honoring explicit bank selection', () => {
    const showToast = vi.fn();
    const { result } = renderHook(() => usePartyActions({ showToast, company: sampleCompany }));

    act(() => {
      result.current.handleRecordPartyPayment(
        customerParty,
        600,
        'UPI',
        'UPI receipt without bankAccountId',
        'IN'
      );
    });

    const vouchersAfterDefault = db.getVouchers().filter((v) => v.voucherType === 'RECEIPT');
    expect(vouchersAfterDefault).toHaveLength(1);
    const defaultDebit = vouchersAfterDefault[0].entries.find((e) => e.debit > 0);
    expect(defaultDebit?.accountId).toBe(defaultBank.id);
    expect(defaultDebit?.accountId).not.toBe('ACC_BANK');

    act(() => {
      result.current.handleRecordPartyPayment(
        customerParty,
        400,
        'UPI',
        'UPI receipt with explicit secondary bank',
        'IN',
        undefined,
        0,
        secondaryBank.id
      );
    });

    const vouchersAfterExplicit = db.getVouchers().filter((v) => v.voucherType === 'RECEIPT');
    expect(vouchersAfterExplicit).toHaveLength(2);
    const explicitVoucher = vouchersAfterExplicit.find((v) => v.totalAmount === 400)!;
    const explicitDebit = explicitVoucher.entries.find((e) => e.debit > 0);
    expect(explicitDebit?.accountId).toBe(secondaryBank.id);

    const summary = computeCashBankSummary({
      accounts: db.getBankAccounts(),
      vouchers: db.getVouchers(),
      invoices: db.getInvoices(),
      purchases: db.getPurchases(),
      expenses: db.getExpenses(),
      transactions: db.getCashBankTransactions(),
    });

    expect(summary.accountBalances[defaultBank.id]).toBe(600);
    expect(summary.accountBalances[secondaryBank.id]).toBe(400);
    expect(summary.accountBalances[LEGACY_BANK_ACCOUNT_ID]).toBeUndefined();
    expect(summary.virtualAccounts?.some((a) => a.id === LEGACY_BANK_ACCOUNT_ID)).toBeFalsy();
  });

  it('honors explicit secondary bank selection on invoice UPI split over default bank', () => {
    const showToast = vi.fn();
    const { result } = renderHook(() => useInvoiceActions({ showToast }));

    const explicitInv: Invoice = {
      id: 'INV-UPI-EXPLICIT',
      invoiceNumber: 'INV-1002',
      invoiceType: 'B2CS',
      date: '2026-12-24',
      partyId: customerParty.id,
      partyName: customerParty.name,
      partyAddress: 'Mumbai',
      partyStateCode: '27',
      placeOfSupplyStateCode: '27',
      isIntraState: true,
      items: [
        {
          id: 'line-1',
          itemId: 'ITEM-1',
          name: 'Widget',
          hsnSacCode: '8471',
          unit: 'PCS',
          quantity: 1,
          unitPrice: 500,
          gstRate: 0,
          taxableAmount: 500,
          cgstAmount: 0,
          sgstAmount: 0,
          igstAmount: 0,
          cessAmount: 0,
          totalAmount: 500,
        },
      ],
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
      amountInWords: 'Five Hundred Rupees Only',
      paidAmount: 500,
      balanceAmount: 0,
      paymentStatus: 'PAID',
      paymentMode: 'UPI',
      paymentSplits: [
        {
          id: 's-upi',
          mode: 'UPI',
          amount: 500,
          accountId: secondaryBank.id,
          accountName: secondaryBank.accountName,
        },
      ],
      createdAt: '2026-12-24T10:10:00.000Z',
      updatedAt: '2026-12-24T10:10:00.000Z',
    };

    act(() => {
      result.current.handleSaveInvoice(explicitInv);
    });

    const receiptVoucher = db
      .getVouchers()
      .find((v) => v.voucherType === 'RECEIPT' && v.sourceDocumentId === 'INV-UPI-EXPLICIT')!;
    const bankDebit = receiptVoucher.entries.find((e) => e.debit > 0);
    expect(bankDebit?.accountId).toBe(secondaryBank.id);
  });

  it('preserves resolveAccountForSplit({ mode: "UPI" }) default to ACC_BANK when no bank info is supplied', () => {
    const resolved = resolveAccountForSplit({ mode: 'UPI' });
    expect(resolved.accountId).toBe('ACC_BANK');
  });
});
