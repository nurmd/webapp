import { describe, it, expect, beforeEach, vi } from 'vitest';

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

const { inMemoryDocs } = vi.hoisted(() => ({
  inMemoryDocs: new Map<string, Record<string, unknown>>(),
}));

vi.mock('../services/pouchdb.ts', () => ({
  pouch: {
    putDoc: vi.fn(async (type: string, doc: Record<string, unknown> & { id: string }) => {
      inMemoryDocs.set(`${type}:${doc.id}`, { ...doc, docType: type });
    }),
    deleteDoc: vi.fn(async (type: string, id: string) => {
      inMemoryDocs.delete(`${type}:${id}`);
    }),
    getAllDocs: vi.fn(async (type: string) => {
      const prefix = `${type}:`;
      return Array.from(inMemoryDocs.entries())
        .filter(([k]) => k.startsWith(prefix))
        .map(([, v]) => ({ ...v }));
    }),
    syncNow: vi.fn(async () => ({ ok: true })),
    subscribeState: vi.fn(() => () => {}),
    onDataChange: vi.fn(() => () => {}),
    notifyDataChange: vi.fn(),
    getState: vi.fn(() => ({ status: 'offline', remoteUrl: '', pendingChanges: 0 })),
    migrateFromLocalStorage: vi.fn(async () => {}),
  },
}));

import { db } from '../services/db.ts';
import { auditTrail } from '../services/auditTrail.ts';
import {
  derivePaymentSettlement,
  stripGeneratedSplitNote,
} from '../core/accounting/paymentSplitUtils.ts';
import { createSalesInvoiceVoucher } from '../core/accounting/ledger.ts';
import { computePartyBalance } from '../core/accounting/partyBalance.ts';
import {
  CREDIT_INVOICE_STALE_TENDER_REPAIR_MARKER_KEY,
  runCreditInvoiceStaleTenderRepair,
} from '../services/db/creditInvoiceStaleTenderRepair.ts';
import type { Party } from '../models/party.ts';
import type { Invoice } from '../models/invoice.ts';

function makeParty(id: string, name: string): Party {
  return {
    id,
    name,
    type: 'CUSTOMER',
    phone: '9999999999',
    billingAddress: 'Mumbai',
    stateCode: '27',
    openingBalance: 0,
    currentBalance: 0,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
  };
}

function makeInvoice(party: Party, overrides: Partial<Invoice>): Invoice {
  const grandTotal = overrides.grandTotal ?? 450;
  return {
    id: 'INV-BASE',
    invoiceNumber: 'INV-BASE',
    invoiceType: 'B2CS',
    date: '2026-10-10',
    partyId: party.id,
    partyName: party.name,
    partyAddress: 'Mumbai',
    partyStateCode: '27',
    placeOfSupplyStateCode: '27',
    isIntraState: true,
    items: [],
    totalGrossAmount: grandTotal,
    totalDiscount: 0,
    totalTaxableAmount: grandTotal,
    totalCgst: 0,
    totalSgst: 0,
    totalIgst: 0,
    totalCess: 0,
    totalTax: 0,
    roundOff: 0,
    grandTotal,
    amountInWords: '',
    paidAmount: 0,
    balanceAmount: grandTotal,
    paymentStatus: 'UNPAID',
    paymentMode: 'CREDIT',
    createdAt: '2026-10-10T10:00:00.000Z',
    updatedAt: '2026-10-10T10:00:00.000Z',
    ...overrides,
  };
}

