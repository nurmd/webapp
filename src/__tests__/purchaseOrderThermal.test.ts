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
import * as escposBinary from '../core/printer/escposBinary.ts';
import { buildPurchaseOrderThermalText } from '../core/utils/thermalReceiptText.ts';
import { generatePurchaseOrderThermalHtml } from '../core/utils/purchaseDocumentPrinter.ts';
import * as printBridge from '../core/utils/printBridge.ts';
import * as receiptImageShare from '../core/utils/receiptImageShare.ts';
import { PurchaseOrderThermalPrintModal } from '../components/Printing/PurchaseOrderThermalPrintModal.tsx';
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

  it('buildThermalReceiptBinary with showAmounts: false omits money/tax/QR bytes and keeps default byte-identical', () => {
    const decoder = new TextDecoder();
    const withUpi: ThermalReceiptData = {
      ...sampleReceiptData,
      upiId: 'store@upi',
      receiptTitle: 'PURCHASE ORDER',
      partyLabel: 'Supplier',
      items: [
        { name: 'Pipe 1in', qty: 2, unit: 'PCS', rate: 100, rateInclusive: 118, cessRate: 5, amount: 200 },
      ],
    };

    for (const width of [32, 48] as const) {
      const poBytes = escposBinary.buildThermalReceiptBinary(withUpi, {
        width,
        showAmounts: false,
        printQr: true,
        autoCut: false,
      });
      const decoded = decoder.decode(poBytes);

      expect(decoded).toContain('PURCHASE ORDER');
      expect(decoded).toContain('Supplier: Ramesh Traders');
      expect(decoded).toContain('Pipe 1in');
      expect(decoded).toContain('2 PCS');
      expect(decoded).not.toContain('Rs.');
      expect(decoded).not.toContain('TOTAL');
      expect(decoded).not.toContain('Incl:');
      expect(decoded).not.toContain('CESS:');
      expect(decoded).not.toContain('CGST');
      expect(decoded).not.toContain('Scan UPI');
    }

    const defaultBytes = escposBinary.buildThermalReceiptBinary(sampleReceiptData, { width: 32, autoCut: false });
    const explicitTrueBytes = escposBinary.buildThermalReceiptBinary(sampleReceiptData, {
      width: 32,
      showAmounts: true,
      autoCut: false,
    });
    expect(Array.from(defaultBytes)).toEqual(Array.from(explicitTrueBytes));
    const decodedDefault = decoder.decode(defaultBytes);
    expect(decodedDefault).toContain('RATE');
    expect(decodedDefault).toContain('TOTAL: Rs. 236.00');
    expect(decodedDefault).toContain('CGST Total:');
  });

  it('PurchaseOrderThermalPrintModal previews PO without Rs., rebuilds on width toggle, prints binary with showAmounts false, shares PO text, and closes', async () => {
    const onClose = vi.fn();
    const binarySpy = vi.spyOn(escposBinary, 'buildThermalReceiptBinary');
    const previewShareSpy = vi
      .spyOn(receiptImageShare, 'renderThermalPreviewImage')
      .mockResolvedValue(new Blob(['po-img'], { type: 'image/png' }));
    const shareSpy = vi.spyOn(receiptImageShare, 'shareReceiptImage').mockResolvedValue('shared');

    const btPrintMock = vi.fn().mockReturnValue('SUCCESS');
    (window as any).AndroidBridge = {
      checkBluetoothStatus: vi.fn().mockReturnValue('ENABLED'),
      getPairedPrinters: vi.fn().mockReturnValue(JSON.stringify([{ name: 'POS-58', address: 'AA:BB:CC' }])),
      printToBluetoothDevice: btPrintMock,
    };

    try {
      await act(async () => {
        root.render(
          React.createElement(PurchaseOrderThermalPrintModal, {
            bill: samplePo,
            company: { ...sampleCompany, upiId: 'store@upi' },
            onClose,
          })
        );
      });

      expect(container.textContent).toContain('Thermal Purchase Order');
      expect(container.textContent).toContain('PO #PO-0042 • 2 items');
      const previewEl = container.querySelector('[data-testid="thermal-receipt-preview"]');
      expect(previewEl?.textContent).toContain('TMT Bar 12mm');
      expect(previewEl?.textContent).toContain('25 PCS');
      expect(previewEl?.textContent).not.toContain('Rs.');

      // Toggle width 80mm -> 58mm rebuilds text and persists printer_paper_width
      const btn58 = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('58mm')
      ) as HTMLButtonElement;
      const btn80 = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('80mm')
      ) as HTMLButtonElement;

      await act(async () => {
        btn80.click();
      });
      expect(localStorage.getItem('printer_paper_width')).toBe('48');
      expect(container.textContent).toContain('48 Columns');

      await act(async () => {
        btn58.click();
      });
      expect(localStorage.getItem('printer_paper_width')).toBe('32');
      expect(container.textContent).toContain('32 Columns');

      // Share image passes PO text (no Rs.) and PO filename
      const shareBtn = container.querySelector('[data-testid="share-thermal-image"]') as HTMLButtonElement;
      await act(async () => {
        shareBtn.click();
      });
      expect(previewShareSpy).toHaveBeenCalledTimes(1);
      const sharedText = previewShareSpy.mock.calls[0][1];
      expect(sharedText).toContain('PURCHASE ORDER');
      expect(sharedText).toContain('PO-0042');
      expect(sharedText).not.toContain('Rs.');
      expect(shareSpy).toHaveBeenCalledWith(expect.any(Blob), 'PurchaseOrder-PO-0042.png', expect.any(Object));

      // Bluetooth print builds binary with showAmounts: false and printQr: false
      const printBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Print Receipt')
      ) as HTMLButtonElement;
      await act(async () => {
        printBtn.click();
      });
      expect(binarySpy).toHaveBeenCalledTimes(1);
      expect(binarySpy.mock.calls[0][1]).toMatchObject({
        width: 32,
        showAmounts: false,
        printQr: false,
        showPartyBalance: false,
      });
      expect(btPrintMock).toHaveBeenCalledTimes(1);

      // Close button invokes onClose
      const closeBtn = container.querySelector('button[aria-label="Close"]') as HTMLButtonElement;
      act(() => {
        closeBtn.click();
      });
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      delete (window as any).AndroidBridge;
      binarySpy.mockRestore();
      previewShareSpy.mockRestore();
      shareSpy.mockRestore();
    }
  });

  it('SimplifiedPurchaseModal po-thermal-print opens in-app thermal modal without calling printHtmlDocument or window.print', async () => {
    const htmlPrintSpy = vi.spyOn(printBridge, 'printHtmlDocument').mockImplementation(() => {});
    const windowPrintSpy = vi.spyOn(window, 'print').mockImplementation(() => {});

    try {
      await act(async () => {
        root.render(
          React.createElement(SimplifiedPurchaseModal, {
            bill: samplePo,
            company: sampleCompany,
            onClose: vi.fn(),
          })
        );
      });

      const thermalBtn = container.querySelector('[data-testid="po-thermal-print"]') as HTMLButtonElement;
      expect(thermalBtn).not.toBeNull();

      await act(async () => {
        thermalBtn.click();
      });

      expect(container.textContent).toContain('Thermal Purchase Order');
      expect(container.textContent).toContain('PO #PO-0042 • 2 items');
      expect(htmlPrintSpy).not.toHaveBeenCalled();
      expect(windowPrintSpy).not.toHaveBeenCalled();
    } finally {
      htmlPrintSpy.mockRestore();
      windowPrintSpy.mockRestore();
    }
  });
});
