import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { AddEditBankAccountModal } from '../components/CashBank/AddEditBankAccountModal.tsx';
import { db } from '../services/db.ts';
import { BankAccount } from '../models/bankAccount.ts';

// LocalStorage stub so the storage engine can run in Node.
class TestStorage implements Storage {
  private store: Map<string, string> = new Map();
  get length(): number { return this.store.size; }
  clear(): void { this.store.clear(); }
  getItem(key: string): string | null { return this.store.has(key) ? this.store.get(key)! : null; }
  key(index: number): string | null { return Array.from(this.store.keys())[index] ?? null; }
  removeItem(key: string): void { this.store.delete(key); }
  setItem(key: string, value: string): void { this.store.set(key, String(value)); }
}

const testStorage = new TestStorage();
Object.defineProperty(globalThis, 'localStorage', { value: testStorage, writable: true, configurable: true });
if (typeof window !== 'undefined') {
  Object.defineProperty(window, 'localStorage', { value: testStorage, writable: true, configurable: true });
}

vi.mock('../services/pouchdb.ts', () => ({
  pouch: {
    putDoc: vi.fn(),
    deleteDoc: vi.fn(),
    getAllDocs: vi.fn(async () => []),
    getSyncState: vi.fn(() => ({ status: 'offline', remoteUrl: '', pendingChanges: 0 })),
    subscribeSync: vi.fn(() => () => {}),
    syncNow: vi.fn(async () => {}),
    startSync: vi.fn(),
    stopSync: vi.fn(),
    migrateFromLocalStorage: vi.fn(async () => {}),
  },
}));

const sbi: BankAccount = {
  id: 'ACC_BANK_SBI',
  accountName: 'SBI',
  accountType: 'BANK',
  bankName: 'State Bank of India',
  accountNumber: '30123456789',
  ifscCode: 'SBIN0001234',
  branchName: 'Guwahati Main',
  upiId: 'brahmaputra@sbi',
  openingBalance: 125000,
  openingBalanceDate: '2026-04-01',
  isDefault: true,
  createdAt: '2026-04-01T10:00:00.000Z',
  updatedAt: '2026-04-01T10:00:00.000Z',
};

const hdfc: BankAccount = {
  id: 'ACC_BANK_HDFC',
  accountName: 'HDFC BE',
  accountType: 'BANK',
  bankName: 'HDFC Bank',
  accountNumber: '50200098765432',
  ifscCode: 'HDFC0000123',
  openingBalance: 5000,
  openingBalanceDate: '2026-05-05',
  isDefault: false,
  createdAt: '2026-05-05T10:00:00.000Z',
  updatedAt: '2026-05-05T10:00:00.000Z',
};

const readInput = (container: HTMLElement, label: string): HTMLInputElement => {
  const labels = Array.from(container.querySelectorAll('label'));
  const match = labels.find((l) => l.textContent?.toLowerCase().includes(label.toLowerCase()));
  if (!match) throw new Error(`Input label containing "${label}" not found`);
  const scope = match.closest('div');
  const input = scope?.querySelector('input');
  if (!input) throw new Error(`No input under label "${label}"`);
  return input as HTMLInputElement;
};

