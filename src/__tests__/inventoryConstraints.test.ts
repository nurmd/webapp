// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { isItemInBills, getActiveItems } from '@/core/utils/itemStatus';
import { isItemDisabled, isItemActive } from '@/models/item';
import {
  applyInvoiceStockDecrement,
  revertInvoiceStockAdjustment,
  restoreInvoiceStock,
  applyPurchaseStockIncrement,
  applyPurchasePriceUpdates,
  applyPurchaseStockDecrement,
  calculateStockDecrement,
  calculateStockIncrement,
  isLowStock,
  createInvoiceLineSnapshot,
} from '@/core/inventory/stockEngine';
import type { InventoryItem } from '@/models/item';
import type { Invoice, InvoiceItemEntry } from '@/models/invoice';
import type { PurchaseBill, PurchaseItemEntry } from '@/models/purchase';

describe('Suite 6: Inventory Constraints & Historic Integrity', () => {
  // =========================================================================
  // TC-INVC-01: Referential Integrity Check for Unbilled Items
  // =========================================================================
  it('TC-INVC-01: isItemInBills returns false for unbilled items', () => {
    expect(isItemInBills('ITM-NEW', [], [])).toBe(false);
    expect(isItemInBills('', [], [])).toBe(false);

    const invoices: Partial<Invoice>[] = [
      {
        id: 'inv1',
        items: [
          {
            itemId: 'ITM-OTHER',
            name: 'Other Item',
            quantity: 1,
            unit: 'PCS',
            unitPrice: 100,
            taxableAmount: 100,
            gstRate: 18,
            cgstAmount: 9,
            sgstAmount: 9,
            igstAmount: 0,
            cessAmount: 0,
            totalAmount: 118,
            hsnSacCode: '1234',
          },
        ],
      },
    ];
    expect(isItemInBills('ITM-NEW', invoices as Invoice[], [])).toBe(false);
  });

  // =========================================================================
  // TC-INVC-02: Referential Integrity Check for Sales Invoices
  // =========================================================================
  it('TC-INVC-02: isItemInBills returns true when item is referenced in any sales invoice', () => {
    const invoices: Partial<Invoice>[] = [
      {
        id: 'inv1',
        items: [
          {
            itemId: 'ITM-SOLD',
            name: 'Sold Item',
            quantity: 2,
            unit: 'PCS',
            unitPrice: 500,
            taxableAmount: 1000,
            gstRate: 18,
            cgstAmount: 90,
            sgstAmount: 90,
            igstAmount: 0,
            cessAmount: 0,
            totalAmount: 1180,
            hsnSacCode: '1234',
          },
        ],
      },
    ];
    expect(isItemInBills('ITM-SOLD', invoices as Invoice[], [])).toBe(true);
  });

  // =========================================================================
  // TC-INVC-03: Referential Integrity Check for Purchase Bills
  // =========================================================================
  it('TC-INVC-03: isItemInBills returns true when item is referenced in any purchase bill', () => {
    const purchases: Partial<PurchaseBill>[] = [
      {
        id: 'pur1',
        items: [
          {
            itemId: 'ITM-PURCHASED',
            name: 'Purchased Item',
            quantity: 10,
            unit: 'PCS',
            unitPrice: 300,
            taxableAmount: 3000,
            gstRate: 18,
            cgstAmount: 270,
            sgstAmount: 270,
            igstAmount: 0,
            cessAmount: 0,
            totalAmount: 3540,
            hsnSacCode: '1234',
          },
        ],
      },
    ];
    expect(isItemInBills('ITM-PURCHASED', [], purchases as PurchaseBill[])).toBe(true);
  });

  // =========================================================================
  // TC-INVC-04: Catalog Filtering for Disabled Items
  // =========================================================================
  it('TC-INVC-04: getActiveItems includes active items and excludes disabled (isDisabled: true) items', () => {
    const items: Partial<InventoryItem>[] = [
      { id: 'itm1', name: 'Active 1', isDisabled: false, isActive: true },
      { id: 'itm2', name: 'Disabled Item', isDisabled: true, isActive: true },
      { id: 'itm3', name: 'Active 2', isDisabled: undefined, isActive: true },
    ];
    const active = getActiveItems(items as InventoryItem[]);
    expect(active).toHaveLength(2);
    expect(active.map((i) => i.id)).toEqual(['itm1', 'itm3']);

    // Also assert model predicate functions
    expect(isItemDisabled(items[1] as InventoryItem)).toBe(true);
    expect(isItemActive(items[0] as InventoryItem)).toBe(true);
  });

  // =========================================================================
  // TC-INVC-05: Catalog Filtering for Deactivated Items
  // =========================================================================
  it('TC-INVC-05: getActiveItems excludes deactivated (isActive: false) items', () => {
    const items: Partial<InventoryItem>[] = [
      { id: 'itm1', name: 'Active Item', isActive: true },
      { id: 'itm2', name: 'Inactive Item', isActive: false },
    ];
    const active = getActiveItems(items as InventoryItem[]);
    expect(active).toHaveLength(1);
    expect(active[0].id).toBe('itm1');

    // Also assert model predicate functions
    expect(isItemDisabled(items[1] as InventoryItem)).toBe(true);
    expect(isItemActive(items[0] as InventoryItem)).toBe(true);
  });

  // =========================================================================
  // TC-INVC-06: Stock Decrement on Sales Billing with Non-Negative Clamping
  // =========================================================================
  it('TC-INVC-06: Invoice save decrements item stock by line quantity without dropping below zero', () => {
    const catalog: InventoryItem[] = [
      {
        id: 'ITM-01',
        name: 'Industrial Widget',
        hsnSacCode: '8443',
        category: 'Hardware',
        unit: 'PCS',
        salePrice: 100,
        purchasePrice: 60,
        gstRate: 18,
        currentStock: 10,
        minStockAlert: 5,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ];

    const invoiceLines: InvoiceItemEntry[] = [
      {
        itemId: 'ITM-01',
        name: 'Industrial Widget',
        hsnSacCode: '8443',
        unit: 'PCS',
        quantity: 4,
        unitPrice: 100,
        taxableAmount: 400,
        gstRate: 18,
        cgstAmount: 36,
        sgstAmount: 36,
        igstAmount: 0,
        cessAmount: 0,
        totalAmount: 472,
      },
    ];

    // Standard sale: 10 - 4 = 6
    const updated = applyInvoiceStockDecrement(catalog, invoiceLines);
    expect(updated[0].currentStock).toBe(6);
    expect(calculateStockDecrement(10, 4)).toBe(6);

    // Clamping to 0 on overselling: selling 10 more when stock is 6 -> clamps to 0
    const excessiveSaleLines: InvoiceItemEntry[] = [
      { ...invoiceLines[0], quantity: 10 },
    ];
    const clamped = applyInvoiceStockDecrement(updated, excessiveSaleLines);
    expect(clamped[0].currentStock).toBe(0);
    expect(calculateStockDecrement(6, 10)).toBe(0);
    expect(calculateStockDecrement(0, 5)).toBe(0);
  });

  // =========================================================================
  // TC-INVC-07: Invoice Edit Quantity Reversion and Re-application
  // =========================================================================
  it('TC-INVC-07: Invoice edit restores previous quantities before decrementing new quantities', () => {
    const catalog: InventoryItem[] = [
      {
        id: 'ITM-01',
        name: 'Industrial Widget',
        hsnSacCode: '8443',
        category: 'Hardware',
        unit: 'PCS',
        salePrice: 100,
        purchasePrice: 60,
        gstRate: 18,
        currentStock: 10, // Stock after initial sale of 5 from original 15
        minStockAlert: 5,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ];

    const previousLines: InvoiceItemEntry[] = [
      {
        itemId: 'ITM-01',
        name: 'Industrial Widget',
        hsnSacCode: '8443',
        unit: 'PCS',
        quantity: 5,
        unitPrice: 100,
        taxableAmount: 500,
        gstRate: 18,
        cgstAmount: 45,
        sgstAmount: 45,
        igstAmount: 0,
        cessAmount: 0,
        totalAmount: 590,
      },
    ];

    const newLines: InvoiceItemEntry[] = [
      {
        ...previousLines[0],
        quantity: 3,
        taxableAmount: 300,
        cgstAmount: 27,
        sgstAmount: 27,
        totalAmount: 354,
      },
    ];

    // Reverts 5 units (10 -> 15), then applies 3 units (15 -> 12)
    const updated = revertInvoiceStockAdjustment(catalog, previousLines, newLines);
    expect(updated[0].currentStock).toBe(12);

    // Edge case: edit quantity increased from 5 to 20 (restores to 15, then 15 - 20 clamps to 0)
    const largeNewLines: InvoiceItemEntry[] = [
      { ...newLines[0], quantity: 20 },
    ];
    const clampedEdit = revertInvoiceStockAdjustment(catalog, previousLines, largeNewLines);
    expect(clampedEdit[0].currentStock).toBe(0);
  });

  // =========================================================================
  // TC-INVC-08: Invoice Deletion Stock Restoration
  // =========================================================================
  it('TC-INVC-08: Invoice deletion restores line quantities back to inventory stock', () => {
    const catalog: InventoryItem[] = [
      {
        id: 'ITM-01',
        name: 'Industrial Widget',
        hsnSacCode: '8443',
        category: 'Hardware',
        unit: 'PCS',
        salePrice: 100,
        purchasePrice: 60,
        gstRate: 18,
        currentStock: 8,
        minStockAlert: 5,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ];

    const deletedLines: InvoiceItemEntry[] = [
      {
        itemId: 'ITM-01',
        name: 'Industrial Widget',
        hsnSacCode: '8443',
        unit: 'PCS',
        quantity: 5,
        unitPrice: 100,
        taxableAmount: 500,
        gstRate: 18,
        cgstAmount: 45,
        sgstAmount: 45,
        igstAmount: 0,
        cessAmount: 0,
        totalAmount: 590,
      },
    ];

    // Restores 5 units: 8 + 5 = 13
    const restored = restoreInvoiceStock(catalog, deletedLines);
    expect(restored[0].currentStock).toBe(13);
    expect(calculateStockIncrement(8, 5)).toBe(13);
  });

  // =========================================================================
  // TC-INVC-09: Purchase Bill Stock Increment & Latest Purchase Price Update
  // =========================================================================
  it('TC-INVC-09: Purchase bill save increments item stock by bill quantity', () => {
    const catalog: InventoryItem[] = [
      {
        id: 'ITM-01',
        name: 'Industrial Widget',
        hsnSacCode: '8443',
        category: 'Hardware',
        unit: 'PCS',
        salePrice: 100,
        purchasePrice: 60,
        gstRate: 18,
        currentStock: 12,
        minStockAlert: 5,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ];

    const purchaseLines: PurchaseItemEntry[] = [
      {
        itemId: 'ITM-01',
        name: 'Industrial Widget',
        hsnSacCode: '8443',
        unit: 'PCS',
        quantity: 8,
        unitPrice: 65,
        taxableAmount: 520,
        gstRate: 18,
        cgstAmount: 46.8,
        sgstAmount: 46.8,
        igstAmount: 0,
        cessAmount: 0,
        totalAmount: 613.6,
      },
    ];

    // Increases stock: 12 + 8 = 20, and updates purchasePrice: 60 -> 65
    const updated = applyPurchaseStockIncrement(catalog, purchaseLines);
    expect(updated[0].currentStock).toBe(20);
    expect(updated[0].purchasePrice).toBe(65);
    expect(calculateStockIncrement(12, 8)).toBe(20);
  });

  // =========================================================================
  // TC-INVC-10: Purchase Bill Deletion Stock Decrement & Non-Negative Clamping
  // =========================================================================
  it('TC-INVC-10: Purchase bill deletion decrements item stock', () => {
    const catalog: InventoryItem[] = [
      {
        id: 'ITM-01',
        name: 'Industrial Widget',
        hsnSacCode: '8443',
        category: 'Hardware',
        unit: 'PCS',
        salePrice: 100,
        purchasePrice: 60,
        gstRate: 18,
        currentStock: 20,
        minStockAlert: 5,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ];

    const deletedPurchaseLines: PurchaseItemEntry[] = [
      {
        itemId: 'ITM-01',
        name: 'Industrial Widget',
        hsnSacCode: '8443',
        unit: 'PCS',
        quantity: 8,
        unitPrice: 60,
        taxableAmount: 480,
        gstRate: 18,
        cgstAmount: 43.2,
        sgstAmount: 43.2,
        igstAmount: 0,
        cessAmount: 0,
        totalAmount: 566.4,
      },
    ];

    // Decrements stock: 20 - 8 = 12
    const updated = applyPurchaseStockDecrement(catalog, deletedPurchaseLines);
    expect(updated[0].currentStock).toBe(12);
    expect(calculateStockDecrement(20, 8)).toBe(12);

    // Clamping on oversold/excess decrement
    const excessiveDeleted: PurchaseItemEntry[] = [
      { ...deletedPurchaseLines[0], quantity: 25 },
    ];
    const clamped = applyPurchaseStockDecrement(updated, excessiveDeleted);
    expect(clamped[0].currentStock).toBe(0);
    expect(calculateStockDecrement(12, 25)).toBe(0);
  });

  // =========================================================================
  // TC-INVC-11: Historical Invoice Immutability on Master Catalog Changes
  // =========================================================================
  it('TC-INVC-11: Modifying master item sale price or GST rate does NOT mutate existing stored invoices', () => {
    const masterItem: InventoryItem = {
      id: 'ITM-99',
      name: 'Industrial Widget',
      hsnSacCode: '8443',
      category: 'Hardware',
      unit: 'PCS',
      salePrice: 100,
      purchasePrice: 60,
      gstRate: 18,
      currentStock: 50,
      minStockAlert: 5,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };

    // Create an immutable invoice line snapshot using domain engine
    const snapshotLine = createInvoiceLineSnapshot(masterItem, 1);
    const historicalInvoice: Partial<Invoice> = {
      id: 'INV-PAST',
      items: [snapshotLine],
      grandTotal: snapshotLine.totalAmount,
    };

    // Master catalog item is modified later (price surge and tax revision)
    masterItem.salePrice = 150;
    masterItem.gstRate = 12;
    masterItem.name = 'Industrial Widget v2';

    // Verify historical invoice items remain completely immutable and unperturbed
    expect(historicalInvoice.items![0].unitPrice).toBe(100);
    expect(historicalInvoice.items![0].gstRate).toBe(18);
    expect(historicalInvoice.items![0].name).toBe('Industrial Widget');
    expect(historicalInvoice.items![0].totalAmount).toBe(118);

    expect(historicalInvoice.items![0].unitPrice).not.toBe(masterItem.salePrice);
    expect(historicalInvoice.items![0].gstRate).not.toBe(masterItem.gstRate);
    expect(historicalInvoice.items![0].name).not.toBe(masterItem.name);
  });

  // =========================================================================
  // TC-INVC-12: Low Stock Threshold Alert Calculation
  // =========================================================================
  it('TC-INVC-12: Low stock threshold alert triggers when currentStock <= minStockAlert', () => {
    const item1: Partial<InventoryItem> = {
      id: 'itm1',
      currentStock: 3,
      minStockAlert: 5,
    };
    expect(isLowStock(item1 as InventoryItem)).toBe(true);

    const item2: Partial<InventoryItem> = {
      id: 'itm2',
      currentStock: 10,
      minStockAlert: 5,
    };
    expect(isLowStock(item2 as InventoryItem)).toBe(false);

    // Exact boundary condition (currentStock === minStockAlert)
    const item3: Partial<InventoryItem> = {
      id: 'itm3',
      currentStock: 5,
      minStockAlert: 5,
    };
    expect(isLowStock(item3 as InventoryItem)).toBe(true);

    // Out of stock condition (currentStock === 0)
    const item4: Partial<InventoryItem> = {
      id: 'itm4',
      currentStock: 0,
      minStockAlert: 5,
    };
    expect(isLowStock(item4 as InventoryItem)).toBe(true);

    // Negative stock condition (oversold)
    const item5: Partial<InventoryItem> = {
      id: 'itm5',
      currentStock: -2,
      minStockAlert: 5,
    };
    expect(isLowStock(item5 as InventoryItem)).toBe(true);
  });

  // =========================================================================
  // TC-INVC-13: Negative Stock Allowance Toggle in Stock Calculations
  // =========================================================================
  it('TC-INVC-13: calculateStockDecrement respects allowNegativeStock parameter', () => {
    // Default / false: Clamps to 0
    expect(calculateStockDecrement(10, 15, false)).toBe(0);
    expect(calculateStockDecrement(10, 15)).toBe(0);
    expect(calculateStockDecrement(0, 5, false)).toBe(0);
    expect(calculateStockDecrement(-2, 3, false)).toBe(0);

    // Enabled (true): Allows negative stock drops
    expect(calculateStockDecrement(10, 15, true)).toBe(-5);
    expect(calculateStockDecrement(0, 5, true)).toBe(-5);
    expect(calculateStockDecrement(-2, 3, true)).toBe(-5);
    expect(calculateStockDecrement(10, 4, true)).toBe(6);
  });

  // =========================================================================
  // TC-INVC-14: Sales Invoice Decrement with Negative Stock Allowed
  // =========================================================================
  it('TC-INVC-14: applyInvoiceStockDecrement allows negative stock when allowNegativeStock is true', () => {
    const catalog: InventoryItem[] = [
      {
        id: 'ITM-NEG',
        name: 'Oversold Item',
        hsnSacCode: '1234',
        category: 'Goods',
        unit: 'PCS',
        salePrice: 200,
        purchasePrice: 100,
        gstRate: 18,
        currentStock: 5,
        minStockAlert: 2,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ];

    const lines: InvoiceItemEntry[] = [
      {
        itemId: 'ITM-NEG',
        name: 'Oversold Item',
        hsnSacCode: '1234',
        unit: 'PCS',
        quantity: 12,
        unitPrice: 200,
        taxableAmount: 2400,
        gstRate: 18,
        cgstAmount: 216,
        sgstAmount: 216,
        igstAmount: 0,
        cessAmount: 0,
        totalAmount: 2832,
      },
    ];

    // When allowNegativeStock = false -> 5 - 12 clamped to 0
    const clamped = applyInvoiceStockDecrement(catalog, lines, false);
    expect(clamped[0].currentStock).toBe(0);

    // When allowNegativeStock = true -> 5 - 12 results in -7
    const negative = applyInvoiceStockDecrement(catalog, lines, true);
    expect(negative[0].currentStock).toBe(-7);
  });

  // =========================================================================
  // TC-INVC-15: Purchase Deletion Decrement with Negative Stock Allowed
  // =========================================================================
  it('TC-INVC-15: applyPurchaseStockDecrement allows negative stock when allowNegativeStock is true', () => {
    const catalog: InventoryItem[] = [
      {
        id: 'ITM-PUR-DEL',
        name: 'Purchase Item',
        hsnSacCode: '1234',
        category: 'Goods',
        unit: 'PCS',
        salePrice: 200,
        purchasePrice: 100,
        gstRate: 18,
        currentStock: 3,
        minStockAlert: 2,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ];

    const deletedLines: PurchaseItemEntry[] = [
      {
        itemId: 'ITM-PUR-DEL',
        name: 'Purchase Item',
        hsnSacCode: '1234',
        unit: 'PCS',
        quantity: 8,
        unitPrice: 100,
        taxableAmount: 800,
        gstRate: 18,
        cgstAmount: 72,
        sgstAmount: 72,
        igstAmount: 0,
        cessAmount: 0,
        totalAmount: 944,
      },
    ];

    // When allowNegativeStock = false -> 3 - 8 clamped to 0
    const clamped = applyPurchaseStockDecrement(catalog, deletedLines, false);
    expect(clamped[0].currentStock).toBe(0);

    // When allowNegativeStock = true -> 3 - 8 results in -5
    const negative = applyPurchaseStockDecrement(catalog, deletedLines, true);
    expect(negative[0].currentStock).toBe(-5);
  });

  // =========================================================================
  // TC-INVC-16: applyPurchasePriceUpdates updates price without touching stock
  // =========================================================================
  it('TC-INVC-16: applyPurchasePriceUpdates updates purchasePrice, keeps stock, handles sub-unit factor, ignores 0/undefined, and bumps updatedAt only on change', () => {
    const initialUpdatedAt = '2026-01-01T00:00:00.000Z';
    const catalog: InventoryItem[] = [
      {
        id: 'ITM-1',
        name: 'Primary Item',
        hsnSacCode: '1234',
        category: 'Goods',
        unit: 'PCS',
        salePrice: 3000,
        purchasePrice: 2000,
        gstRate: 18,
        currentStock: 60,
        minStockAlert: 5,
        createdAt: initialUpdatedAt,
        updatedAt: initialUpdatedAt,
      },
      {
        id: 'ITM-SUB',
        name: 'Cement Bag',
        hsnSacCode: '2523',
        category: 'Goods',
        unit: 'BAG',
        subUnit: 'KG',
        subUnitFactor: 40,
        salePrice: 500,
        purchasePrice: 320,
        gstRate: 28,
        currentStock: 400,
        minStockAlert: 40,
        createdAt: initialUpdatedAt,
        updatedAt: initialUpdatedAt,
      },
      {
        id: 'ITM-SAME',
        name: 'Unchanged Price Item',
        hsnSacCode: '1234',
        category: 'Goods',
        unit: 'PCS',
        salePrice: 150,
        purchasePrice: 100,
        gstRate: 18,
        currentStock: 25,
        minStockAlert: 5,
        createdAt: initialUpdatedAt,
        updatedAt: initialUpdatedAt,
      },
      {
        id: 'ITM-ZERO',
        name: 'Zero Price Item',
        hsnSacCode: '1234',
        category: 'Goods',
        unit: 'PCS',
        salePrice: 200,
        purchasePrice: 120,
        gstRate: 18,
        currentStock: 10,
        minStockAlert: 2,
        createdAt: initialUpdatedAt,
        updatedAt: initialUpdatedAt,
      },
      {
        id: 'ITM-UNDEF',
        name: 'Undefined Price Item',
        hsnSacCode: '1234',
        category: 'Goods',
        unit: 'PCS',
        salePrice: 200,
        purchasePrice: 140,
        gstRate: 18,
        currentStock: 15,
        minStockAlert: 2,
        createdAt: initialUpdatedAt,
        updatedAt: initialUpdatedAt,
      },
    ];

    const updated = applyPurchasePriceUpdates(catalog, [
      { itemId: 'ITM-1', name: 'Primary Item', unit: 'PCS', quantity: 10, unitPrice: 2700 },
      { itemId: 'ITM-SUB', name: 'Cement Bag', unit: 'kg', quantity: 80, unitPrice: 9.5 },
      { itemId: 'ITM-SAME', name: 'Unchanged Price Item', unit: 'PCS', quantity: 5, unitPrice: 100 },
      { itemId: 'ITM-ZERO', name: 'Zero Price Item', unit: 'PCS', quantity: 3, unitPrice: 0 },
      { itemId: 'ITM-UNDEF', name: 'Undefined Price Item', unit: 'PCS', quantity: 4, unitPrice: undefined },
    ]);

    // Original catalog must remain unmodified (pure)
    expect(catalog[0].purchasePrice).toBe(2000);
    expect(catalog[1].purchasePrice).toBe(320);

    // Price updates applied, currentStock untouched
    expect(updated[0].purchasePrice).toBe(2700);
    expect(updated[0].currentStock).toBe(60);
    expect(updated[0].updatedAt).not.toBe(initialUpdatedAt);

    // Sub-unit price converted to primary unit price (9.5 * 40 = 380)
    expect(updated[1].purchasePrice).toBe(380);
    expect(updated[1].currentStock).toBe(400);
    expect(updated[1].updatedAt).not.toBe(initialUpdatedAt);

    // Same price: updatedAt NOT bumped
    expect(updated[2].purchasePrice).toBe(100);
    expect(updated[2].currentStock).toBe(25);
    expect(updated[2].updatedAt).toBe(initialUpdatedAt);

    // unitPrice 0 ignored
    expect(updated[3].purchasePrice).toBe(120);
    expect(updated[3].currentStock).toBe(10);
    expect(updated[3].updatedAt).toBe(initialUpdatedAt);

    // unitPrice undefined ignored
    expect(updated[4].purchasePrice).toBe(140);
    expect(updated[4].currentStock).toBe(15);
    expect(updated[4].updatedAt).toBe(initialUpdatedAt);
  });
});
