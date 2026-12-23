// @vitest-environment happy-dom
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import fs from 'fs';
import path from 'path';

import {
  PaymentSlipSource,
  PaymentSlipData,
  buildPaymentSlipData,
  formatPaymentSlipText,
  buildPaymentSlipHtml,
} from '../core/printer/paymentSlip.ts';
import { PaymentReceiptSlipModal } from '../components/Parties/PaymentReceiptSlipModal.tsx';
import { ThermalPrintSheet } from '../components/Printing/ThermalPrintSheet.tsx';
import { VoucherEditorModal } from '../components/Parties/VoucherEditorModal.tsx';
import { PaymentTransactionsView } from '../components/Payments/PaymentTransactionsView.tsx';
import { CashBankTransactionDetailModal } from '../components/CashBank/CashBankTransactionDetailModal.tsx';
import { PassbookEntry } from '../components/Parties/usePartyPassbook.ts';
import { Party } from '../models/party.ts';
import { CompanyProfile } from '../models/company.ts';
import { BankAccount, UnifiedLedgerEntry } from '../models/bankAccount.ts';
import { Voucher } from '../core/accounting/voucherTypes.ts';
import { formatINR } from '../core/utils/formatters.ts';
import { formatThermalCurrency } from '../core/printer/thermalText.ts';
import { escapeHtml, printDocument } from '../core/utils/printBridge.ts';
import { printSettingsService, DEFAULT_THERMAL_SETTINGS } from '../services/printSettingsService.ts';

// Mock Storage for happy-dom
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

// Mock printBridge printDocument
vi.mock('../core/utils/printBridge.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../core/utils/printBridge.ts')>();
  return {
    ...actual,
    printDocument: vi.fn((options: any) => actual.printDocument(options)),
  };
});

