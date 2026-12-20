import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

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

vi.mock('../services/pouchdb.ts', () => ({
  pouch: {
    putDoc: vi.fn(async () => {}),
    deleteDoc: vi.fn(async () => {}),
    getAllDocs: vi.fn(async () => []),
    syncNow: vi.fn(async () => ({ ok: true })),
    subscribeState: vi.fn(() => () => {}),
    onDataChange: vi.fn(() => () => {}),
    notifyDataChange: vi.fn(),
    getState: vi.fn(() => ({ status: 'offline', remoteUrl: '', pendingChanges: 0 })),
    migrateFromLocalStorage: vi.fn(async () => {}),
  },
}));

import { db } from '../services/db.ts';
import {
  runAllocationBalanceRepair,
  ALLOCATION_BALANCE_REPAIR_MARKER_KEY,
} from '../services/db/allocationBalanceRepair.ts';
import { auditTrail } from '../services/auditTrail.ts';
import type { Party } from '../models/party.ts';
import type { PurchaseBill } from '../models/purchase.ts';
import type { Voucher } from '../core/accounting/voucherTypes.ts';

function makeSupplier(id = 'SUP-1', name = 'Tara Hardware'): Party {
  return {
    id,
    name,
    type: 'SUPPLIER',
    phone: '9876543210',
    stateCode: '27',
    billingAddress: 'Kolkata',
    openingBalance: 0,
    currentBalance: 0,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
  };
}

function makeBill(overrides: Partial<PurchaseBill> & { id: string }): PurchaseBill {
  return {
    billNumber: overrides.id,
    date: '2026-11-01',
    supplierId: 'SUP-1',
    supplierName: 'Tara Hardware',
    supplierAddress: 'Kolkata',
    supplierStateCode: '27',
    placeOfSupplyStateCode: '27',
    isIntraState: true,
    itcEligibility: 'ELIGIBLE_INPUTS',
    isRcm: false,
    items: [],
    totalGrossAmount: 1000,
    totalTaxableAmount: 1000,
    totalCgst: 0,
    totalSgst: 0,
    totalIgst: 0,
    totalCess: 0,
    totalTax: 0,
    totalDiscount: 0,
    roundOff: 0,
    grandTotal: 1000,
    paymentMode: 'CREDIT',
    paymentStatus: 'UNPAID',
    paidAmount: 0,
    balanceAmount: 1000,
    createdAt: '2026-11-01T10:00:00.000Z',
    updatedAt: '2026-11-01T10:00:00.000Z',
    ...overrides,
  };
}

function makePaymentVoucher(overrides: Partial<Voucher> & { id: string }): Voucher {
  return {
    voucherNumber: `VCH-PYMT-${overrides.id}`,
    voucherType: 'PAYMENT',
    date: '2026-11-30',
    totalAmount: 400,
    narration: 'Payment to supplier',
    partyId: 'SUP-1',
    partyName: 'Tara Hardware',
    allocationMode: 'MANUAL',
    entries: [
      { accountId: 'SUP-1', accountName: 'Tara Hardware', debit: 400, credit: 0 },
      { accountId: 'ACC_BANK', accountName: 'Bank', debit: 0, credit: 400 },
    ],
    createdAt: '2026-11-30T10:00:00.000Z',
    ...overrides,
  };
}

