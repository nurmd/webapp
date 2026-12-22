import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SalesRevenueCategory } from '../components/Reports/categories/SalesRevenueCategory.tsx';
import {
  aggregateItemWiseSales,
  computeTradingProfitAndStockSummary,
} from '../components/Reports/utils/reportAggregations.ts';
import type { CompanyProfile } from '../models/company.ts';
import type { InventoryItem } from '../models/item.ts';
import type { Invoice } from '../models/invoice.ts';

const company: CompanyProfile = {
  id: 'CMP-1',
  businessName: 'Test Co',
  gstin: '27AABCU9603R1ZM',
  pan: 'AABCU9603R',
  phone: '9876543210',
  email: 't@example.com',
  address: 'Mumbai',
  stateCode: '27',
  pincode: '400001',
  isGstEnabled: true,
};

const putty: InventoryItem = {
  id: 'ITM-PUTTY',
  name: 'PUTTY',
  hsnSacCode: '3214',
  category: 'Construction',
  unit: 'BAG',
  subUnit: 'KGS',
  subUnitFactor: 40,
  salePrice: 690,
  purchasePrice: 648,
  gstRate: 0,
  currentStock: 400,
  minStockAlert: 40,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
};

const saleInvoice: Invoice = {
  id: 'INV-1',
  invoiceNumber: 'INV-001',
  invoiceType: 'B2CS',
  date: '2026-12-10',
  partyName: 'Customer A',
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
      purchasePrice: 648,
      purchasePriceUnit: 'BAG',
      unitCost: 16.2,
      lineCogs: 48.6,
      lineProfit: 11.4,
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
  totalCogs: 48.6,
  grossProfit: 11.4,
  profitMarginPct: 19,
  profitSnapshotVersion: 1,
  amountInWords: '',
  paymentMode: 'CASH',
  paymentStatus: 'PAID',
  paidAmount: 60,
  balanceAmount: 0,
  createdAt: '2026-12-10T00:00:00Z',
  updatedAt: '2026-12-10T00:00:00Z',
};

const creditNote: Invoice = {
  ...saleInvoice,
  id: 'CN-1',
  invoiceNumber: 'CN-001',
  invoiceType: 'CREDIT_NOTE',
  noteType: 'C',
  originalInvoiceId: 'INV-1',
  items: [
    {
      ...saleInvoice.items[0],
      id: 'L-CN-1',
      quantity: 1,
      subUnitQuantity: 1,
      taxableAmount: 20,
      totalAmount: 20,
      lineCogs: 16.2,
      lineProfit: 3.8,
    },
  ],
  totalGrossAmount: 20,
  totalTaxableAmount: 20,
  grandTotal: 20,
  totalCogs: 16.2,
  grossProfit: 3.8,
  profitMarginPct: 19,
  profitSnapshotVersion: 1,
  paidAmount: 20,
  balanceAmount: 0,
  paymentStatus: 'PAID',
};

describe('Sales Register Credit Notes (Phase 2)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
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

  it('renders Credit Note as contra row with CN badge and matches trading summary totals', () => {
    act(() => {
      root.render(
        <SalesRevenueCategory
          company={company}
          invoices={[saleInvoice, creditNote]}
          items={[putty]}
          subReport="sales_register"
          searchQuery=""
          dateRangeLabel="Dec 2026"
          onRegisterExportHandlers={vi.fn()}
        />
      );
    });

    const text = container.textContent || '';
    expect(text).toContain('Credit Note (CN)');
    expect(text).toContain('-₹ 20.00');
    expect(text).toContain('-₹ 16.20');
    expect(text).toContain('-₹ 3.80');

    // Footer totals: 60-20 = 40 taxable, 48.6-16.2 = 32.4 cogs, 11.4-3.8 = 7.6 profit
    const trading = computeTradingProfitAndStockSummary([saleInvoice, creditNote], [], [], [putty]);
    expect(trading.totalSales).toBe(40);
    expect(trading.totalCogs).toBe(32.4);
    expect(trading.grossProfit).toBe(7.6);
    const tfootText = container.querySelector('tfoot')?.textContent || '';
    expect(tfootText).toContain('₹ 40.00');
    expect(tfootText).toContain('₹ 32.40');
    expect(tfootText).toContain('₹ 7.60');

    // Item-wise sales not double-negated
    const itemsMap = new Map<string, InventoryItem>([[putty.id, putty]]);
    const itemWise = aggregateItemWiseSales([saleInvoice, creditNote], itemsMap);
    expect(itemWise[0].taxableRevenue).toBe(40);
    expect(itemWise[0].totalCogs).toBe(32.4);
    expect(itemWise[0].grossProfit).toBe(7.6);
  });

  it('expands PUTTY line items showing Unit Cost ₹16.20 and Line Profit ₹11.40', () => {
    act(() => {
      root.render(
        <SalesRevenueCategory
          company={company}
          invoices={[saleInvoice]}
          items={[putty]}
          subReport="sales_register"
          searchQuery=""
          dateRangeLabel="Dec 2026"
        />
      );
    });

    const row = container.querySelector('tbody tr') as HTMLElement;
    act(() => {
      row.click();
    });

    const text = container.textContent || '';
    expect(text).toContain('₹ 20.00');
    expect(text).toContain('₹ 16.20');
    expect(text).toContain('₹ 11.40');
  });
});
