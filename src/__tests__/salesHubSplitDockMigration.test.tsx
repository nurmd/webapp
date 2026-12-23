// @vitest-environment happy-dom
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { SalesHubView } from '../components/Sales/SalesHubView.tsx';
import { db } from '../services/db.ts';
import type { Invoice } from '../models/invoice.ts';
import type { CompanyProfile } from '../models/company.ts';
import type { BankAccount } from '../models/bankAccount.ts';
import type { InventoryItem } from '../models/item.ts';
import type { Party } from '../models/party.ts';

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

const unpaidInvoice: Invoice = {
  id: 'INV-SH-1',
  invoiceNumber: 'INV-001',
  invoiceType: 'B2CS',
  date: '2026-05-10',
  partyId: 'PTY-1',
  partyName: 'Acme Customer',
  partyAddress: 'Pune',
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
  amountInWords: 'Rupees One Thousand Only',
  paidAmount: 0,
  balanceAmount: 1000,
  paymentMode: 'CREDIT',
  paymentStatus: 'UNPAID',
  createdAt: '2026-05-10T10:00:00.000Z',
  updatedAt: '2026-05-10T10:00:00.000Z',
};

const mockInvoices: Invoice[] = [unpaidInvoice];
const mockItems: InventoryItem[] = [];
const mockParties: Party[] = [];

const mockCompany: CompanyProfile = {
  id: 'COMP-1',
  businessName: 'Test Store',
  tradeName: 'Test Store',
  gstin: '27AABCU9603R1ZM',
  pan: 'AABCU9603R',
  stateCode: '27',
  address: 'Pune',
  pincode: '411001',
  phone: '9876543210',
  email: 'test@example.com',
};

vi.mock('../core/store/useDataStore.ts', () => ({
  useInvoices: () => mockInvoices,
  useItems: () => mockItems,
  useParties: () => mockParties,
  useBankAccounts: () => mockBankAccounts,
}));

vi.mock('../core/utils/backNavigation.ts', () => ({
  useBackNavigation: () => {},
}));

vi.mock('../core/utils/modalPreload.ts', () => ({
  useModalPreloadOnMount: () => {},
  preloadSimplifiedInvoiceModal: () => Promise.resolve(),
  preloadInvoicePreviewModal: () => Promise.resolve(),
  preloadTableGridInvoiceModal: () => Promise.resolve(),
}));

describe('SalesHubView Split Payment Dock Migration (Phase 4)', () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    vi.spyOn(db, 'getBankAccounts').mockReturnValue(mockBankAccounts);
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

  it('opens Record Payment In, switches to SPLIT, renders PaymentSettlementDock, edits/adds/removes rows, selects bank, fills remaining, and saves splits', async () => {
    const saveVoucherSpy = vi.spyOn(db, 'saveVoucher').mockImplementation(() => {});
    const saveInvoiceSpy = vi.spyOn(db, 'saveInvoice').mockImplementation(() => {});
    const recalcSpy = vi.spyOn(db, 'recalculatePartyBalance').mockImplementation(() => 0);

    await act(async () => {
      root!.render(
        <SalesHubView
          invoices={mockInvoices}
          company={mockCompany}
          onOpenStandardInvoice={() => {}}
          onOpenTableGridInvoice={() => {}}
          onViewInvoice={() => {}}
          onEditInvoice={() => {}}
          onDeleteInvoice={() => {}}
        />
      );
    });

    // Click "Pay" button on the unpaid invoice
    const payBtn = Array.from(container!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Pay')
    ) as HTMLButtonElement;
    expect(payBtn).toBeDefined();
    await act(async () => {
      payBtn.click();
    });

    // Switch to SPLIT mode
    const splitBtn = Array.from(container!.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'SPLIT'
    ) as HTMLButtonElement;
    expect(splitBtn).toBeDefined();
    await act(async () => {
      splitBtn.click();
    });

    const dock = container!.querySelector('[data-testid="payment-settlement-dock"]');
    expect(dock).not.toBeNull();

    // Edit Cash row from 1000 -> 400
    const dockInput1 = dock!.querySelector('input[type="number"]') as HTMLInputElement;
    await act(async () => {
      setInputValue(dockInput1, '400');
    });

    // Add second row (UPI) & select ICICI
    await act(async () => {
      (dock!.querySelector('[data-testid="add-payment-mode-btn"]') as HTMLButtonElement).click();
    });
    const bankSelect = Array.from(dock!.querySelectorAll('select')).find((s) =>
      Array.from(s.options).some((o) => o.value === 'BANK-ICICI')
    ) as HTMLSelectElement;
    expect(bankSelect).toBeDefined();
    await act(async () => {
      setSelectValue(bankSelect, 'BANK-ICICI');
    });

    // Fill remaining 600
    const fillBtn = container!.querySelector('[data-testid="saleshub-fill-remaining-btn"]') as HTMLButtonElement;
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

    // Submit form
    const form = container!.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(saveVoucherSpy).toHaveBeenCalledTimes(1);
    expect(saveInvoiceSpy).toHaveBeenCalledTimes(1);
    expect(recalcSpy).toHaveBeenCalledWith('PTY-1');

    const savedInvoice = saveInvoiceSpy.mock.calls[0][0] as Invoice;
    expect(savedInvoice.paidAmount).toBe(1000);
    expect(savedInvoice.balanceAmount).toBe(0);
    expect(savedInvoice.paymentStatus).toBe('PAID');
    expect(savedInvoice.paymentMode).toBe('SPLIT');
    expect(savedInvoice.paymentSplits).toHaveLength(2);
    expect(savedInvoice.paymentSplits![0]).toMatchObject({ mode: 'CASH', amount: 400, accountId: 'ACC_CASH' });
    expect(savedInvoice.paymentSplits![1]).toMatchObject({
      mode: 'UPI',
      amount: 600,
      accountId: 'BANK-ICICI',
      accountName: 'ICICI Savings',
    });
  });
});