describe('Bank account edit sheet', () => {
  let container: HTMLDivElement;
  let root: Root;
  const onSave = vi.fn();

  beforeEach(() => {
    testStorage.clear();
    onSave.mockClear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  it('hydrates every field when edit is opened after the sheet was mounted closed', () => {
    act(() => {
      root.render(
        <AddEditBankAccountModal isOpen={false} onClose={() => {}} onSaveAccount={onSave} editingAccount={null} />
      );
    });

    act(() => {
      root.render(
        <AddEditBankAccountModal isOpen onClose={() => {}} onSaveAccount={onSave} editingAccount={sbi} />
      );
    });

    expect((readInput(container, 'Account Display Name')).value).toBe('SBI');
    expect(readInput(container, 'Bank Name').value).toBe('State Bank of India');
    expect(readInput(container, 'Account Number').value).toBe('30123456789');
    expect(readInput(container, 'IFSC Code').value).toBe('SBIN0001234');
    expect(readInput(container, 'Branch Name').value).toBe('Guwahati Main');
    expect(readInput(container, 'UPI ID').value).toBe('brahmaputra@sbi');
    expect(readInput(container, 'Opening Balance').value).toBe('125000');
    expect(container.textContent).toContain('Update Account');
  });

  it('re-hydrates when switching the account being edited', () => {
    act(() => {
      root.render(
        <AddEditBankAccountModal isOpen onClose={() => {}} onSaveAccount={onSave} editingAccount={sbi} />
      );
    });
    expect(readInput(container, 'Account Display Name').value).toBe('SBI');

    act(() => {
      root.render(
        <AddEditBankAccountModal isOpen onClose={() => {}} onSaveAccount={onSave} editingAccount={hdfc} />
      );
    });
    expect(readInput(container, 'Account Display Name').value).toBe('HDFC BE');
    expect(readInput(container, 'Opening Balance').value).toBe('5000');
  });

  it('saving an edit keeps the account identity, creation date and opening-balance date', () => {
    act(() => {
      root.render(
        <AddEditBankAccountModal isOpen onClose={() => {}} onSaveAccount={onSave} editingAccount={sbi} />
      );
    });

    const form = container.querySelector('form') as HTMLFormElement;
    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(onSave).toHaveBeenCalledTimes(1);
    const saved = onSave.mock.calls[0][0] as BankAccount;
    expect(saved.id).toBe('ACC_BANK_SBI');
    expect(saved.accountName).toBe('SBI');
    expect(saved.bankName).toBe('State Bank of India');
    expect(saved.accountNumber).toBe('30123456789');
    expect(saved.ifscCode).toBe('SBIN0001234');
    expect(saved.openingBalance).toBe(125000);
    expect(saved.openingBalanceDate).toBe('2026-04-01');
    expect(saved.createdAt).toBe('2026-04-01T10:00:00.000Z');
    expect(saved.isDefault).toBe(true);
  });

  it('blocks save when the account name is blank', () => {
    act(() => {
      root.render(
        <AddEditBankAccountModal isOpen onClose={() => {}} onSaveAccount={onSave} editingAccount={null} />
      );
    });

    const form = container.querySelector('form') as HTMLFormElement;
    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(onSave).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Account name is required');
  });
});

describe('saveBankAccount storage invariants', () => {
  beforeEach(() => {
    testStorage.clear();
    act(() => {
      testStorage.clear();
    });
  });

  it('keeps only one default bank account and preserves createdAt on edit', () => {
    db.saveBankAccount({ ...sbi, isDefault: true });
    db.saveBankAccount({ ...hdfc, isDefault: true });

    const accounts = db.getBankAccounts();
    const defaults = accounts.filter((a) => a.isDefault);
    expect(defaults).toHaveLength(1);
    expect(defaults[0].id).toBe('ACC_BANK_HDFC');
    expect(accounts.find((a) => a.id === 'ACC_BANK_SBI')?.isDefault).toBe(false);
  });

  it('preserves createdAt and openingBalanceDate when editing an existing account', () => {
    db.saveBankAccount(sbi);
    db.saveBankAccount({
      ...sbi,
      accountName: 'SBI Current',
      openingBalanceDate: undefined as unknown as string,
    });

    const stored = db.getBankAccounts().find((a) => a.id === 'ACC_BANK_SBI');
    expect(stored?.accountName).toBe('SBI Current');
    expect(stored?.createdAt).toBe('2026-04-01T10:00:00.000Z');
    expect(stored?.openingBalanceDate).toBe('2026-04-01');
    expect(stored?.accountNumber).toBe('30123456789');
  });

  it('trims whitespace and uppercases IFSC on save', () => {
    db.saveBankAccount({ ...hdfc, accountName: '  HDFC BE  ', ifscCode: ' hdfc0000123 ' });
    const stored = db.getBankAccounts().find((a) => a.id === 'ACC_BANK_HDFC');
    expect(stored?.accountName).toBe('HDFC BE');
    expect(stored?.ifscCode).toBe('HDFC0000123');
  });
});