describe('derivePaymentSettlement explicit Credit normalization', () => {
  it('clears stale CASH split and generated split note when paymentMode is CREDIT and UNPAID/0 paid', () => {
    const res = derivePaymentSettlement({
      grandTotal: 450,
      paymentMode: 'CREDIT',
      paymentStatus: 'UNPAID',
      paidAmount: 0,
      balanceAmount: 450,
      paymentSplits: [{ id: 's1', mode: 'CASH', amount: 450, accountId: 'ACC_CASH' }],
      notes: 'Split Payment — Cash ₹450',
    });

    expect(res).toEqual({
      paidAmount: 0,
      balanceAmount: 450,
      paymentStatus: 'UNPAID',
      paymentMode: 'CREDIT',
      paymentSplits: [{ id: 'split-credit', mode: 'CREDIT', amount: 450 }],
      notes: undefined,
    });
  });

  it('preserves user note text while stripping only the generated Split Payment segment', () => {
    expect(stripGeneratedSplitNote('Deliver tomorrow | Split Payment — Cash ₹450')).toBe(
      'Deliver tomorrow'
    );
    expect(stripGeneratedSplitNote('Split Payment — Cash ₹100, UPI ₹350')).toBeUndefined();
    expect(stripGeneratedSplitNote('Customer note only')).toBe('Customer note only');
  });

  it('keeps PAID, PARTIAL/SPLIT, and splits-only (non-CREDIT) documents unchanged', () => {
    const paid = derivePaymentSettlement({
      grandTotal: 450,
      paymentMode: 'CASH',
      paidAmount: 450,
      paymentStatus: 'PAID',
      paymentSplits: [{ id: 's1', mode: 'CASH', amount: 450, accountId: 'ACC_CASH' }],
    });
    expect(paid.paymentStatus).toBe('PAID');
    expect(paid.paymentMode).toBe('CASH');
    expect(paid.paidAmount).toBe(450);
    expect(paid.balanceAmount).toBe(0);

    const partial = derivePaymentSettlement({
      grandTotal: 450,
      paymentMode: 'SPLIT',
      paymentSplits: [
        { id: 's1', mode: 'CASH', amount: 100, accountId: 'ACC_CASH' },
        { id: 's2', mode: 'CREDIT', amount: 350 },
      ],
    });
    expect(partial.paymentStatus).toBe('PARTIAL');
    expect(partial.paymentMode).toBe('SPLIT');
    expect(partial.paidAmount).toBe(100);
    expect(partial.balanceAmount).toBe(350);

    const splitsOnly = derivePaymentSettlement({
      grandTotal: 450,
      paymentSplits: [{ id: 's1', mode: 'UPI', amount: 450 }],
    });
    expect(splitsOnly.paymentStatus).toBe('PAID');
    expect(splitsOnly.paymentMode).toBe('UPI');
    expect(splitsOnly.paidAmount).toBe(450);
  });
});

describe('CASH invoice edited to CREDIT rebooks VCH-SAL voucher to party receivable', () => {
  beforeEach(() => {
    testStorage.clear();
    inMemoryDocs.clear();
    db.clearMemoryCache();
    vi.restoreAllMocks();
  });

  it('normalizes invoice and replaces existing active VCH-SAL voucher without ACC_CASH debit or duplicates', () => {
    const subash = makeParty('PTY-SUBASH', 'Subash');
    db.saveParty(subash);

    // 1. Original CASH sale + VCH-SAL debiting ACC_CASH
    const cashInv = makeInvoice(subash, {
      id: 'INV-CASH-1',
      invoiceNumber: 'INV-2627-0001',
      grandTotal: 450,
      paidAmount: 450,
      balanceAmount: 0,
      paymentStatus: 'PAID',
      paymentMode: 'CASH',
      paymentSplits: [{ id: 's1', mode: 'CASH', amount: 450, accountId: 'ACC_CASH', accountName: 'Cash-in-hand' }],
    });
    db.saveInvoice(cashInv);
    const originalSalesVoucher = createSalesInvoiceVoucher({
      invoiceNumber: cashInv.invoiceNumber,
      date: cashInv.date,
      customerName: cashInv.partyName,
      customerId: subash.id,
      taxableAmount: 450,
      grandTotal: 450,
      isCashSale: true,
      paymentSplits: cashInv.paymentSplits,
    });
    db.saveVoucher(originalSalesVoucher);

    // 2. Edit to CREDIT carrying stale CASH split & generated split note
    db.saveInvoice({
      ...cashInv,
      paidAmount: 0,
      balanceAmount: 450,
      paymentStatus: 'UNPAID',
      paymentMode: 'CREDIT',
      notes: 'Split Payment — Cash ₹450',
      // stale CASH split deliberately left on incoming edit payload
      paymentSplits: [{ id: 's1', mode: 'CASH', amount: 450, accountId: 'ACC_CASH', accountName: 'Cash-in-hand' }],
    });

    const savedInvoice = db.getInvoices().find((i) => i.id === cashInv.id)!;
    expect(savedInvoice.paymentMode).toBe('CREDIT');
    expect(savedInvoice.paymentStatus).toBe('UNPAID');
    expect(savedInvoice.paidAmount).toBe(0);
    expect(savedInvoice.balanceAmount).toBe(450);
    expect(savedInvoice.paymentSplits).toMatchObject([{ id: 'split-credit', mode: 'CREDIT', amount: 450 }]);
    expect(savedInvoice.notes).toBeUndefined();

    // Mirror App.tsx handleSaveInvoice rebooking using savedInvoice
    const existingVoucher = db.getVouchers().find(
      (v) =>
        !v.isReversed &&
        !v.isCancelled &&
        v.voucherType === 'SALES' &&
        !v.voucherNumber.startsWith('VCH-REV-') &&
        (v.referenceNo === savedInvoice.invoiceNumber ||
          v.voucherNumber === `VCH-SAL-${savedInvoice.invoiceNumber}`)
    );
    expect(existingVoucher?.id).toBe(originalSalesVoucher.id);

    const rebooked = createSalesInvoiceVoucher({
      id: existingVoucher?.id,
      invoiceNumber: savedInvoice.invoiceNumber,
      date: savedInvoice.date,
      customerName: savedInvoice.partyName,
      customerId: savedInvoice.partyId || 'ACC_CASH',
      taxableAmount: savedInvoice.totalTaxableAmount,
      grandTotal: savedInvoice.grandTotal,
      isCashSale: savedInvoice.paymentMode === 'CASH',
      roundOff: savedInvoice.roundOff,
      paymentSplits: savedInvoice.paymentSplits,
    });
    db.saveVoucher(rebooked);

    const activeSalesVouchers = db
      .getVouchers()
      .filter(
        (v) =>
          !v.isReversed &&
          !v.isCancelled &&
          v.voucherType === 'SALES' &&
          v.referenceNo === savedInvoice.invoiceNumber
      );
    expect(activeSalesVouchers).toHaveLength(1);
    const vch = activeSalesVouchers[0];
    expect(vch.id).toBe(originalSalesVoucher.id);
    expect(vch.entries.some((e) => e.accountId === 'ACC_CASH')).toBe(false);
    expect(vch.entries.find((e) => e.accountId === subash.id)?.debit).toBe(450);
    expect(vch.entries.find((e) => e.accountId === 'ACC_SALES')?.credit).toBe(450);
    expect(db.recalculatePartyBalance(subash.id)).toBe(450);
  });
});