describe('Payment Slip Suite', () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  const mockCompany: CompanyProfile = {
    id: 'COMP-1',
    businessName: 'Apex Enterprise',
    tradeName: 'Apex Industrial Supplies',
    gstin: '27AABCU9603R1ZM',
    pan: 'AABCU9603R',
    stateCode: '27',
    address: 'Plot 44, MIDC Industrial Area, Pune',
    pincode: '411018',
    phone: '9876543210',
    email: 'apex@example.com',
  };

  const mockParty: Party = {
    id: 'PARTY-1',
    name: 'Tata Motors Limited',
    type: 'CUSTOMER',
    phone: '9822012345',
    stateCode: '27',
    billingAddress: 'Pimpri, Pune',
    currentBalance: 5000,
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
  };

  beforeEach(() => {
    testStorage.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
  });

  afterEach(() => {
    if (root && container) {
      act(() => {
        root!.unmount();
      });
      container.remove();
    }
    container = null;
    root = null;
  });

  it('buildPaymentSlipData titles for PAYMENT_IN and PAYMENT_OUT', () => {
    const inSource: PaymentSlipSource = {
      type: 'PAYMENT_IN',
      docNumber: 'REC-2026-001',
      date: '2026-11-10',
      amount: 1500,
      paymentMode: 'UPI',
      notes: 'Advance receipt',
      allocations: [{ documentNumber: 'INV-101', amount: 1500 }],
    };
    const inData = buildPaymentSlipData(inSource, mockParty, mockCompany, { balanceAfter: 3500 });
    expect(inData.slipTitle).toBe('PAYMENT RECEIPT');
    expect(inData.slipNumber).toBe('REC-2026-001');
    expect(inData.companyName).toBe('Apex Industrial Supplies');
    expect(inData.gstin).toBe('27AABCU9603R1ZM');
    expect(inData.amount).toBe(1500);
    expect(inData.amountInWords).toContain('Rupees');
    expect(inData.allocations).toHaveLength(1);
    expect(inData.balanceAfter).toBe(3500);

    const outSource: PaymentSlipSource = {
      type: 'PAYMENT_OUT',
      docNumber: 'VOUCH-2026-002',
      date: '2026-11-10',
      amount: 2500,
      paymentMode: 'CASH',
    };
    const companyWithoutGstin: CompanyProfile = {
      ...mockCompany,
      tradeName: undefined,
      gstin: '',
    };
    const outData = buildPaymentSlipData(outSource, mockParty, companyWithoutGstin);
    expect(outData.slipTitle).toBe('PAYMENT VOUCHER');
    expect(outData.slipNumber).toBe('VOUCH-2026-002');
    expect(outData.companyName).toBe('Apex Enterprise');
    expect(outData.gstin).toBeUndefined();
    expect(outData.allocations).toEqual([]);
  });

  it('formatPaymentSlipText for width 32 and 48 asserts every line length <= width, contains the slip number, amount formatted with formatINR, one line per allocation, and wraps a 120-character party name', () => {
    // 120-character realistic multi-word party name
    const longPartyName = 'Mahalaxmi Enterprises Logistics Wholesalers Distributors Retail Network Commercial Solutions India Private Limited Extra';
    expect(longPartyName.length).toBe(120);

    const testParty: Party = {
      ...mockParty,
      name: longPartyName,
    };

    const source: PaymentSlipSource = {
      type: 'PAYMENT_IN',
      docNumber: 'SLIP-9988',
      date: '2026-11-10',
      amount: 45000,
      paymentMode: 'NEFT',
      notes: 'Cleared via corporate net banking transfer',
      allocations: [
        { documentNumber: 'INV-1', amount: 20000 },
        { documentNumber: 'INV-2', amount: 25000 },
      ],
    };

    const data: PaymentSlipData = buildPaymentSlipData(source, testParty, mockCompany, {
      balanceAfter: 12500,
    });

    // Test for width 32
    const text32 = formatPaymentSlipText(data, 32);
    const lines32 = text32.split('\n');

    expect(lines32.length).toBeGreaterThan(15);
    for (const line of lines32) {
      expect(line.length).toBeLessThanOrEqual(32);
    }
    expect(text32).toContain('SLIP-9988');
    expect(text32).toContain(formatThermalCurrency(45000));
    expect(text32).toContain('Against #INV-1');
    expect(text32).toContain('Against #INV-2');
    expect(text32).toContain('20,000.00');
    expect(text32).toContain('25,000.00');

    // Asserts wrapping of 120-character party name across multiple lines <= 32
    const partyNameLines32 = lines32.filter(
      (l) => l.includes('Received from:') || l.includes('Mahalaxmi') || l.includes('Enterprises') || l.includes('Commercial')
    );
    expect(partyNameLines32.length).toBeGreaterThanOrEqual(3);
    for (const pl of partyNameLines32) {
      expect(pl.length).toBeLessThanOrEqual(32);
    }

    // Test for width 48
    const text48 = formatPaymentSlipText(data, 48);
    const lines48 = text48.split('\n');

    expect(lines48.length).toBeGreaterThan(15);
    for (const line of lines48) {
      expect(line.length).toBeLessThanOrEqual(48);
    }
    expect(text48).toContain('SLIP-9988');
    expect(text48).toContain(formatThermalCurrency(45000));
    expect(text48).toContain('Against #INV-1');
    expect(text48).toContain('Against #INV-2');
    expect(text48).toContain('20,000.00');
    expect(text48).toContain('25,000.00');

    // Asserts wrapping of 120-character party name across multiple lines <= 48
    const partyNameLines48 = lines48.filter(
      (l) => l.includes('Received from:') || l.includes('Mahalaxmi') || l.includes('Enterprises') || l.includes('Commercial')
    );
    expect(partyNameLines48.length).toBeGreaterThanOrEqual(2);
    for (const pl of partyNameLines48) {
      expect(pl.length).toBeLessThanOrEqual(48);
    }
  });

  it('buildPaymentSlipHtml contains @page size 58mm for 32 and 80mm for 48, escapes a party name containing <script> and & characters, and contains the same text as formatPaymentSlipText', () => {
    const specialCharsParty: Party = {
      ...mockParty,
      name: '<script>alert("xss")</script> & Sons Traders',
    };

    const source: PaymentSlipSource = {
      type: 'PAYMENT_IN',
      docNumber: 'REC-5544',
      date: '2026-11-10',
      amount: 1000,
    };

    const data = buildPaymentSlipData(source, specialCharsParty, mockCompany);

    // Width 32 HTML
    const html32 = buildPaymentSlipHtml(data, 32);
    expect(html32).toContain('@page');
    expect(html32).toContain('58mm auto');
    expect(html32).not.toContain('<script>alert');
    expect(html32).toContain('&lt;script&gt;alert');
    expect(html32).toContain('&amp;');
    const expectedRawText32 = formatPaymentSlipText(data, 32);
    expect(html32).toContain(escapeHtml(expectedRawText32));

    // Width 48 HTML
    const html48 = buildPaymentSlipHtml(data, 48);
    expect(html48).toContain('@page');
    expect(html48).toContain('80mm auto');
    expect(html48).not.toContain('<script>alert');
    expect(html48).toContain('&lt;script&gt;alert');
    expect(html48).toContain('&amp;');
    const expectedRawText48 = formatPaymentSlipText(data, 48);
    expect(html48).toContain(escapeHtml(expectedRawText48));
  });

  it('component test renders PaymentReceiptSlipModal with a PAYMENT_IN entry and asserts the preview text appears and clicking payment-slip-print calls printDocument', () => {
    const rawVoucher: Voucher = {
      id: 'VCH-001',
      voucherNumber: 'REC-1001',
      voucherType: 'RECEIPT',
      date: '2026-11-10',
      totalAmount: 3200,
      narration: 'Receipt against invoice 101',
      createdAt: '2026-11-10',
      paymentAllocations: [
        {
          documentType: 'INVOICE',
          documentId: 'INV-101',
          documentNumber: 'INV-101',
          amount: 3200,
        },
      ],
      entries: [],
    };

    const entry: PassbookEntry = {
      id: 'entry-1',
      date: '2026-11-10',
      docNumber: 'REC-1001',
      type: 'PAYMENT_IN',
      description: 'Customer Payment Received',
      debit: 0,
      credit: 3200,
      runningBalance: 1800,
      paymentMode: 'UPI',
      rawVoucher,
    };

    const onClose = vi.fn();

    act(() => {
      root!.render(
        <PaymentReceiptSlipModal
          entry={entry}
          party={mockParty}
          company={mockCompany}
          onClose={onClose}
        />
      );
    });

    const preview = container!.querySelector('[data-testid="thermal-receipt-preview"]');
    expect(preview).not.toBeNull();
    expect(preview!.textContent).toContain('REC-1001');
    expect(preview!.textContent).toContain('PAYMENT RECEIPT');
    expect(preview!.textContent).toContain('Tata Motors');
    expect(preview!.textContent).toContain('Limited');
    expect(preview!.textContent).toContain('Against #INV-101');
    expect(preview!.textContent).toContain('3,200.00');

    const printBtn = container!.querySelector('[data-testid="payment-slip-print"]') as HTMLButtonElement;
    expect(printBtn).not.toBeNull();

    act(() => {
      printBtn.click();
    });

    expect(printDocument).toHaveBeenCalledTimes(1);
    expect(printDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        documentType: 'standalone-html',
        jobName: 'Payment-REC-1001',
        paperSize: 'default',
        html: expect.stringContaining('@page'),
        skipPdfGeneration: true,
      })
    );
  });

  it('static assertion that VoucherEditorModal imports PaymentReceiptSlipModal and renders data-testid="voucher-print-slip"', () => {
    // 1. Static source code assertion
    const voucherEditorModalPath = path.resolve(__dirname, '../components/Parties/VoucherEditorModal.tsx');
    const sourceCode = fs.readFileSync(voucherEditorModalPath, 'utf-8');

    expect(sourceCode).toMatch(
      /import\s+\{\s*PaymentReceiptSlipModal\s*\}\s+from\s+['"]\.\/PaymentReceiptSlipModal(\.tsx)?['"]/
    );
    expect(sourceCode).toContain('data-testid="voucher-print-slip"');

    // 2. Render assertion confirming data-testid="voucher-print-slip" is rendered when company is present and type is PAYMENT_IN
    const paymentInEntry: PassbookEntry = {
      id: 'pay-in-entry',
      date: '2026-11-10',
      docNumber: 'REC-2020',
      type: 'PAYMENT_IN',
      description: 'Payment in transaction',
      debit: 0,
      credit: 5000,
      runningBalance: 0,
      paymentMode: 'CASH',
    };

    act(() => {
      root!.render(
        <VoucherEditorModal
          party={mockParty}
          company={mockCompany}
          editingLedgerEntry={paymentInEntry}
          onClose={() => {}}
        />
      );
    });

    const slipBtn = container!.querySelector('[data-testid="voucher-print-slip"]') as HTMLButtonElement;
    expect(slipBtn).not.toBeNull();
    expect(slipBtn.textContent).toContain('Print slip');

    // Clicking the Print slip button opens PaymentReceiptSlipModal
    act(() => {
      slipBtn.click();
    });

    const printSlipAction = container!.querySelector('[data-testid="payment-slip-print"]');
    expect(printSlipAction).not.toBeNull();
  });

  // ========================================================
  // Remaining Balance & Live Party Lookup Specifications
  // ========================================================
  it('1. payment slip balance labeling: renders "Remaining Balance:" for PAYMENT_IN and "Balance After:" for PAYMENT_OUT', () => {
    const rawVoucherIn: Voucher = {
      id: 'VCH-IN-1',
      voucherNumber: 'REC-IN-1',
      voucherType: 'RECEIPT',
      date: '2026-11-10',
      totalAmount: 1500,
      narration: 'Payment In slip test',
      createdAt: '2026-11-10',
      paymentAllocations: [],
      entries: [],
    };
    const paymentInEntry: PassbookEntry = {
      id: 'entry-in-1',
      date: '2026-11-10',
      docNumber: 'REC-IN-1',
      type: 'PAYMENT_IN',
      description: 'Payment In',
      debit: 0,
      credit: 1500,
      runningBalance: 5000,
      paymentMode: 'UPI',
      rawVoucher: rawVoucherIn,
    };

    act(() => {
      root!.render(
        <PaymentReceiptSlipModal
          entry={paymentInEntry}
          party={mockParty}
          company={mockCompany}
          onClose={() => {}}
        />
      );
    });

    const previewIn = container!.querySelector('[data-testid="thermal-receipt-preview"]');
    expect(previewIn).not.toBeNull();
    expect(previewIn!.textContent).toContain('Remaining Balance:');
    expect(previewIn!.textContent).toContain('5,000.00 Dr');
    expect(previewIn!.textContent).not.toContain('Balance After:');

    // Test PAYMENT_OUT
    const rawVoucherOut: Voucher = {
      id: 'VCH-OUT-1',
      voucherNumber: 'PAY-OUT-1',
      voucherType: 'PAYMENT',
      date: '2026-11-10',
      totalAmount: 2000,
      narration: 'Payment Out slip test',
      createdAt: '2026-11-10',
      paymentAllocations: [],
      entries: [],
    };
    const paymentOutEntry: PassbookEntry = {
      id: 'entry-out-1',
      date: '2026-11-10',
      docNumber: 'PAY-OUT-1',
      type: 'PAYMENT_OUT',
      description: 'Payment Out',
      debit: 2000,
      credit: 0,
      runningBalance: 3000,
      paymentMode: 'CASH',
      rawVoucher: rawVoucherOut,
    };

    act(() => {
      root!.render(
        <PaymentReceiptSlipModal
          entry={paymentOutEntry}
          party={mockParty}
          company={mockCompany}
          onClose={() => {}}
        />
      );
    });

    const previewOut = container!.querySelector('[data-testid="thermal-receipt-preview"]');
    expect(previewOut).not.toBeNull();
    expect(previewOut!.textContent).toContain('Balance After:');
    expect(previewOut!.textContent).toContain('5,000.00 Dr');
    expect(previewOut!.textContent).not.toContain('Remaining Balance:');
  });

  it('2. buildPaymentSlipData defaults balanceLabel to "Balance After:" when not supplied', () => {
    const inSource: PaymentSlipSource = {
      type: 'PAYMENT_IN',
      docNumber: 'REC-DEFAULT-1',
      date: '2026-11-10',
      amount: 1000,
    };
    const data = buildPaymentSlipData(inSource, mockParty, mockCompany, {
      balanceAfter: 4000,
    });
    expect(data.balanceLabel).toBe('Balance After:');

    const formatted = formatPaymentSlipText(data, 32);
    expect(formatted).toContain('Balance After:');
    expect(formatted).not.toContain('Remaining Balance:');
  });

  it('3. thermal privacy toggle: showPartyBalance: false on printSettingsService omits the balance line entirely', () => {
    const getSettingsSpy = vi.spyOn(printSettingsService, 'getSettings').mockReturnValue({
      ...printSettingsService.getSettings(),
      thermal: {
        ...printSettingsService.getSettings().thermal,
        showPartyBalance: false,
      },
    });

    const paymentInEntry: PassbookEntry = {
      id: 'entry-priv-1',
      date: '2026-11-10',
      docNumber: 'REC-PRIV-1',
      type: 'PAYMENT_IN',
      description: 'Payment In Privacy Check',
      debit: 0,
      credit: 2500,
      runningBalance: 2500,
      paymentMode: 'UPI',
    };

    try {
      act(() => {
        root!.render(
          <PaymentReceiptSlipModal
            entry={paymentInEntry}
            party={mockParty}
            company={mockCompany}
            onClose={() => {}}
          />
        );
      });

      const preview = container!.querySelector('[data-testid="thermal-receipt-preview"]');
      expect(preview).not.toBeNull();
      expect(preview!.textContent).not.toContain('Remaining Balance:');
      expect(preview!.textContent).not.toContain('Balance After:');
    } finally {
      getSettingsSpy.mockRestore();
    }
  });

  it('4. width constraints hold: every line <= width (32 and 48) with longer "Remaining Balance:" label', () => {
    const inSource: PaymentSlipSource = {
      type: 'PAYMENT_IN',
      docNumber: 'REC-WIDTH-01',
      date: '2026-11-10',
      amount: 50000,
      paymentMode: 'NEFT',
      notes: 'Payment settlement',
    };
    const dataWithRemainingBal = buildPaymentSlipData(inSource, mockParty, mockCompany, {
      balanceAfter: 5000,
      balanceLabel: 'Remaining Balance:',
    });

    // 32-character width
    const text32 = formatPaymentSlipText(dataWithRemainingBal, 32);
    const lines32 = text32.split('\n');
    for (const line of lines32) {
      expect(line.length).toBeLessThanOrEqual(32);
    }
    expect(text32).toContain('Remaining Balance:');
    expect(text32).toContain('5,000.00 Dr');

    // 48-character width
    const text48 = formatPaymentSlipText(dataWithRemainingBal, 48);
    const lines48 = text48.split('\n');
    for (const line of lines48) {
      expect(line.length).toBeLessThanOrEqual(48);
    }
    expect(text48).toContain('Remaining Balance:');
    expect(text48).toContain('5,000.00 Dr');

    // Extreme large balance truncates gracefully without exceeding line width
    const extremeData = buildPaymentSlipData(inSource, mockParty, mockCompany, {
      balanceAfter: -125450750.5,
      balanceLabel: 'Remaining Balance:',
    });
    const extremeText32 = formatPaymentSlipText(extremeData, 32);
    for (const line of extremeText32.split('\n')) {
      expect(line.length).toBeLessThanOrEqual(32);
    }
    expect(extremeText32).toContain('Cr');
  });

  it('5. static guard: PaymentTransactionsView resolves editor party via live useMemo lookup from parties and removes editingVoucherParty useState', () => {
    const paymentTxViewPath = path.resolve(__dirname, '../components/Payments/PaymentTransactionsView.tsx');
    const sourceCode = fs.readFileSync(paymentTxViewPath, 'utf-8');

    // Asserts editingVoucherParty is not in useState
    expect(sourceCode).not.toMatch(/useState<Party\s*\|\s*null>\s*\(\s*null\s*\)/);
    expect(sourceCode).not.toContain('setEditingVoucherParty');

    // Asserts live lookup useMemo derives editingVoucherParty from parties
    expect(sourceCode).toMatch(/const\s+editingVoucherParty\s*=\s*useMemo/);
    expect(sourceCode).toContain('parties.find');
  });

  it('6. native bridge routing: when AndroidBridge provides printHtml (and no PDF method), calling handlePrint invokes printHtml and does not invoke generatePdfFromHtml or generatePdfHtml', () => {
    const mockPrintHtml = vi.fn();
    const mockGeneratePdfFromHtml = vi.fn();
    const mockGeneratePdfHtml = vi.fn();

    (window as any).AndroidBridge = {
      printHtml: mockPrintHtml,
      generatePdfFromHtml: mockGeneratePdfFromHtml,
      generatePdfHtml: mockGeneratePdfHtml,
    };

    try {
      const entry: PassbookEntry = {
        id: 'entry-native-1',
        date: '2026-11-10',
        docNumber: 'REC-NAT-1',
        type: 'PAYMENT_IN',
        description: 'Payment In Native Print',
        debit: 0,
        credit: 3200,
        runningBalance: 1800,
        paymentMode: 'UPI',
      };

      act(() => {
        root!.render(
          <PaymentReceiptSlipModal
            entry={entry}
            party={mockParty}
            company={mockCompany}
            onClose={() => {}}
          />
        );
      });

      const printBtn = container!.querySelector('[data-testid="payment-slip-print"]') as HTMLButtonElement;
      expect(printBtn).not.toBeNull();

      act(() => {
        printBtn.click();
      });

      expect(mockPrintHtml).toHaveBeenCalledTimes(1);
      expect(mockPrintHtml).toHaveBeenCalledWith(
        expect.stringContaining('@page'),
        'Payment-REC-NAT-1'
      );
      expect(mockGeneratePdfFromHtml).not.toHaveBeenCalled();
      expect(mockGeneratePdfHtml).not.toHaveBeenCalled();
    } finally {
      delete (window as any).AndroidBridge;
    }
  });

  it('7. browser print fallback: when AndroidBridge is absent, calling handlePrint routes to browser window.open fallback', () => {
    delete (window as any).AndroidBridge;

    const mockOpen = vi.fn();
    const mockWrite = vi.fn();
    const mockClose = vi.fn();
    const mockPrintWindow = {
      closed: false,
      document: {
        open: mockOpen,
        write: mockWrite,
        close: mockClose,
      },
      focus: vi.fn(),
      print: vi.fn(),
    };

    const openSpy = vi.spyOn(window, 'open').mockReturnValue(mockPrintWindow as any);

    try {
      const entry: PassbookEntry = {
        id: 'entry-browser-1',
        date: '2026-11-10',
        docNumber: 'REC-BROWSER-1',
        type: 'PAYMENT_IN',
        description: 'Payment In Browser Fallback',
        debit: 0,
        credit: 1500,
        runningBalance: 500,
        paymentMode: 'CASH',
      };

      act(() => {
        root!.render(
          <PaymentReceiptSlipModal
            entry={entry}
            party={mockParty}
            company={mockCompany}
            onClose={() => {}}
          />
        );
      });

      const printBtn = container!.querySelector('[data-testid="payment-slip-print"]') as HTMLButtonElement;
      expect(printBtn).not.toBeNull();

      act(() => {
        printBtn.click();
      });

      expect(openSpy).toHaveBeenCalledWith('', '_blank');
      expect(mockOpen).toHaveBeenCalled();
      expect(mockWrite).toHaveBeenCalledWith(expect.stringContaining('@page'));
      expect(mockClose).toHaveBeenCalled();
    } finally {
      openSpy.mockRestore();
    }
  });

  it('8. PaymentTransactionsView flow="IN" row print button opens thermal preview and prints with Payment-<voucherNumber>', async () => {
    const cashAccount: BankAccount = {
      id: 'ACC_CASH',
      accountName: 'Cash in Hand',
      accountType: 'CASH',
      openingBalance: 0,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    const receiptVoucher: Voucher = {
      id: 'VCH-REC-101',
      voucherNumber: 'REC-101',
      voucherType: 'RECEIPT',
      date: '2026-11-15',
      partyId: mockParty.id,
      partyName: mockParty.name,
      totalAmount: 1500,
      narration: 'Cash received',
      createdAt: '2026-11-15T10:00:00.000Z',
      entries: [
        { accountId: 'ACC_CASH', accountName: 'Cash in Hand', debit: 1500, credit: 0 },
        { accountId: mockParty.id, accountName: mockParty.name, debit: 0, credit: 1500 },
      ],
    };

    act(() => {
      root!.render(
        <PaymentTransactionsView
          flow="IN"
          company={mockCompany}
          accounts={[cashAccount]}
          transactions={[]}
          invoices={[]}
          purchases={[]}
          expenses={[]}
          vouchers={[receiptVoucher]}
          parties={[mockParty]}
          onSaveTransaction={() => {}}
          onDeleteTransaction={() => {}}
          onNavigateTab={() => {}}
        />
      );
    });

    const rowPrintBtn = container!.querySelector(
      `[data-testid="payment-row-print-${receiptVoucher.id}"]`
    ) as HTMLButtonElement | null;
    expect(rowPrintBtn).not.toBeNull();

    await act(async () => {
      rowPrintBtn!.click();
    });

    await vi.waitFor(() => {
      const printBtn = container!.querySelector('[data-testid="payment-slip-print"]');
      expect(printBtn).not.toBeNull();
    });

    const previewEl = container!.querySelector('[data-testid="thermal-receipt-preview"]');
    expect(previewEl).not.toBeNull();
    expect(previewEl!.textContent).toContain('PAYMENT RECEIPT');
    expect(previewEl!.textContent).toContain('REC-101');
    expect(previewEl!.textContent).toContain('1,500.00');

    const slipPrintBtn = container!.querySelector('[data-testid="payment-slip-print"]') as HTMLButtonElement;
    act(() => {
      slipPrintBtn.click();
    });

    expect(printDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        jobName: 'Payment-REC-101',
      })
    );
  });

  it('9. CashBankTransactionDetailModal renders cash-bank-print-slip for a linked RECEIPT voucher and calls onPrintSlip', () => {
    const cashAccount: BankAccount = {
      id: 'ACC_CASH',
      accountName: 'Cash in Hand',
      accountType: 'CASH',
      openingBalance: 0,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    const receiptVoucher: Voucher = {
      id: 'VCH-REC-202',
      voucherNumber: 'REC-202',
      voucherType: 'RECEIPT',
      date: '2026-11-16',
      partyId: mockParty.id,
      partyName: mockParty.name,
      totalAmount: 2200,
      narration: 'Payment receipt',
      createdAt: '2026-11-16T10:00:00.000Z',
      entries: [
        { accountId: 'ACC_CASH', accountName: 'Cash in Hand', debit: 2200, credit: 0 },
        { accountId: mockParty.id, accountName: mockParty.name, debit: 0, credit: 2200 },
      ],
    };

    const ledgerEntry: UnifiedLedgerEntry = {
      id: 'LEDGER-VCH-REC-202',
      rawVoucherId: receiptVoucher.id,
      date: '2026-11-16',
      flow: 'IN',
      type: 'PARTY_RECEIPT',
      accountId: 'ACC_CASH',
      accountName: 'Cash in Hand',
      category: 'CASH',
      amount: 2200,
      mode: 'CASH',
      counterpartyOrTitle: mockParty.name,
      description: 'Payment receipt',
      referenceNo: 'REC-202',
    };

    const onPrintSlip = vi.fn();

    act(() => {
      root!.render(
        <CashBankTransactionDetailModal
          isOpen={true}
          onClose={() => {}}
          entry={ledgerEntry}
          accounts={[cashAccount]}
          company={mockCompany}
          parties={[mockParty]}
          vouchers={[receiptVoucher]}
          onPrintSlip={onPrintSlip}
        />
      );
    });

    const printSlipBtn = container!.querySelector(
      '[data-testid="cash-bank-print-slip"]'
    ) as HTMLButtonElement | null;
    expect(printSlipBtn).not.toBeNull();

    act(() => {
      printSlipBtn!.click();
    });

    expect(onPrintSlip).toHaveBeenCalledTimes(1);
    expect(onPrintSlip).toHaveBeenCalledWith(receiptVoucher);
  });

  it('10. AndroidBridge Bluetooth ESC/POS printing: payment-slip-print prints directly via printToBluetoothDevice while payment-slip-system-print uses printDocument', async () => {
    vi.mocked(printDocument).mockClear();
    const printToBluetoothDevice = vi.fn().mockReturnValue('SUCCESS');
    const originalBridge = (window as any).AndroidBridge;

    (window as any).AndroidBridge = {
      checkBluetoothStatus: vi.fn().mockReturnValue('ENABLED'),
      getPairedPrinters: vi.fn().mockReturnValue(
        JSON.stringify([{ name: 'POS-58', address: '00:11:22:33:44:55' }])
      ),
      printToBluetoothDevice,
    };

    try {
      const entry: PassbookEntry = {
        id: 'entry-bt-1',
        date: '2026-11-20',
        docNumber: 'REC-BT-1',
        type: 'PAYMENT_IN',
        description: 'Bluetooth slip',
        debit: 0,
        credit: 900,
        runningBalance: 100,
        paymentMode: 'CASH',
      };

      act(() => {
        root!.render(
          <PaymentReceiptSlipModal
            entry={entry}
            party={mockParty}
            company={mockCompany}
            onClose={() => {}}
          />
        );
      });

      const printBtn = container!.querySelector('[data-testid="payment-slip-print"]') as HTMLButtonElement;
      expect(printBtn).not.toBeNull();

      await act(async () => {
        printBtn.click();
      });

      expect(printToBluetoothDevice).toHaveBeenCalledTimes(1);
      expect(printToBluetoothDevice).toHaveBeenCalledWith('00:11:22:33:44:55', expect.any(String));
      expect(printDocument).not.toHaveBeenCalled();

      const sysPrintBtn = container!.querySelector('[data-testid="payment-slip-system-print"]') as HTMLButtonElement;
      expect(sysPrintBtn).not.toBeNull();
      act(() => {
        sysPrintBtn.click();
      });

      expect(printDocument).toHaveBeenCalledWith(
        expect.objectContaining({
          jobName: 'Payment-REC-BT-1',
          skipPdfGeneration: true,
        })
      );
    } finally {
      if (originalBridge === undefined) {
        delete (window as any).AndroidBridge;
      } else {
        (window as any).AndroidBridge = originalBridge;
      }
    }
  });

  it('11. ThermalPrintSettings customization toggles omit party phone, notes, allocations, signature, and header fields when disabled', () => {
    const source: PaymentSlipSource = {
      type: 'PAYMENT_IN',
      docNumber: 'REC-CUST-1',
      date: '2026-11-21',
      amount: 1800,
      paymentMode: 'UPI',
      notes: 'Advance settled via UPI',
      allocations: [{ documentNumber: 'INV-88', amount: 1800 }],
    };

    const customSettings = {
      ...DEFAULT_THERMAL_SETTINGS,
      customStoreName: 'Custom Store Header',
      centerHeader: false,
      showAddress: false,
      showPhone: false,
      showGstin: false,
      showPartyPhone: false,
      showPaymentNotes: false,
      showPaymentAllocations: false,
      showPaymentSignature: false,
    };

    const data = buildPaymentSlipData(source, mockParty, mockCompany, undefined, customSettings);
    const text = formatPaymentSlipText(data, 32);

    expect(text).toContain('CUSTOM STORE HEADER');
    expect(text).not.toContain(mockCompany.address!);
    expect(text).not.toContain(`Ph: ${mockCompany.phone}`);
    expect(text).not.toContain(`GSTIN: ${mockCompany.gstin}`);
    expect(text).not.toContain(`Phone: ${mockParty.phone}`);
    expect(text).not.toContain('Notes:');
    expect(text).not.toContain('Advance settled via UPI');
    expect(text).not.toContain('Against #INV-88');
    expect(text).not.toContain('Customer Sign');
    expect(text).not.toContain('Auth Signatory');
  });

  it('12. ThermalPrintSheet supports custom buildBinary, onSystemPrint button, and shareEnabled: false', async () => {
    const customBytes = new Uint8Array([0x1b, 0x40, 0x4f, 0x4b, 0x0a]);
    const buildBinary = vi.fn().mockReturnValue(customBytes);
    const onSystemPrint = vi.fn();
    const printToBluetoothDevice = vi.fn().mockReturnValue('SUCCESS');
    const originalBridge = (window as any).AndroidBridge;

    (window as any).AndroidBridge = {
      checkBluetoothStatus: vi.fn().mockReturnValue('ENABLED'),
      getPairedPrinters: vi.fn().mockReturnValue(
        JSON.stringify([{ name: 'POS-80', address: '11:22:33:44:55:66' }])
      ),
      printToBluetoothDevice,
    };

    try {
      act(() => {
        root!.render(
          <ThermalPrintSheet
            title="Custom Slip"
            subtitle="SUB-1"
            buildText={(w) => `WIDTH=${w}`}
            buildBinary={buildBinary}
            fileNamePrefix="Custom-1"
            initialWidth={48}
            shareEnabled={false}
            printButtonTestId="custom-bt-print"
            systemPrintButtonTestId="custom-sys-print"
            onSystemPrint={onSystemPrint}
            onFallbackPrint={onSystemPrint}
            onClose={() => {}}
          />
        );
      });

      // shareEnabled: false hides share button
      expect(container!.querySelector('[data-testid="share-thermal-image"]')).toBeNull();

      // onSystemPrint renders System Print button and passes live width
      const sysBtn = container!.querySelector('[data-testid="custom-sys-print"]') as HTMLButtonElement;
      expect(sysBtn).not.toBeNull();
      act(() => {
        sysBtn.click();
      });
      expect(onSystemPrint).toHaveBeenCalledTimes(1);
      expect(onSystemPrint).toHaveBeenCalledWith(48);

      // Custom buildBinary is used for Bluetooth payload
      const btBtn = container!.querySelector('[data-testid="custom-bt-print"]') as HTMLButtonElement;
      await act(async () => {
        btBtn.click();
      });
      expect(buildBinary).toHaveBeenCalledTimes(1);
      expect(buildBinary).toHaveBeenCalledWith(48);
      const expectedBase64 = btoa(String.fromCharCode(...Array.from(customBytes)));
      expect(printToBluetoothDevice).toHaveBeenCalledWith('11:22:33:44:55:66', expectedBase64);
    } finally {
      if (originalBridge === undefined) {
        delete (window as any).AndroidBridge;
      } else {
        (window as any).AndroidBridge = originalBridge;
      }
    }
  });
});
