import { describe, it, expect, beforeEach } from 'vitest';
import { db } from '../services/db.ts';
import {
  calculateBillProfit,
  calculateInvoiceLineProfit,
  aggregateItemWiseSales,
} from '../components/Reports/utils/reportAggregations.ts';
import { calculateReturnLineEntries } from '../core/returns/returnEngine.ts';
import type { InventoryItem } from '../models/item.ts';
import type { Invoice } from '../models/invoice.ts';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, String(value)); },
    removeItem: (key: string) => { store.delete(key); },
    clear: () => { store.clear(); },
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() { return store.size; },
  };
}

function makePuttyItem(purchasePrice: number): InventoryItem {
  return {
    id: 'ITM-PUTTY',
    name: 'PUTTY',
    hsnSacCode: '3214',
    category: 'Construction',
    unit: 'BAG',
    subUnit: 'KGS',
    subUnitFactor: 40,
    salePrice: 690,
    purchasePrice,
    gstRate: 0,
    currentStock: 400,
    minStockAlert: 40,
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
  };
}

function makeInvoice(overrides: Partial<Invoice> = {}): Invoice {
  return {
    id: 'INV-SNAP-1',
    invoiceNumber: 'INV-S-001',
    invoiceType: 'B2CS',
    date: '2026-12-10',
    partyName: 'Test Buyer',
    partyAddress: '',
    partyStateCode: '27',
    placeOfSupplyStateCode: '27',
    isIntraState: true,
    items: [
      {
        id: 'LINE-PUTTY-1',
        itemId: 'ITM-PUTTY',
        name: 'PUTTY',
        hsnSacCode: '3214',
        unit: 'KGS',
        subUnit: 'KGS',
        subUnitQuantity: 3,
        quantity: 3,
        unitPrice: 20,
        taxableAmount: 60,
        gstRate: 0,
        cgstAmount: 0,
        sgstAmount: 0,
        igstAmount: 0,
        cessAmount: 0,
        totalAmount: 60,
      },
    ],
    totalGrossAmount: 60,
    totalDiscount: 0,
    totalTaxableAmount: 60,
    totalCgst: 0,
    totalSgst: 0,
    totalIgst: 0,
    totalCess: 0,
    totalTax: 0,
    roundOff: 0,
    grandTotal: 60,
    amountInWords: '',
    paymentMode: 'CREDIT',
    paymentStatus: 'UNPAID',
    paidAmount: 0,
    balanceAmount: 60,
    createdAt: '2026-12-10T00:00:00Z',
    updatedAt: '2026-12-10T00:00:00Z',
    ...overrides,
  };
}

