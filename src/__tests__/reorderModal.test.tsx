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

import { db } from '../services/db.ts';
import type { InventoryItem } from '../models/item.ts';
import type { Party } from '../models/party.ts';
import type { PurchaseBill } from '../models/purchase.ts';
import { InventoryView } from '../components/Inventory/InventoryView.tsx';

const supplierA: Party = {
  id: 'SUP-A',
  name: 'National Hardware Supply',
  type: 'SUPPLIER',
  phone: '9876543210',
  billingAddress: 'Pune',
  stateCode: '27',
  currentBalance: 0,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const lowWithSupplier: InventoryItem = {
  id: 'ITM-LOW-1',
  name: 'Hacksaw Blade',
  hsnSacCode: '8202',
  category: 'Tools',
  unit: 'PCS',
  salePrice: 60,
  purchasePrice: 30,
  gstRate: 18,
  currentStock: 2,
  minStockAlert: 15,
  isActive: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const lowNoSupplier: InventoryItem = {
  id: 'ITM-LOW-2',
  name: 'Unassigned Bolt',
  hsnSacCode: '7318',
  category: 'Fasteners',
  unit: 'PCS',
  salePrice: 20,
  purchasePrice: 12,
  gstRate: 18,
  currentStock: 1,
  minStockAlert: 5,
  isActive: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const healthyItem: InventoryItem = {
  id: 'ITM-OK',
  name: 'Healthy Hammer',
  hsnSacCode: '8205',
  category: 'Tools',
  unit: 'PCS',
  salePrice: 250,
  purchasePrice: 160,
  gstRate: 18,
  currentStock: 50,
  minStockAlert: 5,
  isActive: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const priorBill: PurchaseBill = {
  id: 'PUR-HIST',
  billNumber: 'PB-010',
  date: '2026-12-01',
  supplierId: supplierA.id,
  supplierName: supplierA.name,
  supplierAddress: 'Pune',
  supplierStateCode: '27',
  placeOfSupplyStateCode: '27',
  isIntraState: true,
  purchaseType: 'BILL',
  itcEligibility: 'ELIGIBLE_INPUTS',
  isRcm: false,
  items: [
    {
      itemId: lowWithSupplier.id,
      name: lowWithSupplier.name,
      hsnSacCode: lowWithSupplier.hsnSacCode,
      unit: 'PCS',
      quantity: 10,
      unitPrice: 35,
      taxableAmount: 350,
      gstRate: 18,
      cgstAmount: 31.5,
      sgstAmount: 31.5,
      igstAmount: 0,
      cessAmount: 0,
      totalAmount: 413,
    },
  ],
  totalGrossAmount: 350,
  totalDiscount: 0,
  totalTaxableAmount: 350,
  totalCgst: 31.5,
  totalSgst: 31.5,
  totalIgst: 0,
  totalCess: 0,
  totalTax: 63,
  roundOff: 0,
  grandTotal: 413,
  paymentMode: 'CREDIT',
  paymentStatus: 'UNPAID',
  paidAmount: 0,
  balanceAmount: 413,
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
};

describe('ReorderModal UI integration in InventoryView', () => {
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

  it('hides Reorder button when no items need restock', async () => {
    db.saveItem(healthyItem);

    await act(async () => {
      root.render(
        <InventoryView
          items={[healthyItem]}
          purchases={[]}
          onSaveItem={vi.fn()}
          onDeleteItem={vi.fn()}
          onSaveAdjustment={vi.fn()}
        />
      );
    });

    expect(container.querySelector('[data-testid="reorder-button"]')).toBeNull();
  });

  it('groups low-stock items by supplier, disables PO creation for unassigned group, and saves a PO without touching stock', async () => {
    db.saveParty(supplierA);
    db.saveItem(lowWithSupplier);
    db.saveItem(lowNoSupplier);
    db.savePurchase(priorBill);

    const stockAfterSeed = db.getItems().find((i) => i.id === lowWithSupplier.id)!.currentStock;

    await act(async () => {
      root.render(
        <InventoryView
          items={db.getItems()}
          purchases={db.getPurchases()}
          onSaveItem={vi.fn()}
          onDeleteItem={vi.fn()}
          onSaveAdjustment={vi.fn()}
        />
      );
    });

    const valuationCard = container.querySelector('[data-testid="stock-valuation-card"]');
    expect(valuationCard).not.toBeNull();
    expect(container.querySelectorAll('[data-testid="reorder-button"]')).toHaveLength(1);
    const reorderBtn = valuationCard!.querySelector('[data-testid="reorder-button"]') as HTMLButtonElement;
    expect(reorderBtn).not.toBeNull();

    await act(async () => {
      reorderBtn.click();
    });

    const dialog = container.querySelector('[role="dialog"][aria-label="Reorder Low Stock Items"]');
    expect(dialog).not.toBeNull();

    // Assigned group has Create PO button
    const assignedGroup = dialog!.querySelector('[data-testid="reorder-group-SUP-A"]');
    expect(assignedGroup).not.toBeNull();
    expect(assignedGroup?.textContent).toContain('National Hardware Supply');
    expect(assignedGroup?.textContent).toContain('Hacksaw Blade');
    const createPoBtn = Array.from(assignedGroup!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Create PO')
    );
    expect(createPoBtn).toBeDefined();

    // Unassigned group has disabled checkbox and NO Create PO button
    const unassignedGroup = dialog!.querySelector('[data-testid="reorder-group-unassigned"]');
    expect(unassignedGroup).not.toBeNull();
    expect(unassignedGroup?.textContent).toContain('No supplier history');
    const unassignedCheckbox = unassignedGroup!.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(unassignedCheckbox.disabled).toBe(true);
    expect(unassignedGroup!.querySelectorAll('button')).toHaveLength(0);

    // Click Create PO for assigned supplier
    await act(async () => {
      createPoBtn!.click();
    });

    // Success summary shown
    expect(dialog!.querySelector('[data-testid="reorder-success-summary"]')?.textContent).toContain(
      'National Hardware Supply'
    );

    // Persisted PO in db with right supplier, line rate 35, and stock UNCHANGED
    const savedPos = db.getPurchases().filter((p) => p.purchaseType === 'PO');
    expect(savedPos).toHaveLength(1);
    expect(savedPos[0].supplierId).toBe(supplierA.id);
    expect(savedPos[0].supplierName).toBe(supplierA.name);
    expect(savedPos[0].items).toHaveLength(1);
    expect(savedPos[0].items[0].itemId).toBe(lowWithSupplier.id);
    expect(savedPos[0].items[0].unitPrice).toBe(35);
    expect(savedPos[0].items[0].gstRate).toBe(18);
    expect(savedPos[0].grandTotal).toBeGreaterThan(0);

    // Stock must be untouched!
    expect(db.getItems().find((i) => i.id === lowWithSupplier.id)!.currentStock).toBe(stockAfterSeed);
  });

  it('renders supplier group for legacy purchases with undefined purchaseType and uses non-wrapping button row', async () => {
    const legacyBill: PurchaseBill = {
      ...priorBill,
      id: 'PUR-LEGACY',
      billNumber: 'PB-LEG-1',
      purchaseType: undefined,
    };
    db.saveParty(supplierA);
    db.saveItem(lowWithSupplier);
    db.savePurchase(legacyBill);

    await act(async () => {
      root.render(
        <InventoryView
          items={db.getItems()}
          purchases={db.getPurchases()}
          onSaveItem={vi.fn()}
          onDeleteItem={vi.fn()}
          onSaveAdjustment={vi.fn()}
        />
      );
    });

    const valuationCard = container.querySelector('[data-testid="stock-valuation-card"]')!;
    const actionsRow = valuationCard.querySelector('[data-testid="stock-valuation-actions"]')!;
    expect(actionsRow.className).toContain('flex-nowrap');

    const reorderBtn = valuationCard.querySelector('[data-testid="reorder-button"]') as HTMLButtonElement;
    expect(reorderBtn).not.toBeNull();
    expect(reorderBtn.className).toContain('whitespace-nowrap');

    await act(async () => {
      reorderBtn.click();
    });

    const dialog = container.querySelector('[role="dialog"][aria-label="Reorder Low Stock Items"]')!;
    const assignedGroup = dialog.querySelector('[data-testid="reorder-group-SUP-A"]');
    expect(assignedGroup).not.toBeNull();
    expect(assignedGroup?.textContent).toContain('National Hardware Supply');
    expect(assignedGroup?.textContent).toContain('Hacksaw Blade');
    expect(dialog.querySelector('[data-testid="reorder-group-unassigned"]')).toBeNull();
  });
});
