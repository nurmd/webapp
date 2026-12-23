// @vitest-environment happy-dom
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { SplitPaymentModal } from '../components/POS/SplitPaymentModal.tsx';
import type { SplitTenderDraft } from '../core/accounting/splitTenderEngine.ts';
import type { BankAccount } from '../models/bankAccount.ts';

const mockBankAccounts: BankAccount[] = [
  {
    id: 'ACC_CASH',
    accountName: 'Cash-in-hand',
    accountType: 'CASH',
    openingBalance: 0,
    isDefault: false,
    createdAt: '2026-04-01T00:00:00.000Z',
    updatedAt: '2026-04-01T00:00:00.000Z',
  },
  {
    id: 'BANK-HDFC',
    accountName: 'HDFC Current',
    accountType: 'BANK',
    openingBalance: 0,
    isDefault: true,
    createdAt: '2026-04-01T00:00:00.000Z',
    updatedAt: '2026-04-01T00:00:00.000Z',
  },
  {
    id: 'BANK-ICICI',
    accountName: 'ICICI Savings',
    accountType: 'BANK',
    openingBalance: 0,
    isDefault: false,
    createdAt: '2026-04-01T00:00:00.000Z',
    updatedAt: '2026-04-01T00:00:00.000Z',
  },
];

vi.mock('../core/store/useDataStore.ts', () => ({
  useBankAccounts: () => mockBankAccounts,
}));

vi.mock('../core/utils/backNavigation.ts', () => ({
  useBackNavigation: () => {},
}));

