// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
  calculateInvoiceLineProfit,
  calculateBillProfit,
} from '../components/Reports/utils/reportAggregations.ts';
import type { InventoryItem } from '../models/item.ts';
import type { Invoice } from '../models/invoice.ts';

describe('Bill-Wise Profit Line Metrics (PUTTY BAG -> KGS)', () => {
  const puttyItem: InventoryItem = {
    id: 'ITM-PUTTY',
    name: 'PUTTY',
    hsnSacCode: '3214',
    category: 'Construction',
    unit: 'BAG',
    subUnit: 'KGS',
    subUnitFactor: 40,
    salePrice: 690,
    purchasePrice: 648,
    gstRate: 18,
    currentStock: 400,
    minStockAlert: 40,
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
  };

  it('computes PUTTY 3 KGS with purchasePrice 648/BAG and factor 40 accurately', () => {
    const line = {
      id: 'LINE-1',
      itemId: 'ITM-PUTTY',
      name: 'PUTTY',
      hsnSacCode: '3214',
      unit: 'KGS' as const,
      subUnit: 'KGS',
      subUnitQuantity: 3,
      quantity: 3,
      unitPrice: 20,
      taxableAmount: 60,
      gstRate: 18,
      cgstAmount: 5.4,
      sgstAmount: 5.4,
      igstAmount: 0,
      cessAmount: 0,
      totalAmount: 70.8,
    };

    const metrics = calculateInvoiceLineProfit(line, puttyItem);
    expect(metrics.baseQty).toBe(3);
    expect(metrics.primaryQty).toBeCloseTo(0.075, 6);
    expect(metrics.unitCost).toBe(16.2);
    expect(metrics.lineCogs).toBe(48.6);
    expect(metrics.lineProfit).toBe(11.4);
  });

  it('ensures sum of line COGS equals invoice COGS in calculateBillProfit', () => {
    const otherItem: InventoryItem = {
      ...puttyItem,
      id: 'ITM-PAINT',
      name: 'PAINT',
      unit: 'LTR',
      subUnit: undefined,
      subUnitFactor: undefined,
      salePrice: 500,
      purchasePrice: 350,
    };

    const invoice: Invoice = {
      id: 'INV-MIXED',
      invoiceNumber: 'INV-101',
      invoiceType: 'B2CS',
      date: '2026-12-10',
      partyName: 'Walk-in',
      partyAddress: '',
      partyStateCode: '27',
      placeOfSupplyStateCode: '27',
      isIntraState: true,
      items: [
        {
          id: 'L1',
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
        {
          id: 'L2',
          itemId: 'ITM-PAINT',
          name: 'PAINT',
          hsnSacCode: '3208',
          unit: 'LTR',
          quantity: 2,
          unitPrice: 500,
          taxableAmount: 1000,
          gstRate: 0,
          cgstAmount: 0,
          sgstAmount: 0,
          igstAmount: 0,
          cessAmount: 0,
          totalAmount: 1000,
        },
      ],
      totalGrossAmount: 1060,
      totalDiscount: 0,
      totalTaxableAmount: 1060,
      totalCgst: 0,
      totalSgst: 0,
      totalIgst: 0,
      totalCess: 0,
      totalTax: 0,
      roundOff: 0,
      grandTotal: 1060,
      amountInWords: '',
      paymentMode: 'CASH',
      paymentStatus: 'PAID',
      paidAmount: 1060,
      balanceAmount: 0,
      createdAt: '2026-12-10T00:00:00Z',
      updatedAt: '2026-12-10T00:00:00Z',
    };

    const itemsMap = new Map<string, InventoryItem>([
      [puttyItem.id, puttyItem],
      [otherItem.id, otherItem],
    ]);

    const lineCogsSum = invoice.items.reduce((s, line) => {
      const m = calculateInvoiceLineProfit(line, itemsMap.get(line.itemId));
      return s + m.lineCogs;
    }, 0);

    const billProfit = calculateBillProfit(invoice, itemsMap);
    expect(billProfit.cogs).toBe(Number(lineCogsSum.toFixed(2)));
    expect(billProfit.cogs).toBe(748.6); // 48.60 + 700.00
    expect(billProfit.grossProfit).toBe(311.4); // 1060 - 748.60
  });

  it('handles zero quantity safely without NaN unitCost', () => {
    const metrics = calculateInvoiceLineProfit(
      {
        itemId: 'ITM-PUTTY',
        name: 'PUTTY',
        hsnSacCode: '3214',
        unit: 'KGS',
        quantity: 0,
        unitPrice: 20,
        taxableAmount: 0,
        gstRate: 0,
        cgstAmount: 0,
        sgstAmount: 0,
        igstAmount: 0,
        cessAmount: 0,
        totalAmount: 0,
      },
      puttyItem
    );
    expect(metrics.unitCost).toBe(0);
    expect(metrics.lineCogs).toBe(0);
    expect(metrics.lineProfit).toBe(0);
    expect(Number.isNaN(metrics.unitCost)).toBe(false);
  });
});
