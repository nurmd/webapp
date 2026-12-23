// @vitest-environment happy-dom
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { DashboardRecordPaymentModal } from '../components/Dashboard/DashboardRecordPaymentModal.tsx';
import { RecordPaymentModal } from '../components/Parties/RecordPaymentModal.tsx';
import type { Party } from '../models/party.ts';
import type { BankAccount } from '../models/bankAccount.ts';
import type { Invoice } from '../models/invoice.ts';
import type { PurchaseBill } from '../models/purchase.ts';
import type { Voucher } from '../core/accounting/voucherTypes.ts';
import { db } from '../services/db.ts';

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

const mockParty: Party = {
  id: 'PTY-1',
  name: 'Acme Traders',
  type: 'CUSTOMER',
  phone: '9876543210',
  stateCode: '27',
  billingAddress: 'Pune',
  currentBalance: 1000,
  createdAt: '2026-04-01T00:00:00.000Z',
  updatedAt: '2026-04-01T00:00:00.000Z',
};

const mockParties: Party[] = [mockParty];
const mockInvoices: Invoice[] = [];
const mockPurchases: PurchaseBill[] = [];
const mockVouchers: Voucher[] = [];

vi.mock('../core/store/useDataStore.ts', () => ({
  useParties: () => mockParties,
  useBankAccounts: () => mockBankAccounts,
  useInvoices: () => mockInvoices,
  usePurchases: () => mockPurchases,
  useVouchers: () => mockVouchers,
}));

vi.mock('../core/utils/backNavigation.ts', () => ({
  useBackNavigation: () => {},
}));

