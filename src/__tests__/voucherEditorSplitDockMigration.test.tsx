// @vitest-environment happy-dom
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { VoucherEditorModal } from '../components/Parties/VoucherEditorModal.tsx';
import { db } from '../services/db.ts';
import type { Party } from '../models/party.ts';
import type { CompanyProfile } from '../models/company.ts';
import type { BankAccount } from '../models/bankAccount.ts';
import type { Invoice } from '../models/invoice.ts';
import type { PurchaseBill } from '../models/purchase.ts';
import type { Voucher } from '../core/accounting/voucherTypes.ts';
import type { PassbookEntry } from '../core/parties/passbookTypes.ts';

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

const mockCustomer: Party = {
  id: 'PTY-CUST-1',
  name: 'Acme Customer',
  type: 'CUSTOMER',
  phone: '9876543210',
  stateCode: '27',
  billingAddress: 'Pune',
  currentBalance: 0,
  createdAt: '2026-04-01T00:00:00.000Z',
  updatedAt: '2026-04-01T00:00:00.000Z',
};

const mockSupplier: Party = {
  id: 'PTY-SUPP-1',
  name: 'Acme Supplier',
  type: 'SUPPLIER',
  phone: '9876543211',
  stateCode: '27',
  billingAddress: 'Mumbai',
  currentBalance: 0,
  createdAt: '2026-04-01T00:00:00.000Z',
  updatedAt: '2026-04-01T00:00:00.000Z',
};

