// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { db } from '../services/db.ts';
import type { InventoryItem } from '../models/item.ts';
import type { Party } from '../models/party.ts';
import type { PurchaseBill } from '../models/purchase.ts';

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
Object.defineProperty(globalThis, 'localStorage', {
  value: testStorage,
  writable: true,
  configurable: true,
});
if (typeof window !== 'undefined') {
  Object.defineProperty(window, 'localStorage', {
    value: testStorage,
    writable: true,
    configurable: true,
  });
}

vi.mock('../services/pouchdb.ts', () => ({
  pouch: {
    putDoc: vi.fn().mockResolvedValue({}),
    deleteDoc: vi.fn().mockResolvedValue({}),
    getAllDocs: vi.fn().mockResolvedValue([]),
    syncNow: vi.fn().mockResolvedValue({}),
    subscribe: vi.fn(() => () => {}),
    isConfigured: vi.fn().mockReturnValue(false),
    migrateFromLocalStorage: vi.fn().mockResolvedValue({}),
  },
}));

function makeSupplier(): Party {
  return {
    id: 'SUP-1',
    name: 'Test Supplier Pvt Ltd',
    type: 'SUPPLIER',
    phone: '9876543210',
    gstin: '27AABCU9603R1ZM',
    stateCode: '27',
    billingAddress: 'Mumbai',
    currentBalance: 0,
    creditLimit: 500000,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function makeItem(): InventoryItem {
  return {
    id: 'ITM-1',
    name: 'Industrial Motor',
    hsnSacCode: '8501',
    category: 'Equipment',
    unit: 'PCS',
    salePrice: 3500,
    purchasePrice: 2000,
    gstRate: 18,
    currentStock: 50,
    minStockAlert: 5,
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function makePurchase(overrides: Partial<PurchaseBill> & { quantity?: number; unitPrice?: number }): PurchaseBill {
  const { quantity = 10, unitPrice = 2500, ...billOverrides } = overrides;
  const taxable = quantity * unitPrice;
  const gst = taxable * 0.18;
  const total = taxable + gst;
  return {
    id: 'PUR-1',
    billNumber: 'PUR-001',
    date: '2026-12-20',
    supplierId: 'SUP-1',
    supplierName: 'Test Supplier Pvt Ltd',
    supplierAddress: 'Mumbai',
    supplierStateCode: '27',
    placeOfSupplyStateCode: '27',
    isIntraState: true,
    itcEligibility: 'ELIGIBLE_INPUTS',
    isRcm: false,
    purchaseType: 'BILL',
    items: [
      {
        itemId: 'ITM-1',
        name: 'Industrial Motor',
        hsnSacCode: '8501',
        unit: 'PCS',
        quantity,
        unitPrice,
        taxableAmount: taxable,
        gstRate: 18,
        cgstAmount: gst / 2,
        sgstAmount: gst / 2,
        igstAmount: 0,
        cessAmount: 0,
        totalAmount: total,
      },
    ],
    totalGrossAmount: taxable,
    totalDiscount: 0,
    totalTaxableAmount: taxable,
    totalCgst: gst / 2,
    totalSgst: gst / 2,
    totalIgst: 0,
    totalCess: 0,
    totalTax: gst,
    roundOff: 0,
    grandTotal: total,
    paymentMode: 'CREDIT',
    paymentStatus: 'UNPAID',
    paidAmount: 0,
    balanceAmount: total,
    createdAt: '2026-12-20T10:00:00.000Z',
    updatedAt: '2026-12-20T10:00:00.000Z',
    ...billOverrides,
  };
}

describe('Converted Purchase Bill price updates and stock guards', () => {
  beforeEach(() => {
    testStorage.clear();
    db.saveParty(makeSupplier());
    db.saveItem(makeItem());
  });

  it('updates item purchasePrice when converting a CHALLAN to a BILL without double-incrementing stock', () => {
    const challan = makePurchase({
      id: 'CH-1',
      billNumber: 'PCH-001',
      purchaseType: 'CHALLAN',
      quantity: 10,
      unitPrice: 2500,
    });
    db.savePurchase(challan);

    let item = db.getItems().find((i) => i.id === 'ITM-1')!;
    expect(item.purchasePrice).toBe(2500);
    expect(item.currentStock).toBe(60);

    const convertedBill = makePurchase({
      id: 'BILL-1',
      billNumber: 'PB-001',
      purchaseType: 'BILL',
      convertedFromChallanId: challan.id,
      convertedFromChallanNumber: challan.billNumber,
      quantity: 10,
      unitPrice: 2700,
    });
    db.savePurchase(convertedBill);

    item = db.getItems().find((i) => i.id === 'ITM-1')!;
    expect(item.purchasePrice).toBe(2700);
    expect(item.currentStock).toBe(60);
  });

  it('leaves stock unchanged when cancelling or uncancelling a converted bill', () => {
    const challan = makePurchase({
      id: 'CH-1',
      billNumber: 'PCH-001',
      purchaseType: 'CHALLAN',
      quantity: 10,
      unitPrice: 2500,
    });
    db.savePurchase(challan);

    const convertedBill = makePurchase({
      id: 'BILL-1',
      billNumber: 'PB-001',
      purchaseType: 'BILL',
      convertedFromChallanId: challan.id,
      quantity: 10,
      unitPrice: 2700,
    });
    db.savePurchase(convertedBill);

    // Cancel converted bill: stock must stay 60, price stays 2700
    db.savePurchase({ ...convertedBill, isCancelled: true });
    let item = db.getItems().find((i) => i.id === 'ITM-1')!;
    expect(item.currentStock).toBe(60);
    expect(item.purchasePrice).toBe(2700);

    // Uncancel converted bill with a newer price: stock stays 60, price updates
    db.savePurchase(
      makePurchase({
        id: 'BILL-1',
        billNumber: 'PB-001',
        purchaseType: 'BILL',
        convertedFromChallanId: challan.id,
        isCancelled: false,
        quantity: 12,
        unitPrice: 2800,
      })
    );
    item = db.getItems().find((i) => i.id === 'ITM-1')!;
    expect(item.currentStock).toBe(60);
    expect(item.purchasePrice).toBe(2800);
  });

  it('leaves stock unchanged when editing a converted bill quantity, while updating purchasePrice', () => {
    const challan = makePurchase({
      id: 'CH-1',
      billNumber: 'PCH-001',
      purchaseType: 'CHALLAN',
      quantity: 10,
      unitPrice: 2500,
    });
    db.savePurchase(challan);

    const convertedBill = makePurchase({
      id: 'BILL-1',
      billNumber: 'PB-001',
      purchaseType: 'BILL',
      convertedFromChallanId: challan.id,
      quantity: 10,
      unitPrice: 2700,
    });
    db.savePurchase(convertedBill);

    // Edit quantity (10 -> 15) and price (2700 -> 2950)
    db.savePurchase(
      makePurchase({
        id: 'BILL-1',
        billNumber: 'PB-001',
        purchaseType: 'BILL',
        convertedFromChallanId: challan.id,
        quantity: 15,
        unitPrice: 2950,
      })
    );

    const item = db.getItems().find((i) => i.id === 'ITM-1')!;
    expect(item.currentStock).toBe(60);
    expect(item.purchasePrice).toBe(2950);

    // Even if convertedFromChallanId is accidentally omitted on edit, prevBill guard preserves stock
    db.savePurchase(
      makePurchase({
        id: 'BILL-1',
        billNumber: 'PB-001',
        purchaseType: 'BILL',
        convertedFromChallanId: undefined,
        quantity: 20,
        unitPrice: 3000,
      })
    );
    const itemAfterSecondEdit = db.getItems().find((i) => i.id === 'ITM-1')!;
    expect(itemAfterSecondEdit.currentStock).toBe(60);
    expect(itemAfterSecondEdit.purchasePrice).toBe(3000);
  });

  it('still increments stock and updates price for a normal purchase bill (regression)', () => {
    const normalBill = makePurchase({
      id: 'BILL-NORM',
      billNumber: 'PB-NORM-001',
      purchaseType: 'BILL',
      quantity: 10,
      unitPrice: 2400,
    });
    db.savePurchase(normalBill);

    let item = db.getItems().find((i) => i.id === 'ITM-1')!;
    expect(item.currentStock).toBe(60);
    expect(item.purchasePrice).toBe(2400);

    // Cancelling a normal bill still decrements stock back to 50
    db.savePurchase({ ...normalBill, isCancelled: true });
    item = db.getItems().find((i) => i.id === 'ITM-1')!;
    expect(item.currentStock).toBe(50);
  });
});
