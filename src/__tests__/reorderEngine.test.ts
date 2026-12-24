import { describe, it, expect } from 'vitest';
import {
  buildReorderSuggestions,
  groupReorderSuggestionsBySupplier,
  UNASSIGNED_SUPPLIER_NAME,
} from '../core/inventory/reorderEngine.ts';
import type { InventoryItem } from '../models/item.ts';
import type { PurchaseBill } from '../models/purchase.ts';

function makeItem(overrides: Partial<InventoryItem> = {}): InventoryItem {
  return {
    id: 'ITM-1',
    name: 'GI Elbow 1in',
    hsnSacCode: '7307',
    category: 'Plumbing',
    unit: 'PCS',
    salePrice: 50,
    purchasePrice: 30,
    gstRate: 18,
    currentStock: 2,
    minStockAlert: 10,
    isActive: true,
    isDisabled: false,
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
    supplierName: 'Alpha Distributors',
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

describe('reorderEngine pure module', () => {
  it('filters to active items needing restock and computes suggestedQty', () => {
    const items: InventoryItem[] = [
      makeItem({ id: 'low', name: 'Low Item', currentStock: 2, minStockAlert: 10 }), // ceil(10*2 - 2) = 18
      makeItem({ id: 'zero-alert', name: 'Default Alert', currentStock: 0, minStockAlert: 0 }), // ceil(5*2 - 0) = 10
      makeItem({ id: 'neg', name: 'Negative Stock', currentStock: -3, minStockAlert: 5 }), // ceil(5*2 - -3) = 13
      makeItem({ id: 'healthy', name: 'Healthy Item', currentStock: 50, minStockAlert: 5 }),
      makeItem({ id: 'disabled', name: 'Disabled Item', currentStock: 0, minStockAlert: 10, isDisabled: true }),
    ];

    const result = buildReorderSuggestions(items, []);
    const byId = Object.fromEntries(result.map((r) => [r.item.id, r]));

    expect(Object.keys(byId).sort()).toEqual(['low', 'neg', 'zero-alert']);
    expect(byId['low'].suggestedQty).toBe(18);
    expect(byId['zero-alert'].suggestedQty).toBe(10);
    expect(byId['neg'].suggestedQty).toBe(13);

    // Custom multiplier
    const custom = buildReorderSuggestions([items[0]], [], { targetStockMultiplier: 3 });
    expect(custom[0].suggestedQty).toBe(28);
  });

  it('picks newest active BILL or CHALLAN supplier and ignores PO, RETURN, and cancelled docs', () => {
    const item = makeItem({ id: 'ITM-1', name: 'Nail 2in', currentStock: 1, minStockAlert: 10, purchasePrice: 40 });
    const purchases: PurchaseBill[] = [
      makePurchase({
        id: 'old-bill',
        date: '2026-11-01',
        supplierId: 'SUP-OLD',
        supplierName: 'Old Supplier',
        items: [{ itemId: 'ITM-1', name: 'Nail 2in', hsnSacCode: '7317', unit: 'PCS', quantity: 10, unitPrice: 35, taxableAmount: 350, gstRate: 18, cgstAmount: 31.5, sgstAmount: 31.5, igstAmount: 0, cessAmount: 0, totalAmount: 413 }],
      }),
      makePurchase({
        id: 'newer-challan',
        purchaseType: 'CHALLAN',
        date: '2026-12-10',
        createdAt: '2026-12-10T09:00:00.000Z',
        supplierId: 'SUP-NEW',
        supplierName: 'New Supplier',
        items: [{ itemId: 'ITM-1', name: 'Nail 2in', hsnSacCode: '7317', unit: 'PCS', quantity: 10, unitPrice: 42, taxableAmount: 420, gstRate: 18, cgstAmount: 37.8, sgstAmount: 37.8, igstAmount: 0, cessAmount: 0, totalAmount: 495.6 }],
      }),
      makePurchase({
        id: 'newest-po',
        purchaseType: 'PO',
        date: '2026-12-15',
        supplierId: 'SUP-PO',
        supplierName: 'PO Supplier',
        items: [{ itemId: 'ITM-1', name: 'Nail 2in', hsnSacCode: '7317', unit: 'PCS', quantity: 10, unitPrice: 99, taxableAmount: 990, gstRate: 18, cgstAmount: 89.1, sgstAmount: 89.1, igstAmount: 0, cessAmount: 0, totalAmount: 1168.2 }],
      }),
      makePurchase({
        id: 'newest-return',
        purchaseType: 'RETURN',
        date: '2026-12-16',
        supplierId: 'SUP-RET',
        supplierName: 'Return Supplier',
        items: [{ itemId: 'ITM-1', name: 'Nail 2in', hsnSacCode: '7317', unit: 'PCS', quantity: 2, unitPrice: 88, taxableAmount: 176, gstRate: 18, cgstAmount: 15.84, sgstAmount: 15.84, igstAmount: 0, cessAmount: 0, totalAmount: 207.68 }],
      }),
      makePurchase({
        id: 'newest-cancelled',
        purchaseType: 'BILL',
        isCancelled: true,
        date: '2026-12-17',
        supplierId: 'SUP-CAN',
        supplierName: 'Cancelled Supplier',
        items: [{ itemId: 'ITM-1', name: 'Nail 2in', hsnSacCode: '7317', unit: 'PCS', quantity: 5, unitPrice: 77, taxableAmount: 385, gstRate: 18, cgstAmount: 34.65, sgstAmount: 34.65, igstAmount: 0, cessAmount: 0, totalAmount: 454.3 }],
      }),
    ];

    const [suggestion] = buildReorderSuggestions([item], purchases);
    expect(suggestion.supplierId).toBe('SUP-NEW');
    expect(suggestion.supplierName).toBe('New Supplier');
    expect(suggestion.lastRate).toBe(42);
    expect(suggestion.lastPurchaseDate).toBe('2026-12-10');
  });

  it('converts sub-unit purchase line rate to primary unit and sets lastUnit', () => {
    const bagItem = makeItem({
      id: 'ITM-BAG',
      name: 'Cement Bag',
      unit: 'BAG',
      subUnit: 'KG',
      subUnitFactor: 40,
      purchasePrice: 350,
      currentStock: 2,
      minStockAlert: 10,
    });
    const purchases: PurchaseBill[] = [
      makePurchase({
        date: '2026-12-05',
        supplierId: 'SUP-C',
        supplierName: 'Cement Depot',
        items: [{ itemId: 'ITM-BAG', name: 'Cement Bag', hsnSacCode: '2523', unit: 'kg', quantity: 80, unitPrice: 9.5, taxableAmount: 760, gstRate: 28, cgstAmount: 106.4, sgstAmount: 106.4, igstAmount: 0, cessAmount: 0, totalAmount: 972.8 }],
      }),
    ];

    const [suggestion] = buildReorderSuggestions([bagItem], purchases);
    expect(suggestion.lastRate).toBe(380); // 9.5 * 40
    expect(suggestion.lastUnit).toBe('BAG');
  });

  it('falls back to item.purchasePrice when no purchase history exists and groups unassigned last', () => {
    const items: InventoryItem[] = [
      makeItem({ id: 'unassigned', name: 'Unassigned Washer', purchasePrice: 12 }),
      makeItem({ id: 'beta', name: 'Beta Screw', purchasePrice: 5 }),
      makeItem({ id: 'alpha-2', name: 'Zeta Nut', purchasePrice: 8 }),
      makeItem({ id: 'alpha-1', name: 'Alpha Nut', purchasePrice: 7 }),
    ];
    const purchases: PurchaseBill[] = [
      makePurchase({
        id: 'p-a',
        supplierId: 'SUP-A',
        supplierName: 'Alpha Supply',
        items: [
          { itemId: 'alpha-2', name: 'Zeta Nut', hsnSacCode: '7318', unit: 'PCS', quantity: 10, unitPrice: 9, taxableAmount: 90, gstRate: 18, cgstAmount: 8.1, sgstAmount: 8.1, igstAmount: 0, cessAmount: 0, totalAmount: 106.2 },
          { itemId: 'alpha-1', name: 'Alpha Nut', hsnSacCode: '7318', unit: 'PCS', quantity: 10, unitPrice: 6, taxableAmount: 60, gstRate: 18, cgstAmount: 5.4, sgstAmount: 5.4, igstAmount: 0, cessAmount: 0, totalAmount: 70.8 },
        ],
      }),
      makePurchase({
        id: 'p-b',
        supplierId: 'SUP-B',
        supplierName: 'Beta Supply',
        items: [
          { itemId: 'beta', name: 'Beta Screw', hsnSacCode: '7318', unit: 'PCS', quantity: 20, unitPrice: 4.5, taxableAmount: 90, gstRate: 18, cgstAmount: 8.1, sgstAmount: 8.1, igstAmount: 0, cessAmount: 0, totalAmount: 106.2 },
        ],
      }),
    ];

    const suggestions = buildReorderSuggestions(items, purchases);
    expect(suggestions.map((s) => s.item.id)).toEqual(['alpha-1', 'alpha-2', 'beta', 'unassigned']);
    expect(suggestions[3].lastRate).toBe(12);
    expect(suggestions[3].supplierId).toBeUndefined();

    const groups = groupReorderSuggestionsBySupplier(suggestions);
    expect(groups.map((g) => ({ id: g.supplierId, name: g.supplierName, count: g.lines.length }))).toEqual([
      { id: 'SUP-A', name: 'Alpha Supply', count: 2 },
      { id: 'SUP-B', name: 'Beta Supply', count: 1 },
      { id: '', name: UNASSIGNED_SUPPLIER_NAME, count: 1 },
    ]);
  });

  it('treats legacy purchases with undefined purchaseType as active inward BILLs', () => {
    const item = makeItem({ id: 'ITM-LEG', name: 'Legacy Gasket', currentStock: 1, minStockAlert: 10, purchasePrice: 20 });
    const legacyPurchase = makePurchase({
      id: 'pur-legacy',
      purchaseType: undefined,
      date: '2026-12-12',
      supplierId: 'SUP-LEG',
      supplierName: 'Legacy Hardware',
      items: [
        {
          itemId: 'ITM-LEG',
          name: 'Legacy Gasket',
          hsnSacCode: '4016',
          unit: 'PCS',
          quantity: 10,
          unitPrice: 24,
          taxableAmount: 240,
          gstRate: 18,
          cgstAmount: 21.6,
          sgstAmount: 21.6,
          igstAmount: 0,
          cessAmount: 0,
          totalAmount: 283.2,
        },
      ],
    });
    const cancelledLegacy = makePurchase({
      id: 'pur-legacy-cancelled',
      purchaseType: undefined,
      isCancelled: true,
      date: '2026-12-20',
      supplierId: 'SUP-CANCEL',
      supplierName: 'Cancelled Supplier',
      items: [
        {
          itemId: 'ITM-LEG',
          name: 'Legacy Gasket',
          hsnSacCode: '4016',
          unit: 'PCS',
          quantity: 10,
          unitPrice: 99,
          taxableAmount: 990,
          gstRate: 18,
          cgstAmount: 89.1,
          sgstAmount: 89.1,
          igstAmount: 0,
          cessAmount: 0,
          totalAmount: 1168.2,
        },
      ],
    });

    const [suggestion] = buildReorderSuggestions([item], [legacyPurchase, cancelledLegacy]);
    expect(suggestion.supplierId).toBe('SUP-LEG');
    expect(suggestion.supplierName).toBe('Legacy Hardware');
    expect(suggestion.lastRate).toBe(24);
  });
});
