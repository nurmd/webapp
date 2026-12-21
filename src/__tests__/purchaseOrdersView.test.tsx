import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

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

import { PurchaseOrdersView } from '../components/Orders/PurchaseOrdersView.tsx';
import * as purchaseDocumentPrinter from '../core/utils/purchaseDocumentPrinter.ts';
import * as printBridge from '../core/utils/printBridge.ts';
import * as documentConversion from '../core/utils/documentConversion.ts';
import * as toastService from '../services/toast.ts';
import { db } from '../services/db.ts';
import { CompanyProfile } from '../models/company.ts';
import { PurchaseBill } from '../models/purchase.ts';
import { InventoryItem } from '../models/item.ts';
import { Party } from '../models/party.ts';

const mockCompany: CompanyProfile = {
  id: 'COMP-PO-UI',
  businessName: 'Apex Distributors',
  tradeName: 'Apex Dist',
  gstin: '27AABCU9603R1ZM',
  pan: 'AABCU9603R',
  phone: '9876543210',
  email: 'ops@apex.in',
  address: 'MIDC Pune',
  pincode: '411018',
  stateCode: '27',
  isGstEnabled: true,
};

const mockSupplier: Party = {
  id: 'SUP-PO-1',
  name: 'Bharat Steel Suppliers',
  phone: '9822001122',
  type: 'SUPPLIER',
  stateCode: '27',
  billingAddress: 'Pimpri, Pune',
  currentBalance: 0,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const mockItem: InventoryItem = {
  id: 'ITEM-PO-1',
  name: 'Steel Rod 12mm',
  salePrice: 1200,
  purchasePrice: 1000,
  unit: 'PCS',
  hsnSacCode: '7214',
  gstRate: 18,
  currentStock: 10,
  minStockAlert: 2,
  category: 'Hardware',
  isActive: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

function makePo(overrides: Partial<PurchaseBill> = {}): PurchaseBill {
  return {
    id: 'po_ui_1',
    billNumber: 'PO-2026-0001',
    date: '2026-10-20',
    supplierId: mockSupplier.id,
    supplierName: mockSupplier.name,
    supplierAddress: mockSupplier.billingAddress,
    supplierStateCode: '27',
    placeOfSupplyStateCode: '27',
    isIntraState: true,
    items: [
      {
        id: 'po_line_1',
        itemId: mockItem.id,
        name: mockItem.name,
        hsnSacCode: mockItem.hsnSacCode,
        unit: mockItem.unit,
        quantity: 5,
        unitPrice: 1000,
        taxableAmount: 5000,
        gstRate: 18,
        cgstAmount: 450,
        sgstAmount: 450,
        igstAmount: 0,
        cessAmount: 0,
        totalAmount: 5900,
      },
    ],
    itcEligibility: 'ELIGIBLE_INPUTS',
    isRcm: false,
    totalGrossAmount: 5000,
    totalDiscount: 0,
    totalTaxableAmount: 5000,
    totalCgst: 450,
    totalSgst: 450,
    totalIgst: 0,
    totalCess: 0,
    totalTax: 900,
    roundOff: 0,
    grandTotal: 5900,
    paymentMode: 'CREDIT',
    paymentStatus: 'UNPAID',
    paidAmount: 0,
    balanceAmount: 5900,
    purchaseType: 'PO',
    orderStatus: 'PENDING',
    createdAt: '2026-10-20T09:00:00.000Z',
    updatedAt: '2026-10-20T09:00:00.000Z',
    ...overrides,
  };
}

describe('PurchaseOrdersView actions (print, status, PO -> GRN)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    testStorage.clear();
    db.clearMemoryCache();
    db.saveCompany(mockCompany);
    db.saveParty(mockSupplier);
    db.saveItem(mockItem);

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    vi.restoreAllMocks();
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  const renderWithPurchases = (purchases: PurchaseBill[], onRefresh = vi.fn()) => {
    act(() => {
      root.render(
        <PurchaseOrdersView
          company={mockCompany}
          purchases={purchases}
          onNewPurchaseOrder={vi.fn()}
          onDeletePurchase={vi.fn()}
          onRefresh={onRefresh}
        />
      );
    });
    return onRefresh;
  };

  it('opens print popover menu, closes on Escape, dispatches A4 printer, and opens in-app thermal modal without system print', () => {
    const po = makePo();
    const a4Spy = vi.spyOn(purchaseDocumentPrinter, 'printPurchaseBill').mockImplementation(() => {});
    const htmlPrintSpy = vi.spyOn(printBridge, 'printHtmlDocument').mockImplementation(() => {});
    const windowPrintSpy = vi.spyOn(window, 'print').mockImplementation(() => {});

    try {
      renderWithPurchases([po]);

      const printBtn = container.querySelector('[data-testid="print-po-btn"]') as HTMLButtonElement;
      expect(printBtn).not.toBeNull();

      // Open and close with Escape
      act(() => {
        printBtn.click();
      });
      expect(container.querySelector('[data-testid="po-print-a4"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="po-print-thermal"]')).not.toBeNull();

      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      });
      expect(container.querySelector('[data-testid="po-print-a4"]')).toBeNull();

      // A4 Print
      act(() => {
        printBtn.click();
      });
      act(() => {
        (container.querySelector('[data-testid="po-print-a4"]') as HTMLButtonElement).click();
      });
      expect(a4Spy).toHaveBeenCalledTimes(1);
      expect(a4Spy).toHaveBeenCalledWith(mockCompany, po);

      // Thermal Print opens PurchaseOrderThermalPrintModal instead of system print
      act(() => {
        printBtn.click();
      });
      act(() => {
        (container.querySelector('[data-testid="po-print-thermal"]') as HTMLButtonElement).click();
      });
      expect(container.textContent).toContain('Thermal Purchase Order');
      expect(container.textContent).toContain(`PO #${po.billNumber}`);
      expect(htmlPrintSpy).not.toHaveBeenCalled();
      expect(windowPrintSpy).not.toHaveBeenCalled();

      // Dismiss modal
      act(() => {
        (container.querySelector('button[aria-label="Close"]') as HTMLButtonElement).click();
      });
      expect(container.textContent).not.toContain('Thermal Purchase Order');
    } finally {
      htmlPrintSpy.mockRestore();
      windowPrintSpy.mockRestore();
    }
  });

  it('supports Cancel, Mark Fulfilled, Reopen from Cancelled/Fulfilled, and hides status menu for converted POs', async () => {
    const pendingPo = makePo({ id: 'po_status_1', billNumber: 'PO-2026-0011', orderStatus: 'PENDING' });
    db.savePurchase(pendingPo);

    renderWithPurchases([pendingPo]);

    // PENDING menu exposes exactly one cancel path and Mark Fulfilled
    expect(container.querySelectorAll('button[aria-label="Cancel PO"]').length).toBe(0);
    act(() => {
      (container.querySelector('[data-testid="po-status-menu-btn"]') as HTMLButtonElement).click();
    });
    expect(container.querySelector('[data-testid="po-status-cancel"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="po-status-fulfill"]')).not.toBeNull();

    // Mark Fulfilled leaves stock & supplier ledger untouched
    await act(async () => {
      (container.querySelector('[data-testid="po-status-fulfill"]') as HTMLButtonElement).click();
    });
    let stored = db.getPurchases().find((p) => p.id === pendingPo.id)!;
    expect(stored.orderStatus).toBe('FULFILLED');
    expect(stored.isCancelled).toBe(false);
    expect(db.getItems().find((i) => i.id === mockItem.id)?.currentStock).toBe(10);
    expect(db.getParties().find((p) => p.id === mockSupplier.id)?.currentBalance).toBe(0);

    // Re-render fulfilled unconverted PO -> badge says Fulfilled, Reopen restores PENDING
    renderWithPurchases([stored]);
    expect(container.querySelector('[data-testid="po-fulfilled-badge"]')?.textContent).toContain('Fulfilled');
    act(() => {
      (container.querySelector('[data-testid="po-status-menu-btn"]') as HTMLButtonElement).click();
    });
    await act(async () => {
      (container.querySelector('[data-testid="po-status-reopen"]') as HTMLButtonElement).click();
    });
    stored = db.getPurchases().find((p) => p.id === pendingPo.id)!;
    expect(stored.orderStatus).toBe('PENDING');

    // CANCELLED PO -> Reopen clears isCancelled, bumps updatedAt, restores Pending Receipt badge
    const cancelledAt = '2026-10-20T10:00:00.000Z';
    const cancelledPo = makePo({
      id: 'po_status_2',
      billNumber: 'PO-2026-0012',
      orderStatus: 'CANCELLED',
      isCancelled: true,
      updatedAt: cancelledAt,
    });
    db.savePurchase(cancelledPo);
    renderWithPurchases([cancelledPo]);
    expect(container.querySelector('[data-testid="po-cancelled-badge"]')?.textContent).toContain('Cancelled');
    act(() => {
      (container.querySelector('[data-testid="po-status-menu-btn"]') as HTMLButtonElement).click();
    });
    await act(async () => {
      (container.querySelector('[data-testid="po-status-reopen"]') as HTMLButtonElement).click();
    });
    const reopened = db.getPurchases().find((p) => p.id === cancelledPo.id)!;
    expect(reopened.orderStatus).toBe('PENDING');
    expect(reopened.isCancelled).toBe(false);
    expect(reopened.updatedAt).not.toBe(cancelledAt);

    renderWithPurchases([reopened]);
    expect(container.querySelector('[data-testid="po-pending-badge"]')?.textContent).toContain('Pending Receipt');

    // Converted PO hides status menu completely
    const convertedPo = makePo({
      id: 'po_status_3',
      billNumber: 'PO-2026-0013',
      isConverted: true,
      orderStatus: 'FULFILLED',
      convertedToBillNumber: 'PUR-2026-0001',
    });
    renderWithPurchases([convertedPo]);
    expect(container.querySelector('[data-testid="po-status-menu-btn"]')).toBeNull();
    expect(container.querySelector('[data-testid="convert-po-btn"]')).toBeNull();
    expect(container.querySelector('[data-testid="convert-po-grn-btn"]')).toBeNull();
  });

  it('converts a PO to GRN via confirm modal, shows GRN badge, toasts, and hides both conversion buttons', async () => {
    const po = makePo({ id: 'po_ui_grn', billNumber: 'PO-2026-0099' });
    db.savePurchase(po);
    const convertSpy = vi.spyOn(documentConversion, 'convertPurchaseOrderToChallan');
    const toastSpy = vi.spyOn(toastService, 'showAppToast');
    const onRefresh = vi.fn();

    renderWithPurchases([po], onRefresh);

    const grnBtn = container.querySelector('[data-testid="convert-po-grn-btn"]') as HTMLButtonElement;
    expect(grnBtn).not.toBeNull();
    expect(container.querySelector('[data-testid="convert-po-btn"]')).not.toBeNull();

    act(() => {
      grnBtn.click();
    });

    const confirmBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.includes('Receive GRN') && b.getAttribute('data-testid') !== 'convert-po-grn-btn'
    ) as HTMLButtonElement;
    expect(confirmBtn).toBeDefined();

    await act(async () => {
      confirmBtn.click();
    });

    expect(convertSpy).toHaveBeenCalledTimes(1);
    expect(convertSpy).toHaveBeenCalledWith(po, mockCompany);
    expect(onRefresh).toHaveBeenCalledTimes(1);

    const updatedPo = db.getPurchases().find((p) => p.id === po.id)!;
    expect(updatedPo.isConverted).toBe(true);
    expect(updatedPo.convertedToChallanNumber).toMatch(/^PCH-/);
    expect(toastSpy).toHaveBeenCalledWith(
      `PO #${po.billNumber} received as GRN #${updatedPo.convertedToChallanNumber}.`
    );

    renderWithPurchases(db.getPurchases());
    expect(container.querySelector('[data-testid="po-inwarded-badge"]')?.textContent).toContain(
      `GRN (#${updatedPo.convertedToChallanNumber})`
    );
    expect(container.querySelector('[data-testid="convert-po-grn-btn"]')).toBeNull();
    expect(container.querySelector('[data-testid="convert-po-btn"]')).toBeNull();
    expect(container.querySelector('[data-testid="po-status-menu-btn"]')).toBeNull();
  });
});
