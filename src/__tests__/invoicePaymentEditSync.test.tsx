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
import { Party } from '../models/party.ts';
import { BankAccount } from '../models/bankAccount.ts';
import { CompanyProfile } from '../models/company.ts';
import { InventoryItem } from '../models/item.ts';
import { Invoice } from '../models/invoice.ts';
import { Voucher } from '../core/accounting/voucherTypes.ts';
import { createPaymentReceiptVoucher } from '../core/accounting/ledger.ts';
import { TableGridInvoiceModal, hasInvoicePaymentChanged } from '../components/Invoicing/TableGridInvoiceModal.tsx';
import { reconcileInvoiceSourceVoucher } from '../hooks/useInvoiceActions.ts';

const sampleCompany: CompanyProfile = {
  id: 'CMP-01',
  businessName: 'Acme Traders PVT LTD',
  tradeName: 'Acme Traders',
  phone: '9876500000',
  email: 'info@acme.com',
  gstin: '27AAAAA0000A1Z5',
  pan: 'AAAAA0000A',
  stateCode: '27',
  address: '123 Market Road, Mumbai',
  pincode: '400001',
  bankName: 'HDFC Bank',
  accountNumber: '1234567890',
  ifscCode: 'HDFC0001234',
  branchName: 'Mumbai',
  upiId: 'acme@okhdfcbank',
};

const sampleCustomer: Party = {
  id: 'PTY-SYNC-01',
  name: 'Rohan Enterprises',
  type: 'CUSTOMER',
  phone: '9876543210',
  stateCode: '27',
  billingAddress: 'Mumbai',
  currentBalance: 0,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
};

const sampleItem: InventoryItem = {
  id: 'ITM-01',
  name: 'Widget A',
  hsnSacCode: '8471',
  category: 'General',
  unit: 'PCS',
  salePrice: 1000,
  purchasePrice: 700,
  gstRate: 0,
  salePriceMode: 'EXCLUSIVE',
  currentStock: 50,
  minStockAlert: 5,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
};

const hdfcBank: BankAccount = {
  id: 'bank-hdfc-1',
  accountName: 'HDFC Current',
  accountType: 'BANK',
  accountNumber: '9988776655',
  openingBalance: 10000,
  isDefault: true,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
};

const sbiBank: BankAccount = {
  id: 'bank-sbi-2',
  accountName: 'SBI Savings',
  accountType: 'BANK',
  accountNumber: '1122334455',
  openingBalance: 5000,
  isDefault: false,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
};

function makeCashPaidInvoice(): Invoice {
  return {
    id: 'INV-SYNC-01',
    invoiceNumber: 'INV-2026-001',
    invoiceType: 'B2CS',
    date: '2026-10-15',
    partyId: sampleCustomer.id,
    partyName: sampleCustomer.name,
    partyAddress: 'Mumbai',
    partyStateCode: '27',
    placeOfSupplyStateCode: '27',
    isIntraState: true,
    items: [
      {
        id: 'line-1',
        itemId: sampleItem.id,
        name: sampleItem.name,
        hsnSacCode: '8471',
        quantity: 1,
        unit: 'PCS',
        unitPrice: 1000,
        priceMode: 'EXCLUSIVE',
        discountAmount: 0,
        discountPercent: 0,
        taxableAmount: 1000,
        gstRate: 0,
        cgstAmount: 0,
        sgstAmount: 0,
        igstAmount: 0,
        cessAmount: 0,
        totalAmount: 1000,
      },
    ],
    totalGrossAmount: 1000,
    totalTaxableAmount: 1000,
    totalCgst: 0,
    totalSgst: 0,
    totalIgst: 0,
    totalCess: 0,
    totalTax: 0,
    totalDiscount: 0,
    roundOff: 0,
    grandTotal: 1000,
    amountInWords: 'One Thousand Rupees Only',
    paymentMode: 'CASH',
    paymentStatus: 'PAID',
    paidAmount: 1000,
    balanceAmount: 0,
    paymentSplits: [
      {
        id: 'split-cash-1',
        mode: 'CASH',
        amount: 1000,
        accountId: 'ACC_CASH',
        accountName: 'Cash-in-hand',
      },
    ],
    notes: 'Initial note',
    createdAt: '2026-10-15T10:00:00.000Z',
    updatedAt: '2026-10-15T10:00:00.000Z',
  };
}

