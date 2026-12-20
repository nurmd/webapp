import { describe, it, expect, beforeEach, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

// Mock localStorage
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

const { inMemoryDocs } = vi.hoisted(() => {
  return { inMemoryDocs: new Map<string, any>() };
});

vi.mock('../services/pouchdb.ts', () => {
  return {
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
          .filter(([k]: [string, any]) => k.startsWith(prefix))
          .map(([, v]: [string, any]) => ({ ...v }));
      }),
      syncNow: vi.fn(async () => ({ ok: true })),
      subscribeState: vi.fn(() => () => {}),
      onDataChange: vi.fn(() => () => {}),
      notifyDataChange: vi.fn(),
      getState: vi.fn(() => ({ status: 'offline', remoteUrl: '', pendingChanges: 0 })),
      migrateFromLocalStorage: vi.fn(async () => {}),
    },
  };
});

import { db } from '../services/db.ts';
import { Party } from '../models/party.ts';
import { Invoice } from '../models/invoice.ts';
import { PurchaseBill } from '../models/purchase.ts';
import { Voucher } from '../core/accounting/voucherTypes.ts';
import { CompanyProfile } from '../models/company.ts';
import { usePartyPassbook, type UsePartyPassbookParams } from '../components/Parties/usePartyPassbook.ts';
import { buildPartyPassbook, computePartyLiveBalance } from '../components/Parties/partyPassbook.ts';
import {
  matchUnallocatedReceipts,
  matchUnallocatedPaymentsToPurchases,
  matchUnallocatedPaymentsToCreditNotes,
  matchUnallocatedReceiptsToDebitNotes,
} from '../core/accounting/receiptInvoiceMatching.ts';
import { computePartyBalance } from '../core/accounting/partyBalance.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const dummyCompany: CompanyProfile = {
  id: 'COMP-TEST',
  businessName: 'Test Enterprises',
  gstin: '27AABCU9603R1ZM',
  pan: 'AABCU9603R',
  stateCode: '27',
  address: '123 Test St',
  pincode: '400001',
  phone: '9876543210',
  email: 'test@example.com',
  isGstEnabled: true,
};

