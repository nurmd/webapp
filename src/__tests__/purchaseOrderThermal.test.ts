// @vitest-environment happy-dom
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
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

import { formatThermalReceiptText, ThermalReceiptData } from '../core/printer/escpos.ts';
import { buildPurchaseOrderThermalText } from '../core/utils/thermalReceiptText.ts';
import { generatePurchaseOrderThermalHtml } from '../core/utils/purchaseDocumentPrinter.ts';
import { SimplifiedPurchaseModal } from '../components/Purchases/SimplifiedPurchaseModal.tsx';
import type { CompanyProfile } from '../models/company.ts';
import type { PurchaseBill } from '../models/purchase.ts';

const sampleCompany: CompanyProfile = {
  id: 'CMP-1',
  businessName: 'Bharat Hardware Store',
  tradeName: 'Bharat Hardware',
  gstin: '27AABCU9603R1ZM',
  pan: 'AABCU9603R',
  phone: '9876543210',
  email: 'store@example.com',
  address: 'Main Road, Pune',
  pincode: '411001',
  stateCode: '27',
  isGstEnabled: true,
};

const samplePo: PurchaseBill = {
  id: 'PUR-PO-1',
  billNumber: 'PO-0042',
  date: '2026-12-21',
  supplierId: 'SUP-1',
  supplierName: 'National Steel Co',
  supplierAddress: 'Mumbai',
  supplierStateCode: '27',
  placeOfSupplyStateCode: '27',
  isIntraState: true,
  purchaseType: 'PO',
  orderStatus: 'PENDING',
  itcEligibility: 'ELIGIBLE_INPUTS',
  isRcm: false,
  items: [
    {
      itemId: 'ITM-1',
      name: 'TMT Bar 12mm',
      hsnSacCode: '7214',
      unit: 'PCS',
      quantity: 25,
      unitPrice: 520,
      taxableAmount: 13000,
      gstRate: 18,
      cgstAmount: 1170,
      sgstAmount: 1170,
      igstAmount: 0,
      cessAmount: 0,
      totalAmount: 15340,
    },
    {
      itemId: 'ITM-2',
      name: 'Cement Bag 50kg OPC Grade',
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
  totalGrossAmount: 16800,
  totalDiscount: 0,
  totalTaxableAmount: 16800,
  totalCgst: 1702,
  totalSgst: 1702,
  totalIgst: 0,
  totalCess: 0,
  totalTax: 3404,
  roundOff: 0,
  grandTotal: 20204,
  paymentMode: 'CREDIT',
  paymentStatus: 'UNPAID',
  paidAmount: 0,
  balanceAmount: 20204,
  notes: 'Deliver before Friday\nSecond internal note line',
  createdAt: '2026-12-21T08:00:00.000Z',
  updatedAt: '2026-12-21T08:00:00.000Z',
};

const sampleReceiptData: ThermalReceiptData = {
  companyName: 'Bharat Hardware',
  companyAddress: 'Main Road, Pune',
  gstin: '27AABCU9603R1ZM',
  phone: '9876543210',
  receiptTitle: 'TAX INVOICE',
  invoiceNo: 'INV-101',
  date: '2026-12-21',
  customerName: 'Ramesh Traders',
  items: [
    { name: 'Pipe 1in', qty: 2, unit: 'PCS', rate: 100, amount: 200 },
  ],
  taxableAmount: 200,
  cgstAmount: 18,
  sgstAmount: 18,
  igstAmount: 0,
  grandTotal: 236,
};

describe('Purchase Order thermal print without amounts', () => {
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

  it('formatThermalReceiptText with showAmounts: false omits money/tax lines and fits width 32 and 48', () => {
    for (const width of [32, 48] as const) {
      const text = formatThermalReceiptText(
        { ...sampleReceiptData, receiptTitle: 'PURCHASE ORDER', partyLabel: 'Supplier' },
        width,
        { showAmounts: false, showPartyBalance: false }
      );

      expect(text).toContain('PURCHASE ORDER');
      expect(text).toContain('INV-101');
      expect(text).toContain('Supplier: Ramesh Traders');
      expect(text).toContain('Pipe 1in');
      expect(text).toContain('2 PCS');
      expect(text).not.toContain('Rs.');
      expect(text).not.toContain('GRAND TOTAL');
      expect(text).not.toContain('CGST:');
      expect(text).not.toContain('SGST:');
      expect(text).not.toContain('RATE');
      expect(text).not.toContain('TOTAL');

      for (const line of text.split('\n')) {
        expect(line.length).toBeLessThanOrEqual(width);
      }
    }
  });

  it('formatThermalReceiptText default options remain unchanged for standard invoice receipts', () => {
    const text = formatThermalReceiptText(sampleReceiptData, 32);
    expect(text).toContain('Customer: Ramesh Traders');
    expect(text).toContain('RATE');
    expect(text).toContain('TOTAL');
    expect(text).toContain('CGST:');
    expect(text).toContain('SGST:');
    expect(text).toContain('GRAND TOTAL:');
    expect(text).toContain('Rs. 236.00');
  });

  it('buildPurchaseOrderThermalText includes PO info, supplier, qty+unit, first note line, and no Rs.', () => {
    for (const width of [32, 48] as const) {
      const text = buildPurchaseOrderThermalText(samplePo, sampleCompany, width);
      expect(text).toContain('PURCHASE ORDER');
      expect(text).toContain('PO-0042');
      expect(text).toContain('National Steel Co');
      expect(text).toContain('25 PCS');
      expect(text).toContain('10 BAG');
      expect(text).toContain('Deliver before Friday');
      expect(text).not.toContain('Second internal note line');
      expect(text).not.toContain('Rs.');

      for (const line of text.split('\n')) {
        expect(line.length).toBeLessThanOrEqual(width);
      }
    }
  });

  it('generatePurchaseOrderThermalHtml escapes <script> and uses 58mm page size for width 32', () => {
    const xssPo: PurchaseBill = {
      ...samplePo,
      supplierName: '<script>alert(1)</script>Steel',
      items: [{ ...samplePo.items[0], name: 'Pipe <script>x()</script>' }],
    };

    const html32 = generatePurchaseOrderThermalHtml(sampleCompany, xssPo, 32);
    expect(html32).toContain('size: 58mm auto');
    expect(html32).not.toContain('<script>');
    expect(html32).toContain('&lt;script&gt;');

    const html48 = generatePurchaseOrderThermalHtml(sampleCompany, samplePo, 48);
    expect(html48).toContain('size: 80mm auto');
  });

  it('SimplifiedPurchaseModal shows thermal print button for PO and hides it for normal BILL', async () => {
    await act(async () => {
      root.render(
        React.createElement(SimplifiedPurchaseModal, {
          bill: samplePo,
          company: sampleCompany,
          onClose: vi.fn(),
        })
      );
    });
    expect(container.querySelector('[data-testid="po-thermal-print"]')).not.toBeNull();

    await act(async () => {
      root.render(
        React.createElement(SimplifiedPurchaseModal, {
          bill: { ...samplePo, purchaseType: 'BILL' },
          company: sampleCompany,
          onClose: vi.fn(),
        })
      );
    });
    expect(container.querySelector('[data-testid="po-thermal-print"]')).toBeNull();
  });
});
