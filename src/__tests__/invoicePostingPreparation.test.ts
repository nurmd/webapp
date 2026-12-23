import { describe, it, expect } from 'vitest';
import { prepareInvoiceForPosting } from '../core/posting/invoicePostingPreparation.ts';
import type { Invoice } from '../models/invoice.ts';
import type { InventoryItem } from '../models/item.ts';
import type { BankAccount } from '../models/bankAccount.ts';

const baseBankAccounts: BankAccount[] = [
  {
    id: 'ACC_CASH',
    accountName: 'Cash-in-hand',
    accountType: 'CASH',
    openingBalance: 0,
    isDefault: false,
    createdAt: '2026-04-01T00:00:00.000Z',
    updatedAt: '2026-04-01T00:00:00.000Z',
  },
  {
    id: 'ACC_BANK_1',
    accountName: 'HDFC Current',
    accountType: 'BANK',
    openingBalance: 0,
    isDefault: true,
    createdAt: '2026-04-01T00:00:00.000Z',
    updatedAt: '2026-04-01T00:00:00.000Z',
  },
];

const catalogItems: InventoryItem[] = [
  {
    id: 'ITEM-1',
    name: 'Widget A',
    category: 'General',
    hsnSacCode: '8471',
    unit: 'PCS',
    salePrice: 100,
    purchasePrice: 60,
    gstRate: 18,
    currentStock: 50,
    minStockAlert: 5,
    createdAt: '2026-04-01T00:00:00.000Z',
    updatedAt: '2026-04-01T00:00:00.000Z',
  },
];

function makeInvoice(overrides: Partial<Invoice> = {}): Invoice {
  return {
    id: 'INV-1',
    invoiceNumber: 'INV-2026-001',
    date: '2026-05-10',
    invoiceType: 'B2CS',
    partyId: 'PARTY-1',
    partyName: 'Acme Customer',
    partyAddress: 'Pune, MH',
    partyStateCode: '27',
    placeOfSupplyStateCode: '27',
    isIntraState: true,
    items: [
      {
        itemId: 'ITEM-1',
        name: 'Widget A',
        hsnSacCode: '8471',
        unit: 'PCS',
        quantity: 2,
        unitPrice: 100,
        discountPercent: 0,
        discountAmount: 0,
        taxableAmount: 200,
        gstRate: 18,
        cgstAmount: 18,
        sgstAmount: 18,
        igstAmount: 0,
        cessAmount: 0,
        totalAmount: 236,
      },
    ],
    totalGrossAmount: 200,
    totalTaxableAmount: 200,
    totalCgst: 18,
    totalSgst: 18,
    totalIgst: 0,
    totalCess: 0,
    totalTax: 36,
    roundOff: 0,
    totalDiscount: 0,
    grandTotal: 236,
    amountInWords: 'Rupees Two Hundred Thirty Six Only',
    paidAmount: 236,
    balanceAmount: 0,
    paymentMode: 'CASH',
    paymentStatus: 'PAID',
    createdAt: '2026-05-10T10:00:00.000Z',
    updatedAt: '2026-05-10T10:00:00.000Z',
    ...overrides,
  };
}

