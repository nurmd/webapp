import { describe, it, expect } from 'vitest';
import { planInvoiceStockAdjustment } from '../core/posting/invoiceStockPlan.ts';
import {
  buildInvoiceAuditEvent,
  findInvoiceNumberConflict,
} from '../core/posting/invoicePostingPreparation.ts';
import type { Invoice, InvoiceType } from '../models/invoice.ts';
import type { InventoryItem } from '../models/item.ts';

function makeItem(currentStock = 10): InventoryItem {
  return {
    id: 'ITEM-1',
    name: 'Widget A',
    category: 'General',
    hsnSacCode: '8471',
    unit: 'PCS',
    salePrice: 100,
    purchasePrice: 60,
    gstRate: 18,
    currentStock,
    minStockAlert: 2,
    createdAt: '2026-04-01T00:00:00.000Z',
    updatedAt: '2026-04-01T00:00:00.000Z',
  };
}

function makeInvoice(overrides: Partial<Invoice> = {}): Invoice {
  return {
    id: 'INV-1',
    invoiceNumber: 'INV-001',
    date: '2026-05-10',
    invoiceType: 'B2CS',
    partyId: 'PARTY-1',
    partyName: 'Acme Customer',
    partyAddress: 'Pune',
    partyStateCode: '27',
    placeOfSupplyStateCode: '27',
    isIntraState: true,
    items: [
      {
        itemId: 'ITEM-1',
        name: 'Widget A',
        hsnSacCode: '8471',
        unit: 'PCS',
        quantity: 4,
        unitPrice: 100,
        discountPercent: 0,
        discountAmount: 0,
        taxableAmount: 400,
        gstRate: 18,
        cgstAmount: 36,
        sgstAmount: 36,
        igstAmount: 0,
        cessAmount: 0,
        totalAmount: 472,
      },
    ],
    totalGrossAmount: 400,
    totalTaxableAmount: 400,
    totalCgst: 36,
    totalSgst: 36,
    totalIgst: 0,
    totalCess: 0,
    totalTax: 72,
    roundOff: 0,
    totalDiscount: 0,
    grandTotal: 472,
    amountInWords: 'Rupees Four Hundred Seventy Two Only',
    paidAmount: 472,
    balanceAmount: 0,
    paymentMode: 'CASH',
    paymentStatus: 'PAID',
    createdAt: '2026-05-10T10:00:00.000Z',
    updatedAt: '2026-05-10T10:00:00.000Z',
    ...overrides,
  };
}