describe('Immutable Invoice Cost & Profit Snapshots (Phase 1A)', () => {
  beforeEach(() => {
    const mem = createMemoryStorage();
    Object.defineProperty(globalThis, 'localStorage', {
      value: mem,
      configurable: true,
      writable: true,
    });
    if (typeof window !== 'undefined') {
      Object.defineProperty(window, 'localStorage', {
        value: mem,
        configurable: true,
        writable: true,
      });
    }
    if (typeof (db as any).invalidateCache === 'function') {
      (db as any).invalidateCache();
    }
  });

  it('snapshots PUTTY 3 KGS at purchasePrice 648/BAG on save', () => {
    db.saveItem(makePuttyItem(648));
    db.saveInvoice(makeInvoice());

    const saved = db.getInvoices().find((i) => i.id === 'INV-SNAP-1')!;
    expect(saved.profitSnapshotVersion).toBe(1);
    expect(saved.totalCogs).toBe(48.6);
    expect(saved.grossProfit).toBe(11.4);
    expect(saved.profitMarginPct).toBe(19);

    const line = saved.items[0];
    expect(line.id).toBe('LINE-PUTTY-1');
    expect(line.purchasePrice).toBe(648);
    expect(line.purchasePriceUnit).toBe('BAG');
    expect(line.unitCost).toBe(16.2);
    expect(line.lineCogs).toBe(48.6);
    expect(line.lineProfit).toBe(11.4);
  });

  it('keeps historical invoice profit unchanged after catalog purchase price increases to 800', () => {
    db.saveItem(makePuttyItem(648));
    db.saveInvoice(makeInvoice());

    // Change catalog price to 800/BAG
    const updatedItem = makePuttyItem(800);
    db.saveItem(updatedItem);

    const saved = db.getInvoices().find((i) => i.id === 'INV-SNAP-1')!;
    const itemsMap = new Map<string, InventoryItem>([[updatedItem.id, updatedItem]]);
    const profit = calculateBillProfit(saved, itemsMap);
    const lineProfit = calculateInvoiceLineProfit(saved.items[0], updatedItem);

    expect(profit.cogs).toBe(48.6);
    expect(profit.grossProfit).toBe(11.4);
    expect(lineProfit.unitCost).toBe(16.2);
    expect(lineProfit.lineCogs).toBe(48.6);
    expect(lineProfit.lineProfit).toBe(11.4);
  });

  it('editing invoice to add a new item snapshots new item at 800 while keeping old line at 648', () => {
    db.saveItem(makePuttyItem(648));
    db.saveInvoice(makeInvoice());

    // Bump catalog price to 800
    db.saveItem(makePuttyItem(800));
    const current = db.getInvoices().find((i) => i.id === 'INV-SNAP-1')!;

    db.saveInvoice({
      ...current,
      items: [
        ...current.items,
        {
          id: 'LINE-PUTTY-2',
          itemId: 'ITM-PUTTY',
          name: 'PUTTY',
          hsnSacCode: '3214',
          unit: 'BAG',
          subUnit: 'KGS',
          subUnitQuantity: 40,
          quantity: 1,
          unitPrice: 900,
          taxableAmount: 900,
          gstRate: 0,
          cgstAmount: 0,
          sgstAmount: 0,
          igstAmount: 0,
          cessAmount: 0,
          totalAmount: 900,
        },
      ],
      totalGrossAmount: 960,
      totalTaxableAmount: 960,
      grandTotal: 960,
      balanceAmount: 960,
    });

    const edited = db.getInvoices().find((i) => i.id === 'INV-SNAP-1')!;
    expect(edited.items[0].purchasePrice).toBe(648);
    expect(edited.items[0].lineCogs).toBe(48.6);
    expect(edited.items[1].purchasePrice).toBe(800);
    expect(edited.items[1].lineCogs).toBe(800);
    expect(edited.totalCogs).toBe(848.6);
    expect(edited.grossProfit).toBe(111.4); // 960 - 848.6
  });

  it('editing qty/price on existing line recalculates using locked cost snapshot', () => {
    db.saveItem(makePuttyItem(648));
    db.saveInvoice(makeInvoice());

    db.saveItem(makePuttyItem(800));
    const current = db.getInvoices().find((i) => i.id === 'INV-SNAP-1')!;

    db.saveInvoice({
      ...current,
      items: [
        {
          ...current.items[0],
          quantity: 5,
          subUnitQuantity: 5,
          unitPrice: 22,
          taxableAmount: 110,
          totalAmount: 110,
        },
      ],
      totalGrossAmount: 110,
      totalTaxableAmount: 110,
      grandTotal: 110,
      balanceAmount: 110,
    });

    const edited = db.getInvoices().find((i) => i.id === 'INV-SNAP-1')!;
    expect(edited.items[0].purchasePrice).toBe(648);
    expect(edited.items[0].unitCost).toBe(16.2); // still based on 648/40
    expect(edited.items[0].lineCogs).toBe(81); // 5 * 16.2
    expect(edited.items[0].lineProfit).toBe(29); // 110 - 81
    expect(edited.totalCogs).toBe(81);
    expect(edited.grossProfit).toBe(29);
  });

  it('payment-only and EWayBill-only saves preserve snapshots untouched', () => {
    db.saveItem(makePuttyItem(648));
    db.saveInvoice(makeInvoice());
    db.saveItem(makePuttyItem(999));

    const current = db.getInvoices().find((i) => i.id === 'INV-SNAP-1')!;
    db.saveInvoice({
      ...current,
      paidAmount: 60,
      balanceAmount: 0,
      paymentStatus: 'PAID',
      paymentMode: 'CASH',
      paymentSplits: [{ id: 's-cash', mode: 'CASH', amount: 60 }],
      ewayBillNumber: '123456789012',
    });

    const updated = db.getInvoices().find((i) => i.id === 'INV-SNAP-1')!;
    expect(updated.ewayBillNumber).toBe('123456789012');
    expect(updated.paymentStatus).toBe('PAID');
    expect(updated.items[0].purchasePrice).toBe(648);
    expect(updated.totalCogs).toBe(48.6);
    expect(updated.grossProfit).toBe(11.4);
  });

  it('credit note inherits source line cost snapshot after catalog price change', () => {
    db.saveItem(makePuttyItem(648));
    db.saveInvoice(makeInvoice());
    const source = db.getInvoices().find((i) => i.id === 'INV-SNAP-1')!;

    // Price increases after sale
    const changedItem = makePuttyItem(800);
    db.saveItem(changedItem);

    const ret = calculateReturnLineEntries([
      { item: source.items[0], returnQuantity: 3 },
    ]);
    expect(ret.lines[0].purchasePrice).toBe(648);
    expect(ret.lines[0].unitCost).toBe(16.2);
    expect(ret.lines[0].lineCogs).toBe(48.6);
    expect(ret.lines[0].lineProfit).toBe(11.4);

    const cn: Invoice = makeInvoice({
      id: 'CN-SNAP-1',
      invoiceNumber: 'CN-001',
      invoiceType: 'CREDIT_NOTE',
      noteType: 'C',
      originalInvoiceId: source.id,
      items: ret.lines as Invoice['items'],
      totalGrossAmount: ret.taxableAmount,
      totalTaxableAmount: ret.taxableAmount,
      grandTotal: ret.grandTotal,
      paidAmount: ret.grandTotal,
      balanceAmount: 0,
      paymentStatus: 'PAID',
    });
    db.saveInvoice(cn);

    const savedCn = db.getInvoices().find((i) => i.id === 'CN-SNAP-1')!;
    expect(savedCn.totalCogs).toBe(48.6);
    expect(savedCn.grossProfit).toBe(11.4);

    const itemsMap = new Map<string, InventoryItem>([[changedItem.id, changedItem]]);
    const itemWise = aggregateItemWiseSales([source, savedCn], itemsMap);
    expect(itemWise[0].taxableRevenue).toBe(0);
    expect(itemWise[0].totalCogs).toBe(0);
    expect(itemWise[0].grossProfit).toBe(0);
  });

  it('legacy invoice without snapshot works via fallback and freezes snapshot when edited/saved', () => {
    const putty = makePuttyItem(648);
    db.saveItem(putty);

    // Inject legacy invoice directly into localStorage (no snapshot fields)
    const legacy = makeInvoice({ id: 'INV-LEGACY-1', invoiceNumber: 'LEG-001' });
    localStorage.setItem('gst_invoices', JSON.stringify([legacy]));
    if (typeof (db as any).invalidateCache === 'function') {
      (db as any).invalidateCache();
    }

    const itemsMap = new Map<string, InventoryItem>([[putty.id, putty]]);
    const fallbackProfit = calculateBillProfit(legacy, itemsMap);
    expect(fallbackProfit.cogs).toBe(48.6);
    expect(fallbackProfit.grossProfit).toBe(11.4);

    // Edit line and save -> freezes snapshot
    db.saveInvoice({
      ...legacy,
      items: [{ ...legacy.items[0], unitPrice: 25, taxableAmount: 75, totalAmount: 75 }],
      totalGrossAmount: 75,
      totalTaxableAmount: 75,
      grandTotal: 75,
      balanceAmount: 75,
    });

    const frozen = db.getInvoices().find((i) => i.id === 'INV-LEGACY-1')!;
    expect(frozen.profitSnapshotVersion).toBe(1);
    expect(frozen.items[0].purchasePrice).toBe(648);
    expect(frozen.totalCogs).toBe(48.6);
    expect(frozen.grossProfit).toBe(26.4);
  });

  it('editing existing line unit BAG <-> KGS converts using locked primary cost snapshot', () => {
    db.saveItem(makePuttyItem(648));
    db.saveInvoice(
      makeInvoice({
        items: [
          {
            id: 'LINE-UNIT-1',
            itemId: 'ITM-PUTTY',
            name: 'PUTTY',
            hsnSacCode: '3214',
            unit: 'BAG',
            subUnit: 'KGS',
            subUnitQuantity: 40,
            quantity: 1,
            unitPrice: 690,
            taxableAmount: 690,
            gstRate: 0,
            cgstAmount: 0,
            sgstAmount: 0,
            igstAmount: 0,
            cessAmount: 0,
            totalAmount: 690,
          },
        ],
        totalGrossAmount: 690,
        totalTaxableAmount: 690,
        grandTotal: 690,
        balanceAmount: 690,
      })
    );

    // Bump catalog price to 800/BAG
    db.saveItem(makePuttyItem(800));
    const current = db.getInvoices().find((i) => i.id === 'INV-SNAP-1')!;

    // Switch line unit from 1 BAG -> 3 KGS (leaving stale subUnitQuantity to test snapshot safety too)
    db.saveInvoice({
      ...current,
      items: [
        {
          ...current.items[0],
          unit: 'KGS',
          quantity: 3,
          unitPrice: 20,
          taxableAmount: 60,
          totalAmount: 60,
        },
      ],
      totalGrossAmount: 60,
      totalTaxableAmount: 60,
      grandTotal: 60,
      balanceAmount: 60,
    });

    const edited = db.getInvoices().find((i) => i.id === 'INV-SNAP-1')!;
    expect(edited.items[0].purchasePrice).toBe(648);
    expect(edited.items[0].unitCost).toBe(16.2);
    expect(edited.items[0].lineCogs).toBe(48.6);
    expect(edited.items[0].lineProfit).toBe(11.4);
  });
});