describe('Phase 3 Split Dock Migration: DashboardRecordPaymentModal & RecordPaymentModal', () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    vi.spyOn(db, 'getBankAccounts').mockReturnValue(mockBankAccounts);
    vi.spyOn(db, 'getParties').mockReturnValue([mockParty]);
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
    vi.restoreAllMocks();
  });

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

  it('DashboardRecordPaymentModal renders PaymentSettlementDock in SPLIT mode, supports add/remove, bank account select, fill remaining, and submits splits', async () => {
    const onRecordPartyPayment = vi.fn<(...args: any[]) => boolean>(() => true);
    const onClose = vi.fn();

    await act(async () => {
      root!.render(
        <DashboardRecordPaymentModal
          isOpen={true}
          onClose={onClose}
          parties={[mockParty]}
          target={{
            type: 'SALE',
            rawId: 'INV-1',
            docNumber: 'INV-001',
            partyName: mockParty.name,
            partyId: mockParty.id,
            balanceAmount: 1000,
            grandTotal: 1000,
          }}
          onRecordPartyPayment={onRecordPartyPayment}
        />
      );
    });

    // Click "Split" chip
    const splitChip = Array.from(container!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Split')
    ) as HTMLButtonElement;
    expect(splitChip).toBeDefined();
    await act(async () => {
      splitChip.click();
    });

    const dock = container!.querySelector('[data-testid="payment-settlement-dock"]');
    expect(dock).not.toBeNull();

    // Change Cash row to 400
    const dockAmountInputs = dock!.querySelectorAll('input[type="number"]');
    await act(async () => {
      setInputValue(dockAmountInputs[0] as HTMLInputElement, '400');
    });

    // Add second row (UPI)
    await act(async () => {
      (dock!.querySelector('[data-testid="add-payment-mode-btn"]') as HTMLButtonElement).click();
    });

    // Select ICICI bank on UPI row
    const bankSelect = Array.from(dock!.querySelectorAll('select')).find((s) =>
      Array.from(s.options).some((o) => o.value === 'BANK-ICICI')
    ) as HTMLSelectElement;
    expect(bankSelect).toBeDefined();
    await act(async () => {
      setSelectValue(bankSelect, 'BANK-ICICI');
    });

    // Fill remaining 600 into empty UPI row
    const fillBtn = container!.querySelector('[data-testid="dashboard-fill-remaining-btn"]') as HTMLButtonElement;
    expect(fillBtn).not.toBeNull();
    await act(async () => {
      fillBtn.click();
    });

    // Add a 3rd row and remove it
    await act(async () => {
      (dock!.querySelector('[data-testid="add-payment-mode-btn"]') as HTMLButtonElement).click();
    });
    const removeBtns = dock!.querySelectorAll('button[aria-label="Remove split"]');
    expect(removeBtns.length).toBe(2);
    await act(async () => {
      (removeBtns[1] as HTMLButtonElement).click();
    });

    // Submit
    const form = container!.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(onRecordPartyPayment).toHaveBeenCalledTimes(1);
    const args = onRecordPartyPayment.mock.calls[0];
    expect(args[1]).toBe(1000);
    expect(args[2]).toBe('SPLIT');
    const submittedSplits = args[5];
    expect(submittedSplits).toHaveLength(2);
    expect(submittedSplits[0]).toMatchObject({ mode: 'CASH', amount: 400, accountId: 'ACC_CASH' });
    expect(submittedSplits[1]).toMatchObject({ mode: 'UPI', amount: 600, accountId: 'BANK-ICICI', accountName: 'ICICI Savings' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('RecordPaymentModal renders PaymentSettlementDock in SPLIT mode, supports add/remove, bank account select, fill remaining, and submits splits', async () => {
    const onRecordPayment = vi.fn<(...args: any[]) => boolean>(() => true);
    const onClose = vi.fn();

    await act(async () => {
      root!.render(
        <RecordPaymentModal
          isOpen={true}
          onClose={onClose}
          party={mockParty}
          parties={[mockParty]}
          bankAccounts={mockBankAccounts}
          onRecordPayment={onRecordPayment}
        />
      );
    });

    // Select SPLIT mode in PaymentEntryForm's mode select
    const modeSelect = Array.from(container!.querySelectorAll('select')).find((s) =>
      Array.from(s.options).some((o) => o.value === 'SPLIT')
    ) as HTMLSelectElement;
    expect(modeSelect).toBeDefined();
    await act(async () => {
      setSelectValue(modeSelect, 'SPLIT');
    });

    const dock = container!.querySelector('[data-testid="payment-settlement-dock"]');
    expect(dock).not.toBeNull();

    // Change Cash row to 300
    const dockAmountInputs = dock!.querySelectorAll('input[type="number"]');
    await act(async () => {
      setInputValue(dockAmountInputs[0] as HTMLInputElement, '300');
    });

    // Add second row (UPI) & select ICICI
    await act(async () => {
      (dock!.querySelector('[data-testid="add-payment-mode-btn"]') as HTMLButtonElement).click();
    });
    const bankSelect = Array.from(dock!.querySelectorAll('select')).find((s) =>
      Array.from(s.options).some((o) => o.value === 'BANK-ICICI')
    ) as HTMLSelectElement;
    await act(async () => {
      setSelectValue(bankSelect, 'BANK-ICICI');
    });

    // Fill remaining 700
    const fillBtn = container!.querySelector('[data-testid="record-payment-fill-remaining-btn"]') as HTMLButtonElement;
    expect(fillBtn).not.toBeNull();
    await act(async () => {
      fillBtn.click();
    });

    // Submit
    const form = container!.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(onRecordPayment).toHaveBeenCalledTimes(1);
    const args = onRecordPayment.mock.calls[0];
    expect(args[1]).toBe(1000);
    expect(args[2]).toBe('SPLIT');
    const submittedSplits = args[5];
    expect(submittedSplits).toHaveLength(2);
    expect(submittedSplits[0]).toMatchObject({ mode: 'CASH', amount: 300, accountId: 'ACC_CASH' });
    expect(submittedSplits[1]).toMatchObject({ mode: 'UPI', amount: 700, accountId: 'BANK-ICICI', accountName: 'ICICI Savings' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
