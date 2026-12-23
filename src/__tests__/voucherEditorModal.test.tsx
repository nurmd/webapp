// @vitest-environment happy-dom
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';

// Mock Storage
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
import { Invoice } from '../models/invoice.ts';
import { CompanyProfile } from '../models/company.ts';
import { Voucher } from '../core/accounting/voucherTypes.ts';
import { VoucherEditorModal } from '../components/Parties/VoucherEditorModal.tsx';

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
  id: 'PTY-VEM-01',
  name: 'Acme Enterprises',
  type: 'CUSTOMER',
  phone: '9876543210',
  stateCode: '27',
  billingAddress: '123 Market Road, Mumbai',
  currentBalance: 5000,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
};

describe('VoucherEditorModal Component-Level Verification', () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    testStorage.clear();
    inMemoryDocs.clear();
    sampleCustomer.currentBalance = 5000;
    db.saveParty({ ...sampleCustomer });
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

  it('1. SOURCE_DOCUMENT amount change shows blocking alert and does NOT call savePaymentVoucher', () => {
    const alertMock = vi.spyOn(window, 'alert').mockImplementation(() => {});
    const saveVoucherSpy = vi.spyOn(db, 'savePaymentVoucher');

    const sourceVoucher: Voucher = {
      id: 'VCH-SRC-01',
      voucherNumber: 'INV-1001',
      voucherType: 'RECEIPT',
      date: '2026-10-01',
      partyId: sampleCustomer.id,
      partyName: sampleCustomer.name,
      totalAmount: 2000,
      narration: 'Upfront payment for INV-1001',
      allocationMode: 'SOURCE_DOCUMENT',
      sourceDocumentType: 'INVOICE',
      sourceDocumentId: 'INV-1001',
      sourceDocumentNumber: '1001',
      paymentAllocations: [
        {
          documentType: 'INVOICE',
          documentId: 'INV-1001',
          documentNumber: '1001',
          amount: 2000,
          date: '2026-10-01',
        },
      ],
      entries: [
        {
          accountId: 'ACC_CASH',
          accountName: 'Cash-in-hand',
          debit: 2000,
          credit: 0,
        },
        {
          accountId: sampleCustomer.id,
          accountName: sampleCustomer.name,
          debit: 0,
          credit: 2000,
        },
      ],
      createdAt: '2026-10-01T00:00:00.000Z',
    };

    const ledgerEntry = {
      id: sourceVoucher.id,
      date: sourceVoucher.date,
      docNumber: sourceVoucher.voucherNumber,
      type: 'PAYMENT_IN' as const,
      description: sourceVoucher.narration,
      debit: 0,
      credit: 2000,
      runningBalance: 3000,
      status: 'PAID',
      rawVoucher: sourceVoucher,
    };

    act(() => {
      root!.render(
        <VoucherEditorModal
          party={sampleCustomer}
          editingLedgerEntry={ledgerEntry as any}
          onClose={() => {}}
          onRefresh={() => {}}
        />
      );
    });

    const editBtn = container!.querySelector('[data-testid="voucher-edit-button"]') as HTMLButtonElement;
    expect(editBtn).not.toBeNull();
    act(() => {
      editBtn.click();
    });

    const amountInput = container!.querySelector('input[type="number"]') as HTMLInputElement;
    expect(amountInput).not.toBeNull();
    expect(amountInput.value).toBe('2000');

    // Change amount from 2000 to 2500
    act(() => {
      const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      nativeSetter?.call(amountInput, '2500');
      amountInput.dispatchEvent(new Event('input', { bubbles: true }));
      amountInput.dispatchEvent(new Event('change', { bubbles: true }));
    });

    const form = container!.querySelector('form');
    expect(form).not.toBeNull();

    act(() => {
      form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    // Blocking alert is shown
    expect(alertMock).toHaveBeenCalledTimes(1);
    expect(alertMock.mock.calls[0][0]).toContain('Cannot change the amount of an upfront payment voucher directly');

    // db.savePaymentVoucher was NOT called
    expect(saveVoucherSpy).not.toHaveBeenCalled();
  });

  it('2. SOURCE_DOCUMENT date/narration-only edit saves and updates allocation dates', () => {
    const alertMock = vi.spyOn(window, 'alert').mockImplementation(() => {});
    const saveVoucherSpy = vi.spyOn(db, 'savePaymentVoucher');

    const sourceVoucher: Voucher = {
      id: 'VCH-SRC-02',
      voucherNumber: 'INV-1002',
      voucherType: 'RECEIPT',
      date: '2026-10-01',
      partyId: sampleCustomer.id,
      partyName: sampleCustomer.name,
      totalAmount: 1500,
      narration: 'Initial upfront note',
      allocationMode: 'SOURCE_DOCUMENT',
      sourceDocumentType: 'INVOICE',
      sourceDocumentId: 'INV-1002',
      sourceDocumentNumber: '1002',
      paymentAllocations: [
        {
          documentType: 'INVOICE',
          documentId: 'INV-1002',
          documentNumber: '1002',
          amount: 1500,
          date: '2026-10-01',
        },
      ],
      entries: [
        {
          accountId: 'ACC_CASH',
          accountName: 'Cash-in-hand',
          debit: 1500,
          credit: 0,
        },
        {
          accountId: sampleCustomer.id,
          accountName: sampleCustomer.name,
          debit: 0,
          credit: 1500,
        },
      ],
      createdAt: '2026-10-01T00:00:00.000Z',
    };

    // Save linked invoice in DB so savePaymentVoucher allocation validation passes
    const inv1002: any = {
      id: 'INV-1002',
      invoiceNumber: '1002',
      invoiceType: 'B2B',
      date: '2026-10-01',
      partyId: sampleCustomer.id,
      partyName: sampleCustomer.name,
      partyAddress: sampleCustomer.billingAddress,
      partyStateCode: sampleCustomer.stateCode,
      placeOfSupplyStateCode: sampleCustomer.stateCode,
      isIntraState: true,
      paymentMode: 'CASH',
      paymentStatus: 'PAID',
      items: [],
      totalGrossAmount: 1500,
      totalDiscount: 0,
      totalTaxableAmount: 1500,
      totalCgst: 0,
      totalSgst: 0,
      totalIgst: 0,
      totalCess: 0,
      totalTax: 0,
      roundOff: 0,
      grandTotal: 1500,
      paidAmount: 1500,
      balanceAmount: 0,
      amountInWords: 'One Thousand Five Hundred Only',
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z',
    };
    db.saveInvoice(inv1002);
    db.savePaymentVoucher(sourceVoucher, { skipDocumentUpdate: true });
    saveVoucherSpy.mockClear();

    const ledgerEntry = {
      id: sourceVoucher.id,
      date: sourceVoucher.date,
      docNumber: sourceVoucher.voucherNumber,
      type: 'PAYMENT_IN' as const,
      description: sourceVoucher.narration,
      debit: 0,
      credit: 1500,
      runningBalance: 3500,
      status: 'PAID',
      rawVoucher: sourceVoucher,
    };

    act(() => {
      root!.render(
        <VoucherEditorModal
          party={sampleCustomer}
          editingLedgerEntry={ledgerEntry as any}
          onClose={() => {}}
          onRefresh={() => {}}
        />
      );
    });

    const editBtn = container!.querySelector('[data-testid="voucher-edit-button"]') as HTMLButtonElement;
    expect(editBtn).not.toBeNull();
    act(() => {
      editBtn.click();
    });

    // Update Date to 2026-10-15
    const dateInput = container!.querySelector('input[type="date"]') as HTMLInputElement;
    expect(dateInput).not.toBeNull();
    act(() => {
      const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      nativeSetter?.call(dateInput, '2026-10-15');
      dateInput.dispatchEvent(new Event('input', { bubbles: true }));
      dateInput.dispatchEvent(new Event('change', { bubbles: true }));
    });

    // Update Narration / Remarks
    const notesInput = container!.querySelector('input[placeholder="Remarks..."]') as HTMLInputElement;
    expect(notesInput).not.toBeNull();
    act(() => {
      const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      nativeSetter?.call(notesInput, 'Updated upfront note');
      notesInput.dispatchEvent(new Event('input', { bubbles: true }));
      notesInput.dispatchEvent(new Event('change', { bubbles: true }));
    });

    const form = container!.querySelector('form');
    act(() => {
      form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(alertMock).not.toHaveBeenCalled();
    expect(saveVoucherSpy).toHaveBeenCalledTimes(1);

    const savedVoucher: Voucher = saveVoucherSpy.mock.calls[0][0];
    expect(savedVoucher.totalAmount).toBe(1500);
    expect(savedVoucher.date).toBe('2026-10-15');
    expect(savedVoucher.narration).toBe('Updated upfront note');
    expect(savedVoucher.allocationMode).toBe('SOURCE_DOCUMENT');
    expect(savedVoucher.paymentAllocations).toHaveLength(1);
    expect(savedVoucher.paymentAllocations![0].date).toBe('2026-10-15');
    expect(savedVoucher.paymentAllocations![0].amount).toBe(1500);
  });

  it('3. Non-source voucher with allocations whose total changes is saved with allocationMode MANUAL', () => {
    const alertMock = vi.spyOn(window, 'alert').mockImplementation(() => {});
    const saveVoucherSpy = vi.spyOn(db, 'savePaymentVoucher');

    const nonSourceVoucher: Voucher = {
      id: 'VCH-AUTO-01',
      voucherNumber: 'RCPT-AUTO-01',
      voucherType: 'RECEIPT',
      date: '2026-10-01',
      partyId: sampleCustomer.id,
      partyName: sampleCustomer.name,
      totalAmount: 2000,
      narration: 'FIFO receipt',
      allocationMode: 'AUTO_FIFO',
      paymentAllocations: [
        {
          documentType: 'INVOICE',
          documentId: 'INV-OTHER-01',
          documentNumber: 'OTHER-01',
          amount: 1500,
          date: '2026-10-01',
        },
      ],
      entries: [
        {
          accountId: 'ACC_CASH',
          accountName: 'Cash-in-hand',
          debit: 2000,
          credit: 0,
        },
        {
          accountId: sampleCustomer.id,
          accountName: sampleCustomer.name,
          debit: 0,
          credit: 2000,
        },
      ],
      createdAt: '2026-10-01T00:00:00.000Z',
    };

    // Save linked invoice in DB
    const otherInv: any = {
      id: 'INV-OTHER-01',
      invoiceNumber: 'OTHER-01',
      invoiceType: 'B2B',
      date: '2026-10-01',
      partyId: sampleCustomer.id,
      partyName: sampleCustomer.name,
      partyAddress: sampleCustomer.billingAddress,
      partyStateCode: sampleCustomer.stateCode,
      placeOfSupplyStateCode: sampleCustomer.stateCode,
      isIntraState: true,
      paymentMode: 'CASH',
      paymentStatus: 'PARTIAL',
      items: [],
      totalGrossAmount: 5000,
      totalDiscount: 0,
      totalTaxableAmount: 5000,
      totalCgst: 0,
      totalSgst: 0,
      totalIgst: 0,
      totalCess: 0,
      totalTax: 0,
      roundOff: 0,
      grandTotal: 5000,
      paidAmount: 1500,
      balanceAmount: 3500,
      amountInWords: 'Five Thousand Only',
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z',
    };
    db.saveInvoice(otherInv);
    db.savePaymentVoucher(nonSourceVoucher, { skipDocumentUpdate: true });
    saveVoucherSpy.mockClear();

    const ledgerEntry = {
      id: nonSourceVoucher.id,
      date: nonSourceVoucher.date,
      docNumber: nonSourceVoucher.voucherNumber,
      type: 'PAYMENT_IN' as const,
      description: nonSourceVoucher.narration,
      debit: 0,
      credit: 2000,
      runningBalance: 3000,
      status: 'PAID',
      rawVoucher: nonSourceVoucher,
    };

    act(() => {
      root!.render(
        <VoucherEditorModal
          party={sampleCustomer}
          editingLedgerEntry={ledgerEntry as any}
          onClose={() => {}}
          onRefresh={() => {}}
        />
      );
    });

    const editBtn = container!.querySelector('[data-testid="voucher-edit-button"]') as HTMLButtonElement;
    expect(editBtn).not.toBeNull();
    act(() => {
      editBtn.click();
    });

    const amountInput = container!.querySelector('input[type="number"]') as HTMLInputElement;
    expect(amountInput).not.toBeNull();

    // Increase total from 2000 to 2500
    act(() => {
      const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      nativeSetter?.call(amountInput, '2500');
      amountInput.dispatchEvent(new Event('input', { bubbles: true }));
      amountInput.dispatchEvent(new Event('change', { bubbles: true }));
    });

    const form = container!.querySelector('form');
    act(() => {
      form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(alertMock).not.toHaveBeenCalled();
    expect(saveVoucherSpy).toHaveBeenCalledTimes(1);

    const savedVoucher: Voucher = saveVoucherSpy.mock.calls[0][0];
    expect(savedVoucher.totalAmount).toBe(2500);
    // Mode transitions from AUTO_FIFO to MANUAL because it still has allocations
    expect(savedVoucher.allocationMode).toBe('MANUAL');
    expect(savedVoucher.paymentAllocations).toHaveLength(1);
    expect(savedVoucher.paymentAllocations![0].amount).toBe(1500);
  });

  it('4. Non-source voucher with no allocations plus total change becomes UNALLOCATED', () => {
    const alertMock = vi.spyOn(window, 'alert').mockImplementation(() => {});
    const saveVoucherSpy = vi.spyOn(db, 'savePaymentVoucher');

    const unallocatedVoucher: Voucher = {
      id: 'VCH-UNALLOC-01',
      voucherNumber: 'RCPT-UNALLOC-01',
      voucherType: 'RECEIPT',
      date: '2026-10-01',
      partyId: sampleCustomer.id,
      partyName: sampleCustomer.name,
      totalAmount: 1000,
      narration: 'Advance payment',
      allocationMode: 'MANUAL',
      paymentAllocations: [],
      entries: [
        {
          accountId: 'ACC_CASH',
          accountName: 'Cash-in-hand',
          debit: 1000,
          credit: 0,
        },
        {
          accountId: sampleCustomer.id,
          accountName: sampleCustomer.name,
          debit: 0,
          credit: 1000,
        },
      ],
      createdAt: '2026-10-01T00:00:00.000Z',
    };

    const ledgerEntry = {
      id: unallocatedVoucher.id,
      date: unallocatedVoucher.date,
      docNumber: unallocatedVoucher.voucherNumber,
      type: 'PAYMENT_IN' as const,
      description: unallocatedVoucher.narration,
      debit: 0,
      credit: 1000,
      runningBalance: 4000,
      status: 'PAID',
      rawVoucher: unallocatedVoucher,
    };

    act(() => {
      root!.render(
        <VoucherEditorModal
          party={sampleCustomer}
          editingLedgerEntry={ledgerEntry as any}
          onClose={() => {}}
          onRefresh={() => {}}
        />
      );
    });

    const editBtn = container!.querySelector('[data-testid="voucher-edit-button"]') as HTMLButtonElement;
    expect(editBtn).not.toBeNull();
    act(() => {
      editBtn.click();
    });

    const amountInput = container!.querySelector('input[type="number"]') as HTMLInputElement;
    expect(amountInput).not.toBeNull();

    // Increase total from 1000 to 1800
    act(() => {
      const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      nativeSetter?.call(amountInput, '1800');
      amountInput.dispatchEvent(new Event('input', { bubbles: true }));
      amountInput.dispatchEvent(new Event('change', { bubbles: true }));
    });

    const form = container!.querySelector('form');
    act(() => {
      form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(alertMock).not.toHaveBeenCalled();
    expect(saveVoucherSpy).toHaveBeenCalledTimes(1);

    const savedVoucher: Voucher = saveVoucherSpy.mock.calls[0][0];
    expect(savedVoucher.totalAmount).toBe(1800);
    // Mode becomes UNALLOCATED because allocations array is empty
    expect(savedVoucher.allocationMode).toBe('UNALLOCATED');
    expect(savedVoucher.paymentAllocations).toHaveLength(0);
  });

  it('5. Payment In voucher opens in read-only view by default with docNumber, amount, party name, total balance due, and Edit & WhatsApp buttons', () => {
    const paymentVoucher: Voucher = {
      id: 'VCH-RO-01',
      voucherNumber: 'RCPT-RO-01',
      voucherType: 'RECEIPT',
      date: '2026-10-10',
      partyId: sampleCustomer.id,
      partyName: sampleCustomer.name,
      totalAmount: 2000,
      narration: 'October partial settlement',
      allocationMode: 'UNALLOCATED',
      paymentAllocations: [],
      entries: [
        { accountId: 'ACC_CASH', accountName: 'Cash-in-hand', debit: 2000, credit: 0 },
        { accountId: sampleCustomer.id, accountName: sampleCustomer.name, debit: 0, credit: 2000 },
      ],
      createdAt: '2026-10-10T00:00:00.000Z',
    };

    const ledgerEntry = {
      id: paymentVoucher.id,
      date: paymentVoucher.date,
      docNumber: paymentVoucher.voucherNumber,
      type: 'PAYMENT_IN' as const,
      description: paymentVoucher.narration,
      debit: 0,
      credit: 2000,
      runningBalance: 3000,
      status: 'PAID',
      rawVoucher: paymentVoucher,
    };

    act(() => {
      root!.render(
        <VoucherEditorModal
          party={sampleCustomer}
          company={sampleCompany}
          editingLedgerEntry={ledgerEntry as any}
          onClose={() => {}}
          onRefresh={() => {}}
        />
      );
    });

    // Read-only container is present
    const readOnlyView = container!.querySelector('[data-testid="voucher-readonly-view"]');
    expect(readOnlyView).not.toBeNull();

    // Form inputs are NOT present in read-only mode
    expect(container!.querySelector('form')).toBeNull();
    expect(container!.querySelector('input[type="number"]')).toBeNull();

    // Displays doc number, amount, type, party name, total balance due
    expect(container!.textContent).toContain('RCPT-RO-01');
    expect(container!.textContent).toContain('Payment In');
    expect(container!.textContent).toContain('2,000');
    expect(container!.textContent).toContain('Acme Enterprises');
    expect(container!.textContent).toContain('Total Balance Due');
    expect(container!.textContent).toContain('5,000');
    expect(container!.textContent).toContain('October partial settlement');

    // Both Edit and WhatsApp buttons are present
    expect(container!.querySelector('[data-testid="voucher-edit-button"]')).not.toBeNull();
    expect(container!.querySelector('[data-testid="voucher-share-whatsapp"]')).not.toBeNull();
  });

  it('6. Clicking Edit button toggles into edit mode, and clicking Cancel reverts to read-only view', () => {
    const paymentVoucher: Voucher = {
      id: 'VCH-RO-02',
      voucherNumber: 'RCPT-RO-02',
      voucherType: 'RECEIPT',
      date: '2026-10-12',
      partyId: sampleCustomer.id,
      partyName: sampleCustomer.name,
      totalAmount: 3000,
      narration: 'Advance deposit',
      allocationMode: 'UNALLOCATED',
      paymentAllocations: [],
      entries: [
        { accountId: 'ACC_CASH', accountName: 'Cash-in-hand', debit: 3000, credit: 0 },
        { accountId: sampleCustomer.id, accountName: sampleCustomer.name, debit: 0, credit: 3000 },
      ],
      createdAt: '2026-10-12T00:00:00.000Z',
    };

    const ledgerEntry = {
      id: paymentVoucher.id,
      date: paymentVoucher.date,
      docNumber: paymentVoucher.voucherNumber,
      type: 'PAYMENT_IN' as const,
      description: paymentVoucher.narration,
      debit: 0,
      credit: 3000,
      runningBalance: 2000,
      status: 'PAID',
      rawVoucher: paymentVoucher,
    };

    act(() => {
      root!.render(
        <VoucherEditorModal
          party={sampleCustomer}
          company={sampleCompany}
          editingLedgerEntry={ledgerEntry as any}
          onClose={() => {}}
          onRefresh={() => {}}
        />
      );
    });

    // Starts in read-only
    expect(container!.querySelector('[data-testid="voucher-readonly-view"]')).not.toBeNull();

    // Click Edit button
    const editBtn = container!.querySelector('[data-testid="voucher-edit-button"]') as HTMLButtonElement;
    act(() => {
      editBtn.click();
    });

    // Now in edit form mode
    expect(container!.querySelector('[data-testid="voucher-readonly-view"]')).toBeNull();
    const form = container!.querySelector('form');
    expect(form).not.toBeNull();

    const amountInput = container!.querySelector('input[type="number"]') as HTMLInputElement;
    expect(amountInput.value).toBe('3000');

    // Type a new amount
    act(() => {
      const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      nativeSetter?.call(amountInput, '9999');
      amountInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(amountInput.value).toBe('9999');

    // Click Cancel button
    const buttons = Array.from(container!.querySelectorAll('button'));
    const cancelBtn = buttons.find((b) => b.textContent?.trim() === 'Cancel');
    expect(cancelBtn).not.toBeUndefined();

    act(() => {
      cancelBtn!.click();
    });

    // Reverts to read-only view
    expect(container!.querySelector('[data-testid="voucher-readonly-view"]')).not.toBeNull();
    expect(container!.querySelector('form')).toBeNull();

    // Re-entering edit mode restores original values (3000, not 9999)
    const newEditBtn = container!.querySelector('[data-testid="voucher-edit-button"]') as HTMLButtonElement;
    act(() => {
      newEditBtn.click();
    });
    const restoredAmountInput = container!.querySelector('input[type="number"]') as HTMLInputElement;
    expect(restoredAmountInput.value).toBe('3000');
  });

  it('7. WhatsApp share button constructs message with company name, doc number, amount, payment mode, party name, and total balance due', () => {
    const openWhatsAppUrlMock = vi.fn();
    (window as any).AndroidBridge = {
      openWhatsAppUrl: openWhatsAppUrlMock,
    };

    const paymentVoucher: Voucher = {
      id: 'VCH-WA-01',
      voucherNumber: 'RCPT-WA-777',
      voucherType: 'RECEIPT',
      date: '2026-10-18',
      partyId: sampleCustomer.id,
      partyName: sampleCustomer.name,
      totalAmount: 4500,
      narration: 'Festival season advance',
      allocationMode: 'UNALLOCATED',
      paymentAllocations: [],
      entries: [
        { accountId: 'ACC_CASH', accountName: 'Cash-in-hand', debit: 4500, credit: 0 },
        { accountId: sampleCustomer.id, accountName: sampleCustomer.name, debit: 0, credit: 4500 },
      ],
      createdAt: '2026-10-18T00:00:00.000Z',
    };

    const ledgerEntry = {
      id: paymentVoucher.id,
      date: paymentVoucher.date,
      docNumber: paymentVoucher.voucherNumber,
      type: 'PAYMENT_IN' as const,
      paymentMode: 'CASH',
      description: paymentVoucher.narration,
      debit: 0,
      credit: 4500,
      runningBalance: 500,
      status: 'PAID',
      rawVoucher: paymentVoucher,
    };

    act(() => {
      root!.render(
        <VoucherEditorModal
          party={sampleCustomer}
          company={sampleCompany}
          editingLedgerEntry={ledgerEntry as any}
          onClose={() => {}}
          onRefresh={() => {}}
        />
      );
    });

    const shareBtn = container!.querySelector('[data-testid="voucher-share-whatsapp"]') as HTMLButtonElement;
    expect(shareBtn).not.toBeNull();

    act(() => {
      shareBtn.click();
    });

    // Opening WhatsAppShareModal with preview text
    const previewBox = container!.querySelector('[data-testid="whatsapp-message-preview-box"]');
    expect(previewBox).not.toBeNull();
    const previewText = previewBox?.textContent || '';

    expect(previewText).toContain('Acme Traders');
    expect(previewText).toContain('RCPT-WA-777');
    expect(previewText).toContain('Acme Enterprises');
    expect(previewText).toContain('4,500');
    expect(previewText).toContain('*Payment Mode:* CASH');
    expect(previewText).toContain('Total Balance Due');
    expect(previewText).toContain('5,000');
    expect(previewText).toContain('Festival season advance');
    expect(previewText).toContain('Recorded in GST Billing App');

    // Clicking Send WhatsApp in the modal dispatches URL
    const sendBtn = container!.querySelector('[data-testid="whatsapp-send-button"]') as HTMLButtonElement;
    expect(sendBtn).not.toBeNull();
    act(() => {
      sendBtn.click();
    });

    expect(openWhatsAppUrlMock).toHaveBeenCalledTimes(1);
    const sentUrl = openWhatsAppUrlMock.mock.calls[0][0];
    const decodedUrl = decodeURIComponent(sentUrl);

    // Verify recipient phone, company name, doc number, amount, party name, mode, and total balance due
    expect(decodedUrl).toContain('919876543210');
    expect(decodedUrl).toContain('Acme Traders');
    expect(decodedUrl).toContain('RCPT-WA-777');
    expect(decodedUrl).toContain('Acme Enterprises');
    expect(decodedUrl).toContain('4,500');
    expect(decodedUrl).toContain('*Payment Mode:* CASH');
    expect(decodedUrl).toContain('Total Balance Due');
    expect(decodedUrl).toContain('5,000');
    expect(decodedUrl).toContain('Festival season advance');
    expect(decodedUrl).toContain('Recorded in GST Billing App');
  });

  it('8. Payment Out voucher opens in read-only view with Payment Out badge and formatting', () => {
    const paymentOutVoucher: Voucher = {
      id: 'VCH-PO-01',
      voucherNumber: 'PAY-PO-888',
      voucherType: 'PAYMENT',
      date: '2026-10-20',
      partyId: sampleCustomer.id,
      partyName: sampleCustomer.name,
      totalAmount: 1200,
      narration: 'Vendor refund',
      allocationMode: 'UNALLOCATED',
      paymentAllocations: [],
      entries: [
        { accountId: sampleCustomer.id, accountName: sampleCustomer.name, debit: 1200, credit: 0 },
        { accountId: 'ACC_CASH', accountName: 'Cash-in-hand', debit: 0, credit: 1200 },
      ],
      createdAt: '2026-10-20T00:00:00.000Z',
    };

    const ledgerEntry = {
      id: paymentOutVoucher.id,
      date: paymentOutVoucher.date,
      docNumber: paymentOutVoucher.voucherNumber,
      type: 'PAYMENT_OUT' as const,
      paymentMode: 'CASH',
      description: paymentOutVoucher.narration,
      debit: 1200,
      credit: 0,
      runningBalance: 6200,
      status: 'PAID',
      rawVoucher: paymentOutVoucher,
    };

    act(() => {
      root!.render(
        <VoucherEditorModal
          party={sampleCustomer}
          company={sampleCompany}
          editingLedgerEntry={ledgerEntry as any}
          onClose={() => {}}
          onRefresh={() => {}}
        />
      );
    });

    expect(container!.querySelector('[data-testid="voucher-readonly-view"]')).not.toBeNull();
    expect(container!.textContent).toContain('PAY-PO-888');
    expect(container!.textContent).toContain('Payment Out');
    expect(container!.textContent).toContain('1,200');
    expect(container!.textContent).toContain('Vendor refund');
  });

  it('9. Opening balance entry defaults to edit mode directly without requiring edit button', () => {
    const openingEntry = {
      id: 'opening-balance-01',
      date: '2026-10-01',
      docNumber: 'OPENING',
      type: 'PAYMENT_IN' as const,
      description: 'Opening Balance (Dr)',
      debit: 5000,
      credit: 0,
      runningBalance: 5000,
      status: 'PAID',
      isOpening: true,
    };

    act(() => {
      root!.render(
        <VoucherEditorModal
          party={sampleCustomer}
          company={sampleCompany}
          editingLedgerEntry={openingEntry as any}
          onClose={() => {}}
          onRefresh={() => {}}
        />
      );
    });

    // Opening balance opens directly into editable form
    expect(container!.querySelector('form')).not.toBeNull();
    const amountInput = container!.querySelector('input[type="number"]') as HTMLInputElement;
    expect(amountInput).not.toBeNull();
    expect(amountInput.value).toBe('5000');
  });

  it('10. Transitioning editingLedgerEntry from null to payment in entry and back to null does not violate React rules of hooks', () => {
    const paymentVoucher: Voucher = {
      id: 'VCH-CRASH-TEST-01',
      voucherNumber: 'RCPT-CRASH-01',
      voucherType: 'RECEIPT',
      date: '2026-10-25',
      partyId: sampleCustomer.id,
      partyName: sampleCustomer.name,
      totalAmount: 1500,
      narration: 'No crash test',
      allocationMode: 'UNALLOCATED',
      paymentAllocations: [],
      entries: [
        { accountId: 'ACC_CASH', accountName: 'Cash-in-hand', debit: 1500, credit: 0 },
        { accountId: sampleCustomer.id, accountName: sampleCustomer.name, debit: 0, credit: 1500 },
      ],
      createdAt: '2026-10-25T00:00:00.000Z',
    };

    const ledgerEntry = {
      id: paymentVoucher.id,
      date: paymentVoucher.date,
      docNumber: paymentVoucher.voucherNumber,
      type: 'PAYMENT_IN' as const,
      paymentMode: 'UPI',
      description: paymentVoucher.narration,
      debit: 0,
      credit: 1500,
      runningBalance: 3500,
      status: 'PAID',
      rawVoucher: paymentVoucher,
    };

    // 1. Initial render with null (same as PartyDetailPage initial mount)
    act(() => {
      root!.render(
        <VoucherEditorModal
          party={sampleCustomer}
          company={sampleCompany}
          editingLedgerEntry={null}
          onClose={() => {}}
          onRefresh={() => {}}
        />
      );
    });
    expect(container!.innerHTML).toBe('');

    // 2. User clicks payment in transaction row -> editingLedgerEntry becomes active
    act(() => {
      root!.render(
        <VoucherEditorModal
          party={sampleCustomer}
          company={sampleCompany}
          editingLedgerEntry={ledgerEntry as any}
          onClose={() => {}}
          onRefresh={() => {}}
        />
      );
    });

    const readOnlyView = container!.querySelector('[data-testid="voucher-readonly-view"]');
    expect(readOnlyView).not.toBeNull();
    expect(container!.textContent).toContain('RCPT-CRASH-01');
    expect(container!.textContent).toContain('Payment In');
    expect(container!.textContent).toContain('1,500');

    // 3. User closes modal -> editingLedgerEntry returns to null
    act(() => {
      root!.render(
        <VoucherEditorModal
          party={sampleCustomer}
          company={sampleCompany}
          editingLedgerEntry={null}
          onClose={() => {}}
          onRefresh={() => {}}
        />
      );
    });
    expect(container!.innerHTML).toBe('');
  });

  it('11. VoucherEditorModal manual linking to opening balance + invoice saves with allocationMode MANUAL', () => {
    const alertMock = vi.spyOn(window, 'alert').mockImplementation(() => {});
    const saveVoucherSpy = vi.spyOn(db, 'savePaymentVoucher');

    const custWithOp: Party = {
      id: 'PTY-OP-01',
      name: 'Sharma Electronics',
      type: 'CUSTOMER',
      phone: '9876543210',
      stateCode: '27',
      billingAddress: 'Main Road, Pune',
      openingBalance: 3000,
      openingBalanceType: 'TO_RECEIVE',
      openingBalanceDate: '2026-09-01',
      currentBalance: 5000,
      createdAt: '2026-09-01T00:00:00.000Z',
      updatedAt: '2026-09-01T00:00:00.000Z',
    };
    db.saveParty(custWithOp);

    const inv1: Invoice = {
      id: 'INV-TEST-01',
      invoiceNumber: 'INV-01',
      invoiceType: 'B2B',
      date: '2026-10-05',
      partyId: custWithOp.id,
      partyName: custWithOp.name,
      partyAddress: custWithOp.billingAddress,
      partyStateCode: custWithOp.stateCode,
      placeOfSupplyStateCode: custWithOp.stateCode,
      isIntraState: true,
      paymentMode: 'CREDIT',
      paymentStatus: 'UNPAID',
      items: [],
      totalGrossAmount: 2000,
      totalDiscount: 0,
      totalTaxableAmount: 2000,
      totalCgst: 0,
      totalSgst: 0,
      totalIgst: 0,
      totalCess: 0,
      totalTax: 0,
      roundOff: 0,
      grandTotal: 2000,
      paidAmount: 0,
      balanceAmount: 2000,
      amountInWords: 'Two Thousand Only',
      createdAt: '2026-10-05T00:00:00.000Z',
      updatedAt: '2026-10-05T00:00:00.000Z',
    };
    db.saveInvoice(inv1);

    const receiptVoucher: Voucher = {
      id: 'VCH-RCPT-OP-01',
      voucherNumber: 'RCPT-5000',
      voucherType: 'RECEIPT',
      date: '2026-10-10',
      partyId: custWithOp.id,
      partyName: custWithOp.name,
      totalAmount: 5000,
      narration: 'Payment for opening balance and invoice',
      allocationMode: 'UNALLOCATED',
      paymentAllocations: [],
      entries: [
        { accountId: 'ACC_CASH', accountName: 'Cash-in-hand', debit: 5000, credit: 0 },
        { accountId: custWithOp.id, accountName: custWithOp.name, debit: 0, credit: 5000 },
      ],
      createdAt: '2026-10-10T00:00:00.000Z',
    };
    db.savePaymentVoucher(receiptVoucher, { skipDocumentUpdate: true });
    saveVoucherSpy.mockClear();

    const ledgerEntry = {
      id: receiptVoucher.id,
      date: receiptVoucher.date,
      docNumber: receiptVoucher.voucherNumber,
      type: 'PAYMENT_IN' as const,
      paymentMode: 'CASH',
      description: receiptVoucher.narration,
      debit: 0,
      credit: 5000,
      runningBalance: 0,
      status: 'PAID',
      rawVoucher: receiptVoucher,
    };

    act(() => {
      root!.render(
        <VoucherEditorModal
          party={custWithOp}
          company={sampleCompany}
          editingLedgerEntry={ledgerEntry as any}
          initialEditing={true}
          onClose={() => {}}
          onRefresh={() => {}}
        />
      );
    });

    // 1. Assert outstanding documents header shows 2 outstanding
    expect(container!.textContent).toContain('Link Invoices (2 outstanding)');
    // 2. Assert clean "Opening Balance" label without "#" prefix
    expect(container!.textContent).toContain('Opening Balance');
    expect(container!.textContent).not.toContain('#Opening Balance');
    expect(container!.textContent).toContain('#INV-01');

    // 3. Click "Select All" button to allocate all 5000 across Opening Balance (3000) and INV-01 (2000)
    const selectAllBtn = Array.from(container!.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === 'Select All'
    );
    expect(selectAllBtn).toBeDefined();

    act(() => {
      selectAllBtn?.click();
    });

    // Verify allocated summary
    expect(container!.textContent).toContain('Allocated: ₹ 5,000.00');
    expect(container!.textContent).toContain('Unallocated / Advance: ₹ 0.00');

    // Submit form
    const form = container!.querySelector('form');
    expect(form).not.toBeNull();

    act(() => {
      form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(alertMock).not.toHaveBeenCalled();
    expect(saveVoucherSpy).toHaveBeenCalledTimes(1);

    const savedVoucher: Voucher = saveVoucherSpy.mock.calls[0][0];
    expect(savedVoucher.allocationMode).toBe('MANUAL');
    expect(savedVoucher.paymentAllocations).toHaveLength(2);

    const opAlloc = savedVoucher.paymentAllocations?.find((a) => a.documentId === `OPENING-BALANCE-${custWithOp.id}`);
    expect(opAlloc).toBeDefined();
    expect(opAlloc?.amount).toBe(3000);
    expect(opAlloc?.documentNumber).toBe('Opening Balance');

    const invAlloc = savedVoucher.paymentAllocations?.find((a) => a.documentId === inv1.id);
    expect(invAlloc).toBeDefined();
    expect(invAlloc?.amount).toBe(2000);
    expect(invAlloc?.documentNumber).toBe('INV-01');
  });

  it('12. VoucherEditorModal validation errors: over-allocation rejects save with alert and does not mutate db', () => {
    const alertMock = vi.spyOn(window, 'alert').mockImplementation(() => {});
    const saveVoucherSpy = vi.spyOn(db, 'savePaymentVoucher');

    const custWithOp: Party = {
      id: 'PTY-OP-02',
      name: 'Verma Stores',
      type: 'CUSTOMER',
      phone: '9876543211',
      stateCode: '27',
      billingAddress: 'Main Road, Nashik',
      openingBalance: 3000,
      openingBalanceType: 'TO_RECEIVE',
      currentBalance: 3000,
      createdAt: '2026-09-01T00:00:00.000Z',
      updatedAt: '2026-09-01T00:00:00.000Z',
    };
    db.saveParty(custWithOp);

    const receiptVoucher: Voucher = {
      id: 'VCH-RCPT-OP-02',
      voucherNumber: 'RCPT-2000',
      voucherType: 'RECEIPT',
      date: '2026-10-10',
      partyId: custWithOp.id,
      partyName: custWithOp.name,
      totalAmount: 2000,
      narration: 'Payment voucher',
      allocationMode: 'UNALLOCATED',
      paymentAllocations: [],
      entries: [
        { accountId: 'ACC_CASH', accountName: 'Cash-in-hand', debit: 2000, credit: 0 },
        { accountId: custWithOp.id, accountName: custWithOp.name, debit: 0, credit: 2000 },
      ],
      createdAt: '2026-10-10T00:00:00.000Z',
    };
    db.savePaymentVoucher(receiptVoucher, { skipDocumentUpdate: true });
    saveVoucherSpy.mockClear();

    const ledgerEntry = {
      id: receiptVoucher.id,
      date: receiptVoucher.date,
      docNumber: receiptVoucher.voucherNumber,
      type: 'PAYMENT_IN' as const,
      paymentMode: 'CASH',
      description: receiptVoucher.narration,
      debit: 0,
      credit: 2000,
      runningBalance: 1000,
      status: 'PAID',
      rawVoucher: receiptVoucher,
    };

    act(() => {
      root!.render(
        <VoucherEditorModal
          party={custWithOp}
          company={sampleCompany}
          editingLedgerEntry={ledgerEntry as any}
          initialEditing={true}
          onClose={() => {}}
          onRefresh={() => {}}
        />
      );
    });

    // Find the allocation amount input for Opening Balance (it has max=3000)
    const inputs = Array.from(container!.querySelectorAll('input[type="number"]')) as HTMLInputElement[];
    // inputs[0] is Amount (2000), inputs[1] is Discount, inputs[2] has max={doc.balanceAmount} (the document allocation input)
    const docAllocInput = inputs.find((i) => i.hasAttribute('max'));
    expect(docAllocInput).toBeDefined();

    // Type 2500 which exceeds payment amount 2000
    act(() => {
      const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      nativeSetter?.call(docAllocInput, '2500');
      docAllocInput?.dispatchEvent(new Event('input', { bubbles: true }));
      docAllocInput?.dispatchEvent(new Event('change', { bubbles: true }));
    });

    // Check that warning text appears
    expect(container!.textContent).toContain('exceeds payment total');

    // Submit form
    const form = container!.querySelector('form');
    act(() => {
      form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    // Alert was shown and save was blocked
    expect(alertMock).toHaveBeenCalledTimes(1);
    expect(alertMock.mock.calls[0][0]).toContain('exceeds payment amount');
    expect(saveVoucherSpy).not.toHaveBeenCalled();
  });

  it('13. VoucherEditorModal Auto FIFO button allocates oldest first and preserves AUTO_FIFO mode on save', () => {
    const alertMock = vi.spyOn(window, 'alert').mockImplementation(() => {});
    const saveVoucherSpy = vi.spyOn(db, 'savePaymentVoucher');

    const custWithOp: Party = {
      id: 'PTY-OP-03',
      name: 'Kulkarni Traders',
      type: 'CUSTOMER',
      phone: '9876543212',
      stateCode: '27',
      billingAddress: 'Main Road, Kolhapur',
      openingBalance: 1000,
      openingBalanceType: 'TO_RECEIVE',
      openingBalanceDate: '2026-08-01',
      currentBalance: 3000,
      createdAt: '2026-08-01T00:00:00.000Z',
      updatedAt: '2026-08-01T00:00:00.000Z',
    };
    db.saveParty(custWithOp);

    const inv1: Invoice = {
      id: 'INV-TEST-03',
      invoiceNumber: 'INV-03',
      invoiceType: 'B2B',
      date: '2026-09-01',
      partyId: custWithOp.id,
      partyName: custWithOp.name,
      partyAddress: custWithOp.billingAddress,
      partyStateCode: custWithOp.stateCode,
      placeOfSupplyStateCode: custWithOp.stateCode,
      isIntraState: true,
      paymentMode: 'CREDIT',
      paymentStatus: 'UNPAID',
      items: [],
      totalGrossAmount: 2000,
      totalDiscount: 0,
      totalTaxableAmount: 2000,
      totalCgst: 0,
      totalSgst: 0,
      totalIgst: 0,
      totalCess: 0,
      totalTax: 0,
      roundOff: 0,
      grandTotal: 2000,
      paidAmount: 0,
      balanceAmount: 2000,
      amountInWords: 'Two Thousand Only',
      createdAt: '2026-09-01T00:00:00.000Z',
      updatedAt: '2026-09-01T00:00:00.000Z',
    };
    db.saveInvoice(inv1);

    const receiptVoucher: Voucher = {
      id: 'VCH-RCPT-OP-03',
      voucherNumber: 'RCPT-2500',
      voucherType: 'RECEIPT',
      date: '2026-10-10',
      partyId: custWithOp.id,
      partyName: custWithOp.name,
      totalAmount: 2500,
      narration: 'Auto FIFO test',
      allocationMode: 'UNALLOCATED',
      paymentAllocations: [],
      entries: [
        { accountId: 'ACC_CASH', accountName: 'Cash-in-hand', debit: 2500, credit: 0 },
        { accountId: custWithOp.id, accountName: custWithOp.name, debit: 0, credit: 2500 },
      ],
      createdAt: '2026-10-10T00:00:00.000Z',
    };
    db.savePaymentVoucher(receiptVoucher, { skipDocumentUpdate: true });
    saveVoucherSpy.mockClear();

    const ledgerEntry = {
      id: receiptVoucher.id,
      date: receiptVoucher.date,
      docNumber: receiptVoucher.voucherNumber,
      type: 'PAYMENT_IN' as const,
      paymentMode: 'CASH',
      description: receiptVoucher.narration,
      debit: 0,
      credit: 2500,
      runningBalance: 500,
      status: 'PAID',
      rawVoucher: receiptVoucher,
    };

    act(() => {
      root!.render(
        <VoucherEditorModal
          party={custWithOp}
          company={sampleCompany}
          editingLedgerEntry={ledgerEntry as any}
          initialEditing={true}
          onClose={() => {}}
          onRefresh={() => {}}
        />
      );
    });

    const autoFifoBtn = Array.from(container!.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === 'Auto FIFO'
    );
    expect(autoFifoBtn).toBeDefined();

    act(() => {
      autoFifoBtn?.click();
    });

    // 2500 should allocate 1000 to opening balance and 1500 to INV-03
    expect(container!.textContent).toContain('Allocated: ₹ 2,500.00');

    // Submit form
    const form = container!.querySelector('form');
    act(() => {
      form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(alertMock).not.toHaveBeenCalled();
    expect(saveVoucherSpy).toHaveBeenCalledTimes(1);

    const savedVoucher: Voucher = saveVoucherSpy.mock.calls[0][0];
    expect(savedVoucher.allocationMode).toBe('AUTO_FIFO');
    expect(savedVoucher.paymentAllocations).toHaveLength(2);
  });

  it('editing ONLY the bank account on a PAYMENT_IN voucher in VoucherEditorModal preserves paymentAllocations and invoice PAID status', () => {
    const alertMock = vi.spyOn(window, 'alert').mockImplementation(() => {});
    db.saveBankAccount({
      id: 'BANK-HDFC',
      accountName: 'HDFC Bank',
      accountType: 'BANK',
      openingBalance: 5000,
      isDefault: true,
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z',
    });
    db.saveBankAccount({
      id: 'BANK-ICICI',
      accountName: 'ICICI Bank',
      accountType: 'BANK',
      openingBalance: 2000,
      isDefault: false,
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z',
    });

    const inv: Invoice = {
      id: 'INV-VEM-EB',
      invoiceNumber: 'INV-EB-100',
      invoiceType: 'B2B',
      date: '2026-10-01',
      partyId: sampleCustomer.id,
      partyName: sampleCustomer.name,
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
      paidAmount: 0,
      balanceAmount: 1000,
      paymentStatus: 'UNPAID',
      paymentMode: 'CREDIT',
      amountInWords: 'Rupees One Thousand Only',
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z',
    };
    db.saveInvoice(inv);

    const receiptVoucher: Voucher = {
      id: 'VCH-EB-IN',
      voucherNumber: 'RCP-EB-100',
      voucherType: 'RECEIPT',
      date: '2026-10-02',
      partyId: sampleCustomer.id,
      partyName: sampleCustomer.name,
      totalAmount: 1000,
      narration: 'Payment via HDFC',
      allocationMode: 'MANUAL',
      paymentAllocations: [
        {
          documentType: 'INVOICE',
          documentId: inv.id,
          documentNumber: inv.invoiceNumber,
          amount: 1000,
          date: inv.date,
        },
      ],
      entries: [
        { accountId: 'BANK-HDFC', accountName: 'HDFC Bank', debit: 1000, credit: 0 },
        { accountId: sampleCustomer.id, accountName: sampleCustomer.name, debit: 0, credit: 1000 },
      ],
      createdAt: '2026-10-02T00:00:00.000Z',
    };
    db.savePaymentVoucher(receiptVoucher);

    const ledgerEntry = {
      id: receiptVoucher.id,
      date: receiptVoucher.date,
      docNumber: receiptVoucher.voucherNumber,
      type: 'PAYMENT_IN' as const,
      description: receiptVoucher.narration,
      debit: 0,
      credit: 1000,
      runningBalance: 0,
      paymentMode: 'UPI',
      status: 'PAID',
      rawVoucher: db.getVouchers().find((v) => v.id === receiptVoucher.id)!,
    };

    act(() => {
      root!.render(
        <VoucherEditorModal
          party={db.getParties().find((p) => p.id === sampleCustomer.id)!}
          company={sampleCompany}
          editingLedgerEntry={ledgerEntry as any}
          initialEditing={true}
          onClose={() => {}}
          onRefresh={() => {}}
        />
      );
    });

    const bankSelect = Array.from(container!.querySelectorAll('select')).find((s) =>
      Array.from(s.options).some((o) => o.value === 'BANK-ICICI')
    ) as HTMLSelectElement;
    expect(bankSelect).toBeDefined();
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')!.set!;
      setter.call(bankSelect, 'BANK-ICICI');
      bankSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });

    const form = container!.querySelector('form')!;
    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(alertMock).not.toHaveBeenCalled();
    const updatedVoucher = db.getVouchers().find((v) => v.id === receiptVoucher.id)!;
    expect(updatedVoucher.paymentAllocations).toHaveLength(1);
    expect(updatedVoucher.paymentAllocations![0]).toMatchObject({ documentId: inv.id, amount: 1000 });
    const updatedInv = db.getInvoices().find((i) => i.id === inv.id)!;
    expect(updatedInv.paymentStatus).toBe('PAID');
    expect(updatedInv.paidAmount).toBe(1000);
    expect(updatedInv.balanceAmount).toBe(0);
  });

  it('editing ONLY the bank account on a PAYMENT_OUT voucher in VoucherEditorModal preserves paymentAllocations and purchase PAID status', () => {
    const alertMock = vi.spyOn(window, 'alert').mockImplementation(() => {});
    const supplier: Party = {
      id: 'PTY-SUPP-EB',
      name: 'Supplier Edit Bank',
      type: 'SUPPLIER',
      phone: '9876543211',
      stateCode: '27',
      billingAddress: 'Mumbai',
      currentBalance: 0,
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z',
    };
    db.saveParty(supplier);
    db.saveBankAccount({
      id: 'BANK-HDFC',
      accountName: 'HDFC Bank',
      accountType: 'BANK',
      openingBalance: 5000,
      isDefault: true,
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z',
    });
    db.saveBankAccount({
      id: 'BANK-ICICI',
      accountName: 'ICICI Bank',
      accountType: 'BANK',
      openingBalance: 4000,
      isDefault: false,
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z',
    });

    db.savePurchase({
      id: 'PUR-VEM-EB',
      billNumber: 'PUR-EB-100',
      purchaseType: 'BILL',
      date: '2026-10-01',
      supplierId: supplier.id,
      supplierName: supplier.name,
      supplierAddress: 'Mumbai',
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
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z',
    });

    const payVoucher: Voucher = {
      id: 'VCH-EB-OUT',
      voucherNumber: 'PAY-EB-100',
      voucherType: 'PAYMENT',
      date: '2026-10-02',
      partyId: supplier.id,
      partyName: supplier.name,
      totalAmount: 1000,
      narration: 'Payment via HDFC',
      allocationMode: 'MANUAL',
      paymentAllocations: [
        {
          documentType: 'PURCHASE',
          documentId: 'PUR-VEM-EB',
          documentNumber: 'PUR-EB-100',
          amount: 1000,
          date: '2026-10-01',
        },
      ],
      entries: [
        { accountId: supplier.id, accountName: supplier.name, debit: 1000, credit: 0 },
        { accountId: 'BANK-HDFC', accountName: 'HDFC Bank', debit: 0, credit: 1000 },
      ],
      createdAt: '2026-10-02T00:00:00.000Z',
    };
    db.savePaymentVoucher(payVoucher);

    const ledgerEntry = {
      id: payVoucher.id,
      date: payVoucher.date,
      docNumber: payVoucher.voucherNumber,
      type: 'PAYMENT_OUT' as const,
      description: payVoucher.narration,
      debit: 1000,
      credit: 0,
      runningBalance: 0,
      paymentMode: 'BANK',
      status: 'PAID',
      rawVoucher: db.getVouchers().find((v) => v.id === payVoucher.id)!,
    };

    act(() => {
      root!.render(
        <VoucherEditorModal
          party={db.getParties().find((p) => p.id === supplier.id)!}
          company={sampleCompany}
          editingLedgerEntry={ledgerEntry as any}
          initialEditing={true}
          onClose={() => {}}
          onRefresh={() => {}}
        />
      );
    });

    const bankSelect = Array.from(container!.querySelectorAll('select')).find((s) =>
      Array.from(s.options).some((o) => o.value === 'BANK-ICICI')
    ) as HTMLSelectElement;
    expect(bankSelect).toBeDefined();
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')!.set!;
      setter.call(bankSelect, 'BANK-ICICI');
      bankSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });

    const form = container!.querySelector('form')!;
    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(alertMock).not.toHaveBeenCalled();
    const updatedVoucher = db.getVouchers().find((v) => v.id === payVoucher.id)!;
    expect(updatedVoucher.paymentAllocations).toHaveLength(1);
    expect(updatedVoucher.paymentAllocations![0]).toMatchObject({ documentId: 'PUR-VEM-EB', amount: 1000 });
    const updatedPur = db.getPurchases().find((p) => p.id === 'PUR-VEM-EB')!;
    expect(updatedPur.paymentStatus).toBe('PAID');
    expect(updatedPur.paidAmount).toBe(1000);
    expect(updatedPur.balanceAmount).toBe(0);
  });
});
