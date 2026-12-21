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
Object.defineProperty(globalThis, 'localStorage', { value: testStorage, writable: true, configurable: true });
if (typeof window !== 'undefined') {
  Object.defineProperty(window, 'localStorage', { value: testStorage, writable: true, configurable: true });
}

vi.mock('../services/pouchdb.ts', () => ({
  pouch: {
    putDoc: vi.fn(async () => {}),
    deleteDoc: vi.fn(async () => {}),
    getAllDocs: vi.fn(async () => []),
    syncNow: vi.fn(async () => ({ ok: true })),
    subscribeState: vi.fn(() => () => {}),
    subscribeSync: vi.fn(() => () => {}),
    onDataChange: vi.fn(() => () => {}),
    notifyDataChange: vi.fn(),
    getSyncState: vi.fn(() => ({ isSyncing: false, isOnline: true })),
    getState: vi.fn(() => ({ status: 'offline', remoteUrl: '', pendingChanges: 0 })),
    startSync: vi.fn(),
    stopSync: vi.fn(),
    migrateFromLocalStorage: vi.fn(async () => {}),
  },
}));

import { db } from '../services/db.ts';
import { CompanyProfile } from '../models/company.ts';
import { Party } from '../models/party.ts';
import { InventoryItem } from '../models/item.ts';
import { Invoice } from '../models/invoice.ts';
import { TableGridInvoiceModal } from '../components/Invoicing/TableGridInvoiceModal.tsx';
import { QuickBillingView } from '../components/POS/QuickBillingView.tsx';

const sampleCompany: CompanyProfile = {
  id: 'CMP-01',
  businessName: 'Bharat Hardware Store',
  tradeName: 'Bharat Hardware',
  phone: '9876500000',
  email: 'info@bharathardware.test',
  gstin: '27AAAAA0000A1Z5',
  pan: 'AAAAA0000A',
  stateCode: '27',
  address: '12 Main Bazaar, Pune',
  pincode: '411001',
  isGstEnabled: true,
};