describe('SplitPaymentModal (splitTenderEngine integration)', () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    if (typeof localStorage !== 'undefined' && typeof localStorage.clear === 'function') {
      localStorage.clear();
    }
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root!.unmount();
      });
    }
    container?.remove();
    root = null;
    container = null;
  });

  function renderModal(props: Partial<React.ComponentProps<typeof SplitPaymentModal>> = {}) {
    const onConfirmSplit = props.onConfirmSplit ?? vi.fn();
    const onClose = props.onClose ?? vi.fn();
    return act(async () => {
      root!.render(
        <SplitPaymentModal
          isOpen={true}
          grandTotal={1000}
          hasCustomerSelected={true}
          onConfirmSplit={onConfirmSplit}
          onClose={onClose}
          {...props}
        />
      );
    });
  }

  function setInputValue(input: HTMLInputElement, value: string) {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function setSelectValue(select: HTMLSelectElement, value: string) {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')!.set!;
    setter.call(select, value);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }

  it('renders PaymentSettlementDock, adds/removes tender modes, updates bank account, fills remaining, and returns normalized SplitTenderDraft', async () => {
    const onConfirmSplit = vi.fn();
    const onClose = vi.fn();
    await renderModal({ grandTotal: 1000, hasCustomerSelected: true, onConfirmSplit, onClose });

    expect(container!.querySelector('[data-testid="payment-settlement-dock"]')).not.toBeNull();

    // Set Cash = 400
    const amountInputs1 = container!.querySelectorAll('input[type="number"]');
    expect(amountInputs1.length).toBe(1);
    await act(async () => {
      setInputValue(amountInputs1[0] as HTMLInputElement, '400');
    });

    // Add second mode (defaults to UPI)
    const addBtn = container!.querySelector('[data-testid="add-payment-mode-btn"]') as HTMLButtonElement;
    await act(async () => {
      addBtn.click();
    });

    // Switch UPI bank account to BANK-ICICI
    const selects = container!.querySelectorAll('select');
    const bankSelect = Array.from(selects).find((s) =>
      Array.from(s.options).some((o) => o.value === 'BANK-ICICI')
    ) as HTMLSelectElement;
    expect(bankSelect).toBeDefined();
    await act(async () => {
      setSelectValue(bankSelect, 'BANK-ICICI');
    });

    // Fill remaining (600) into the empty UPI row
    const fillBtn = container!.querySelector('[data-testid="fill-remaining-btn"]') as HTMLButtonElement;
    await act(async () => {
      fillBtn.click();
    });

    // Add a 3rd row then remove it
    await act(async () => {
      (container!.querySelector('[data-testid="add-payment-mode-btn"]') as HTMLButtonElement).click();
    });
    const removeBtns = container!.querySelectorAll('button[aria-label="Remove split"]');
    expect(removeBtns.length).toBe(2);
    await act(async () => {
      (removeBtns[1] as HTMLButtonElement).click();
    });

    // Confirm
    const submitBtn = container!.querySelector('button[type="submit"]') as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(false);
    await act(async () => {
      submitBtn.click();
    });

    expect(onConfirmSplit).toHaveBeenCalledTimes(1);
    const returnedDraft = onConfirmSplit.mock.calls[0][0] as SplitTenderDraft;
    expect(returnedDraft.grandTotalPaise).toBe(100000);
    expect(returnedDraft.tenders).toHaveLength(2);
    expect(returnedDraft.tenders[0]).toMatchObject({ mode: 'CASH', amountPaise: 40000, realized: true });
    expect(returnedDraft.tenders[1]).toMatchObject({
      mode: 'UPI',
      amountPaise: 60000,
      accountId: 'BANK-ICICI',
      accountName: 'ICICI Savings',
      realized: true,
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('disables CREDIT option when no registered customer is selected', async () => {
    await renderModal({ hasCustomerSelected: false });

    const modeSelect = container!.querySelector('select') as HTMLSelectElement;
    const hasCredit = Array.from(modeSelect.options).some((o) => o.value === 'CREDIT');
    expect(hasCredit).toBe(false);
    expect(container!.textContent).toContain('Credit / Udhaar requires selecting a registered Customer account.');
  });

  it('allows confirming Cash 750 + Credit 250 on 1000 and returns normalized draft with credit 250', async () => {
    const onConfirmSplit = vi.fn();
    await renderModal({ grandTotal: 1000, hasCustomerSelected: true, onConfirmSplit });

    const amountInput = container!.querySelector('input[type="number"]') as HTMLInputElement;
    await act(async () => {
      setInputValue(amountInput, '750');
    });

    // Under-allocated before adding Credit -> Confirm disabled
    const submitBtn = container!.querySelector('button[type="submit"]') as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);

    // Add second mode and switch it to CREDIT
    await act(async () => {
      (container!.querySelector('[data-testid="add-payment-mode-btn"]') as HTMLButtonElement).click();
    });
    const modeSelects = container!.querySelectorAll('select');
    const secondModeSelect = Array.from(modeSelects).find((s) =>
      Array.from(s.options).some((o) => o.value === 'CREDIT') && (s as HTMLSelectElement).value !== 'CASH'
    ) as HTMLSelectElement;
    await act(async () => {
      setSelectValue(secondModeSelect, 'CREDIT');
    });

    expect(submitBtn.disabled).toBe(false);
    await act(async () => {
      submitBtn.click();
    });

    expect(onConfirmSplit).toHaveBeenCalledTimes(1);
    const returned = onConfirmSplit.mock.calls[0][0] as SplitTenderDraft;
    expect(returned.tenders).toHaveLength(2);
    expect(returned.tenders[0]).toMatchObject({ mode: 'CASH', amountPaise: 75000, realized: true });
    expect(returned.tenders[1]).toMatchObject({ mode: 'CREDIT', amountPaise: 25000, realized: false });
  });

  it('allows confirming Credit-only 1000 and disables Confirm on overpayment', async () => {
    const onConfirmSplit = vi.fn();
    await renderModal({ grandTotal: 1000, hasCustomerSelected: true, onConfirmSplit });

    const submitBtn = container!.querySelector('button[type="submit"]') as HTMLButtonElement;

    // Overpayment (1200 on 1000) -> Confirm disabled
    const amountInput = container!.querySelector('input[type="number"]') as HTMLInputElement;
    await act(async () => {
      setInputValue(amountInput, '1200');
    });
    expect(submitBtn.disabled).toBe(true);

    // Switch single row to CREDIT -> Credit-only 1000 -> Confirm enabled
    const modeSelect = container!.querySelector('select') as HTMLSelectElement;
    await act(async () => {
      setSelectValue(modeSelect, 'CREDIT');
    });
    expect(submitBtn.disabled).toBe(false);

    await act(async () => {
      submitBtn.click();
    });
    expect(onConfirmSplit).toHaveBeenCalledTimes(1);
    const returned = onConfirmSplit.mock.calls[0][0] as SplitTenderDraft;
    expect(returned.tenders).toHaveLength(1);
    expect(returned.tenders[0]).toMatchObject({ mode: 'CREDIT', amountPaise: 100000, realized: false });
  });
});