const mockCompany: CompanyProfile = {
  id: 'CMP-1',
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

const mockParties: Party[] = [mockCustomer, mockSupplier];
const mockInvoices: Invoice[] = [];
const mockPurchases: PurchaseBill[] = [];
const mockVouchers: Voucher[] = [];

vi.mock('../core/store/useDataStore.ts', () => ({
  useCompany: () => mockCompany,
  useParties: () => mockParties,
  useInvoices: () => mockInvoices,
  usePurchases: () => mockPurchases,
  useVouchers: () => mockVouchers,
  useBankAccounts: () => mockBankAccounts,
}));

vi.mock('../core/utils/backNavigation.ts', () => ({
  useBackNavigation: () => {},
}));

describe('VoucherEditorModal Split Dock Migration (Phase 5)', () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    vi.spyOn(window, 'alert').mockImplementation(() => {});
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

  it('readonly preview renders split chips from draft tenders and rawVoucher split edit uses PaymentSettlementDock', async () => {
    const savePaymentVoucherSpy = vi.spyOn(db, 'savePaymentVoucher').mockImplementation(() => {});

    const splitVoucher: Voucher = {
      id: 'VCH-SPLIT-1',
      voucherNumber: 'RCP-001',
      voucherType: 'RECEIPT',
      date: '2026-05-10',
      partyId: mockCustomer.id,
      partyName: mockCustomer.name,
      totalAmount: 1050,
      narration: 'Split receipt',
      allocationMode: 'UNALLOCATED',
      paymentAllocations: [],
      entries: [
        { accountId: 'ACC_CASH', accountName: 'Cash-in-hand', debit: 400, credit: 0 },
        { accountId: 'BANK-HDFC', accountName: 'HDFC Current', debit: 600, credit: 0 },
        { accountId: 'ACC_EXPENSE_DISCOUNT', accountName: 'Discount Allowed', debit: 50, credit: 0 },
        { accountId: mockCustomer.id, accountName: mockCustomer.name, debit: 0, credit: 1050 },
      ],
      createdAt: '2026-05-10T10:00:00.000Z',
    };

    const entry: PassbookEntry = {
      id: splitVoucher.id,
      date: splitVoucher.date,
      docNumber: splitVoucher.voucherNumber,
      type: 'PAYMENT_IN',
      description: splitVoucher.narration,
      debit: 0,
      credit: 1000,
      runningBalance: 0,
      paymentMode: 'SPLIT',
      status: 'PAID',
      rawVoucher: splitVoucher,
    };

    await act(async () => {
      root!.render(
        <VoucherEditorModal
          party={mockCustomer}
          company={mockCompany}
          editingLedgerEntry={entry}
          initialEditing={false}
          onClose={() => {}}
          onRefresh={() => {}}
        />
      );
    });

    // Readonly preview shows split chips
    expect(container!.textContent).toContain('Split Tender Breakdown');
    expect(container!.textContent).toContain('Cash · Cash in Hand');
    expect(container!.textContent).toContain('400.00');
    expect(container!.textContent).toContain('UPI · HDFC Current');
    expect(container!.textContent).toContain('600.00');

    // Click Edit button
    const editBtn = Array.from(container!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Edit')
    ) as HTMLButtonElement;
    expect(editBtn).toBeDefined();
    await act(async () => {
      editBtn.click();
    });

    const dock = container!.querySelector('[data-testid="payment-settlement-dock"]');
    expect(dock).not.toBeNull();

    // Switch UPI bank to ICICI
    const bankSelect = Array.from(dock!.querySelectorAll('select')).find((s) =>
      Array.from(s.options).some((o) => o.value === 'BANK-ICICI')
    ) as HTMLSelectElement;
    expect(bankSelect).toBeDefined();
    await act(async () => {
      setSelectValue(bankSelect, 'BANK-ICICI');
    });

    // Submit
    const form = container!.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(savePaymentVoucherSpy).toHaveBeenCalledTimes(1);
    const saved = savePaymentVoucherSpy.mock.calls[0][0] as Voucher;
    const totalDebit = saved.entries.reduce((s, e) => s + e.debit, 0);
    const totalCredit = saved.entries.reduce((s, e) => s + e.credit, 0);
    expect(totalDebit).toBe(1050);
    expect(totalCredit).toBe(1050);
    expect(saved.entries.find((e) => e.accountId === 'BANK-ICICI')?.debit).toBe(600);
  });

  it('pay-inv split edit persists structured paymentSplits with selected bank and CREDIT balance split', async () => {
    const saveInvoiceSpy = vi.spyOn(db, 'saveInvoice').mockImplementation(() => {});
    const savePartySpy = vi.spyOn(db, 'saveParty').mockImplementation(() => {});

    const inv: Invoice = {
      id: 'INV-SPLIT-1',
      invoiceNumber: 'INV-S-001',
      invoiceType: 'B2CS',
      date: '2026-05-10',
      partyId: mockCustomer.id,
      partyName: mockCustomer.name,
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
      paidAmount: 700,
      balanceAmount: 300,
      paymentMode: 'SPLIT',
      paymentStatus: 'PARTIAL',
      paymentSplits: [
        { id: 'sp-1', mode: 'CASH', amount: 300, accountId: 'ACC_CASH', accountName: 'Cash-in-hand' },
        { id: 'sp-2', mode: 'UPI', amount: 400, accountId: 'BANK-HDFC', accountName: 'HDFC Current' },
        { id: 'sp-3', mode: 'CREDIT', amount: 300 },
      ],
      createdAt: '2026-05-10T10:00:00.000Z',
      updatedAt: '2026-05-10T10:00:00.000Z',
    };

    const entry: PassbookEntry = {
      id: `pay-inv-${inv.id}`,
      date: inv.date,
      docNumber: inv.invoiceNumber,
      type: 'PAYMENT_IN',
      description: 'Split payment',
      debit: 0,
      credit: 700,
      runningBalance: 300,
      paymentMode: 'SPLIT',
      status: 'PARTIAL',
      rawInvoice: inv,
    };

    await act(async () => {
      root!.render(
        <VoucherEditorModal
          party={mockCustomer}
          company={mockCompany}
          editingLedgerEntry={entry}
          initialEditing={true}
          onClose={() => {}}
          onRefresh={() => {}}
        />
      );
    });

    const dock = container!.querySelector('[data-testid="payment-settlement-dock"]')!;
    expect(dock).not.toBeNull();

    // Update Cash 300 -> 200 (so total paid becomes 600, balance 400)
    const inputs = dock.querySelectorAll('input[type="number"]');
    await act(async () => {
      setInputValue(inputs[0] as HTMLInputElement, '200');
    });

    const form = container!.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(saveInvoiceSpy).toHaveBeenCalledTimes(1);
    expect(savePartySpy).toHaveBeenCalledTimes(1);
    const savedInv = saveInvoiceSpy.mock.calls[0][0] as Invoice;
    expect(savedInv.paidAmount).toBe(600);
    expect(savedInv.balanceAmount).toBe(400);
    expect(savedInv.paymentStatus).toBe('PARTIAL');
    expect(savedInv.paymentSplits).toHaveLength(3);
    expect(savedInv.paymentSplits![0]).toMatchObject({ mode: 'CASH', amount: 200 });
    expect(savedInv.paymentSplits![1]).toMatchObject({ mode: 'UPI', amount: 400, accountId: 'BANK-HDFC' });
    expect(savedInv.paymentSplits![2]).toMatchObject({ mode: 'CREDIT', amount: 400 });
  });

  it('pay-pur split edit persists structured purchase paymentSplits and party balance', async () => {
    const savePurchaseSpy = vi.spyOn(db, 'savePurchase').mockImplementation(() => {});
    const savePartySpy = vi.spyOn(db, 'saveParty').mockImplementation(() => {});

    const pur: PurchaseBill = {
      id: 'PUR-SPLIT-1',
      billNumber: 'PUR-S-001',
      purchaseType: 'BILL',
      date: '2026-05-10',
      supplierId: mockSupplier.id,
      supplierName: mockSupplier.name,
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
      paidAmount: 800,
      balanceAmount: 200,
      paymentMode: 'SPLIT',
      paymentStatus: 'PARTIAL',
      paymentSplits: [
        { id: 'sp-1', mode: 'CASH', amount: 300, accountId: 'ACC_CASH', accountName: 'Cash-in-hand' },
        { id: 'sp-2', mode: 'NET_BANKING', amount: 500, accountId: 'BANK-HDFC', accountName: 'HDFC Current' },
        { id: 'sp-3', mode: 'CREDIT', amount: 200 },
      ],
      createdAt: '2026-05-10T10:00:00.000Z',
      updatedAt: '2026-05-10T10:00:00.000Z',
    };

    const entry: PassbookEntry = {
      id: `pay-pur-${pur.id}`,
      date: pur.date,
      docNumber: pur.billNumber,
      type: 'PAYMENT_OUT',
      description: 'Split payment out',
      debit: 800,
      credit: 0,
      runningBalance: -200,
      paymentMode: 'SPLIT',
      status: 'PARTIAL',
      rawPurchase: pur,
    };

    await act(async () => {
      root!.render(
        <VoucherEditorModal
          party={mockSupplier}
          company={mockCompany}
          editingLedgerEntry={entry}
          initialEditing={true}
          onClose={() => {}}
          onRefresh={() => {}}
        />
      );
    });

    const dock = container!.querySelector('[data-testid="payment-settlement-dock"]')!;
    expect(dock).not.toBeNull();

    // Update Cash 300 -> 500 (so total paid becomes 1000, balance 0)
    const inputs = dock.querySelectorAll('input[type="number"]');
    await act(async () => {
      setInputValue(inputs[0] as HTMLInputElement, '500');
    });

    const form = container!.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(savePurchaseSpy).toHaveBeenCalledTimes(1);
    expect(savePartySpy).toHaveBeenCalledTimes(1);
    const savedPur = savePurchaseSpy.mock.calls[0][0] as PurchaseBill;
    expect(savedPur.paidAmount).toBe(1000);
    expect(savedPur.balanceAmount).toBe(0);
    expect(savedPur.paymentStatus).toBe('PAID');
    expect(savedPur.paymentSplits).toHaveLength(2);
  });
});
