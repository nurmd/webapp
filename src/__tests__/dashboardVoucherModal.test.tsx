// @vitest-environment happy-dom
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

if (typeof globalThis.localStorage === 'undefined' || typeof globalThis.localStorage.getItem !== 'function') {
  const store = new Map<string, string>();
  const mockStorage: Storage = {
    get length() { return store.size; },
    clear: () => store.clear(),
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    removeItem: (k: string) => { store.delete(k); },
    setItem: (k: string, v: string) => { store.set(k, String(v)); },
  };
  Object.defineProperty(globalThis, 'localStorage', { value: mockStorage, writable: true, configurable: true });
  if (typeof window !== 'undefined') {
    Object.defineProperty(window, 'localStorage', { value: mockStorage, writable: true, configurable: true });
  }
}

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { DashboardVoucherModal } from '../components/Dashboard/DashboardVoucherModal.tsx';
import { Voucher } from '../core/accounting/voucherTypes.ts';
import { Party } from '../models/party.ts';
import { CompanyProfile } from '../models/company.ts';
import { printDocument } from '../core/utils/printBridge.ts';

vi.mock('../core/utils/printBridge.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../core/utils/printBridge.ts')>();
  return {
    ...actual,
    printDocument: vi.fn((options: any) => actual.printDocument(options)),
  };
});

const mockCompany: CompanyProfile = {
  id: 'comp-1',
  businessName: 'Apex General Trading',
  tradeName: 'Apex Store',
  isGstEnabled: true,
  gstin: '27AAAAA0000A1Z5',
  pan: 'AAAAA0000A',
  stateCode: '27',
  address: 'MG Road, Pune',
  pincode: '411001',
  phone: '9876543210',
  email: 'info@apex.com',
};

const mockCustomerParty: Party = {
  id: 'cust-1',
  name: 'Rajesh Sharma',
  type: 'CUSTOMER',
  phone: '9822334455',
  gstin: '27BBBBB1111B1Z2',
  stateCode: '27',
  billingAddress: 'MG Road, Pune',
  openingBalance: 2000,
  openingBalanceType: 'TO_RECEIVE',
  currentBalance: 8000,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

describe('DashboardVoucherModal Thermal Slip Printing', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('opens thermal payment slip from DashboardVoucherModal and prints with Payment-RCPT-DASH-1', async () => {
    const voucher: Voucher = {
      id: 'vch-dash-1',
      voucherNumber: 'RCPT-DASH-1',
      voucherType: 'RECEIPT',
      date: '2026-11-20',
      partyId: mockCustomerParty.id,
      partyName: mockCustomerParty.name,
      totalAmount: 3250,
      narration: 'Dashboard receipt',
      createdAt: '2026-11-20T10:00:00.000Z',
      entries: [
        { accountId: 'ACC_CASH', accountName: 'Cash in Hand', debit: 3250, credit: 0 },
        { accountId: mockCustomerParty.id, accountName: mockCustomerParty.name, debit: 0, credit: 3250 },
      ],
    };

    act(() => {
      root.render(
        <DashboardVoucherModal
          voucher={voucher}
          company={mockCompany}
          parties={[mockCustomerParty]}
          onClose={vi.fn()}
        />
      );
    });

    const thermalBtn = container.querySelector('[data-testid="thermal-payment-btn"]') as HTMLButtonElement | null;
    expect(thermalBtn).not.toBeNull();

    act(() => {
      thermalBtn!.click();
    });

    await vi.waitFor(() => {
      const preview = container.querySelector('[data-testid="thermal-receipt-preview"]');
      expect(preview).not.toBeNull();
    });

    const preview = container.querySelector('[data-testid="thermal-receipt-preview"]')!;
    expect(preview.textContent).toContain('RCPT-DASH-1');
    expect(preview.textContent).toContain('3,250.00');

    const slipPrintBtn = container.querySelector('[data-testid="payment-slip-print"]') as HTMLButtonElement | null;
    expect(slipPrintBtn).not.toBeNull();

    act(() => {
      slipPrintBtn!.click();
    });

    expect(printDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        jobName: 'Payment-RCPT-DASH-1',
      })
    );
  });
});