const limitedParty: Party = {
  id: 'PTY-LIM',
  name: 'Ramesh Contractors',
  type: 'CUSTOMER',
  phone: '9123456789',
  billingAddress: 'Pune',
  stateCode: '27',
  openingBalance: 4900,
  openingBalanceType: 'TO_RECEIVE',
  currentBalance: 4900,
  creditLimit: 5000,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const sampleItem: InventoryItem = {
  id: 'ITM-1',
  name: 'Cement Bag 50kg',
  hsnSacCode: '2523',
  category: 'Cement',
  unit: 'BAG',
  salePrice: 400,
  purchasePrice: 320,
  gstRate: 0,
  currentStock: 100,
  minStockAlert: 10,
  isActive: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

function makeCreditInvoice(paidAmount: number, balanceAmount: number): Invoice {
  return {
    id: 'INV-CL-1',
    invoiceNumber: 'INV-1001',
    invoiceType: 'B2CS',
    isGstInvoice: true,
    date: '2026-12-20',
    partyId: limitedParty.id,
    partyName: limitedParty.name,
    partyAddress: limitedParty.billingAddress,
    partyStateCode: limitedParty.stateCode,
    placeOfSupplyStateCode: limitedParty.stateCode,
    isIntraState: true,
    items: [
      {
        itemId: sampleItem.id,
        name: sampleItem.name,
        hsnSacCode: sampleItem.hsnSacCode,
        unit: sampleItem.unit,
        quantity: 1,
        unitPrice: 400,
        taxableAmount: 400,
        gstRate: 0,
        cgstAmount: 0,
        sgstAmount: 0,
        igstAmount: 0,
        cessAmount: 0,
        totalAmount: 400,
      },
    ],
    totalGrossAmount: 400,
    totalDiscount: 0,
    totalTaxableAmount: 400,
    totalCgst: 0,
    totalSgst: 0,
    totalIgst: 0,
    totalCess: 0,
    totalTax: 0,
    roundOff: 0,
    grandTotal: 400,
    amountInWords: 'Four Hundred Rupees Only',
    paymentMode: paidAmount === 0 ? 'CREDIT' : 'CASH',
    paymentStatus: balanceAmount === 0 ? 'PAID' : 'UNPAID',
    paidAmount,
    balanceAmount,
    createdAt: '2026-12-20T10:00:00.000Z',
    updatedAt: '2026-12-20T10:00:00.000Z',
  };
}

describe('Credit-limit enforcement UI (TableGridInvoiceModal & QuickBillingView)', () => {
  let container: HTMLDivElement;
  let root: Root;
  let alertSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    testStorage.clear();
    db.saveParty(limitedParty);
    db.saveItem(sampleItem);
    alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    alertSpy.mockRestore();
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('TableGridInvoiceModal blocks over-limit credit save until override is checked', async () => {
    const onSave = vi.fn();
    // Brand-new invoice via initialParty -> projected = 4900 + 400 = 5300 > 5000 limit
    const initialDraftInvoice = makeCreditInvoice(0, 0);
    // Simulate new credit invoice (use existingBillBalance = 0 by seeding a different balance or clearing initialInvoice.balanceAmount)
    await act(async () => {
      root.render(
        <TableGridInvoiceModal
          company={sampleCompany}
          parties={[limitedParty]}
          itemsCatalog={[sampleItem]}
          initialParty={limitedParty}
          initialInvoice={{ ...initialDraftInvoice, balanceAmount: 0 }}
          onClose={vi.fn()}
          onSave={onSave}
        />
      );
    });

    const alertEl = container.querySelector('[data-testid="credit-limit-alert"]');
    expect(alertEl).not.toBeNull();
    expect(alertEl?.textContent).toContain('Credit limit exceeded by');

    const saveBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Save Invoice')
    );
    expect(saveBtn).toBeDefined();

    // Save blocked without override
    await act(async () => {
      saveBtn!.click();
    });
    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(onSave).not.toHaveBeenCalled();

    // Check override box and save again
    const checkbox = alertEl!.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(checkbox).not.toBeNull();
    await act(async () => {
      checkbox.click();
    });
    expect(checkbox.checked).toBe(true);

    await act(async () => {
      saveBtn!.click();
    });
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('TableGridInvoiceModal shows no credit-limit alert for a fully paid invoice', async () => {
    const paidInvoice = makeCreditInvoice(400, 0);
    await act(async () => {
      root.render(
        <TableGridInvoiceModal
          company={sampleCompany}
          parties={[limitedParty]}
          itemsCatalog={[sampleItem]}
          initialParty={limitedParty}
          initialInvoice={paidInvoice}
          onClose={vi.fn()}
          onSave={vi.fn()}
        />
      );
    });

    expect(container.querySelector('[data-testid="credit-limit-alert"]')).toBeNull();
  });

  it('QuickBillingView POS blocks over-limit Udhaar checkout until override is checked', async () => {
    const onCompleteSale = vi.fn();
    await act(async () => {
      root.render(
        <QuickBillingView
          company={sampleCompany}
          items={[sampleItem]}
          parties={[limitedParty]}
          onCompleteSale={onCompleteSale}
        />
      );
    });

    // 1. Add item to cart (click the innermost clickable element containing the item name)
    const clickableCards = Array.from(container.querySelectorAll('[class*="cursor-pointer"]')).filter((el) =>
      el.textContent?.includes('Cement Bag 50kg')
    );
    expect(clickableCards.length).toBeGreaterThan(0);
    await act(async () => {
      clickableCards[clickableCards.length - 1].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    // Verify cart is populated (Charge button rendered)
    const chargeBtnBefore = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Charge')
    );
    expect(chargeBtnBefore).toBeDefined();

    // 2. Select limited customer (pick the innermost cursor-pointer row containing the party name)
    const selectCustomerBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.includes('Select') || b.textContent?.includes('Change')
    );
    expect(selectCustomerBtn).toBeDefined();
    await act(async () => {
      selectCustomerBtn!.click();
    });
    const partyRows = Array.from(container.querySelectorAll('[class*="cursor-pointer"]')).filter((el) =>
      el.textContent?.includes('Ramesh Contractors')
    );
    expect(partyRows.length).toBeGreaterThan(0);
    await act(async () => {
      partyRows[partyRows.length - 1].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(container.textContent).toContain('Ramesh Contractors');

    // 3. Switch payment mode to Udhaar (CREDIT)
    const udhaarBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Udhaar'
    );
    expect(udhaarBtn).toBeDefined();
    await act(async () => {
      udhaarBtn!.click();
    });

    const alertEl = container.querySelector('[data-testid="credit-limit-alert"]');
    expect(alertEl).not.toBeNull();
    expect(alertEl?.textContent).toContain('Credit limit exceeded by');

    // 4. Checkout blocked without override
    const chargeBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Charge')
    );
    expect(chargeBtn).toBeDefined();
    await act(async () => {
      chargeBtn!.click();
    });
    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(onCompleteSale).not.toHaveBeenCalled();

    // 5. Check override and checkout succeeds
    const checkbox = alertEl!.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(checkbox).not.toBeNull();
    await act(async () => {
      checkbox.click();
    });
    await act(async () => {
      chargeBtn!.click();
    });
    expect(onCompleteSale).toHaveBeenCalledTimes(1);
  });
});