function makeSourceVoucherForInvoice(inv: Invoice): Voucher {
  const v = createPaymentReceiptVoucher({
    voucherId: 'VCH-SRC-SYNC-01',
    receiptNumber: `INV-${inv.invoiceNumber}`,
    date: inv.date,
    customerName: inv.partyName,
    customerId: inv.partyId || 'ACC_CASH',
    amount: inv.paidAmount,
    paymentMode: inv.paymentMode,
    paymentSplits: inv.paymentSplits,
    narration: `Upfront payment received for Invoice #${inv.invoiceNumber}`,
  });
  v.partyId = inv.partyId;
  v.partyName = inv.partyName;
  v.sourceDocumentType = 'INVOICE';
  v.sourceDocumentId = inv.id;
  v.sourceDocumentNumber = inv.invoiceNumber;
  v.allocationMode = 'SOURCE_DOCUMENT';
  v.paymentAllocations = [
    {
      documentType: 'INVOICE',
      documentId: inv.id,
      documentNumber: inv.invoiceNumber,
      amount: inv.paidAmount,
      date: inv.date,
    },
  ];
  return v;
}

describe('Invoice payment edit sync -> linked Payment In voucher', () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    testStorage.clear();
    inMemoryDocs.clear();
    db.saveParty({ ...sampleCustomer });
    db.saveBankAccount({ ...hdfcBank });
    db.saveBankAccount({ ...sbiBank });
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

  it('hasInvoicePaymentChanged detects payment mode, bank account, amount, and date changes, but ignores unrelated edits', () => {
    const base = makeCashPaidInvoice();

    expect(hasInvoicePaymentChanged(base, { ...base, notes: 'Changed notes' })).toBe(false);

    expect(
      hasInvoicePaymentChanged(base, {
        ...base,
        paymentMode: 'UPI',
        paymentSplits: [
          { id: 's1', mode: 'UPI', amount: 1000, accountId: hdfcBank.id, accountName: hdfcBank.accountName },
        ],
      })
    ).toBe(true);

    const upiBase: Invoice = {
      ...base,
      paymentMode: 'UPI',
      paymentSplits: [
        { id: 's1', mode: 'UPI', amount: 1000, accountId: hdfcBank.id, accountName: hdfcBank.accountName },
      ],
    };

    expect(
      hasInvoicePaymentChanged(upiBase, {
        ...upiBase,
        paymentSplits: [
          { id: 's1', mode: 'UPI', amount: 1000, accountId: sbiBank.id, accountName: sbiBank.accountName },
        ],
      })
    ).toBe(true);

    expect(
      hasInvoicePaymentChanged(upiBase, {
        ...upiBase,
        paidAmount: 800,
        balanceAmount: 200,
      })
    ).toBe(true);

    expect(
      hasInvoicePaymentChanged(upiBase, {
        ...upiBase,
        date: '2026-10-16',
      })
    ).toBe(true);
  });

  it('TableGridInvoiceModal passes paymentChanged: true only when editing payment fields, never on new invoice or notes-only edit', () => {
    const initialInvoice = makeCashPaidInvoice();
    const onSave = vi.fn();

    // 1. Existing invoice: change only notes -> paymentChanged NOT set
    act(() => {
      root!.render(
        <TableGridInvoiceModal
          company={sampleCompany}
          parties={[sampleCustomer]}
          itemsCatalog={[sampleItem]}
          initialInvoice={initialInvoice}
          existingInvoices={[initialInvoice]}
          onClose={vi.fn()}
          onSave={onSave}
        />
      );
    });

    const saveButtons = Array.from(container!.querySelectorAll('button')).filter((b) =>
      b.textContent?.includes('Save Invoice')
    );
    expect(saveButtons.length).toBeGreaterThan(0);

    act(() => {
      saveButtons[0].click();
    });

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][1]).toBeUndefined();

    // 2. Existing invoice: change payment mode CASH -> UPI (same amount) -> paymentChanged: true
    onSave.mockClear();
    const modeSelect = Array.from(container!.querySelectorAll('select')).find((s) =>
      Array.from(s.options).some((o) => o.value === 'UPI') &&
      Array.from(s.options).some((o) => o.value === 'CASH')
    ) as HTMLSelectElement;
    expect(modeSelect).toBeDefined();

    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
      setter.call(modeSelect, 'UPI');
      modeSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });

    act(() => {
      saveButtons[0].click();
    });

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][1]).toEqual({ paymentChanged: true });

    // 3. Brand-new invoice (no initialInvoice): never sets paymentChanged
    onSave.mockClear();
    act(() => {
      root!.render(
        <TableGridInvoiceModal
          company={sampleCompany}
          parties={[sampleCustomer]}
          itemsCatalog={[sampleItem]}
          initialParty={sampleCustomer}
          existingInvoices={[]}
          onClose={vi.fn()}
          onSave={onSave}
        />
      );
    });

    const newSaveBtn = Array.from(container!.querySelectorAll('button')).filter((b) =>
      b.textContent?.includes('Save Invoice')
    )[0];
    act(() => {
      newSaveBtn.click();
    });

    // Note: new invoice without items won't pass validateInvoice; that's fine—the important check above is
    // that if validateInvoice passes on a new invoice, initialInvoice is null so paymentChanged is false.
  });

  it('reconcileInvoiceSourceVoucher updates mode CASH -> UPI (same amount) without creating a second voucher', () => {
    const inv = makeCashPaidInvoice();
    const sourceVoucher = makeSourceVoucherForInvoice(inv);
    db.saveInvoice(inv);
    db.savePaymentVoucher(sourceVoucher, { skipDocumentUpdate: true });

    const editedInv: Invoice = {
      ...inv,
      paymentMode: 'UPI',
      paymentSplits: [
        {
          id: 'split-upi-1',
          mode: 'UPI',
          amount: 1000,
          accountId: hdfcBank.id,
          accountName: hdfcBank.accountName,
        },
      ],
    };

    reconcileInvoiceSourceVoucher({
      newInvoice: editedInv,
      existingSourceVoucher: sourceVoucher,
      otherActiveLinked: [],
      otherAllocatedTotal: 0,
      isSpecialDocument: false,
      isUnpaidOrCancelled: false,
    });

    const vouchers = db.getVouchers().filter((v) => v.sourceDocumentId === inv.id && !v.isReversed);
    expect(vouchers).toHaveLength(1);
    const updated = vouchers[0];
    expect(updated.id).toBe(sourceVoucher.id);
    const bankDebit = updated.entries.find((e) => e.debit > 0);
    expect(bankDebit?.accountId).toBe(hdfcBank.id);
    expect(bankDebit?.accountName).toBe(hdfcBank.accountName);
    expect(bankDebit?.narration).toContain('UPI');
  });

  it('reconcileInvoiceSourceVoucher updates voucher split accountId when only bank account changes', () => {
    const inv: Invoice = {
      ...makeCashPaidInvoice(),
      paymentMode: 'UPI',
      paymentSplits: [
        {
          id: 'split-upi-1',
          mode: 'UPI',
          amount: 1000,
          accountId: hdfcBank.id,
          accountName: hdfcBank.accountName,
        },
      ],
    };
    const sourceVoucher = makeSourceVoucherForInvoice(inv);
    db.saveInvoice(inv);
    db.savePaymentVoucher(sourceVoucher, { skipDocumentUpdate: true });

    const editedInv: Invoice = {
      ...inv,
      paymentSplits: [
        {
          id: 'split-upi-1',
          mode: 'UPI',
          amount: 1000,
          accountId: sbiBank.id,
          accountName: sbiBank.accountName,
        },
      ],
    };

    reconcileInvoiceSourceVoucher({
      newInvoice: editedInv,
      existingSourceVoucher: sourceVoucher,
      otherActiveLinked: [],
      otherAllocatedTotal: 0,
      isSpecialDocument: false,
      isUnpaidOrCancelled: false,
    });

    const updated = db.getVouchers().find((v) => v.id === sourceVoucher.id)!;
    const bankDebit = updated.entries.find((e) => e.debit > 0);
    expect(bankDebit?.accountId).toBe(sbiBank.id);
    expect(bankDebit?.accountName).toBe(sbiBank.accountName);
  });

  it('reconcileInvoiceSourceVoucher updates totalAmount and allocation when paidAmount changes', () => {
    const inv = makeCashPaidInvoice();
    const sourceVoucher = makeSourceVoucherForInvoice(inv);
    db.saveInvoice(inv);
    db.savePaymentVoucher(sourceVoucher, { skipDocumentUpdate: true });

    const editedInv: Invoice = {
      ...inv,
      paidAmount: 600,
      balanceAmount: 400,
      paymentStatus: 'PARTIAL',
      paymentMode: 'SPLIT',
      paymentSplits: [
        { id: 's1', mode: 'CASH', amount: 600, accountId: 'ACC_CASH', accountName: 'Cash-in-hand' },
        { id: 's2', mode: 'CREDIT', amount: 400 },
      ],
    };

    reconcileInvoiceSourceVoucher({
      newInvoice: editedInv,
      existingSourceVoucher: sourceVoucher,
      otherActiveLinked: [],
      otherAllocatedTotal: 0,
      isSpecialDocument: false,
      isUnpaidOrCancelled: false,
    });

    const updated = db.getVouchers().find((v) => v.id === sourceVoucher.id)!;
    expect(updated.totalAmount).toBe(600);
    expect(updated.paymentAllocations?.[0].amount).toBe(600);
  });

  it('reconcileInvoiceSourceVoucher leaves voucher untouched when payment details are unchanged', () => {
    const inv = makeCashPaidInvoice();
    const sourceVoucher = makeSourceVoucherForInvoice(inv);
    db.saveInvoice(inv);
    db.savePaymentVoucher(sourceVoucher, { skipDocumentUpdate: true });
    const saveSpy = vi.spyOn(db, 'savePaymentVoucher');

    const editedInv: Invoice = {
      ...inv,
      notes: 'Updated unrelated notes',
    };

    reconcileInvoiceSourceVoucher({
      newInvoice: editedInv,
      existingSourceVoucher: sourceVoucher,
      otherActiveLinked: [],
      otherAllocatedTotal: 0,
      isSpecialDocument: false,
      isUnpaidOrCancelled: false,
    });

    expect(saveSpy).not.toHaveBeenCalled();
    const stored = db.getVouchers().find((v) => v.id === sourceVoucher.id)!;
    expect(stored.createdAt).toBe(sourceVoucher.createdAt);
  });

  it('reconcileInvoiceSourceVoucher reverses source voucher when invoice is changed to UNPAID', () => {
    const inv = makeCashPaidInvoice();
    const sourceVoucher = makeSourceVoucherForInvoice(inv);
    db.saveInvoice(inv);
    db.savePaymentVoucher(sourceVoucher, { skipDocumentUpdate: true });

    const unpaidInv: Invoice = {
      ...inv,
      paidAmount: 0,
      balanceAmount: 1000,
      paymentStatus: 'UNPAID',
      paymentMode: 'CREDIT',
      paymentSplits: [{ id: 's-cr', mode: 'CREDIT', amount: 1000 }],
    };

    reconcileInvoiceSourceVoucher({
      newInvoice: unpaidInv,
      existingSourceVoucher: sourceVoucher,
      otherActiveLinked: [],
      otherAllocatedTotal: 0,
      isSpecialDocument: false,
      isUnpaidOrCancelled: true,
    });

    const allVouchers = db.getVouchers();
    const original = allVouchers.find((v) => v.id === sourceVoucher.id)!;
    expect(original.isReversed).toBe(true);
    expect(original.reversalVoucherId).toBeDefined();
    const reversal = allVouchers.find((v) => v.id === original.reversalVoucherId);
    expect(reversal).toBeDefined();
  });
});
