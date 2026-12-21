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
    putDoc: vi.fn(),
    deleteDoc: vi.fn(),
    getAllDocs: vi.fn(async () => []),
    getSyncState: vi.fn(() => ({ isSyncing: false, isOnline: true })),
    subscribeSync: vi.fn(() => () => {}),
    syncNow: vi.fn(),
    startSync: vi.fn(),
    stopSync: vi.fn(),
    migrateFromLocalStorage: vi.fn(async () => {}),
  },
}));

import { ItemDetailSheet } from '../components/Inventory/ItemDetailSheet.tsx';
import type { InventoryItem } from '../models/item.ts';
import type { PurchaseBill } from '../models/purchase.ts';

const sampleItem: InventoryItem = {
  id: 'ITM-1',
  name: 'GI Pipe 1in',
  hsnSacCode: '7306',
  category: 'Plumbing',
  unit: 'PCS',
  salePrice: 220,
  purchasePrice: 175,
  gstRate: 18,
  currentStock: 20,
  minStockAlert: 5,
  isActive: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const samplePurchases: PurchaseBill[] = [
  {
    id: 'PUR-1',
    billNumber: 'PB-101',
    date: '2026-12-10',
    supplierId: 'SUP-1',
    supplierName: 'Apex Steel',
    supplierAddress: 'Pune',
    supplierStateCode: '27',
    placeOfSupplyStateCode: '27',
    isIntraState: true,
    purchaseType: 'BILL',
    itcEligibility: 'ELIGIBLE_INPUTS',
    isRcm: false,
    items: [
      {
        itemId: 'ITM-1',
        name: 'GI Pipe 1in',
        hsnSacCode: '7306',
        unit: 'PCS',
        quantity: 10,
        unitPrice: 175,
        taxableAmount: 1750,
        gstRate: 18,
        cgstAmount: 157.5,
        sgstAmount: 157.5,
        igstAmount: 0,
        cessAmount: 0,
        totalAmount: 2065,
      },
    ],
    totalGrossAmount: 1750,
    totalDiscount: 0,
    totalTaxableAmount: 1750,
    totalCgst: 157.5,
    totalSgst: 157.5,
    totalIgst: 0,
    totalCess: 0,
    totalTax: 315,
    roundOff: 0,
    grandTotal: 2065,
    paymentMode: 'CREDIT',
    paymentStatus: 'UNPAID',
    paidAmount: 0,
    balanceAmount: 2065,
    createdAt: '2026-12-10T10:00:00.000Z',
    updatedAt: '2026-12-10T10:00:00.000Z',
  },
];

describe('PurchaseRateHistoryModal UI in ItemDetailSheet', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    testStorage.clear();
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

  it('shows hint and opens modal listing entries when buy prices are visible', async () => {
    await act(async () => {
      root.render(
        <ItemDetailSheet
          item={sampleItem}
          onClose={vi.fn()}
          isGstActive={true}
          allInvoices={[]}
          allPurchases={samplePurchases}
          allAdjustments={[]}
          isBuyPriceVisible={() => true}
          toggleBuyPrice={vi.fn()}
          onOpenEdit={vi.fn()}
          onOpenAdjustment={vi.fn()}
          onToggleItemStatus={vi.fn()}
          onDeleteItem={vi.fn()}
          onReconcileItemStock={vi.fn()}
        />
      );
    });

    const hint = container.querySelector('[data-testid="rate-history-hint"]');
    expect(hint).not.toBeNull();
    expect(hint?.textContent).toContain('Apex Steel');
    expect(hint?.textContent).toContain('2026-12-10');

    const openBtn = container.querySelector('[data-testid="open-rate-history-btn"]') as HTMLButtonElement;
    expect(openBtn).not.toBeNull();

    await act(async () => {
      openBtn.click();
    });

    const dialog = container.querySelector('[role="dialog"][aria-label="Purchase Rate History"]');
    expect(dialog).not.toBeNull();
    expect(dialog!.querySelectorAll('[data-testid="rate-history-entry"]')).toHaveLength(1);
    expect(dialog!.textContent).toContain('Apex Steel');
    expect(dialog!.textContent).toContain('PB-101');
  });

  it('hides hint and history button when buy prices are hidden', async () => {
    await act(async () => {
      root.render(
        <ItemDetailSheet
          item={sampleItem}
          onClose={vi.fn()}
          isGstActive={true}
          allInvoices={[]}
          allPurchases={samplePurchases}
          allAdjustments={[]}
          isBuyPriceVisible={() => false}
          toggleBuyPrice={vi.fn()}
          onOpenEdit={vi.fn()}
          onOpenAdjustment={vi.fn()}
          onToggleItemStatus={vi.fn()}
          onDeleteItem={vi.fn()}
          onReconcileItemStock={vi.fn()}
        />
      );
    });

    expect(container.querySelector('[data-testid="rate-history-hint"]')).toBeNull();
    expect(container.querySelector('[data-testid="open-rate-history-btn"]')).toBeNull();
  });

  it('shows empty state in modal when item has no purchase history', async () => {
    await act(async () => {
      root.render(
        <ItemDetailSheet
          item={sampleItem}
          onClose={vi.fn()}
          isGstActive={true}
          allInvoices={[]}
          allPurchases={[]}
          allAdjustments={[]}
          isBuyPriceVisible={() => true}
          toggleBuyPrice={vi.fn()}
          onOpenEdit={vi.fn()}
          onOpenAdjustment={vi.fn()}
          onToggleItemStatus={vi.fn()}
          onDeleteItem={vi.fn()}
          onReconcileItemStock={vi.fn()}
        />
      );
    });

    expect(container.querySelector('[data-testid="rate-history-hint"]')).toBeNull();

    const openBtn = container.querySelector('[data-testid="open-rate-history-btn"]') as HTMLButtonElement;
    await act(async () => {
      openBtn.click();
    });

    const dialog = container.querySelector('[role="dialog"][aria-label="Purchase Rate History"]');
    expect(dialog?.textContent).toContain('No purchase history yet');
  });
});
