// @vitest-environment node
// @vitest-environment node
// @vitest-environment node
// @vitest-environment node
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
  hasGeneratedSplitNote,
  stripGeneratedSplitNote,
} from '../core/accounting/paymentSplitUtils.ts';
import { threeWayMerge } from '../core/sync/threeWayMerge.ts';
import { createSalesInvoiceVoucher } from '../core/accounting/ledger.ts';
import { computePartyBalance } from '../core/accounting/partyBalance.ts';
import {
  CREDIT_INVOICE_STALE_TENDER_REPAIR_MARKER_KEY,
  CREDIT_INVOICE_STALE_TENDER_REPAIR_V1_MARKER_KEY,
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
    const suresh = makeParty('PTY-SURESH', 'Suresh');
    db.saveParty(suresh);

    // 1. Original CASH sale + VCH-SAL debiting ACC_CASH
    const cashInv = makeInvoice(suresh, {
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
      customerId: suresh.id,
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
    expect(vch.entries.find((e) => e.accountId === suresh.id)?.debit).toBe(450);
    expect(vch.entries.find((e) => e.accountId === 'ACC_SALES')?.credit).toBe(450);
    expect(db.recalculatePartyBalance(suresh.id)).toBe(450);
  });
});

describe('runCreditInvoiceStaleTenderRepair (Suresh & Rita fixtures)', () => {
  beforeEach(() => {
    testStorage.clear();
    inMemoryDocs.clear();
    db.clearMemoryCache();
    vi.restoreAllMocks();
  });

  it('repairs only stale-tender UNPAID credit invoices, moves Suresh 2525 -> 2975, rebooks VCH-SAL, leaves Rita CN split untouched, and is idempotent', () => {
    const suresh = makeParty('PTY-SURESH', 'Suresh');
    const rita = makeParty('PTY-RITA', 'Rita');
    db.saveParty(suresh);
    db.saveParty(rita);

    // Other legitimate unpaid bill for Suresh (2525)
    const sureshOther = makeInvoice(suresh, {
      id: 'INV-SURESH-OTHER',
      invoiceNumber: 'INV-SURESH-OTHER',
      grandTotal: 2525,
      paidAmount: 0,
      balanceAmount: 2525,
      paymentStatus: 'UNPAID',
      paymentMode: 'CREDIT',
      paymentSplits: [{ id: 'split-credit', mode: 'CREDIT', amount: 2525 }],
    });
    // Corrupted Suresh invoice INV-2627-2026-6264 (skip derivation to seed exact device record)
    const sureshBad = makeInvoice(suresh, {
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
      invoiceNumber: sureshBad.invoiceNumber,
      date: sureshBad.date,
      customerName: suresh.name,
      customerId: suresh.id,
      taxableAmount: 450,
      grandTotal: 450,
      isCashSale: true,
      paymentSplits: sureshBad.paymentSplits,
    });

    // Rita legitimate CREDIT_NOTE split invoice (must NOT be touched)
    const ritaInv = makeInvoice(rita, {
      id: 'INV-RITA-0037',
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
    const cancelledBad = makeInvoice(suresh, {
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

    db.saveInvoice(sureshOther, { skipSettlementDerivation: true, skipParentReconciliation: true });
    db.saveInvoice(sureshBad, { skipSettlementDerivation: true, skipParentReconciliation: true });
    db.saveInvoice(ritaInv, { skipSettlementDerivation: true, skipParentReconciliation: true });
    db.saveInvoice(cancelledBad, { skipSettlementDerivation: true, skipParentReconciliation: true });
    db.saveVoucher(badVoucher);

    // Before repair: Suresh erroneously shows 2525 because stale CASH split suppresses the 450
    expect(
      computePartyBalance(suresh, { invoices: db.getInvoices(), vouchers: db.getVouchers() }).net
    ).toBe(2525);

    const auditSpy = vi.spyOn(auditTrail, 'logEvent');
    const report1 = runCreditInvoiceStaleTenderRepair();

    expect(report1).toEqual({
      skipped: false,
      invoicesRepaired: 1,
      vouchersRebooked: 1,
      repairedInvoiceIds: ['INV-2627-2026-6264'],
      affectedPartyIds: ['PTY-SURESH'],
    });
    expect(auditSpy).toHaveBeenCalled();
    expect(testStorage.getItem(CREDIT_INVOICE_STALE_TENDER_REPAIR_MARKER_KEY)).toBeTruthy();

    // Repaired Suresh invoice
    const fixedInv = db.getInvoices().find((i) => i.id === 'INV-2627-2026-6264')!;
    expect(fixedInv.paymentMode).toBe('CREDIT');
    expect(fixedInv.paymentStatus).toBe('UNPAID');
    expect(fixedInv.paidAmount).toBe(0);
    expect(fixedInv.balanceAmount).toBe(450);
    expect(fixedInv.paymentSplits).toMatchObject([{ id: 'split-credit', mode: 'CREDIT', amount: 450 }]);
    expect(fixedInv.notes).toBe('');

    // Rebooked voucher debits Suresh 450, credits ACC_SALES 450, no ACC_CASH
    const fixedVch = db.getVouchers().find((v) => v.id === 'VCH-SAL-INV-2627-2026-6264')!;
    expect(fixedVch.entries.some((e) => e.accountId === 'ACC_CASH')).toBe(false);
    expect(fixedVch.entries.find((e) => e.accountId === suresh.id)?.debit).toBe(450);
    expect(fixedVch.entries.find((e) => e.accountId === 'ACC_SALES')?.credit).toBe(450);

    // Suresh balance moves 2525 -> 2975
    expect(db.getParties().find((p) => p.id === suresh.id)!.currentBalance).toBe(2975);
    expect(
      computePartyBalance(suresh, { invoices: db.getInvoices(), vouchers: db.getVouchers() }).net
    ).toBe(2975);

    // Rita CREDIT_NOTE split invoice untouched
    const ritaAfter = db.getInvoices().find((i) => i.id === 'INV-RITA-0037')!;
    expect(ritaAfter.paymentSplits).toMatchObject([{ id: 's-cn', mode: 'CREDIT_NOTE', amount: 300 }]);
    expect(ritaAfter.notes).toBe('CN link');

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

  it('v2 strips surviving generated split notes on already-credit invoices without touching splits, voucher, or balance', () => {
    const suresh = makeParty('PTY-SURESH', 'Suresh');
    db.saveParty(suresh);

    const priorTimestamp = '2026-12-20T10:56:18.564Z';
    const noteOnlyInv = makeInvoice(suresh, {
      id: 'INV-2627-2026-6264',
      invoiceNumber: 'INV-2627-2026-6264',
      date: '2026-10-10',
      grandTotal: 450,
      paidAmount: 0,
      balanceAmount: 450,
      paymentStatus: 'UNPAID',
      paymentMode: 'CREDIT',
      paymentSplits: [{ id: 'custom-credit-1', mode: 'CREDIT', amount: 450 }],
      notes: 'Split Payment — Cash ₹450',
      updatedAt: priorTimestamp,
    });

    const mixedNoteInv = makeInvoice(suresh, {
      id: 'INV-MIXED-NOTE',
      invoiceNumber: 'INV-MIXED-NOTE',
      date: '2026-10-11',
      grandTotal: 300,
      paidAmount: 0,
      balanceAmount: 300,
      paymentStatus: 'UNPAID',
      paymentMode: 'CREDIT',
      paymentSplits: [{ id: 'split-credit', mode: 'CREDIT', amount: 300 }],
      notes: 'Call before delivery | Split Payment — Cash ₹300',
      updatedAt: priorTimestamp,
    });

    const userNoteOnlyInv = makeInvoice(suresh, {
      id: 'INV-USER-NOTE',
      invoiceNumber: 'INV-USER-NOTE',
      date: '2026-10-12',
      grandTotal: 200,
      paidAmount: 0,
      balanceAmount: 200,
      paymentStatus: 'UNPAID',
      paymentMode: 'CREDIT',
      paymentSplits: [{ id: 'split-credit', mode: 'CREDIT', amount: 200 }],
      notes: '  Keep this user note  ',
      updatedAt: priorTimestamp,
    });

    const salesVoucher = createSalesInvoiceVoucher({
      id: 'VCH-SAL-INV-2627-2026-6264',
      invoiceNumber: noteOnlyInv.invoiceNumber,
      date: noteOnlyInv.date,
      customerName: suresh.name,
      customerId: suresh.id,
      taxableAmount: 450,
      grandTotal: 450,
      isCashSale: false,
      paymentSplits: noteOnlyInv.paymentSplits,
    });

    db.saveInvoice(noteOnlyInv, { skipSettlementDerivation: true, skipParentReconciliation: true });
    db.saveInvoice(mixedNoteInv, { skipSettlementDerivation: true, skipParentReconciliation: true });
    db.saveInvoice(userNoteOnlyInv, { skipSettlementDerivation: true, skipParentReconciliation: true });
    db.saveVoucher(salesVoucher);

    // Seed v1 marker to prove v1 alone does NOT block v2
    testStorage.setItem(CREDIT_INVOICE_STALE_TENDER_REPAIR_V1_MARKER_KEY, '2026-12-20T10:56:18.564Z');
    const balanceBefore = db.getParties().find((p) => p.id === suresh.id)!.currentBalance;
    const voucherBefore = JSON.stringify(db.getVouchers().find((v) => v.id === salesVoucher.id));

    expect(CREDIT_INVOICE_STALE_TENDER_REPAIR_MARKER_KEY).toBe(
      'gst_credit_invoice_stale_tender_repair_v2'
    );
    expect(hasGeneratedSplitNote('Split Payment — Cash ₹450')).toBe(true);
    expect(hasGeneratedSplitNote('  Keep this user note  ')).toBe(false);

    const report = runCreditInvoiceStaleTenderRepair();
    expect(report).toEqual({
      skipped: false,
      invoicesRepaired: 2,
      vouchersRebooked: 0,
      repairedInvoiceIds: ['INV-MIXED-NOTE', 'INV-2627-2026-6264'],
      affectedPartyIds: [],
    });

    const fixed1 = db.getInvoices().find((i) => i.id === 'INV-2627-2026-6264')!;
    expect(fixed1.notes).toBe('');
    expect(fixed1.paymentSplits).toMatchObject([{ id: 'custom-credit-1', mode: 'CREDIT', amount: 450 }]);
    expect(Date.parse(fixed1.updatedAt)).toBeGreaterThan(Date.parse(priorTimestamp));

    const fixed2 = db.getInvoices().find((i) => i.id === 'INV-MIXED-NOTE')!;
    expect(fixed2.notes).toBe('Call before delivery');
    expect(Date.parse(fixed2.updatedAt)).toBeGreaterThan(Date.parse(priorTimestamp));

    const untouched = db.getInvoices().find((i) => i.id === 'INV-USER-NOTE')!;
    expect(untouched.notes).toBe('  Keep this user note  ');
    expect(untouched.updatedAt).toBe(priorTimestamp);

    // Voucher and balance completely untouched
    expect(JSON.stringify(db.getVouchers().find((v) => v.id === salesVoucher.id))).toBe(voucherBefore);
    expect(db.getParties().find((p) => p.id === suresh.id)!.currentBalance).toBe(balanceBefore);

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

  it('still records the v2 marker when auditTrail.logEvent throws synchronously', () => {
    const suresh = makeParty('PTY-SURESH', 'Suresh');
    db.saveParty(suresh);
    const badInv = makeInvoice(suresh, {
      id: 'INV-AUDIT-THROW',
      invoiceNumber: 'INV-AUDIT-THROW',
      grandTotal: 450,
      paidAmount: 0,
      balanceAmount: 450,
      paymentStatus: 'UNPAID',
      paymentMode: 'CREDIT',
      paymentSplits: [{ id: 'split-credit', mode: 'CREDIT', amount: 450 }],
      notes: 'Split Payment — Cash ₹450',
    });
    db.saveInvoice(badInv, { skipSettlementDerivation: true, skipParentReconciliation: true });

    vi.spyOn(auditTrail, 'logEvent').mockImplementation(() => {
      throw new Error('audit sink unavailable');
    });

    const report = runCreditInvoiceStaleTenderRepair();
    expect(report.invoicesRepaired).toBe(1);
    expect(testStorage.getItem(CREDIT_INVOICE_STALE_TENDER_REPAIR_MARKER_KEY)).toBeTruthy();
    expect(db.getInvoices().find((i) => i.id === 'INV-AUDIT-THROW')!.notes).toBe('');

    // Does not re-run forever
    expect(runCreditInvoiceStaleTenderRepair().skipped).toBe(true);
  });

  it('threeWayMerge preserves repaired credit fields and never silently reintroduces stale split notes', () => {
    const oldDoc: Record<string, unknown> = {
      id: 'INV-2627-2026-6264',
      paymentMode: 'CASH',
      paymentStatus: 'PAID',
      paidAmount: 450,
      balanceAmount: 0,
      paymentSplits: [{ id: 's-cash', mode: 'CASH', amount: 450, accountId: 'ACC_CASH' }],
      notes: 'Split Payment — Cash ₹450',
      updatedAt: '2026-10-10T10:00:00.000Z',
    };
    const repairedLocalWithEmptyNote: Record<string, unknown> = {
      id: 'INV-2627-2026-6264',
      paymentMode: 'CREDIT',
      paymentStatus: 'UNPAID',
      paidAmount: 0,
      balanceAmount: 450,
      paymentSplits: [{ id: 'split-credit', mode: 'CREDIT', amount: 450 }],
      notes: '',
      updatedAt: '2026-12-20T11:40:00.000Z',
    };
    const repairedLocalWithoutNote: Record<string, unknown> = {
      id: 'INV-2627-2026-6264',
      paymentMode: 'CREDIT',
      paymentStatus: 'UNPAID',
      paidAmount: 0,
      balanceAmount: 450,
      paymentSplits: [{ id: 'split-credit', mode: 'CREDIT', amount: 450 }],
      updatedAt: '2026-12-20T11:40:00.000Z',
    };

    // Case 1: base = remote = old invoice, local = v2 repaired (notes: '')
    const res1 = threeWayMerge(oldDoc, repairedLocalWithEmptyNote, oldDoc);
    expect(res1.conflictingFields).toEqual([]);
    expect(res1.merged).not.toBeNull();
    expect(res1.merged!.paymentMode).toBe('CREDIT');
    expect(res1.merged!.paymentStatus).toBe('UNPAID');
    expect(res1.merged!.paidAmount).toBe(0);
    expect(res1.merged!.balanceAmount).toBe(450);
    expect(res1.merged!.paymentSplits).toEqual([{ id: 'split-credit', mode: 'CREDIT', amount: 450 }]);
    expect(res1.merged!.notes).toBe('');
    expect(res1.merged!.updatedAt).toBe('2026-12-20T11:40:00.000Z');

    // Case 2: base = remote = old invoice, local = repaired with notes omitted
    const res2 = threeWayMerge(oldDoc, repairedLocalWithoutNote, oldDoc);
    expect(res2.conflictingFields).toEqual([]);
    expect(res2.merged).not.toBeNull();
    expect(res2.merged!.notes).toBeUndefined();

    // Case 3: base lacked notes, remote added stale split note, local explicitly stripped to ''
    const baseNoNotes: Record<string, unknown> = { ...oldDoc };
    delete baseNoNotes.notes;
    const res3 = threeWayMerge(baseNoNotes, repairedLocalWithEmptyNote, oldDoc);
    expect(res3.merged).toBeNull();
    expect(res3.conflictingFields).toContain('notes');
  });
});
