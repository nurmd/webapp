import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { ExpenseFormSheet } from '../components/Expenses/ExpenseFormSheet.tsx';
import { CATEGORIES } from '../components/Expenses/ExpensesView.tsx';
import { Expense } from '../models/expense.ts';
import { BankAccount } from '../models/bankAccount.ts';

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

const mockAccounts: BankAccount[] = [
  {
    id: 'ACC_CASH',
    accountName: 'Cash in Hand',
    accountType: 'CASH',
    openingBalance: 10000,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  },
  {
    id: 'BANK_HDFC',
    accountName: 'HDFC Current',
    accountType: 'BANK',
    bankName: 'HDFC Bank',
    accountNumber: '123456789012',
    openingBalance: 50000,
    isDefault: false,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  },
  {
    id: 'BANK_SBI',
    accountName: 'SBI Operations',
    accountType: 'BANK',
    bankName: 'State Bank of India',
    accountNumber: '987654325678',
    openingBalance: 75000,
    isDefault: true,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  },
];

let activeAccounts: BankAccount[] = mockAccounts;

vi.mock('../core/store/useDataStore.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../core/store/useDataStore.ts')>();
  return {
    ...actual,
    useBankAccounts: () => activeAccounts,
  };
});

function setInputValue(el: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto =
    el instanceof HTMLSelectElement
      ? window.HTMLSelectElement.prototype
      : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('ExpenseFormSheet Cash/Bank Account Selector & Simplified Layout', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    activeAccounts = mockAccounts;
    localStorage.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('1. "Paid from" select renders for UPI / BANK_TRANSFER / CREDIT_CARD and is absent for CASH', () => {
    act(() => {
      root.render(
        <ExpenseFormSheet
          isOpen={true}
          onClose={vi.fn()}
          editingExpense={null}
          categories={CATEGORIES}
          isGstActive={true}
          onSave={vi.fn()}
        />
      );
    });

    // Default is UPI -> Paid from select is present
    expect(container.querySelector('select[aria-label="Paid from"]')).not.toBeNull();

    const modeButtons = Array.from(container.querySelectorAll('button'));
    const findModeBtn = (label: string) =>
      modeButtons.find((b) => b.textContent?.includes(label)) as HTMLButtonElement;

    act(() => {
      findModeBtn('Bank').click();
    });
    expect(container.querySelector('select[aria-label="Paid from"]')).not.toBeNull();

    act(() => {
      findModeBtn('Card').click();
    });
    expect(container.querySelector('select[aria-label="Paid from"]')).not.toBeNull();

    act(() => {
      findModeBtn('Cash').click();
    });
    expect(container.querySelector('select[aria-label="Paid from"]')).toBeNull();
    expect(container.querySelector('[data-testid="expense-cash-account-hint"]')?.textContent).toContain('Cash in Hand');
  });

  it('2. defaults selection to the account flagged isDefault when nothing is stored', () => {
    act(() => {
      root.render(
        <ExpenseFormSheet
          isOpen={true}
          onClose={vi.fn()}
          editingExpense={null}
          categories={CATEGORIES}
          isGstActive={true}
          onSave={vi.fn()}
        />
      );
    });

    const select = container.querySelector('select[aria-label="Paid from"]') as HTMLSelectElement;
    expect(select).not.toBeNull();
    expect(select.value).toBe('BANK_SBI');
  });

  it('3. choosing another account and submitting passes matching bankAccountId and bankAccountName', () => {
    const onSave = vi.fn();

    act(() => {
      root.render(
        <ExpenseFormSheet
          isOpen={true}
          onClose={vi.fn()}
          editingExpense={null}
          categories={CATEGORIES}
          isGstActive={true}
          onSave={onSave}
        />
      );
    });

    const amountInput = container.querySelector('input[type="number"]') as HTMLInputElement;
    const titleInput = container.querySelector('input[type="text"][required]') as HTMLInputElement;
    const select = container.querySelector('select[aria-label="Paid from"]') as HTMLSelectElement;

    act(() => {
      setInputValue(amountInput, '850');
      setInputValue(titleInput, 'Courier Dispatch');
      setInputValue(select, 'BANK_HDFC');
    });

    const form = container.querySelector('form') as HTMLFormElement;
    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(onSave).toHaveBeenCalledTimes(1);
    const saved: Expense = onSave.mock.calls[0][0];
    expect(saved.bankAccountId).toBe('BANK_HDFC');
    expect(saved.bankAccountName).toBe('HDFC Current');
    expect(saved.cashAccountId).toBeUndefined();
  });

  it('4. Cash submit sets cashAccountId === ACC_CASH and leaves bankAccountId undefined', () => {
    const onSave = vi.fn();

    act(() => {
      root.render(
        <ExpenseFormSheet
          isOpen={true}
          onClose={vi.fn()}
          editingExpense={null}
          categories={CATEGORIES}
          isGstActive={true}
          onSave={onSave}
        />
      );
    });

    const cashBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Cash')
    ) as HTMLButtonElement;
    const amountInput = container.querySelector('input[type="number"]') as HTMLInputElement;
    const titleInput = container.querySelector('input[type="text"][required]') as HTMLInputElement;

    act(() => {
      cashBtn.click();
      setInputValue(amountInput, '250');
      setInputValue(titleInput, 'Tea & Snacks');
    });

    const form = container.querySelector('form') as HTMLFormElement;
    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(onSave).toHaveBeenCalledTimes(1);
    const saved: Expense = onSave.mock.calls[0][0];
    expect(saved.paymentMode).toBe('CASH');
    expect(saved.cashAccountId).toBe('ACC_CASH');
    expect(saved.cashAccountName).toBe('Cash in Hand');
    expect(saved.bankAccountId).toBeUndefined();
    expect(saved.bankAccountName).toBeUndefined();
  });

  it('5. editing an expense hydrates stored account and saving preserves id, createdAt, and account attribution', () => {
    const onSave = vi.fn();
    const existing: Expense = {
      id: 'EXP-EDIT-42',
      category: 'Rent & Utilities',
      title: 'Shop Rent',
      amount: 12000,
      taxableAmount: 12000,
      gstRate: 0,
      taxAmount: 0,
      cgstAmount: 0,
      sgstAmount: 0,
      igstAmount: 0,
      date: '2026-11-05',
      paymentMode: 'BANK_TRANSFER',
      bankAccountId: 'BANK_HDFC',
      bankAccountName: 'HDFC Current',
      itcEligible: false,
      createdAt: '2026-11-05T09:00:00.000Z',
    };

    act(() => {
      root.render(
        <ExpenseFormSheet
          isOpen={true}
          onClose={vi.fn()}
          editingExpense={existing}
          categories={CATEGORIES}
          isGstActive={true}
          onSave={onSave}
        />
      );
    });

    const select = container.querySelector('select[aria-label="Paid from"]') as HTMLSelectElement;
    expect(select.value).toBe('BANK_HDFC');

    const form = container.querySelector('form') as HTMLFormElement;
    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(onSave).toHaveBeenCalledTimes(1);
    const saved: Expense = onSave.mock.calls[0][0];
    expect(saved.id).toBe('EXP-EDIT-42');
    expect(saved.createdAt).toBe('2026-11-05T09:00:00.000Z');
    expect(saved.bankAccountId).toBe('BANK_HDFC');
    expect(saved.bankAccountName).toBe('HDFC Current');
  });

  it('6. stored-but-missing account id falls back to the default account without throwing', () => {
    localStorage.setItem(
      'gst_expense_last_account',
      JSON.stringify({ UPI: 'BANK_DELETED_ID' })
    );

    act(() => {
      root.render(
        <ExpenseFormSheet
          isOpen={true}
          onClose={vi.fn()}
          editingExpense={null}
          categories={CATEGORIES}
          isGstActive={true}
          onSave={vi.fn()}
        />
      );
    });

    const select = container.querySelector('select[aria-label="Paid from"]') as HTMLSelectElement;
    expect(select.value).toBe('BANK_SBI');
  });

  it('7. all 10 categories are present and selectable in the simplified chip row', () => {
    const onSave = vi.fn();

    act(() => {
      root.render(
        <ExpenseFormSheet
          isOpen={true}
          onClose={vi.fn()}
          editingExpense={null}
          categories={CATEGORIES}
          isGstActive={true}
          onSave={onSave}
        />
      );
    });

    const buttons = Array.from(container.querySelectorAll('button'));
    for (const cat of CATEGORIES) {
      expect(buttons.some((b) => b.textContent?.trim() === cat)).toBe(true);
    }

    const transportBtn = buttons.find((b) => b.textContent?.trim() === 'Transport & Logistics') as HTMLButtonElement;
    const amountInput = container.querySelector('input[type="number"]') as HTMLInputElement;
    const titleInput = container.querySelector('input[type="text"][required]') as HTMLInputElement;

    act(() => {
      transportBtn.click();
      setInputValue(amountInput, '400');
      setInputValue(titleInput, 'Auto Freight');
    });

    const form = container.querySelector('form') as HTMLFormElement;
    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0].category).toBe('Transport & Logistics');
  });

  it('8. non-cash modes render only the two bank options (never ACC_CASH)', () => {
    act(() => {
      root.render(
        <ExpenseFormSheet
          isOpen={true}
          onClose={vi.fn()}
          editingExpense={null}
          categories={CATEGORIES}
          isGstActive={true}
          onSave={vi.fn()}
        />
      );
    });

    const getOptionValues = () => {
      const sel = container.querySelector('select[aria-label="Paid from"]') as HTMLSelectElement;
      return Array.from(sel.options).map((o) => o.value);
    };

    expect(getOptionValues()).toEqual(['BANK_HDFC', 'BANK_SBI']);

    const buttons = Array.from(container.querySelectorAll('button'));
    act(() => {
      (buttons.find((b) => b.textContent?.includes('Bank')) as HTMLButtonElement).click();
    });
    expect(getOptionValues()).toEqual(['BANK_HDFC', 'BANK_SBI']);

    act(() => {
      (buttons.find((b) => b.textContent?.includes('Card')) as HTMLButtonElement).click();
    });
    expect(getOptionValues()).toEqual(['BANK_HDFC', 'BANK_SBI']);
  });

  it('9. stale localStorage value of ACC_CASH for UPI resolves to the default bank account and never sets cashAccountId', () => {
    localStorage.setItem(
      'gst_expense_last_account',
      JSON.stringify({ UPI: 'ACC_CASH' })
    );
    const onSave = vi.fn();

    act(() => {
      root.render(
        <ExpenseFormSheet
          isOpen={true}
          onClose={vi.fn()}
          editingExpense={null}
          categories={CATEGORIES}
          isGstActive={true}
          onSave={onSave}
        />
      );
    });

    const select = container.querySelector('select[aria-label="Paid from"]') as HTMLSelectElement;
    expect(select.value).toBe('BANK_SBI');

    const amountInput = container.querySelector('input[type="number"]') as HTMLInputElement;
    const titleInput = container.querySelector('input[type="text"][required]') as HTMLInputElement;
    act(() => {
      setInputValue(amountInput, '500');
      setInputValue(titleInput, 'UPI Supplies');
    });

    const form = container.querySelector('form') as HTMLFormElement;
    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(onSave).toHaveBeenCalledTimes(1);
    const saved: Expense = onSave.mock.calls[0][0];
    expect(saved.paymentMode).toBe('UPI');
    expect(saved.cashAccountId).toBeUndefined();
    expect(saved.cashAccountName).toBeUndefined();
    expect(saved.bankAccountId).toBe('BANK_SBI');
    expect(saved.bankAccountName).toBe('SBI Operations');
  });

  it('10. accounts arriving after open (rerender with populated store) yield a valid selection and bankAccountId on save', () => {
    activeAccounts = [];
    const onSave = vi.fn();

    act(() => {
      root.render(
        <ExpenseFormSheet
          isOpen={true}
          onClose={vi.fn()}
          editingExpense={null}
          categories={CATEGORIES}
          isGstActive={true}
          onSave={onSave}
        />
      );
    });

    expect(container.querySelector('[data-testid="expense-no-bank-hint"]')).not.toBeNull();

    const amountInput = container.querySelector('input[type="number"]') as HTMLInputElement;
    const titleInput = container.querySelector('input[type="text"][required]') as HTMLInputElement;
    act(() => {
      setInputValue(amountInput, '900');
      setInputValue(titleInput, 'Late Store Hydration');
    });

    // Store populates while sheet is open
    activeAccounts = mockAccounts;
    act(() => {
      root.render(
        <ExpenseFormSheet
          isOpen={true}
          onClose={vi.fn()}
          editingExpense={null}
          categories={CATEGORIES}
          isGstActive={true}
          onSave={onSave}
        />
      );
    });

    const select = container.querySelector('select[aria-label="Paid from"]') as HTMLSelectElement;
    expect(select).not.toBeNull();
    expect(select.value).toBe('BANK_SBI');
    expect(amountInput.value).toBe('900');
    expect(titleInput.value).toBe('Late Store Hydration');

    const form = container.querySelector('form') as HTMLFormElement;
    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(onSave).toHaveBeenCalledTimes(1);
    const saved: Expense = onSave.mock.calls[0][0];
    expect(saved.bankAccountId).toBe('BANK_SBI');
    expect(saved.bankAccountName).toBe('SBI Operations');
    expect(saved.cashAccountId).toBeUndefined();
  });
});