function makeParty(overrides: Partial<Party> = {}): Party {
  return {
    id: 'CUST-1',
    name: 'Party 1',
    type: 'CUSTOMER',
    phone: '9999999999',
    billingAddress: 'Test Address',
    stateCode: '27',
    openingBalance: 0,
    currentBalance: 0,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

function makeInvoice(overrides: Partial<Invoice> = {}): Invoice {
  return {
    id: 'INV-1',
    invoiceNumber: 'INV-1001',
    invoiceType: 'B2B',
    date: '2026-11-01',
    partyId: 'CUST-1',
    partyName: 'Party 1',
    partyAddress: 'Test Address',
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
    amountInWords: '',
    paidAmount: 0,
    balanceAmount: 1000,
    paymentStatus: 'UNPAID',
    paymentMode: 'CREDIT',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

function makePurchase(overrides: Partial<PurchaseBill> = {}): PurchaseBill {
  return {
    id: 'PUR-1',
    billNumber: 'BILL-1001',
    purchaseType: 'BILL',
    date: '2026-11-01',
    supplierId: 'SUPP-1',
    supplierName: 'Supplier 1',
    supplierAddress: 'Test Address',
    supplierStateCode: '27',
    placeOfSupplyStateCode: '27',
    isIntraState: true,
    items: [],
    itcEligibility: 'ALL_OTHER_ITC',
    isRcm: false,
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
    paidAmount: 0,
    balanceAmount: 1000,
    paymentStatus: 'UNPAID',
    paymentMode: 'CREDIT',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

function makeVoucher(overrides: Partial<Voucher> = {}): Voucher {
  return {
    id: 'VCH-1',
    voucherNumber: 'VCH-1001',
    voucherType: 'RECEIPT',
    date: '2026-11-01',
    narration: 'Test voucher',
    totalAmount: 1000,
    partyId: 'CUST-1',
    partyName: 'Party 1',
    entries: [],
    paymentAllocations: [],
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

function renderPassbookHook(params: UsePartyPassbookParams): {
  result: () => ReturnType<typeof usePartyPassbook>;
  unmount: () => void;
} {
  let latestHookResult: ReturnType<typeof usePartyPassbook> | null = null;
  function TestComponent() {
    latestHookResult = usePartyPassbook(params);
    return null;
  }

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(React.createElement(TestComponent));
  });

  return {
    result: () => latestHookResult!,
    unmount: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

describe('Party Balance and Passbook Parity Suite (Aarav Traders & Nikhil Stores fixtures)', () => {
  beforeEach(() => {
    testStorage.clear();
    inMemoryDocs.clear();
  });

  it('1-4. Aarav Traders fixture: verifies recalculatePartyBalance, syncAllPartyBalances, liveNetBalance, and runningBalance === 0', () => {
    // 1. Setup Aarav Traders
    const abuParty = makeParty({
      id: 'CUST-ABU-001',
      name: 'Aarav Traders',
      type: 'CUSTOMER',
      phone: '9876500001',
      billingAddress: 'Bhiwandi',
      openingBalance: 1075,
      openingBalanceType: 'TO_RECEIVE',
      openingBalanceDate: '2026-10-01',
      currentBalance: 0,
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z',
    });
    db.saveParty(abuParty);

    // Invoices
    // INV/26-27/2026-001: 5,520 (2026-10-12 08:40) - paid
    const inv1 = makeInvoice({
      id: 'INV-ABU-001',
      invoiceNumber: 'INV/26-27/2026-001',
      date: '2026-10-12',
      createdAt: '2026-10-12T08:40:00.000Z',
      updatedAt: '2026-10-12T08:40:00.000Z',
      partyId: abuParty.id,
      partyName: abuParty.name,
      partyAddress: abuParty.billingAddress,
      totalGrossAmount: 5520,
      totalTaxableAmount: 5520,
      grandTotal: 5520,
      amountInWords: 'Five Thousand Five Hundred Twenty Only',
      paidAmount: 5520,
      balanceAmount: 0,
      paymentStatus: 'PAID',
      paymentMode: 'CASH',
    });
    db.saveInvoice(inv1);

    // INV/26-27/0032: 4,600 (2026-10-29 08:26)
    const inv2 = makeInvoice({
      id: 'INV-ABU-0032',
      invoiceNumber: 'INV/26-27/0032',
      date: '2026-10-29',
      createdAt: '2026-10-29T08:26:00.000Z',
      updatedAt: '2026-10-29T08:26:00.000Z',
      partyId: abuParty.id,
      partyName: abuParty.name,
      partyAddress: abuParty.billingAddress,
      totalGrossAmount: 4600,
      totalTaxableAmount: 4600,
      grandTotal: 4600,
      paidAmount: 0,
      balanceAmount: 4600,
      paymentStatus: 'UNPAID',
      paymentMode: 'CREDIT',
    });
    db.saveInvoice(inv2);

    // INV/26-27/0058: 9,200 (2026-11-06 08:54)
    const inv3 = makeInvoice({
      id: 'INV-ABU-0058',
      invoiceNumber: 'INV/26-27/0058',
      date: '2026-11-06',
      createdAt: '2026-11-06T08:54:00.000Z',
      updatedAt: '2026-11-06T08:54:00.000Z',
      partyId: abuParty.id,
      partyName: abuParty.name,
      partyAddress: abuParty.billingAddress,
      totalGrossAmount: 9200,
      totalTaxableAmount: 9200,
      grandTotal: 9200,
      paidAmount: 0,
      balanceAmount: 9200,
      paymentStatus: 'UNPAID',
      paymentMode: 'CREDIT',
    });
    db.saveInvoice(inv3);

    // INV/26-27/0098: 9,200 (2026-11-18 11:25)
    const inv4 = makeInvoice({
      id: 'INV-ABU-0098',
      invoiceNumber: 'INV/26-27/0098',
      date: '2026-11-18',
      createdAt: '2026-11-18T11:25:00.000Z',
      updatedAt: '2026-11-18T11:25:00.000Z',
      partyId: abuParty.id,
      partyName: abuParty.name,
      partyAddress: abuParty.billingAddress,
      totalGrossAmount: 9200,
      totalTaxableAmount: 9200,
      grandTotal: 9200,
      paidAmount: 0,
      balanceAmount: 9200,
      paymentStatus: 'UNPAID',
      paymentMode: 'CREDIT',
    });
    db.saveInvoice(inv4);

    // Receipts
    // VCH-RCPT-RCPT-765141: 5,520 (2026-10-12 13:09) - legacy receipt, NO allocations
    const rcpt1 = makeVoucher({
      id: 'VCH-RCPT-RCPT-765141',
      voucherNumber: 'RCPT-765141',
      voucherType: 'RECEIPT',
      date: '2026-10-12',
      createdAt: '2026-10-12T13:09:00.000Z',
      totalAmount: 5520,
      narration: 'Legacy receipt for 2026-001',
      partyId: abuParty.id,
      partyName: abuParty.name,
      entries: [
        { accountId: 'ACC-CASH-01', accountName: 'Cash', debit: 5520, credit: 0 },
        { accountId: abuParty.id, accountName: abuParty.name, debit: 0, credit: 5520 },
      ],
      paymentAllocations: [],
    });
    db.savePaymentVoucher(rcpt1);

    // VCH-RCPT-RCPT-477348: 4,600 (2026-10-29 10:00) -> allocated to INV-ABU-0032
    const rcpt2 = makeVoucher({
      id: 'VCH-RCPT-RCPT-477348',
      voucherNumber: 'RCPT-477348',
      voucherType: 'RECEIPT',
      date: '2026-10-29',
      createdAt: '2026-10-29T10:00:00.000Z',
      totalAmount: 4600,
      narration: 'Payment for 0032',
      partyId: abuParty.id,
      partyName: abuParty.name,
      entries: [
        { accountId: 'ACC-BANK-01', accountName: 'Bank', debit: 4600, credit: 0 },
        { accountId: abuParty.id, accountName: abuParty.name, debit: 0, credit: 4600 },
      ],
      paymentAllocations: [
        {
          documentId: inv2.id,
          documentNumber: inv2.invoiceNumber,
          documentType: 'INVOICE',
          amount: 4600,
        },
      ],
    });
    db.savePaymentVoucher(rcpt2);

    // VCH-RCPT-REC-641018: 9,200 (2026-11-06 10:00) -> allocated to INV-ABU-0058
    const rcpt3 = makeVoucher({
      id: 'VCH-RCPT-REC-641018',
      voucherNumber: 'REC-641018',
      voucherType: 'RECEIPT',
      date: '2026-11-06',
      createdAt: '2026-11-06T10:00:00.000Z',
      totalAmount: 9200,
      narration: 'Payment for 0058',
      partyId: abuParty.id,
      partyName: abuParty.name,
      entries: [
        { accountId: 'ACC-BANK-01', accountName: 'Bank', debit: 9200, credit: 0 },
        { accountId: abuParty.id, accountName: abuParty.name, debit: 0, credit: 9200 },
      ],
      paymentAllocations: [
        {
          documentId: inv3.id,
          documentNumber: inv3.invoiceNumber,
          documentType: 'INVOICE',
          amount: 9200,
        },
      ],
    });
    db.savePaymentVoucher(rcpt3);

    // VCH-RCPT-REC-470200: 10,275 (2026-11-18 12:00) -> allocated 9,200 to 0098 + 1,075 to OPENING-BALANCE
    const rcpt4 = makeVoucher({
      id: 'VCH-RCPT-REC-470200',
      voucherNumber: 'REC-470200',
      voucherType: 'RECEIPT',
      date: '2026-11-18',
      createdAt: '2026-11-18T12:00:00.000Z',
      totalAmount: 10275,
      narration: 'Payment for 0098 and Opening Balance',
      partyId: abuParty.id,
      partyName: abuParty.name,
      entries: [
        { accountId: 'ACC-BANK-01', accountName: 'Bank', debit: 10275, credit: 0 },
        { accountId: abuParty.id, accountName: abuParty.name, debit: 0, credit: 10275 },
      ],
      paymentAllocations: [
        {
          documentId: inv4.id,
          documentNumber: inv4.invoiceNumber,
          documentType: 'INVOICE',
          amount: 9200,
        },
        {
          documentId: `OPENING-BALANCE-${abuParty.id}`,
          documentNumber: 'Opening Balance',
          documentType: 'INVOICE',
          amount: 1075,
        },
      ],
    });
    db.savePaymentVoucher(rcpt4);

    // Assertion 1: db.recalculatePartyBalance(partyId) === 0
    const recalcedBalance = db.recalculatePartyBalance(abuParty.id);
    expect(recalcedBalance).toBe(0);

    // Assertion 2: After db.syncAllPartyBalances(), storedParty.currentBalance === 0
    db.syncAllPartyBalances();
    const storedAbu = db.getParties().find((p) => p.id === abuParty.id);
    expect(storedAbu).toBeDefined();
    expect(storedAbu!.currentBalance).toBe(0);

    // Assertion 3 & 4: usePartyPassbook liveNetBalance === 0 and passbook runningBalance === 0
    const hook = renderPassbookHook({
      party: storedAbu!,
      company: dummyCompany,
      invoices: db.getInvoices(),
      purchases: db.getPurchases(),
      vouchers: db.getVouchers(),
    });

    try {
      const hookResult = hook.result();
      expect(hookResult.liveNetBalance).toBe(0);
      expect(hookResult.passbook.length).toBeGreaterThan(0);
      const lastEntry = hookResult.passbook[hookResult.passbook.length - 1];
      expect(lastEntry.runningBalance).toBe(0);
    } finally {
      hook.unmount();
    }
  });

  it('1-4. Nikhil Stores fixture: verifies recalculatePartyBalance, syncAllPartyBalances, liveNetBalance, and runningBalance === 0', () => {
    // Setup Nikhil Stores
    const nitaiParty = makeParty({
      id: 'CUST-NITAI-001',
      name: 'Nikhil Stores',
      type: 'CUSTOMER',
      phone: '9876500002',
      billingAddress: 'Durgapur',
      openingBalance: 2600,
      openingBalanceType: 'TO_RECEIVE',
      openingBalanceDate: '2026-10-01',
      currentBalance: 0,
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z',
    });
    db.saveParty(nitaiParty);

    // Invoice INV/26-27/0006: 650
    const inv = makeInvoice({
      id: 'INV-NITAI-0006',
      invoiceNumber: 'INV/26-27/0006',
      date: '2026-10-15',
      createdAt: '2026-10-15T09:00:00.000Z',
      updatedAt: '2026-10-15T09:00:00.000Z',
      partyId: nitaiParty.id,
      partyName: nitaiParty.name,
      partyAddress: nitaiParty.billingAddress,
      totalGrossAmount: 650,
      totalTaxableAmount: 650,
      grandTotal: 650,
      amountInWords: 'Six Hundred Fifty Only',
      paidAmount: 0,
      balanceAmount: 650,
      paymentStatus: 'UNPAID',
      paymentMode: 'CREDIT',
    });
    db.saveInvoice(inv);

    // Receipt VCH-RCPT-REC-208647: 3,250 -> 2,600 to OPENING-BALANCE + 650 to INV-NITAI-0006
    const rcpt = makeVoucher({
      id: 'VCH-RCPT-REC-208647',
      voucherNumber: 'REC-208647',
      voucherType: 'RECEIPT',
      date: '2026-10-16',
      createdAt: '2026-10-16T10:00:00.000Z',
      totalAmount: 3250,
      narration: 'Settlement of invoice and opening balance',
      partyId: nitaiParty.id,
      partyName: nitaiParty.name,
      entries: [
        { accountId: 'ACC-BANK-01', accountName: 'Bank', debit: 3250, credit: 0 },
        { accountId: nitaiParty.id, accountName: nitaiParty.name, debit: 0, credit: 3250 },
      ],
      paymentAllocations: [
        {
          documentId: `OPENING-BALANCE-${nitaiParty.id}`,
          documentNumber: 'Opening Balance',
          documentType: 'INVOICE',
          amount: 2600,
        },
        {
          documentId: inv.id,
          documentNumber: inv.invoiceNumber,
          documentType: 'INVOICE',
          amount: 650,
        },
      ],
    });
    db.savePaymentVoucher(rcpt);

    // Assertion 1: db.recalculatePartyBalance(partyId) === 0
    const recalcedBalance = db.recalculatePartyBalance(nitaiParty.id);
    expect(recalcedBalance).toBe(0);

    // Assertion 2: After db.syncAllPartyBalances(), storedParty.currentBalance === 0
    db.syncAllPartyBalances();
    const storedNitai = db.getParties().find((p) => p.id === nitaiParty.id);
    expect(storedNitai).toBeDefined();
    expect(storedNitai!.currentBalance).toBe(0);

    // Assertion 3 & 4: usePartyPassbook liveNetBalance === 0 and passbook runningBalance === 0
    const hook = renderPassbookHook({
      party: storedNitai!,
      company: dummyCompany,
      invoices: db.getInvoices(),
      purchases: db.getPurchases(),
      vouchers: db.getVouchers(),
    });

    try {
      const hookResult = hook.result();
      expect(hookResult.liveNetBalance).toBe(0);
      expect(hookResult.passbook.length).toBeGreaterThan(0);
      const lastEntry = hookResult.passbook[hookResult.passbook.length - 1];
      expect(lastEntry.runningBalance).toBe(0);
    } finally {
      hook.unmount();
    }
  });

  it('5. Parity guard: seed 3 arbitrary parties and assert syncAllPartyBalances() === recalculatePartyBalance(id) for every party', () => {
    // Party A: Customer with opening balance, partially paid invoices, and partial receipts
    const partyA = makeParty({
      id: 'CUST-PARITY-A',
      name: 'Alpha Customer',
      type: 'CUSTOMER',
      openingBalance: 3000,
      openingBalanceType: 'TO_RECEIVE',
      currentBalance: 0,
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
    });
    db.saveParty(partyA);

    const invA = makeInvoice({
      id: 'INV-PARITY-A1',
      invoiceNumber: 'INV/PARITY/A1',
      date: '2026-11-02',
      partyId: partyA.id,
      partyName: partyA.name,
      partyAddress: partyA.billingAddress,
      grandTotal: 5000,
      paidAmount: 2000,
      balanceAmount: 3000,
      paymentStatus: 'PARTIAL',
      paymentMode: 'SPLIT',
      createdAt: '2026-11-02T10:00:00.000Z',
      updatedAt: '2026-11-02T10:00:00.000Z',
      totalGrossAmount: 5000,
      totalTaxableAmount: 5000,
    });
    db.saveInvoice(invA);

    const rcptA = makeVoucher({
      id: 'VCH-PARITY-A1',
      voucherNumber: 'RCPT-PARITY-A1',
      voucherType: 'RECEIPT',
      date: '2026-11-03',
      totalAmount: 1500,
      partyId: partyA.id,
      partyName: partyA.name,
      entries: [
        { accountId: 'ACC-CASH-01', accountName: 'Cash', debit: 1500, credit: 0 },
        { accountId: partyA.id, accountName: partyA.name, debit: 0, credit: 1500 },
      ],
      createdAt: '2026-11-03T10:00:00.000Z',
    });
    db.saveVoucher(rcptA);

    // Party B: Supplier with opening balance, purchases, debit note, and payment
    const partyB = makeParty({
      id: 'SUPP-PARITY-B',
      name: 'Beta Vendor',
      type: 'SUPPLIER',
      openingBalance: 4000,
      openingBalanceType: 'TO_PAY',
      currentBalance: 0,
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
    });
    db.saveParty(partyB);

    const purB = makePurchase({
      id: 'PUR-PARITY-B1',
      billNumber: 'BILL/PARITY/B1',
      purchaseType: 'BILL',
      date: '2026-11-02',
      supplierId: partyB.id,
      supplierName: partyB.name,
      supplierAddress: partyB.billingAddress,
      grandTotal: 8000,
      paidAmount: 3000,
      balanceAmount: 5000,
      paymentStatus: 'PARTIAL',
      paymentMode: 'SPLIT',
      createdAt: '2026-11-02T10:00:00.000Z',
      updatedAt: '2026-11-02T10:00:00.000Z',
      totalGrossAmount: 8000,
      totalTaxableAmount: 8000,
    });
    db.savePurchase(purB);

    const retB = makePurchase({
      ...purB,
      id: 'PUR-PARITY-B2-RET',
      billNumber: 'RET/PARITY/B2',
      purchaseType: 'RETURN',
      grandTotal: 1200,
      paidAmount: 0,
      balanceAmount: 1200,
      paymentStatus: 'UNPAID',
    });
    db.savePurchase(retB);

    const pmtB = makeVoucher({
      id: 'VCH-PARITY-B1',
      voucherNumber: 'PMT-PARITY-B1',
      voucherType: 'PAYMENT',
      date: '2026-11-03',
      totalAmount: 2500,
      partyId: partyB.id,
      partyName: partyB.name,
      entries: [
        { accountId: partyB.id, accountName: partyB.name, debit: 2500, credit: 0 },
        { accountId: 'ACC-BANK-01', accountName: 'Bank', debit: 0, credit: 2500 },
      ],
      createdAt: '2026-11-03T10:00:00.000Z',
    });
    db.saveVoucher(pmtB);

    // Party C: Customer with no opening balance, multiple invoices, and advance receipt exceeding invoice total
    const partyC = makeParty({
      id: 'CUST-PARITY-C',
      name: 'Gamma Customer',
      type: 'CUSTOMER',
      openingBalance: 0,
      currentBalance: 0,
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
    });
    db.saveParty(partyC);

    const invC1 = makeInvoice({
      id: 'INV-PARITY-C1',
      invoiceNumber: 'INV/PARITY/C1',
      partyId: partyC.id,
      partyName: partyC.name,
      partyAddress: partyC.billingAddress,
      grandTotal: 2000,
      paidAmount: 2000,
      balanceAmount: 0,
      paymentStatus: 'PAID',
      paymentMode: 'CASH',
      totalGrossAmount: 2000,
      totalTaxableAmount: 2000,
    });
    db.saveInvoice(invC1);

    const rcptC = makeVoucher({
      id: 'VCH-PARITY-C1',
      voucherNumber: 'RCPT-PARITY-C1',
      voucherType: 'RECEIPT',
      date: '2026-11-04',
      totalAmount: 3500, // 2000 settled + 1500 unallocated advance
      partyId: partyC.id,
      partyName: partyC.name,
      entries: [
        { accountId: 'ACC-CASH-01', accountName: 'Cash', debit: 3500, credit: 0 },
        { accountId: partyC.id, accountName: partyC.name, debit: 0, credit: 3500 },
      ],
      createdAt: '2026-11-04T10:00:00.000Z',
    });
    db.saveVoucher(rcptC);

    // Calculate oracle balances for all parties
    const allParties = db.getParties();
    const oracleMap = new Map<string, number>();
    for (const p of allParties) {
      oracleMap.set(p.id, db.recalculatePartyBalance(p.id));
    }

    // Run syncAllPartyBalances
    db.syncAllPartyBalances();

    // Verify 100% exact parity across every single party
    const syncedParties = db.getParties();
    for (const p of syncedParties) {
      const expected = oracleMap.get(p.id);
      expect(p.currentBalance).toBe(expected);
    }
  });

  it('6. Regression: a truly unallocated receipt still reduces the balance (receipt 1,000, no allocations, no invoice) -> -1,000 (credit 1,000)', () => {
    const unallocatedCust = makeParty({
      id: 'CUST-REGRESSION-UNALLOC',
      name: 'Unallocated Advance Customer',
      type: 'CUSTOMER',
      openingBalance: 0,
      currentBalance: 0,
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
    });
    db.saveParty(unallocatedCust);

    // Receipt voucher of 1,000 with no allocations and no invoice
    const rcpt = makeVoucher({
      id: 'VCH-REGRESSION-ADV-1',
      voucherNumber: 'RCPT-ADV-1000',
      voucherType: 'RECEIPT',
      date: '2026-11-05',
      totalAmount: 1000,
      narration: 'Advance deposit from customer',
      partyId: unallocatedCust.id,
      partyName: unallocatedCust.name,
      entries: [
        { accountId: 'ACC-CASH-01', accountName: 'Cash', debit: 1000, credit: 0 },
        { accountId: unallocatedCust.id, accountName: unallocatedCust.name, debit: 0, credit: 1000 },
      ],
      paymentAllocations: [],
      createdAt: '2026-11-05T10:00:00.000Z',
    });
    db.saveVoucher(rcpt);

    // Recalculate balance -> must be -1000 (credit 1,000)
    const recalced = db.recalculatePartyBalance(unallocatedCust.id);
    expect(recalced).toBe(-1000);

    // Sync all balances -> stored currentBalance must be -1000
    db.syncAllPartyBalances();
    const stored = db.getParties().find((p) => p.id === unallocatedCust.id);
    expect(stored).toBeDefined();
    expect(stored!.currentBalance).toBe(-1000);

    // Passbook liveNetBalance -> must be -1000
    const hook = renderPassbookHook({
      party: stored!,
      company: dummyCompany,
      invoices: db.getInvoices(),
      purchases: db.getPurchases(),
      vouchers: db.getVouchers(),
    });

    try {
      const hookResult = hook.result();
      expect(hookResult.liveNetBalance).toBe(-1000);
      expect(hookResult.passbook.length).toBe(1);
      expect(hookResult.passbook[0].runningBalance).toBe(-1000);
    } finally {
      hook.unmount();
    }
  });

  it('Aarav Traders regression: UNALLOCATED receipt matching same-day paid split invoice is not double-counted as advance', () => {
    const cust = makeParty({
      id: 'CUST-ABU-PROD',
      name: 'Aarav Traders Prod',
      type: 'CUSTOMER',
      openingBalance: 0,
      openingBalanceType: 'TO_RECEIVE',
      currentBalance: 0,
    });
    db.saveParty(cust);

    const paidInv = makeInvoice({
      id: 'INV-ABU-5520',
      invoiceNumber: 'INV-5520',
      date: '2026-10-12',
      partyId: cust.id,
      partyName: cust.name,
      grandTotal: 5520,
      paidAmount: 5520,
      balanceAmount: 0,
      paymentStatus: 'PAID',
      paymentMode: 'CASH',
      paymentSplits: [{ id: 'sp-5520', mode: 'CASH', amount: 5520 }],
    });
    db.saveInvoice(paidInv);

    const matchingRcpt = makeVoucher({
      id: 'VCH-ABU-5520',
      voucherNumber: 'RCPT-5520',
      voucherType: 'RECEIPT',
      date: '2026-10-12',
      totalAmount: 5520,
      partyId: cust.id,
      partyName: cust.name,
      allocationMode: 'UNALLOCATED',
      paymentAllocations: [],
      entries: [
        { accountId: 'ACC_CASH', accountName: 'Cash', debit: 5520, credit: 0 },
        { accountId: cust.id, accountName: cust.name, debit: 0, credit: 5520 },
      ],
    });
    db.savePaymentVoucher(matchingRcpt);

    expect(db.recalculatePartyBalance(cust.id)).toBe(0);
    db.syncAllPartyBalances();
    expect(db.getParties().find((p) => p.id === cust.id)?.currentBalance).toBe(0);

    const hook1 = renderPassbookHook({
      party: cust,
      company: dummyCompany,
      invoices: db.getInvoices(),
      purchases: db.getPurchases(),
      vouchers: db.getVouchers(),
    });
    try {
      expect(hook1.result().liveNetBalance).toBe(0);
    } finally {
      hook1.unmount();
    }

    // Add a second unpaid invoice of 2,190 -> both balance and passbook must equal 2,190
    const unpaidInv = makeInvoice({
      id: 'INV-ABU-2190',
      invoiceNumber: 'INV-2190',
      date: '2026-10-15',
      partyId: cust.id,
      partyName: cust.name,
      grandTotal: 2190,
      paidAmount: 0,
      balanceAmount: 2190,
      paymentStatus: 'UNPAID',
      paymentMode: 'CREDIT',
    });
    db.saveInvoice(unpaidInv);

    expect(db.recalculatePartyBalance(cust.id)).toBe(2190);
    db.syncAllPartyBalances();
    expect(db.getParties().find((p) => p.id === cust.id)?.currentBalance).toBe(2190);

    const hook2 = renderPassbookHook({
      party: cust,
      company: dummyCompany,
      invoices: db.getInvoices(),
      purchases: db.getPurchases(),
      vouchers: db.getVouchers(),
    });
    try {
      expect(hook2.result().liveNetBalance).toBe(2190);
    } finally {
      hook2.unmount();
    }
  });

  it('preserves genuine advance on the same day when amount differs (both U3 500 and same-day 600)', () => {
    const cust = makeParty({
      id: 'CUST-SAMEDAY-ADV',
      name: 'Same Day Advance Cust',
      type: 'CUSTOMER',
      openingBalance: 0,
      openingBalanceType: 'TO_RECEIVE',
      currentBalance: 0,
    });
    db.saveParty(cust);

    const inv = makeInvoice({
      id: 'INV-SD-1000',
      invoiceNumber: 'INV-1000',
      date: '2026-12-01',
      partyId: cust.id,
      partyName: cust.name,
      grandTotal: 1000,
      paidAmount: 1000,
      balanceAmount: 0,
      paymentStatus: 'PAID',
      paymentMode: 'CASH',
    });
    db.saveInvoice(inv);

    const adv = makeVoucher({
      id: 'VCH-SD-600',
      voucherNumber: 'RCPT-600',
      voucherType: 'RECEIPT',
      date: '2026-12-01',
      totalAmount: 600,
      partyId: cust.id,
      partyName: cust.name,
      allocationMode: 'UNALLOCATED',
      paymentAllocations: [],
      entries: [
        { accountId: 'ACC_CASH', accountName: 'Cash', debit: 600, credit: 0 },
        { accountId: cust.id, accountName: cust.name, debit: 0, credit: 600 },
      ],
    });
    db.savePaymentVoucher(adv);

    expect(db.recalculatePartyBalance(cust.id)).toBe(-600);
    const hook = renderPassbookHook({
      party: cust,
      company: dummyCompany,
      invoices: db.getInvoices(),
      purchases: db.getPurchases(),
      vouchers: db.getVouchers(),
    });
    try {
      expect(hook.result().liveNetBalance).toBe(-600);
    } finally {
      hook.unmount();
    }
  });

  it('matchUnallocatedReceipts ignores receipts that already have paymentAllocations', () => {
    const inv = makeInvoice({
      id: 'INV-ALLOC-1',
      date: '2026-12-01',
      grandTotal: 5520,
      paidAmount: 5520,
      balanceAmount: 0,
      paymentStatus: 'PAID',
    });
    const allocatedRcpt = makeVoucher({
      id: 'VCH-ALLOC-1',
      voucherType: 'RECEIPT',
      date: '2026-12-01',
      totalAmount: 5520,
      paymentAllocations: [
        {
          documentId: 'INV-OTHER',
          documentNumber: 'INV-OTHER',
          documentType: 'INVOICE',
          amount: 5520,
        },
      ],
    });

    const { matchedReceiptIds, matchedInvoiceIds } = matchUnallocatedReceipts([inv], [allocatedRcpt]);
    expect(matchedReceiptIds.size).toBe(0);
    expect(matchedInvoiceIds.size).toBe(0);
  });

  it('reconciles Walk-in Customer passbook runningBalance to 0 when all invoices are fully paid (no 480 double-subtraction)', () => {
    const walkIn = makeParty({
      id: 'CUST-WALKIN-480',
      name: 'Walk-in Customer',
      type: 'CUSTOMER',
      openingBalance: 0,
      currentBalance: 0,
    });

    // 1. Fully paid invoice with SOURCE_DOCUMENT receipt (with splits)
    const invSource = makeInvoice({
      id: 'INV-WI-1',
      invoiceNumber: 'INV-WI-1',
      date: '2026-10-01',
      partyId: walkIn.id,
      partyName: walkIn.name,
      grandTotal: 1500,
      paidAmount: 1500,
      balanceAmount: 0,
      paymentStatus: 'PAID',
      paymentMode: 'SPLIT',
      paymentSplits: [
        { id: 's1', mode: 'CASH', amount: 500, accountId: 'ACC_CASH' },
        { id: 's2', mode: 'UPI', amount: 1000, accountId: 'ACC_BANK' },
      ],
    });
    const rcptSource = makeVoucher({
      id: 'VCH-WI-SRC-1',
      voucherNumber: 'VCH-RCPT-WI-1',
      voucherType: 'RECEIPT',
      date: '2026-10-01',
      totalAmount: 1500,
      partyId: walkIn.id,
      partyName: walkIn.name,
      allocationMode: 'SOURCE_DOCUMENT',
      sourceDocumentType: 'INVOICE',
      sourceDocumentId: invSource.id,
      sourceDocumentNumber: invSource.invoiceNumber,
      paymentAllocations: [
        { documentType: 'INVOICE', documentId: invSource.id, documentNumber: invSource.invoiceNumber, amount: 1500 },
      ],
      entries: [
        { accountId: 'ACC_CASH', accountName: 'Cash', debit: 500, credit: 0 },
        { accountId: 'ACC_BANK', accountName: 'Bank', debit: 1000, credit: 0 },
        { accountId: walkIn.id, accountName: walkIn.name, debit: 0, credit: 1500 },
      ],
    });

    // 2. Fully paid invoice (480) matched by an unallocated receipt (no paymentAllocations, allocationMode undefined)
    const invMatched480 = makeInvoice({
      id: 'INV-WI-2',
      invoiceNumber: 'INV-WI-2',
      date: '2026-10-02',
      partyId: walkIn.id,
      partyName: walkIn.name,
      grandTotal: 480,
      paidAmount: 480,
      balanceAmount: 0,
      paymentStatus: 'PAID',
      paymentMode: 'CASH',
    });
    const rcptUnallocated480 = makeVoucher({
      id: 'VCH-WI-480',
      voucherNumber: 'VCH-RCPT-WI-480',
      voucherType: 'RECEIPT',
      date: '2026-10-02',
      totalAmount: 480,
      partyId: walkIn.id,
      partyName: walkIn.name,
      paymentAllocations: [],
      entries: [
        { accountId: 'ACC_CASH', accountName: 'Cash', debit: 480, credit: 0 },
        { accountId: walkIn.id, accountName: walkIn.name, debit: 0, credit: 480 },
      ],
    });

    // 3. Fully paid invoice with NO separate receipt voucher (unvouchered direct payment)
    const invDirect = makeInvoice({
      id: 'INV-WI-3',
      invoiceNumber: 'INV-WI-3',
      date: '2026-10-03',
      partyId: walkIn.id,
      partyName: walkIn.name,
      grandTotal: 1000,
      paidAmount: 1000,
      balanceAmount: 0,
      paymentStatus: 'PAID',
      paymentMode: 'UPI',
    });

    // 4. Reversed receipt + reversal JOURNAL
    const reversedRcpt = makeVoucher({
      id: 'VCH-WI-REV-SRC',
      voucherNumber: 'VCH-RCPT-REV',
      voucherType: 'RECEIPT',
      date: '2026-10-04',
      totalAmount: 300,
      partyId: walkIn.id,
      partyName: walkIn.name,
      isReversed: true,
      reversalVoucherId: 'VCH-REV-1',
      entries: [
        { accountId: 'ACC_CASH', accountName: 'Cash', debit: 300, credit: 0 },
        { accountId: walkIn.id, accountName: walkIn.name, debit: 0, credit: 300 },
      ],
    });
    const reversalJournal = makeVoucher({
      id: 'VCH-REV-1',
      voucherNumber: 'VCH-REV-1',
      voucherType: 'JOURNAL',
      date: '2026-10-04',
      totalAmount: 300,
      partyId: walkIn.id,
      partyName: walkIn.name,
      entries: [
        { accountId: walkIn.id, accountName: walkIn.name, debit: 300, credit: 0 },
        { accountId: 'ACC_CASH', accountName: 'Cash', debit: 0, credit: 300 },
      ],
    });

    // 5. Credit Note (120) + linked PAYMENT_OUT refund (120)
    const cn120 = makeInvoice({
      id: 'CN-WI-120',
      invoiceNumber: 'CN-WI-120',
      invoiceType: 'CREDIT_NOTE',
      date: '2026-10-05',
      partyId: walkIn.id,
      partyName: walkIn.name,
      grandTotal: 120,
      paidAmount: 120,
      balanceAmount: 0,
      paymentStatus: 'PAID',
      paymentMode: 'CASH',
    });
    const refund120 = makeVoucher({
      id: 'VCH-WI-PAY-120',
      voucherNumber: 'VCH-PAY-120',
      voucherType: 'PAYMENT',
      date: '2026-10-05',
      totalAmount: 120,
      partyId: walkIn.id,
      partyName: walkIn.name,
      allocationMode: 'SOURCE_DOCUMENT',
      sourceDocumentType: 'CREDIT_NOTE',
      sourceDocumentId: cn120.id,
      sourceDocumentNumber: cn120.invoiceNumber,
      paymentAllocations: [
        { documentType: 'CREDIT_NOTE', documentId: cn120.id, documentNumber: cn120.invoiceNumber, amount: 120 },
      ],
      entries: [
        { accountId: walkIn.id, accountName: walkIn.name, debit: 120, credit: 0 },
        { accountId: 'ACC_CASH', accountName: 'Cash', debit: 0, credit: 120 },
      ],
    });

    const invoices = [invSource, invMatched480, invDirect, cn120];
    const vouchers = [rcptSource, rcptUnallocated480, reversedRcpt, reversalJournal, refund120];

    const passbook = buildPartyPassbook({
      party: walkIn,
      company: dummyCompany,
      invoices,
      purchases: [],
      vouchers,
    });

    const totalPaymentInCredits = passbook
      .filter((e) => e.type === 'PAYMENT_IN')
      .reduce((s, e) => s + e.credit, 0);
    const totalSalesPaid = [invSource, invMatched480, invDirect].reduce((s, i) => s + i.paidAmount, 0);

    expect(totalPaymentInCredits).toBe(totalSalesPaid);
    expect(Math.abs(passbook[passbook.length - 1].runningBalance)).toBeLessThanOrEqual(0.01);
    expect(computePartyLiveBalance(walkIn, dummyCompany, invoices, [], vouchers)).toBe(0);
  });

  it('reconciles Walk-in Customer settled CN (120) + unallocated PAYMENT (120) on same date to net 0 and passbook 0', () => {
    const walkIn = makeParty({
      id: 'CUST-WALKIN-CN-120',
      name: 'Walk-in Customer',
      type: 'CUSTOMER',
      openingBalance: 0,
      currentBalance: 120,
    });
    db.saveParty(walkIn);

    const cn = makeInvoice({
      id: 'CN-2026-0002',
      invoiceNumber: 'CN-2026-0002',
      invoiceType: 'CREDIT_NOTE',
      date: '2026-11-06',
      partyId: walkIn.id,
      partyName: walkIn.name,
      grandTotal: 120,
      paidAmount: 120,
      balanceAmount: 0,
      paymentStatus: 'PAID',
      paymentMode: 'CASH',
    });
    db.saveInvoice(cn);

    const refund = makeVoucher({
      id: 'VCH-PYMT-PYMT-741612',
      voucherNumber: 'PYMT-741612',
      voucherType: 'PAYMENT',
      date: '2026-11-06',
      totalAmount: 120,
      partyId: walkIn.id,
      partyName: walkIn.name,
      allocationMode: 'UNALLOCATED',
      paymentAllocations: [],
      entries: [
        { accountId: walkIn.id, accountName: walkIn.name, debit: 120, credit: 0 },
        { accountId: 'ACC_CASH', accountName: 'Cash', debit: 0, credit: 120 },
      ],
    });
    db.savePaymentVoucher(refund);

    expect(db.recalculatePartyBalance(walkIn.id)).toBe(0);
    db.syncAllPartyBalances();
    const updated = db.getParties().find((p) => p.id === walkIn.id);
    expect(updated?.currentBalance).toBe(0);

    const passbook = buildPartyPassbook({
      party: walkIn,
      company: dummyCompany,
      invoices: db.getInvoices(),
      purchases: db.getPurchases(),
      vouchers: db.getVouchers(),
    });
    expect(passbook[passbook.length - 1].runningBalance).toBe(0);

    const hook = renderPassbookHook({
      party: walkIn,
      company: dummyCompany,
      invoices: db.getInvoices(),
      purchases: db.getPurchases(),
      vouchers: db.getVouchers(),
    });
    try {
      expect(hook.result().liveNetBalance).toBe(0);
    } finally {
      hook.unmount();
    }
  });

  it('still counts a genuine unallocated payment with no matching credit note as an advance', () => {
    const cust = makeParty({
      id: 'CUST-GENUINE-ADV-OUT',
      name: 'Advance Out Customer',
      type: 'CUSTOMER',
      openingBalance: 0,
    });
    const payment = makeVoucher({
      id: 'VCH-PAY-ADV-1',
      voucherType: 'PAYMENT',
      date: '2026-11-06',
      totalAmount: 120,
      partyId: cust.id,
      partyName: cust.name,
      allocationMode: 'UNALLOCATED',
      paymentAllocations: [],
    });

    const result = computePartyBalance(cust, { invoices: [], purchases: [], vouchers: [payment] });
    expect(result.net).toBe(120);
  });

  it('matches an unallocated payment by exact amount across dates, but never when amount differs from the credit note', () => {
    const cn = makeInvoice({
      id: 'CN-DIFF-1',
      invoiceType: 'CREDIT_NOTE',
      date: '2026-11-06',
      grandTotal: 120,
      paidAmount: 120,
      balanceAmount: 0,
      paymentStatus: 'PAID',
    });
    const diffAmountPay = makeVoucher({
      id: 'VCH-DIFF-AMT',
      voucherType: 'PAYMENT',
      date: '2026-11-06',
      totalAmount: 100,
      allocationMode: 'UNALLOCATED',
      paymentAllocations: [],
    });
    const diffDatePay = makeVoucher({
      id: 'VCH-DIFF-DATE',
      voucherType: 'PAYMENT',
      date: '2026-11-07',
      totalAmount: 120,
      allocationMode: 'UNALLOCATED',
      paymentAllocations: [],
    });

    const { matchedPaymentIds, matchedCreditNoteIds } = matchUnallocatedPaymentsToCreditNotes(
      [cn],
      [diffAmountPay, diffDatePay]
    );
    expect(matchedPaymentIds.has('VCH-DIFF-AMT')).toBe(false);
    expect(matchedPaymentIds.has('VCH-DIFF-DATE')).toBe(true);
    expect(matchedCreditNoteIds.has('CN-DIFF-1')).toBe(true);
  });

  it('Tezu Singh regression: matches 6-day-apart exact-amount receipt (5,000 on 12 Oct vs paid invoice on 6 Oct) -> +1,370 instead of -3,630', () => {
    const tezu = makeParty({
      id: 'CUST-TEZU',
      name: 'Tezu Singh',
      type: 'CUSTOMER',
      openingBalance: 0,
    });
    db.saveParty(tezu);

    const paidInv = makeInvoice({
      id: 'INV-TEZU-PAID',
      invoiceNumber: 'INV-TEZU-1',
      date: '2026-10-06',
      partyId: tezu.id,
      partyName: tezu.name,
      grandTotal: 5000,
      paidAmount: 5000,
      balanceAmount: 0,
      paymentStatus: 'PAID',
      paymentMode: 'CASH',
    });
    const unpaidInv = makeInvoice({
      id: 'INV-TEZU-UNPAID',
      invoiceNumber: 'INV-TEZU-2',
      date: '2026-10-10',
      partyId: tezu.id,
      partyName: tezu.name,
      grandTotal: 1370,
      paidAmount: 0,
      balanceAmount: 1370,
      paymentStatus: 'UNPAID',
      paymentMode: 'CREDIT',
    });
    const rcpt = makeVoucher({
      id: 'VCH-TEZU-5000',
      voucherNumber: 'RCPT-TEZU-1',
      voucherType: 'RECEIPT',
      date: '2026-10-12',
      totalAmount: 5000,
      partyId: tezu.id,
      partyName: tezu.name,
      allocationMode: 'UNALLOCATED',
      paymentAllocations: [],
      entries: [
        { accountId: 'ACC_CASH', accountName: 'Cash', debit: 5000, credit: 0 },
        { accountId: tezu.id, accountName: tezu.name, debit: 0, credit: 5000 },
      ],
    });
    db.saveInvoice(paidInv);
    db.saveInvoice(unpaidInv);
    db.savePaymentVoucher(rcpt);

    const match = matchUnallocatedReceipts([paidInv, unpaidInv], [rcpt]);
    expect(match.matchedReceiptIds.has(rcpt.id)).toBe(true);
    expect(match.matchedInvoiceIds.has(paidInv.id)).toBe(true);

    expect(db.recalculatePartyBalance(tezu.id)).toBe(1370);
    const pb = buildPartyPassbook({
      party: tezu,
      company: dummyCompany,
      invoices: db.getInvoices(),
      purchases: db.getPurchases(),
      vouchers: db.getVouchers(),
    });
    expect(pb[pb.length - 1].runningBalance).toBe(1370);
  });

  it('date-relaxed exact-paise matching: same-day preferred, 6-day matches, different amount excluded, strictly one-to-one across all matchers', () => {
    // 1. Same-day beats closer/older voucher, and second voucher is NOT reused
    const invEarly = makeInvoice({
      id: 'INV-E',
      date: '2026-10-06',
      grandTotal: 5000,
      paidAmount: 5000,
      balanceAmount: 0,
      paymentStatus: 'PAID',
    });
    const invLate = makeInvoice({
      id: 'INV-L',
      date: '2026-10-12',
      grandTotal: 5000,
      paidAmount: 5000,
      balanceAmount: 0,
      paymentStatus: 'PAID',
    });
    const rcptNearLate = makeVoucher({
      id: 'VCH-NEAR',
      voucherType: 'RECEIPT',
      date: '2026-10-11',
      totalAmount: 5000,
      paymentAllocations: [],
    });
    const rcptExactLate = makeVoucher({
      id: 'VCH-EXACT',
      voucherType: 'RECEIPT',
      date: '2026-10-12',
      totalAmount: 5000,
      paymentAllocations: [],
    });
    const rcptExtra = makeVoucher({
      id: 'VCH-EXTRA',
      voucherType: 'RECEIPT',
      date: '2026-10-13',
      totalAmount: 5000,
      paymentAllocations: [],
    });
    const rcptDiffAmt = makeVoucher({
      id: 'VCH-DIFF',
      voucherType: 'RECEIPT',
      date: '2026-10-06',
      totalAmount: 4999,
      paymentAllocations: [],
    });

    // Only 2 invoices -> exactly 2 receipts matched (never 3), diff amount excluded
    const r = matchUnallocatedReceipts(
      [invEarly, invLate],
      [rcptNearLate, rcptExactLate, rcptExtra, rcptDiffAmt]
    );
    expect(r.matchedInvoiceIds.size).toBe(2);
    expect(r.matchedReceiptIds.size).toBe(2);
    expect(r.matchedReceiptIds.has('VCH-EXACT')).toBe(true);
    expect(r.matchedReceiptIds.has('VCH-NEAR')).toBe(true);
    expect(r.matchedReceiptIds.has('VCH-EXTRA')).toBe(false);
    expect(r.matchedReceiptIds.has('VCH-DIFF')).toBe(false);

    // 2. Payments to purchases (6 days apart matches, extra duplicate not reused)
    const pur = makePurchase({
      id: 'PUR-6D',
      date: '2026-10-06',
      grandTotal: 2500,
      paidAmount: 2500,
      balanceAmount: 0,
      paymentStatus: 'PAID',
    });
    const pay6d = makeVoucher({
      id: 'PAY-6D',
      voucherType: 'PAYMENT',
      date: '2026-10-12',
      totalAmount: 2500,
      paymentAllocations: [],
    });
    const payDup = makeVoucher({
      id: 'PAY-DUP',
      voucherType: 'PAYMENT',
      date: '2026-10-14',
      totalAmount: 2500,
      paymentAllocations: [],
    });
    const p = matchUnallocatedPaymentsToPurchases([pur], [pay6d, payDup]);
    expect(p.matchedPurchaseIds).toEqual(new Set(['PUR-6D']));
    expect(p.matchedPaymentIds).toEqual(new Set(['PAY-6D']));

    // 3. Receipts to debit notes (6 days apart matches)
    const dn = makePurchase({
      id: 'DN-6D',
      purchaseType: 'RETURN',
      noteType: 'D',
      date: '2026-10-06',
      grandTotal: 750,
      paidAmount: 750,
      balanceAmount: 0,
      paymentStatus: 'PAID',
    });
    const dnRcpt = makeVoucher({
      id: 'RCPT-DN-6D',
      voucherType: 'RECEIPT',
      date: '2026-10-12',
      totalAmount: 750,
      paymentAllocations: [],
    });
    const d = matchUnallocatedReceiptsToDebitNotes([dn], [dnRcpt]);
    expect(d.matchedDebitNoteIds).toEqual(new Set(['DN-6D']));
    expect(d.matchedReceiptIds).toEqual(new Set(['RCPT-DN-6D']));
  });

  it('leaves allocated payments untouched by matchUnallocatedPaymentsToCreditNotes', () => {
    const cn = makeInvoice({
      id: 'CN-ALLOC-1',
      invoiceType: 'CREDIT_NOTE',
      date: '2026-11-06',
      grandTotal: 120,
      paidAmount: 120,
      balanceAmount: 0,
      paymentStatus: 'PAID',
    });
    const allocatedPay = makeVoucher({
      id: 'VCH-PAY-ALLOC-1',
      voucherType: 'PAYMENT',
      date: '2026-11-06',
      totalAmount: 120,
      paymentAllocations: [
        {
          documentId: 'PUR-OTHER',
          documentNumber: 'PUR-OTHER',
          documentType: 'PURCHASE',
          amount: 120,
        },
      ],
    });

    const { matchedPaymentIds, matchedCreditNoteIds } = matchUnallocatedPaymentsToCreditNotes(
      [cn],
      [allocatedPay]
    );
    expect(matchedPaymentIds.size).toBe(0);
    expect(matchedCreditNoteIds.size).toBe(0);
  });

  it('does not match a partially paid credit note unless the payment matches paidAmount exactly', () => {
    const partialCn = makeInvoice({
      id: 'CN-PARTIAL-1',
      invoiceType: 'CREDIT_NOTE',
      date: '2026-11-06',
      grandTotal: 120,
      paidAmount: 60,
      balanceAmount: 60,
      paymentStatus: 'PARTIAL',
    });
    const fullPay = makeVoucher({
      id: 'VCH-PAY-120',
      voucherType: 'PAYMENT',
      date: '2026-11-06',
      totalAmount: 120,
      allocationMode: 'UNALLOCATED',
      paymentAllocations: [],
    });
    const exactPartialPay = makeVoucher({
      id: 'VCH-PAY-60',
      voucherType: 'PAYMENT',
      date: '2026-11-06',
      totalAmount: 60,
      allocationMode: 'UNALLOCATED',
      paymentAllocations: [],
    });

    const mismatch = matchUnallocatedPaymentsToCreditNotes([partialCn], [fullPay]);
    expect(mismatch.matchedPaymentIds.size).toBe(0);
    expect(mismatch.matchedCreditNoteIds.size).toBe(0);

    const exact = matchUnallocatedPaymentsToCreditNotes([partialCn], [exactPartialPay]);
    expect(exact.matchedPaymentIds.has('VCH-PAY-60')).toBe(true);
    expect(exact.matchedCreditNoteIds.has('CN-PARTIAL-1')).toBe(true);
  });

  it('matches settled purchase debit notes with unallocated receipt refunds without counting an advance', () => {
    const supplier = makeParty({
      id: 'SUPP-DN-1',
      name: 'Supplier Debit Note',
      type: 'SUPPLIER',
      openingBalance: 0,
    });
    const dn = makePurchase({
      id: 'DN-2026-0001',
      billNumber: 'DN-2026-0001',
      purchaseType: 'RETURN',
      noteType: 'D',
      date: '2026-11-06',
      supplierId: supplier.id,
      supplierName: supplier.name,
      grandTotal: 250,
      paidAmount: 250,
      balanceAmount: 0,
      paymentStatus: 'PAID',
    });
    const rcptRefund = makeVoucher({
      id: 'VCH-RCPT-DN-1',
      voucherType: 'RECEIPT',
      date: '2026-11-06',
      totalAmount: 250,
      partyId: supplier.id,
      partyName: supplier.name,
      allocationMode: 'UNALLOCATED',
      paymentAllocations: [],
    });

    const { matchedReceiptIds, matchedDebitNoteIds } = matchUnallocatedReceiptsToDebitNotes([dn], [rcptRefund]);
    expect(matchedReceiptIds.has(rcptRefund.id)).toBe(true);
    expect(matchedDebitNoteIds.has(dn.id)).toBe(true);

    const result = computePartyBalance(supplier, {
      invoices: [],
      purchases: [dn],
      vouchers: [rcptRefund],
    });
    expect(result.net).toBe(0);
  });
});