describe('planInvoiceStockAdjustment', () => {
  it('sale create decrements, cancel restores, and un-cancel decrements again', () => {
    const startItems = [makeItem(10)];
    const sale = makeInvoice();

    const createPlan = planInvoiceStockAdjustment({
      currentItems: startItems,
      invoice: sale,
      previousInvoice: null,
      allowNegativeStock: false,
    });
    expect(createPlan.changed).toBe(true);
    expect(createPlan.kind).toBe('SALE_DECREMENT');
    expect(createPlan.nextItems[0].currentStock).toBe(6);

    const cancelledSale = makeInvoice({ isCancelled: true });
    const cancelPlan = planInvoiceStockAdjustment({
      currentItems: createPlan.nextItems,
      invoice: cancelledSale,
      previousInvoice: sale,
      allowNegativeStock: false,
    });
    expect(cancelPlan.changed).toBe(true);
    expect(cancelPlan.kind).toBe('SALE_CANCEL_RESTORE');
    expect(cancelPlan.nextItems[0].currentStock).toBe(10);

    const uncancelledSale = makeInvoice({ isCancelled: false });
    const uncancelPlan = planInvoiceStockAdjustment({
      currentItems: cancelPlan.nextItems,
      invoice: uncancelledSale,
      previousInvoice: cancelledSale,
      allowNegativeStock: false,
    });
    expect(uncancelPlan.changed).toBe(true);
    expect(uncancelPlan.kind).toBe('SALE_UNCANCEL_DECREMENT');
    expect(uncancelPlan.nextItems[0].currentStock).toBe(6);
  });

  it('sale edit reverts previous lines and applies new lines', () => {
    const prevSale = makeInvoice(); // qty 4
    const editedSale = makeInvoice({
      items: [{ ...prevSale.items[0], quantity: 7 }],
    });
    const afterPrevItems = [makeItem(6)]; // 10 - 4

    const editPlan = planInvoiceStockAdjustment({
      currentItems: afterPrevItems,
      invoice: editedSale,
      previousInvoice: prevSale,
      allowNegativeStock: false,
    });
    expect(editPlan.changed).toBe(true);
    expect(editPlan.kind).toBe('SALE_EDIT_REVERT');
    expect(editPlan.nextItems[0].currentStock).toBe(3); // 6 + 4 - 7
  });

  it('credit note create restores, cancel decrements, and edit handles both directions', () => {
    const startItems = [makeItem(10)];
    const cn = makeInvoice({
      id: 'CN-1',
      invoiceType: 'CREDIT_NOTE',
      items: [{ ...makeInvoice().items[0], quantity: 3 }],
    });

    const createPlan = planInvoiceStockAdjustment({
      currentItems: startItems,
      invoice: cn,
      previousInvoice: null,
      allowNegativeStock: false,
    });
    expect(createPlan.changed).toBe(true);
    expect(createPlan.kind).toBe('CREDIT_NOTE_RESTORE');
    expect(createPlan.nextItems[0].currentStock).toBe(13);

    // Edit CN upward (3 -> 5): +2 more stock
    const cnMore = makeInvoice({
      id: 'CN-1',
      invoiceType: 'CREDIT_NOTE',
      items: [{ ...cn.items[0], quantity: 5 }],
    });
    const editUp = planInvoiceStockAdjustment({
      currentItems: createPlan.nextItems,
      invoice: cnMore,
      previousInvoice: cn,
      allowNegativeStock: false,
    });
    expect(editUp.kind).toBe('CREDIT_NOTE_EDIT_REVERT');
    expect(editUp.nextItems[0].currentStock).toBe(15);

    // Edit CN downward (5 -> 2): -3 stock
    const cnLess = makeInvoice({
      id: 'CN-1',
      invoiceType: 'CREDIT_NOTE',
      items: [{ ...cn.items[0], quantity: 2 }],
    });
    const editDown = planInvoiceStockAdjustment({
      currentItems: editUp.nextItems,
      invoice: cnLess,
      previousInvoice: cnMore,
      allowNegativeStock: false,
    });
    expect(editDown.kind).toBe('CREDIT_NOTE_EDIT_REVERT');
    expect(editDown.nextItems[0].currentStock).toBe(12);

    // Cancel CN: decrements previous CN qty (2 -> 10)
    const cnCancelled = makeInvoice({
      id: 'CN-1',
      invoiceType: 'CREDIT_NOTE',
      isCancelled: true,
      items: cnLess.items,
    });
    const cancelPlan = planInvoiceStockAdjustment({
      currentItems: editDown.nextItems,
      invoice: cnCancelled,
      previousInvoice: cnLess,
      allowNegativeStock: false,
    });
    expect(cancelPlan.kind).toBe('CREDIT_NOTE_CANCEL_DECREMENT');
    expect(cancelPlan.nextItems[0].currentStock).toBe(10);
  });

  it('respects allowNegativeStock true vs false', () => {
    const items = [makeItem(5)];
    const bigSale = makeInvoice({
      items: [{ ...makeInvoice().items[0], quantity: 12 }],
    });

    const clamped = planInvoiceStockAdjustment({
      currentItems: items,
      invoice: bigSale,
      previousInvoice: null,
      allowNegativeStock: false,
    });
    expect(clamped.nextItems[0].currentStock).toBe(0);

    const negativeAllowed = planInvoiceStockAdjustment({
      currentItems: items,
      invoice: bigSale,
      previousInvoice: null,
      allowNegativeStock: true,
    });
    expect(negativeAllowed.nextItems[0].currentStock).toBe(-7);
  });

  it('leaves non-sale documents (ESTIMATE, SALES_ORDER, DELIVERY_CHALLAN) unchanged', () => {
    const items = [makeItem(10)];
    for (const invoiceType of ['ESTIMATE', 'SALES_ORDER', 'DELIVERY_CHALLAN'] as InvoiceType[]) {
      const plan = planInvoiceStockAdjustment({
        currentItems: items,
        invoice: makeInvoice({ invoiceType }),
        previousInvoice: null,
        allowNegativeStock: false,
      });
      expect(plan.changed).toBe(false);
      expect(plan.kind).toBe('NONE_NON_SALE');
      expect(plan.nextItems).toBe(items);
    }
  });
});

describe('buildInvoiceAuditEvent & findInvoiceNumberConflict', () => {
  const user = { userId: 'U-1', userName: 'Owner', userRole: 'ADMIN' };

  it('builds CREATE, UPDATE, and CANCEL audit payloads with immutable deep-cloned snapshots', () => {
    const inv = makeInvoice();
    const createEvt = buildInvoiceAuditEvent({ invoice: inv, previousInvoice: null, user });
    expect(createEvt.actionType).toBe('INVOICE_CREATE');
    expect(createEvt.previousSnapshot).toBeUndefined();
    expect(createEvt.newSnapshot).toEqual(inv);
    expect(createEvt.newSnapshot).not.toBe(inv);

    const updated = makeInvoice({ notes: 'Edited' });
    const updateEvt = buildInvoiceAuditEvent({ invoice: updated, previousInvoice: inv, user });
    expect(updateEvt.actionType).toBe('INVOICE_UPDATE');
    expect(updateEvt.previousSnapshot).toEqual(inv);
    expect(updateEvt.previousSnapshot).not.toBe(inv);

    const cancelled = makeInvoice({ isCancelled: true });
    const cancelEvt = buildInvoiceAuditEvent({ invoice: cancelled, previousInvoice: updated, user });
    expect(cancelEvt.actionType).toBe('INVOICE_CANCEL');
    expect(cancelEvt.summary).toBe('Cancelled invoice #INV-001 for Acme Customer');
  });

  it('findInvoiceNumberConflict is case-insensitive, trimmed, and excludes the same invoice id', () => {
    const existing = [
      makeInvoice({ id: 'INV-1', invoiceNumber: 'INV-001' }),
      makeInvoice({ id: 'INV-2', invoiceNumber: 'INV-002' }),
    ];

    expect(findInvoiceNumberConflict(makeInvoice({ id: 'INV-1', invoiceNumber: ' inv-001 ' }), existing)).toBeNull();
    const conflict = findInvoiceNumberConflict(makeInvoice({ id: 'INV-3', invoiceNumber: '  inv-002 ' }), existing);
    expect(conflict?.id).toBe('INV-2');
  });
});