describe('runCreditInvoiceStaleTenderRepair (Subash & Raslia fixtures)', () => {
  beforeEach(() => {
    testStorage.clear();
    inMemoryDocs.clear();
    db.clearMemoryCache();
    vi.restoreAllMocks();
  });

  it('repairs only stale-tender UNPAID credit invoices, moves Subash 2525 -> 2975, rebooks VCH-SAL, leaves Raslia CN split untouched, and is idempotent', () => {
    const subash = makeParty('PTY-SUBASH', 'Subash');
    const raslia = makeParty('PTY-RASLIA', 'Raslia');
    db.saveParty(subash);
    db.saveParty(raslia);

    // Other legitimate unpaid bill for Subash (2525)
    const subashOther = makeInvoice(subash, {
      id: 'INV-SUBASH-OTHER',
      invoiceNumber: 'INV-SUBASH-OTHER',
      grandTotal: 2525,
      paidAmount: 0,
      balanceAmount: 2525,
      paymentStatus: 'UNPAID',
      paymentMode: 'CREDIT',
      paymentSplits: [{ id: 'split-credit', mode: 'CREDIT', amount: 2525 }],
    });
    // Corrupted Subash invoice INV-2627-2026-6264 (skip derivation to seed exact device record)
    const subashBad = makeInvoice(subash, {
      id: 'INV-2627-2026-6264',
      invoiceNumber: 'INV-2627-2026-6264',
      date: '2026-10-10',
      grandTotal: 450,
      paidAmount: 0,
      balanceAmount: 450,
      paymentStatus: 'UNPAID',
      paymentMode: 'CASH',
      paymentSplits: [{ id: 's-cash', mode: 'CASH', amount: 450, accountId: 'ACC_CASH', accountName: 'Cash-in-hand' }],
      notes: 'Split Payment — Cash ₹450',
    });
    // Stale VCH-SAL debiting ACC_CASH 450
    const badVoucher = createSalesInvoiceVoucher({
      id: 'VCH-SAL-INV-2627-2026-6264',
      invoiceNumber: subashBad.invoiceNumber,
      date: subashBad.date,
      customerName: subash.name,
      customerId: subash.id,
      taxableAmount: 450,
      grandTotal: 450,
      isCashSale: true,
      paymentSplits: subashBad.paymentSplits,
    });

    // Raslia legitimate CREDIT_NOTE split invoice (must NOT be touched)
    const rasliaInv = makeInvoice(raslia, {
      id: 'INV-RASLIA-0037',
      invoiceNumber: 'INV/26-27/0037',
      grandTotal: 800,
      paidAmount: 0,
      balanceAmount: 800,
      paymentStatus: 'UNPAID',
      paymentMode: 'SPLIT',
      paymentSplits: [{ id: 's-cn', mode: 'CREDIT_NOTE', amount: 300 }],
      notes: 'CN link',
    });

    // Cancelled invoice with stale CASH split (must NOT be touched)
    const cancelledBad = makeInvoice(subash, {
      id: 'INV-CANCELLED-BAD',
      invoiceNumber: 'INV-CANCELLED-BAD',
      isCancelled: true,
      grandTotal: 200,
      paidAmount: 0,
      balanceAmount: 200,
      paymentStatus: 'UNPAID',
      paymentMode: 'CASH',
      paymentSplits: [{ id: 'sc', mode: 'CASH', amount: 200, accountId: 'ACC_CASH' }],
    });

    db.saveInvoice(subashOther, { skipSettlementDerivation: true, skipParentReconciliation: true });
    db.saveInvoice(subashBad, { skipSettlementDerivation: true, skipParentReconciliation: true });
    db.saveInvoice(rasliaInv, { skipSettlementDerivation: true, skipParentReconciliation: true });
    db.saveInvoice(cancelledBad, { skipSettlementDerivation: true, skipParentReconciliation: true });
    db.saveVoucher(badVoucher);

    // Before repair: Subash erroneously shows 2525 because stale CASH split suppresses the 450
    expect(
      computePartyBalance(subash, { invoices: db.getInvoices(), vouchers: db.getVouchers() }).net
    ).toBe(2525);

    const auditSpy = vi.spyOn(auditTrail, 'logEvent');
    const report1 = runCreditInvoiceStaleTenderRepair();

    expect(report1).toEqual({
      skipped: false,
      invoicesRepaired: 1,
      vouchersRebooked: 1,
      repairedInvoiceIds: ['INV-2627-2026-6264'],
      affectedPartyIds: ['PTY-SUBASH'],
    });
    expect(auditSpy).toHaveBeenCalled();
    expect(testStorage.getItem(CREDIT_INVOICE_STALE_TENDER_REPAIR_MARKER_KEY)).toBeTruthy();

    // Repaired Subash invoice
    const fixedInv = db.getInvoices().find((i) => i.id === 'INV-2627-2026-6264')!;
    expect(fixedInv.paymentMode).toBe('CREDIT');
    expect(fixedInv.paymentStatus).toBe('UNPAID');
    expect(fixedInv.paidAmount).toBe(0);
    expect(fixedInv.balanceAmount).toBe(450);
    expect(fixedInv.paymentSplits).toMatchObject([{ id: 'split-credit', mode: 'CREDIT', amount: 450 }]);
    expect(fixedInv.notes).toBeUndefined();

    // Rebooked voucher debits Subash 450, credits ACC_SALES 450, no ACC_CASH
    const fixedVch = db.getVouchers().find((v) => v.id === 'VCH-SAL-INV-2627-2026-6264')!;
    expect(fixedVch.entries.some((e) => e.accountId === 'ACC_CASH')).toBe(false);
    expect(fixedVch.entries.find((e) => e.accountId === subash.id)?.debit).toBe(450);
    expect(fixedVch.entries.find((e) => e.accountId === 'ACC_SALES')?.credit).toBe(450);

    // Subash balance moves 2525 -> 2975
    expect(db.getParties().find((p) => p.id === subash.id)!.currentBalance).toBe(2975);
    expect(
      computePartyBalance(subash, { invoices: db.getInvoices(), vouchers: db.getVouchers() }).net
    ).toBe(2975);

    // Raslia CREDIT_NOTE split invoice untouched
    const rasliaAfter = db.getInvoices().find((i) => i.id === 'INV-RASLIA-0037')!;
    expect(rasliaAfter.paymentSplits).toMatchObject([{ id: 's-cn', mode: 'CREDIT_NOTE', amount: 300 }]);
    expect(rasliaAfter.notes).toBe('CN link');

    // Cancelled invoice untouched
    const cancelledAfter = db.getInvoices().find((i) => i.id === 'INV-CANCELLED-BAD')!;
    expect(cancelledAfter.paymentMode).toBe('CASH');

    // Second run is skipped (idempotent)
    const report2 = runCreditInvoiceStaleTenderRepair();
    expect(report2).toEqual({
      skipped: true,
      invoicesRepaired: 0,
      vouchersRebooked: 0,
      repairedInvoiceIds: [],
      affectedPartyIds: [],
    });
  });

  it('is a clean no-op when no invoices match', () => {
    const auditSpy = vi.spyOn(auditTrail, 'logEvent');
    const report = runCreditInvoiceStaleTenderRepair();
    expect(report).toEqual({
      skipped: false,
      invoicesRepaired: 0,
      vouchersRebooked: 0,
      repairedInvoiceIds: [],
      affectedPartyIds: [],
    });
    expect(auditSpy).not.toHaveBeenCalled();
  });
});
