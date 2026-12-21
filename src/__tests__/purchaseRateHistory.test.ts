// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
  buildPurchaseRateHistory,
  compareRatesBySupplier,
} from '../core/inventory/purchaseRateHistory.ts';
import type { InventoryItem } from '../models/item.ts';
import type { PurchaseBill } from '../models/purchase.ts';

function makeItem(overrides: Partial<InventoryItem> = {}): InventoryItem {
  return {
    id: 'ITM-1',
    name: 'Cement Bag 50kg',
    hsnSacCode: '2523',
    category: 'Cement',
    unit: 'BAG',
    subUnit: 'KG',
    subUnitFactor: 40,
    salePrice: 450,
    purchasePrice: 360,
    gstRate: 28,
    currentStock: 100,
    minStockAlert: 10,
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makePurchase(overrides: Partial<PurchaseBill> = {}): PurchaseBill {
  return {
    id: 'PUR-1',
    billNumber: 'PB-001',
    date: '2026-12-01',
    supplierId: 'SUP-A',
    supplierName: 'Alpha Cement',
    supplierAddress: 'Pune',
    supplierStateCode: '27',
    placeOfSupplyStateCode: '27',
    isIntraState: true,
    purchaseType: 'BILL',
    itcEligibility: 'ELIGIBLE_INPUTS',
    isRcm: false,
    items: [],
    totalGrossAmount: 0,
    totalDiscount: 0,
    totalTaxableAmount: 0,
    totalCgst: 0,
    totalSgst: 0,
    totalIgst: 0,
    totalCess: 0,
    totalTax: 0,
    roundOff: 0,
    grandTotal: 0,
    paymentMode: 'CREDIT',
    paymentStatus: 'UNPAID',
    paidAmount: 0,
    balanceAmount: 0,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    ...overrides,
  };
}

describe('purchaseRateHistory pure module', () => {
  it('excludes cancelled, PO, RETURN, and zero-price lines; normalizes sub-units; supports name fallback', () => {
    const item = makeItem();
    const purchases: PurchaseBill[] = [
      makePurchase({
        id: 'p-old',
        billNumber: 'PB-001',
        date: '2026-11-01',
        supplierId: 'SUP-B',
        supplierName: 'Beta Depot',
        items: [
          {
            itemId: 'ITM-1',
            name: 'Cement Bag 50kg',
            hsnSacCode: '2523',
            unit: 'BAG',
            quantity: 10,
            unitPrice: 380,
            taxableAmount: 3800,
            gstRate: 28,
            cgstAmount: 532,
            sgstAmount: 532,
            igstAmount: 0,
            cessAmount: 0,
            totalAmount: 4864,
          },
        ],
      }),
      makePurchase({
        id: 'p-sub',
        billNumber: 'GRN-002',
        purchaseType: 'CHALLAN',
        date: '2026-12-05',
        createdAt: '2026-12-05T08:00:00.000Z',
        supplierId: 'SUP-A',
        supplierName: 'Alpha Cement',
        items: [
          {
            itemId: 'ITM-1',
            name: 'Cement Bag 50kg',
            hsnSacCode: '2523',
            unit: 'kg',
            quantity: 80,
            unitPrice: 9, // 9 * 40 = 360 per BAG
            taxableAmount: 720,
            gstRate: 28,
            cgstAmount: 100.8,
            sgstAmount: 100.8,
            igstAmount: 0,
            cessAmount: 0,
            totalAmount: 921.6,
          },
        ],
      }),
      makePurchase({
        id: 'p-name-fallback',
        billNumber: 'PB-003',
        date: '2026-12-10',
        createdAt: '2026-12-10T10:00:00.000Z',
        supplierId: 'SUP-B',
        supplierName: 'Beta Depot',
        items: [
          {
            name: '  cement bag 50kg  ',
            hsnSacCode: '2523',
            unit: 'BAG',
            quantity: 5,
            unitPrice: 370,
            taxableAmount: 1850,
            gstRate: 28,
            cgstAmount: 259,
            sgstAmount: 259,
            igstAmount: 0,
            cessAmount: 0,
            totalAmount: 2368,
          },
        ],
      }),
      makePurchase({
        id: 'p-po',
        purchaseType: 'PO',
        date: '2026-12-15',
        items: [{ itemId: 'ITM-1', name: 'Cement Bag 50kg', hsnSacCode: '2523', unit: 'BAG', quantity: 5, unitPrice: 999, taxableAmount: 4995, gstRate: 28, cgstAmount: 0, sgstAmount: 0, igstAmount: 0, cessAmount: 0, totalAmount: 4995 }],
      }),
      makePurchase({
        id: 'p-ret',
        purchaseType: 'RETURN',
        date: '2026-12-16',
        items: [{ itemId: 'ITM-1', name: 'Cement Bag 50kg', hsnSacCode: '2523', unit: 'BAG', quantity: 2, unitPrice: 888, taxableAmount: 1776, gstRate: 28, cgstAmount: 0, sgstAmount: 0, igstAmount: 0, cessAmount: 0, totalAmount: 1776 }],
      }),
      makePurchase({
        id: 'p-cancel',
        isCancelled: true,
        date: '2026-12-17',
        items: [{ itemId: 'ITM-1', name: 'Cement Bag 50kg', hsnSacCode: '2523', unit: 'BAG', quantity: 2, unitPrice: 777, taxableAmount: 1554, gstRate: 28, cgstAmount: 0, sgstAmount: 0, igstAmount: 0, cessAmount: 0, totalAmount: 1554 }],
      }),
      makePurchase({
        id: 'p-zero',
        date: '2026-12-18',
        items: [{ itemId: 'ITM-1', name: 'Cement Bag 50kg', hsnSacCode: '2523', unit: 'BAG', quantity: 2, unitPrice: 0, taxableAmount: 0, gstRate: 28, cgstAmount: 0, sgstAmount: 0, igstAmount: 0, cessAmount: 0, totalAmount: 0 }],
      }),
    ];

    const { entries, summary } = buildPurchaseRateHistory(item, purchases);

    expect(entries.map((e) => e.purchaseId)).toEqual(['p-name-fallback', 'p-sub', 'p-old']);
    expect(entries.map((e) => e.normalizedRate)).toEqual([370, 360, 380]);

    expect(summary).toEqual({
      count: 3,
      lastRate: 370,
      lastDate: '2026-12-10',
      lastSupplierName: 'Beta Depot',
      minRate: 360,
      maxRate: 380,
      avgRate: 370,
    });

    const compared = compareRatesBySupplier(entries);
    expect(compared).toEqual([
      {
        supplierId: 'SUP-A',
        supplierName: 'Alpha Cement',
        lastRate: 360,
        minRate: 360,
        count: 1,
        lastDate: '2026-12-05',
      },
      {
        supplierId: 'SUP-B',
        supplierName: 'Beta Depot',
        lastRate: 370,
        minRate: 370,
        count: 2,
        lastDate: '2026-12-10',
      },
    ]);
  });

  it('returns empty summary when no matching purchase lines exist', () => {
    const result = buildPurchaseRateHistory(makeItem(), []);
    expect(result.entries).toEqual([]);
    expect(result.summary).toEqual({ count: 0 });
    expect(compareRatesBySupplier([])).toEqual([]);
  });
});