describe('Allocation Balance Repair & Save Path', () => {
  beforeEach(() => {
    testStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('repairs a 1000 bill with a 400 allocation but paidAmount 0 to 400/600 PARTIAL, emits audit event, and updates party net by 400', () => {
    const sup = makeSupplier();
    const bill = makeBill({ id: 'PUR-1', grandTotal: 1000, paidAmount: 0, balanceAmount: 1000 });
    const vch = makePaymentVoucher({
      id: 'VCH-1',
      totalAmount: 400,
      paymentAllocations: [
        { documentType: 'PURCHASE', documentId: bill.id, documentNumber: bill.billNumber, amount: 400 },
      ],
    });

    db.saveParty(sup);
    db.savePurchase(bill, { skipSettlementDerivation: true });
    // Simulate corrupted/un-updated state where voucher was saved with skipDocumentUpdate
    db.savePaymentVoucher(vch, { skipDocumentUpdate: true });

    // Under the link-independent ledger formula, the active ₹400 payment voucher
    // is already reflected before repairing the stale bill's paidAmount/balanceAmount.
    const beforeNet = db.recalculatePartyBalance(sup.id);
    expect(beforeNet).toBe(-600);

    const auditSpy = vi.spyOn(auditTrail, 'logEvent');
    const report = runAllocationBalanceRepair();

    expect(report).toEqual({
      skipped: false,
      invoicesRepaired: 0,
      purchasesRepaired: 1,
      overAllocatedDocs: [],
    });

    const repairedBill = db.getPurchases().find((p) => p.id === bill.id)!;
    expect(repairedBill.paidAmount).toBe(400);
    expect(repairedBill.balanceAmount).toBe(600);
    expect(repairedBill.paymentStatus).toBe('PARTIAL');

    const afterNet = db.getParties().find((p) => p.id === sup.id)!.currentBalance;
    expect(afterNet).toBe(-600); // dropped payable by 400 (-1000 -> -600)
    expect(auditSpy).toHaveBeenCalled();
  });

  it('leaves already-consistent document untouched (same updatedAt) and skips deleted & OPENING-BALANCE-* allocations', () => {
    const sup = makeSupplier();
    const consistentBill = makeBill({
      id: 'PUR-OK',
      grandTotal: 1000,
      paidAmount: 500,
      balanceAmount: 500,
      paymentStatus: 'PARTIAL',
      updatedAt: '2026-11-05T12:00:00.000Z',
    });
    const vch = makePaymentVoucher({
      id: 'VCH-OK',
      totalAmount: 900,
      paymentAllocations: [
        { documentType: 'PURCHASE', documentId: consistentBill.id, documentNumber: consistentBill.billNumber, amount: 500 },
        { documentType: 'PURCHASE', documentId: 'PUR-DELETED', documentNumber: 'BILL-DEL', amount: 200 },
        { documentType: 'PURCHASE', documentId: `OPENING-BALANCE-${sup.id}`, documentNumber: 'Opening Balance', amount: 200 },
      ],
    });

    db.saveParty(sup);
    db.savePurchase(consistentBill, { skipSettlementDerivation: true });
    db.savePaymentVoucher(vch, { skipDocumentUpdate: true });

    const savePurchaseSpy = vi.spyOn(db, 'savePurchase');
    const report = runAllocationBalanceRepair();

    expect(report).toEqual({
      skipped: false,
      invoicesRepaired: 0,
      purchasesRepaired: 0,
      overAllocatedDocs: [],
    });
    expect(savePurchaseSpy).not.toHaveBeenCalled();
    expect(db.getPurchases().find((p) => p.id === consistentBill.id)!.updatedAt).toBe(
      '2026-11-05T12:00:00.000Z'
    );
  });

  it('clamps over-allocation to grandTotal with a warning and never produces a negative balance', () => {
    const sup = makeSupplier();
    const bill = makeBill({ id: 'PUR-OVER', grandTotal: 500, paidAmount: 0, balanceAmount: 500 });
    const vch = makePaymentVoucher({
      id: 'VCH-OVER',
      totalAmount: 700,
      paymentAllocations: [
        { documentType: 'PURCHASE', documentId: bill.id, documentNumber: bill.billNumber, amount: 700 },
      ],
    });

    db.saveParty(sup);
    db.savePurchase(bill, { skipSettlementDerivation: true });
    db.savePaymentVoucher(vch, { skipDocumentUpdate: true });

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const report = runAllocationBalanceRepair();

    expect(report.purchasesRepaired).toBe(1);
    expect(report.overAllocatedDocs).toContain(bill.id);
    expect(warnSpy).toHaveBeenCalled();

    const repaired = db.getPurchases().find((p) => p.id === bill.id)!;
    expect(repaired.paidAmount).toBe(500);
    expect(repaired.balanceAmount).toBe(0);
    expect(repaired.paymentStatus).toBe('PAID');
  });

  it('is idempotent on second run: marker prevents re-runs and makes zero changes', () => {
    const sup = makeSupplier();
    const bill = makeBill({ id: 'PUR-IDEM', grandTotal: 1000, paidAmount: 0, balanceAmount: 1000 });
    const vch = makePaymentVoucher({
      id: 'VCH-IDEM',
      totalAmount: 400,
      paymentAllocations: [
        { documentType: 'PURCHASE', documentId: bill.id, documentNumber: bill.billNumber, amount: 400 },
      ],
    });

    db.saveParty(sup);
    db.savePurchase(bill, { skipSettlementDerivation: true });
    db.savePaymentVoucher(vch, { skipDocumentUpdate: true });

    const r1 = runAllocationBalanceRepair();
    expect(r1.purchasesRepaired).toBe(1);
    expect(localStorage.getItem(ALLOCATION_BALANCE_REPAIR_MARKER_KEY)).toBeTruthy();

    const savePurchaseSpy = vi.spyOn(db, 'savePurchase');
    const r2 = runAllocationBalanceRepair();
    expect(r2).toEqual({
      skipped: true,
      invoicesRepaired: 0,
      purchasesRepaired: 0,
      overAllocatedDocs: [],
    });
    expect(savePurchaseSpy).not.toHaveBeenCalled();
  });

  it('normal savePaymentVoucher with an allocation updates the bill paidAmount, balanceAmount, and paymentStatus', () => {
    const sup = makeSupplier();
    const bill = makeBill({ id: 'PUR-SAVE', grandTotal: 1000, paidAmount: 0, balanceAmount: 1000 });
    const vch = makePaymentVoucher({
      id: 'VCH-SAVE',
      totalAmount: 400,
      paymentAllocations: [
        { documentType: 'PURCHASE', documentId: bill.id, documentNumber: bill.billNumber, amount: 400 },
      ],
    });

    db.saveParty(sup);
    db.savePurchase(bill, { skipSettlementDerivation: true });
    db.savePaymentVoucher(vch);

    const updated = db.getPurchases().find((p) => p.id === bill.id)!;
    expect(updated.paidAmount).toBe(400);
    expect(updated.balanceAmount).toBe(600);
    expect(updated.paymentStatus).toBe('PARTIAL');
  });

  it('Tara-shaped scenario: repairs 4 un-updated purchase allocations totaling 40,000 and aligns party net', () => {
    const sup = makeSupplier('SUP-TALUKDER', 'Tara Hardware');
    const b1 = makeBill({ id: 'PUR-T1', grandTotal: 50000, paidAmount: 0, balanceAmount: 50000 });
    const b2 = makeBill({ id: 'PUR-T2', grandTotal: 30000, paidAmount: 0, balanceAmount: 30000 });
    const b3 = makeBill({ id: 'PUR-T3', grandTotal: 20000, paidAmount: 0, balanceAmount: 20000 });
    const b4 = makeBill({ id: 'PUR-T4', grandTotal: 54519, paidAmount: 0, balanceAmount: 54519 });

    const vch = makePaymentVoucher({
      id: 'VCH-PYMT-PYMT-973953',
      voucherNumber: 'VCH-PYMT-PYMT-973953',
      totalAmount: 40000,
      partyId: sup.id,
      partyName: sup.name,
      paymentAllocations: [
        { documentType: 'PURCHASE', documentId: b1.id, documentNumber: b1.billNumber, amount: 17747 },
        { documentType: 'PURCHASE', documentId: b2.id, documentNumber: b2.billNumber, amount: 8940 },
        { documentType: 'PURCHASE', documentId: b3.id, documentNumber: b3.billNumber, amount: 4100 },
        { documentType: 'PURCHASE', documentId: b4.id, documentNumber: b4.billNumber, amount: 9213 },
      ],
    });

    db.saveParty(sup);
    [b1, b2, b3, b4].forEach((b) => db.savePurchase(b, { skipSettlementDerivation: true }));
    db.savePaymentVoucher(vch, { skipDocumentUpdate: true });

    // Under the link-independent ledger formula, Tara's active ₹40,000 payment voucher
    // is already reflected before repairing the 4 stale bills' paidAmount/balanceAmount.
    const beforeNet = db.recalculatePartyBalance(sup.id);
    expect(beforeNet).toBe(-114519);

    const report = runAllocationBalanceRepair();
    expect(report.purchasesRepaired).toBe(4);

    const afterNet = db.getParties().find((p) => p.id === sup.id)!.currentBalance;
    expect(afterNet).toBe(-114519);
  });
});
