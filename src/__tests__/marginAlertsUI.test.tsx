import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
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

import { InventoryItem } from '../models/item.ts';
import { db } from '../services/db.ts';
import { InventoryView } from '../components/Inventory/InventoryView.tsx';
import { suggestSalePriceForTarget } from '../core/inventory/marginAlerts.ts';
import { inclusiveFromExclusive } from '../core/gst/pricing.ts';

function makeItem(overrides: Partial<InventoryItem> = {}): InventoryItem {
  return {
    id: 'itm-low',
    name: 'TMT Bar 12mm',
    category: 'Steel',
    unit: 'PCS',
    salePrice: 100,
    purchasePrice: 98,
    gstRate: 18,
    salePriceMode: 'INCLUSIVE',
    salePriceInclusive: 118,
    currentStock: 40,
    minStockAlert: 5,
    hsnSacCode: '7214',
    isActive: true,
    isDisabled: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('MarginAlerts UI integration in InventoryView', () => {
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

  it('hides banner when no items are below threshold', async () => {
    const healthy = makeItem({ id: 'itm-ok', name: 'Cement Bag', purchasePrice: 300, salePrice: 400 });
    db.saveItem(healthy);

    await act(async () => {
      root.render(
        <InventoryView
          items={[healthy]}
          onSaveItem={vi.fn()}
          onDeleteItem={vi.fn()}
          onSaveAdjustment={vi.fn()}
        />
      );
    });

    expect(container.querySelector('[data-testid="margin-alerts-banner"]')).toBeNull();
  });

  it('shows banner, opens modal on Review, persists suggested price via db.saveItem, and clears alert', async () => {
    const lowItem = makeItem();
    const healthyItem = makeItem({
      id: 'itm-ok',
      name: 'PVC Elbow 1in',
      purchasePrice: 20,
      salePrice: 30,
      salePriceMode: 'EXCLUSIVE',
    });
    db.saveItem(lowItem);
    db.saveItem(healthyItem);

    await act(async () => {
      root.render(
        <InventoryView
          items={[lowItem, healthyItem]}
          onSaveItem={vi.fn()}
          onDeleteItem={vi.fn()}
          onSaveAdjustment={vi.fn()}
        />
      );
    });

    const banner = container.querySelector('[data-testid="margin-alerts-banner"]');
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain('1 item below 5% margin');

    const reviewBtn = Array.from(banner!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Review')
    );
    expect(reviewBtn).toBeDefined();

    await act(async () => {
      reviewBtn!.click();
    });

    const dialog = container.querySelector('[role="dialog"][aria-label="Low Margin Alerts"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain('TMT Bar 12mm');
    expect(dialog?.textContent).not.toContain('PVC Elbow 1in');

    const applyBtn = Array.from(dialog!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Set sale price')
    );
    expect(applyBtn).toBeDefined();

    await act(async () => {
      applyBtn!.click();
    });

    const expectedSuggested = suggestSalePriceForTarget(98);
    const savedItem = db.getItems().find((i) => i.id === 'itm-low')!;
    expect(savedItem.salePrice).toBe(expectedSuggested);
    expect(savedItem.salePriceInclusive).toBe(inclusiveFromExclusive(expectedSuggested, 18));

    // Item disappears from alert list and modal displays empty state; banner hides
    expect(dialog?.textContent).toContain('No items below the margin threshold');
    expect(container.querySelector('[data-testid="margin-alerts-banner"]')).toBeNull();
  });

  it('updates both salePrice and salePriceInclusive for EXCLUSIVE-mode items when GST is active', async () => {
    const exclusiveLow = makeItem({
      id: 'itm-excl',
      name: 'Brass Valve',
      purchasePrice: 98,
      salePrice: 100,
      gstRate: 18,
      salePriceMode: 'EXCLUSIVE',
      salePriceInclusive: 118,
    });
    db.saveItem(exclusiveLow);

    await act(async () => {
      root.render(
        <InventoryView
          items={[exclusiveLow]}
          onSaveItem={vi.fn()}
          onDeleteItem={vi.fn()}
          onSaveAdjustment={vi.fn()}
        />
      );
    });

    const banner = container.querySelector('[data-testid="margin-alerts-banner"]');
    const reviewBtn = Array.from(banner!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Review')
    );
    await act(async () => {
      reviewBtn!.click();
    });

    const dialog = container.querySelector('[role="dialog"][aria-label="Low Margin Alerts"]');
    const applyBtn = Array.from(dialog!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Set sale price')
    );
    await act(async () => {
      applyBtn!.click();
    });

    const expectedSuggested = suggestSalePriceForTarget(98);
    const saved = db.getItems().find((i) => i.id === 'itm-excl')!;
    expect(saved.salePriceMode).toBe('EXCLUSIVE');
    expect(saved.salePrice).toBe(expectedSuggested);
    expect(saved.salePriceInclusive).toBe(inclusiveFromExclusive(expectedSuggested, 18));
  });

  it('applies user-edited suggested sale price and clears alert', async () => {
    const lowItem = makeItem({
      id: 'itm-edit',
      name: 'Copper Pipe',
      purchasePrice: 98,
      salePrice: 100,
      gstRate: 18,
      salePriceMode: 'INCLUSIVE',
      salePriceInclusive: 118,
      marginAlertIgnoredFor: { purchasePrice: 90, salePrice: 91 },
    });
    db.saveItem(lowItem);

    await act(async () => {
      root.render(
        <InventoryView
          items={[lowItem]}
          onSaveItem={vi.fn()}
          onDeleteItem={vi.fn()}
          onSaveAdjustment={vi.fn()}
        />
      );
    });

    const banner = container.querySelector('[data-testid="margin-alerts-banner"]');
    const reviewBtn = Array.from(banner!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Review')
    );
    await act(async () => {
      reviewBtn!.click();
    });

    const dialog = container.querySelector('[role="dialog"][aria-label="Low Margin Alerts"]')!;
    const priceInput = dialog.querySelector(
      '[data-testid="margin-alert-price-input-itm-edit"]'
    ) as HTMLInputElement;
    expect(priceInput).not.toBeNull();

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(priceInput, '125.556');
      priceInput.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const applyBtn = Array.from(dialog.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Set sale price')
    )!;
    await act(async () => {
      applyBtn.click();
    });

    const saved = db.getItems().find((i) => i.id === 'itm-edit')!;
    expect(saved.salePrice).toBe(125.56);
    expect(saved.salePriceInclusive).toBe(inclusiveFromExclusive(125.56, 18));
    expect(saved.marginAlertIgnoredFor).toBeUndefined();
    expect(dialog.textContent).toContain('No items below the margin threshold');
    expect(container.querySelector('[data-testid="margin-alerts-banner"]')).toBeNull();
  });

  it('ignores margin warning, persists signature, and hides item from modal and banner', async () => {
    const lowItem = makeItem({
      id: 'itm-ignore',
      name: 'GI Tee 1in',
      purchasePrice: 98,
      salePrice: 100,
    });
    db.saveItem(lowItem);

    await act(async () => {
      root.render(
        <InventoryView
          items={[lowItem]}
          onSaveItem={vi.fn()}
          onDeleteItem={vi.fn()}
          onSaveAdjustment={vi.fn()}
        />
      );
    });

    const banner = container.querySelector('[data-testid="margin-alerts-banner"]');
    const reviewBtn = Array.from(banner!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Review')
    );
    await act(async () => {
      reviewBtn!.click();
    });

    const dialog = container.querySelector('[role="dialog"][aria-label="Low Margin Alerts"]')!;
    const ignoreBtn = dialog.querySelector(
      '[data-testid="margin-alert-ignore-itm-ignore"]'
    ) as HTMLButtonElement;
    expect(ignoreBtn).not.toBeNull();

    await act(async () => {
      ignoreBtn.click();
    });

    const saved = db.getItems().find((i) => i.id === 'itm-ignore')!;
    expect(saved.marginAlertIgnoredFor).toEqual({ purchasePrice: 98, salePrice: 100 });
    expect(dialog.textContent).toContain('No items below the margin threshold');
    expect(container.querySelector('[data-testid="margin-alerts-banner"]')).toBeNull();
  });
});
