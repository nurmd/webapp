import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { DaybookView } from '../components/Reports/DaybookView.tsx';
import { CashBankManagementView } from '../components/CashBank/CashBankManagementView.tsx';
import { computeCashBankSummary, LEGACY_BANK_ACCOUNT_ID } from '../core/accounting/cashBankCalculator.ts';
import type { Voucher } from '../core/accounting/voucherTypes.ts';
import type { CompanyProfile } from '../models/company.ts';
import type { BankAccount } from '../models/bankAccount.ts';
import type { Invoice } from '../models/invoice.ts';

const company: CompanyProfile = {
  id: 'CMP-1',
  businessName: 'Test Co',
  gstin: '27AABCU9603R1ZM',
  pan: 'AABCU9603R',
  phone: '9876543210',
  email: 't@example.com',
  address: 'Mumbai',
  stateCode: '27',
  pincode: '400001',
  isGstEnabled: true,
};

describe('Daybook Balanced Logic (Phase 4) & Cash/Bank Unassigned Visibility (Phase 5)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('Daybook renders Balanced when debits equal credits', () => {
    const balanced: Voucher[] = [
      {
        id: 'V1',
        voucherNumber: 'VCH-1',
        voucherType: 'SALES',
        date: '2026-12-10',
        narration: 'Cash sale',
        totalAmount: 1000,
        entries: [
          { accountId: 'ACC_CASH', accountName: 'Cash', debit: 1000, credit: 0 },
          { accountId: 'ACC_SALES', accountName: 'Sales', debit: 0, credit: 1000 },
        ],
        createdAt: '2026-12-10T00:00:00Z',
      },
    ];

    act(() => {
      root.render(<DaybookView vouchers={balanced} company={company} />);
    });

    expect(container.textContent).toContain('Balanced');
    expect(container.textContent).not.toContain('Out of balance');
  });

  it('Daybook renders Out of balance by ₹X when debits != credits', () => {
    const unbalanced: Voucher[] = [
      {
        id: 'V2',
        voucherNumber: 'VCH-2',
        voucherType: 'SALES',
        date: '2026-12-10',
        narration: 'Broken entry',
        totalAmount: 1000,
        entries: [
          { accountId: 'ACC_CASH', accountName: 'Cash', debit: 1000, credit: 0 },
          { accountId: 'ACC_SALES', accountName: 'Sales', debit: 0, credit: 750 },
        ],
        createdAt: '2026-12-10T00:00:00Z',
      },
    ];

    act(() => {
      root.render(<DaybookView vouchers={unbalanced} company={company} />);
    });

    expect(container.textContent).toContain('Out of balance by ₹ 250.00');
    expect(container.textContent).not.toMatch(/✓\s*Balanced|\bBalanced\b/);
  });

  it('CashBankManagementView shows read-only Legacy Bank (unassigned) card and cards sum to totalBankBalance', () => {
    const cashAcc: BankAccount = {
      id: 'ACC_CASH',
      accountName: 'Cash in Hand',
      accountType: 'CASH',
      openingBalance: 1000,
      createdAt: '2026-01-01',
      updatedAt: '2026-01-01',
    };
    const hdfc: BankAccount = {
      id: 'ACC_HDFC',
      accountName: 'HDFC Bank',
      accountType: 'BANK',
      openingBalance: 5000,
      isDefault: true,
      createdAt: '2026-01-01',
      updatedAt: '2026-01-01',
    };
    // Payment with NO bankAccountId routes to LEGACY_BANK_ACCOUNT_ID when there is no linked bank OR explicit legacy bankId
    const legacyInvoice: Invoice = {
      id: 'INV-LEG',
      invoiceNumber: 'INV-L-1',
      invoiceType: 'B2CS',
      date: '2026-12-10',
      partyName: 'Walk-in',
      partyAddress: '',
      partyStateCode: '27',
      placeOfSupplyStateCode: '27',
      isIntraState: true,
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
      amountInWords: '',
      paymentMode: 'UPI',
      paymentStatus: 'PAID',
      paidAmount: 1500,
      balanceAmount: 0,
      bankAccountId: LEGACY_BANK_ACCOUNT_ID,
      createdAt: '2026-12-10T00:00:00Z',
      updatedAt: '2026-12-10T00:00:00Z',
    };

    const summary = computeCashBankSummary({
      accounts: [cashAcc, hdfc],
      invoices: [legacyInvoice],
      purchases: [],
      expenses: [],
      vouchers: [],
      transactions: [],
    });

    // Verify calculator invariant: visible accounts (real bank + virtual) sum to totalBankBalance
    const visibleBankIds = [hdfc.id, ...(summary.virtualAccounts || []).map((v) => v.id)];
    const sumVisibleBanks = visibleBankIds.reduce((s, id) => s + (summary.accountBalances[id] ?? 0), 0);
    expect(sumVisibleBanks).toBe(summary.totalBankBalance);
    expect(summary.virtualAccounts?.length).toBe(1);

    act(() => {
      root.render(
        <CashBankManagementView
          company={company}
          accounts={[cashAcc, hdfc]}
          invoices={[legacyInvoice]}
          purchases={[]}
          expenses={[]}
          vouchers={[]}
          transactions={[]}
          parties={[]}
          onSaveAccount={vi.fn()}
          onDeleteAccount={vi.fn()}
          onSaveTransaction={vi.fn()}
          onDeleteTransaction={vi.fn()}
          onNavigateTab={vi.fn()}
        />
      );
    });

    const card = container.querySelector(`[data-testid="virtual-account-card-${LEGACY_BANK_ACCOUNT_ID}"]`);
    expect(card).not.toBeNull();
    expect(card!.textContent).toContain('Legacy Bank (unassigned)');
    expect(card!.textContent).toContain('Unassigned');
    expect(card!.textContent).toContain('₹ 1,500.00');
    expect(card!.textContent).toContain('Reconcile');
    expect(card!.textContent).not.toContain('Withdraw');
    expect(card!.querySelector('button[aria-label="Edit bank account details"]')).toBeNull();
    expect(container.textContent).toContain('1 linked bank + 1 unassigned');
  });
});
