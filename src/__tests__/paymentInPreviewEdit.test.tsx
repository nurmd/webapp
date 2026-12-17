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
import { Voucher } from '../core/accounting/voucherTypes.ts';
import { PassbookEntry } from '../components/Parties/usePartyPassbook.ts';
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
  id: 'PTY-UPI-01',
  name: 'Rohan Traders',
  type: 'CUSTOMER',
  phone: '9876543210',
  stateCode: '27',
  billingAddress: 'Mumbai',
  currentBalance: 3000,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
};

const hdfcBank: BankAccount = {
  id: 'custom-hdfc-acc',
  accountName: 'HDFC Current',
  accountType: 'BANK',
  accountNumber: '9988776655',
  openingBalance: 10000,
  isDefault: true,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
};

const sbiBank: BankAccount = {
  id: 'custom-sbi-acc',
  accountName: 'SBI Savings',
  accountType: 'BANK',
  accountNumber: '1122334455',
  openingBalance: 5000,
  isDefault: false,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
};

function makeUpiVoucher(): Voucher {
  return {
    id: 'VCH-UPI-01',
    voucherNumber: 'REC-101',
    voucherType: 'RECEIPT',
    date: '2026-10-15',
    totalAmount: 1500,
    narration: 'UPI payment from Rohan',
    partyId: sampleCustomer.id,
    partyName: sampleCustomer.name,
    entries: [
      {
        accountId: sbiBank.id,
        accountName: sbiBank.accountName,
        debit: 1500,
        credit: 0,
        narration: 'Payment received via UPI',
      },
      {
        accountId: sampleCustomer.id,
        accountName: sampleCustomer.name,
        debit: 0,
        credit: 1500,
        narration: 'UPI payment from Rohan',
      },
    ],
    createdAt: '2026-10-15T10:00:00.000Z',
  };
}

function makePassbookEntry(voucher: Voucher): PassbookEntry {
  return {
    id: voucher.id,
    date: voucher.date,
    type: 'PAYMENT_IN',
    docNumber: voucher.voucherNumber,
    description: voucher.narration,
    paymentMode: 'UPI',
    debit: 0,
    credit: voucher.totalAmount,
    runningBalance: 3000,
    rawVoucher: voucher,
  };
}

describe('Payment In preview simplification & functional bank selector', () => {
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

  it('shows bank selector in UPI mode preselected to custom account, and saves updated accountId without switching mode', () => {
    const voucher = makeUpiVoucher();
    db.savePaymentVoucher(voucher);
    const entry = makePassbookEntry(voucher);
    const saveSpy = vi.spyOn(db, 'savePaymentVoucher');

    act(() => {
      root!.render(
        <VoucherEditorModal
          editingLedgerEntry={entry}
          onClose={vi.fn()}
          party={sampleCustomer}
          company={sampleCompany}
        />
      );
    });

    // Switch from preview to edit mode
    const editBtn = container!.querySelector('[data-testid="voucher-edit-button"]') as HTMLButtonElement;
    expect(editBtn).not.toBeNull();
    act(() => {
      editBtn.click();
    });

    const modeSelect = container!.querySelector('#voucher-edit-mode-select') as HTMLSelectElement;
    const bankSelect = container!.querySelector('#voucher-bank-select') as HTMLSelectElement;
    expect(modeSelect).not.toBeNull();
    expect(bankSelect).not.toBeNull();
    expect(modeSelect.value).toBe('UPI');
    expect(bankSelect.value).toBe(sbiBank.id);

    const bankLabel = container!.querySelector('label[for="voucher-bank-select"]');
    expect(bankLabel?.textContent?.trim()).toBe('Received in');

    // Change bank account while remaining in UPI mode
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
      setter.call(bankSelect, hdfcBank.id);
      bankSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });

    expect(modeSelect.value).toBe('UPI');
    expect(bankSelect.value).toBe(hdfcBank.id);

    // Submit form
    const form = container!.querySelector('form') as HTMLFormElement;
    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(saveSpy).toHaveBeenCalledTimes(1);
    const savedVoucher = saveSpy.mock.calls[0][0] as Voucher;
    const bankEntry = savedVoucher.entries.find((e) => e.accountId !== sampleCustomer.id);
    expect(bankEntry).toBeDefined();
    expect(bankEntry!.accountId).toBe(hdfcBank.id);
    expect(bankEntry!.accountName).toBe(hdfcBank.accountName);
    expect(bankEntry!.narration).toContain('UPI');
  });

  it('renders the simplified preview with a single method chip and no redundant badges/labels', () => {
    const voucher = makeUpiVoucher();
    const entry = makePassbookEntry(voucher);

    act(() => {
      root!.render(
        <VoucherEditorModal
          editingLedgerEntry={entry}
          onClose={vi.fn()}
          party={sampleCustomer}
          company={sampleCompany}
        />
      );
    });

    const preview = container!.querySelector('[data-testid="voucher-readonly-view"]') as HTMLElement;
    expect(preview).not.toBeNull();

    // Single method chip with UPI · <bank>
    const methodChips = preview.querySelectorAll('[data-testid="voucher-method-chip"]');
    expect(methodChips).toHaveLength(1);
    expect(methodChips[0].textContent).toContain(`UPI · ${sbiBank.accountName}`);

    // Removed redundant noise
    expect(preview.textContent).not.toContain('Recorded');
    expect(preview.textContent).not.toContain('Payment Method');
    expect(preview.textContent).not.toContain('Party Details');

    // Party info & notes & Delete responsive label preserved
    expect(preview.textContent).toContain(sampleCustomer.name);
    expect(preview.textContent).toContain(sampleCustomer.phone!);
    expect(preview.textContent).toContain(voucher.narration);

    const deleteBtn = container!.querySelector('button[title="Delete transaction"]') as HTMLButtonElement;
    expect(deleteBtn).not.toBeNull();
    const deleteText = deleteBtn.querySelector('span:not(.material-symbols-outlined)');
    expect(deleteText?.className).toContain('hidden sm:inline');
  });

  it('keeps the selected bank account when switching mode UPI -> BANK -> UPI', () => {
    const voucher = makeUpiVoucher();
    const entry = makePassbookEntry(voucher);

    act(() => {
      root!.render(
        <VoucherEditorModal
          editingLedgerEntry={entry}
          onClose={vi.fn()}
          party={sampleCustomer}
          company={sampleCompany}
          initialEditing={true}
        />
      );
    });

    const modeSelect = container!.querySelector('#voucher-edit-mode-select') as HTMLSelectElement;
    const bankSelect = container!.querySelector('#voucher-bank-select') as HTMLSelectElement;
    const selectSetter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;

    // Select HDFC in UPI mode
    act(() => {
      selectSetter.call(bankSelect, hdfcBank.id);
      bankSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(bankSelect.value).toBe(hdfcBank.id);

    // Switch UPI -> BANK
    act(() => {
      selectSetter.call(modeSelect, 'BANK');
      modeSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(modeSelect.value).toBe('BANK');
    expect((container!.querySelector('#voucher-bank-select') as HTMLSelectElement).value).toBe(hdfcBank.id);

    // Switch BANK -> UPI
    act(() => {
      selectSetter.call(modeSelect, 'UPI');
      modeSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(modeSelect.value).toBe('UPI');
    expect((container!.querySelector('#voucher-bank-select') as HTMLSelectElement).value).toBe(hdfcBank.id);
  });
});