describe('prepareInvoiceForPosting', () => {
  it('new sale: sets financialYear default, derives settlement, applies profit snapshot, and returns INVOICE_CREATE audit', () => {
    const input = makeInvoice({ financialYear: undefined, paidAmount: 100, balanceAmount: 136, paymentMode: 'UPI' });
    const snapshotBefore = JSON.stringify(input);

    const result = prepareInvoiceForPosting({
      invoice: input,
      existingInvoices: [],
      bankAccounts: baseBankAccounts,
      catalogItems,
    });

    expect(result.isNew).toBe(true);
    expect(result.previousInvoice).toBeNull();
    expect(result.preparedInvoice.financialYear).toBe('2026-27');
    expect(result.preparedInvoice.paymentStatus).toBe('PARTIAL');
    expect(result.preparedInvoice.paidAmount).toBe(100);
    expect(result.preparedInvoice.balanceAmount).toBe(136);
    expect(result.preparedInvoice.totalCogs).toBe(120);
    expect(result.preparedInvoice.grossProfit).toBe(80);
    expect(result.audit).toEqual({
      actionType: 'INVOICE_CREATE',
      summary: 'Created invoice #INV-2026-001 for Acme Customer',
    });
    expect(JSON.stringify(input)).toBe(snapshotBefore);
  });

  it('linked credit note: eligible parent sets PAID/CASH, clears splits and Split Payment note', () => {
    const parent = makeInvoice({ id: 'PARENT-1', invoiceNumber: 'INV-100', partyId: 'PARTY-1' });
    const cn = makeInvoice({
      id: 'CN-1',
      invoiceNumber: 'CN-001',
      invoiceType: 'CREDIT_NOTE',
      originalInvoiceId: 'PARENT-1',
      originalInvoiceNumber: 'INV-100',
      originalInvoiceDate: '2026-05-10',
      partyId: 'PARTY-1',
      paidAmount: 0,
      balanceAmount: 236,
      paymentMode: 'CREDIT',
      paymentStatus: 'UNPAID',
      paymentSplits: [{ id: 'split-credit', mode: 'CREDIT', amount: 236 }],
      notes: 'Split Payment — Cash ₹100, Credit ₹136',
    });

    const result = prepareInvoiceForPosting({
      invoice: cn,
      existingInvoices: [parent],
      bankAccounts: baseBankAccounts,
      catalogItems,
    });

    expect(result.preparedInvoice.originalInvoiceId).toBe('PARENT-1');
    expect(result.preparedInvoice.paymentStatus).toBe('PAID');
    expect(result.preparedInvoice.paymentMode).toBe('CASH');
    expect(result.preparedInvoice.paidAmount).toBe(236);
    expect(result.preparedInvoice.balanceAmount).toBe(0);
    expect(result.preparedInvoice.paymentSplits).toEqual([
      {
        id: 'split-1',
        mode: 'CASH',
        amount: 236,
        accountId: 'ACC_CASH',
        accountName: 'Cash-in-hand',
      },
    ]);
    expect(result.preparedInvoice.notes).toBeUndefined();
  });

  it('unlinked credit note: sets UNPAID/CREDIT with credit split', () => {
    const cn = makeInvoice({
      id: 'CN-2',
      invoiceNumber: 'CN-002',
      invoiceType: 'CREDIT_NOTE',
      originalInvoiceId: undefined,
      paidAmount: 236,
      balanceAmount: 0,
      paymentMode: 'CASH',
      paymentStatus: 'PAID',
    });

    const result = prepareInvoiceForPosting({
      invoice: cn,
      existingInvoices: [],
      bankAccounts: baseBankAccounts,
      catalogItems,
    });

    expect(result.preparedInvoice.paymentStatus).toBe('UNPAID');
    expect(result.preparedInvoice.paymentMode).toBe('CREDIT');
    expect(result.preparedInvoice.paidAmount).toBe(0);
    expect(result.preparedInvoice.balanceAmount).toBe(236);
    expect(result.preparedInvoice.paymentSplits).toEqual([
      { id: 'split-credit', mode: 'CREDIT', amount: 236 },
    ]);
  });

  it('mismatched-party credit note link is cleared and treated as unlinked', () => {
    const parent = makeInvoice({ id: 'PARENT-1', partyId: 'PARTY-OTHER', partyName: 'Other Party' });
    const cn = makeInvoice({
      id: 'CN-3',
      invoiceNumber: 'CN-003',
      invoiceType: 'CREDIT_NOTE',
      originalInvoiceId: 'PARENT-1',
      originalInvoiceNumber: 'INV-2026-001',
      originalInvoiceDate: '2026-05-10',
      partyId: 'PARTY-1',
    });

    const result = prepareInvoiceForPosting({
      invoice: cn,
      existingInvoices: [parent],
      bankAccounts: baseBankAccounts,
      catalogItems,
    });

    expect(result.preparedInvoice.originalInvoiceId).toBeUndefined();
    expect(result.preparedInvoice.originalInvoiceNumber).toBeUndefined();
    expect(result.preparedInvoice.originalInvoiceDate).toBeUndefined();
    expect(result.preparedInvoice.paymentStatus).toBe('UNPAID');
    expect(result.preparedInvoice.paymentMode).toBe('CREDIT');
  });

  it('edit: preserves previous profit snapshot for non-line changes and returns INVOICE_UPDATE audit', () => {
    const previous = makeInvoice({
      totalCogs: 99,
      grossProfit: 101,
      profitMarginPct: 50.5,
      items: [
        {
          ...makeInvoice().items[0],
          unitCost: 49.5,
          lineCogs: 99,
          lineProfit: 101,
        },
      ],
    });
    const edited = makeInvoice({
      notes: 'Updated note only',
    });

    const result = prepareInvoiceForPosting({
      invoice: edited,
      existingInvoices: [previous],
      bankAccounts: baseBankAccounts,
      catalogItems,
    });

    expect(result.isNew).toBe(false);
    expect(result.previousInvoice).toBe(previous);
    expect(result.preparedInvoice.totalCogs).toBe(99);
    expect(result.preparedInvoice.grossProfit).toBe(101);
    expect(result.audit).toEqual({
      actionType: 'INVOICE_UPDATE',
      summary: 'Updated invoice #INV-2026-001 for Acme Customer',
    });
  });

  it('cancel: returns INVOICE_CANCEL audit when transitioning from active to cancelled', () => {
    const previous = makeInvoice({ isCancelled: false });
    const cancelled = makeInvoice({ isCancelled: true });

    const result = prepareInvoiceForPosting({
      invoice: cancelled,
      existingInvoices: [previous],
      bankAccounts: baseBankAccounts,
      catalogItems,
    });

    expect(result.audit).toEqual({
      actionType: 'INVOICE_CANCEL',
      summary: 'Cancelled invoice #INV-2026-001 for Acme Customer',
    });
  });

  it('does not mutate the input invoice object', () => {
    const input = makeInvoice({ financialYear: undefined });
    const frozenClone = JSON.parse(JSON.stringify(input));

    prepareInvoiceForPosting({
      invoice: input,
      existingInvoices: [],
      bankAccounts: baseBankAccounts,
      catalogItems,
    });

    expect(input).toEqual(frozenClone);
  });
});
