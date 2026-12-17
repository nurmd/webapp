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
import { computePartyBalance } from '../core/accounting/partyBalance.ts';
import { computePartyLiveBalance } from '../components/Parties/partyPassbook.ts';
import { getPartyTotalBalanceDue } from '../core/utils/upiAndShare.ts';
import {
  computeWalkInVirtualBalance,
  createWalkInCustomer,
  SYSTEM_WALK_IN_PARTY_ID,
} from '../core/utils/systemParties.ts';
import type { Party } from '../models/party.ts';
import type { Invoice } from '../models/invoice.ts';
import type { PurchaseBill } from '../models/purchase.ts';
import type { Voucher } from '../core/accounting/voucherTypes.ts';

function makeParty(overrides: Partial<Party> & { id: string; name: string; type: Party['type'] }): Party {
  return {
    phone: '9876543210',
    stateCode: '27',
    billingAddress: 'Mumbai',
    openingBalance: 0,
    currentBalance: 0,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeInvoice(overrides: Partial<Invoice> & { id: string }): Invoice {
  return {
    invoiceNumber: overrides.id,
    invoiceType: 'B2CS',
    date: '2026-10-10',
    partyName: 'Customer',
    partyAddress: 'Mumbai',
    partyStateCode: '27',
    placeOfSupplyStateCode: '27',
    isIntraState: true,
    items: [],
    totalGrossAmount: 0,
    totalDiscount: 0,
    totalTaxableAmount: 0,
    totalCgst: 0,
    totalSgst: 0,
    totalIgst: 0,
    totalCess: 0,
    totalTax: 0,
    roundOff: 0,
    grandTotal: 0,
    amountInWords: 'Zero',
    paymentMode: 'CREDIT',
    paymentStatus: 'UNPAID',
    paidAmount: 0,
    balanceAmount: 0,
    createdAt: '2026-10-10T10:00:00.000Z',
    updatedAt: '2026-10-10T10:00:00.000Z',
    ...overrides,
  };
}

function makePurchase(overrides: Partial<PurchaseBill> & { id: string }): PurchaseBill {
  return {
    billNumber: overrides.id,
    date: '2026-10-10',
    supplierId: 'SUP-1',
    supplierName: 'Supplier',
    supplierAddress: 'Mumbai',
    supplierStateCode: '27',
    placeOfSupplyStateCode: '27',
    isIntraState: true,
    itcEligibility: 'ELIGIBLE_INPUTS',
    isRcm: false,
    items: [],
    totalGrossAmount: 0,
    totalTaxableAmount: 0,
    totalCgst: 0,
    totalSgst: 0,
    totalIgst: 0,
    totalCess: 0,
    totalTax: 0,
    totalDiscount: 0,
    roundOff: 0,
    grandTotal: 0,
    paymentMode: 'CREDIT',
    paymentStatus: 'UNPAID',
    paidAmount: 0,
    balanceAmount: 0,
    createdAt: '2026-10-10T10:00:00.000Z',
    updatedAt: '2026-10-10T10:00:00.000Z',
    ...overrides,
  };
}

describe('Party Balance Unification Parity Matrix', () => {
  beforeEach(() => {
    testStorage.clear();
  });

  it('returns identical balance across all entry points for Abu Imran-shaped customer, Walk-in, Supplier, and Advance customer', () => {
    // 1. Abu Imran-shaped customer: opening 1000, paid split invoice 5520 + same-day unallocated receipt 5520, unpaid invoice 2000
    const abu = makeParty({
      id: 'PTY-ABU',
      name: 'Abu Imran',
      type: 'CUSTOMER',
      openingBalance: 1000,
      openingBalanceType: 'TO_RECEIVE',
    });
    const abuPaidInv = makeInvoice({
      id: 'INV-ABU-1',
      partyId: abu.id,
      partyName: abu.name,
      date: '2026-10-12',
      grandTotal: 5520,
      paidAmount: 5520,
      balanceAmount: 0,
      paymentStatus: 'PAID',
      paymentMode: 'SPLIT',
      paymentSplits: [
        { id: 's1', mode: 'CASH', amount: 2000, accountId: 'ACC_CASH' },
        { id: 's2', mode: 'UPI', amount: 3520, accountId: 'ACC_BANK' },
      ],
    });
    const abuRcpt = {
      id: 'VCH-ABU-1',
      voucherNumber: 'VCH-RCPT-ABU-1',
      voucherType: 'RECEIPT',
      date: '2026-10-12',
      totalAmount: 5520,
      narration: 'Same day receipt',
      partyId: abu.id,
      partyName: abu.name,
      entries: [
        { accountId: 'ACC_BANK', accountName: 'Bank', debit: 5520, credit: 0 },
        { accountId: abu.id, accountName: abu.name, debit: 0, credit: 5520 },
      ],
      createdAt: '2026-10-12T10:00:00.000Z',
    } as Voucher;
    const abuUnpaidInv = makeInvoice({
      id: 'INV-ABU-2',
      partyId: abu.id,
      partyName: abu.name,
      date: '2026-10-14',
      grandTotal: 2000,
      paidAmount: 0,
      balanceAmount: 2000,
      paymentStatus: 'UNPAID',
    });

    // 2. Walk-in-shaped customer
    const walkIn = createWalkInCustomer('27', 0);
    const walkInInv1 = makeInvoice({
      id: 'INV-WI-1',
      partyId: SYSTEM_WALK_IN_PARTY_ID,
      partyName: 'Walk-in Customer',
      grandTotal: 500,
      balanceAmount: 500,
      paymentStatus: 'UNPAID',
    });
    const walkInInv2 = makeInvoice({
      id: 'INV-WI-2',
      partyName: 'Walk-in Retail Customer',
      grandTotal: 300,
      balanceAmount: 300,
      paymentStatus: 'UNPAID',
    });

    // 3. Supplier: opening 500 TO_PAY (-500), unpaid purchase 1200 (-1200), debit note 200 (+200), advance payment 300 (+300) => net -1200
    const supplier = makeParty({
      id: 'PTY-SUP',
      name: 'Apex Distributors',
      type: 'SUPPLIER',
      openingBalance: 500,
      openingBalanceType: 'TO_PAY',
    });
    const supPur = makePurchase({
      id: 'PUR-SUP-1',
      supplierId: supplier.id,
      supplierName: supplier.name,
      grandTotal: 1200,
      balanceAmount: 1200,
      paymentStatus: 'UNPAID',
    });
    const supReturn = makePurchase({
      id: 'PUR-SUP-RET',
      purchaseType: 'RETURN',
      noteType: 'D',
      supplierId: supplier.id,
      supplierName: supplier.name,
      grandTotal: 200,
      balanceAmount: 200,
      paymentStatus: 'UNPAID',
    });
    const supAdvance = {
      id: 'VCH-SUP-ADV',
      voucherNumber: 'VCH-PAY-SUP-1',
      voucherType: 'PAYMENT',
      date: '2026-10-15',
      totalAmount: 300,
      narration: 'Advance to supplier',
      partyId: supplier.id,
      partyName: supplier.name,
      allocationMode: 'UNALLOCATED',
      entries: [
        { accountId: supplier.id, accountName: supplier.name, debit: 300, credit: 0 },
        { accountId: 'ACC_CASH', accountName: 'Cash', debit: 0, credit: 300 },
      ],
      createdAt: '2026-10-15T10:00:00.000Z',
    } as Voucher;

    // 4. Customer with pure advance (UNALLOCATED receipt 1500, unpaid invoice 400 => net -1100)
    const advCust = makeParty({
      id: 'PTY-ADV',
      name: 'Advance Customer',
      type: 'CUSTOMER',
    });
    const advCustInv = makeInvoice({
      id: 'INV-ADV-1',
      partyId: advCust.id,
      partyName: advCust.name,
      grandTotal: 400,
      balanceAmount: 400,
    });
    const advCustRcpt = {
      id: 'VCH-ADV-1',
      voucherNumber: 'VCH-RCPT-ADV-1',
      voucherType: 'RECEIPT',
      date: '2026-10-16',
      totalAmount: 1500,
      narration: 'Advance receipt',
      partyId: advCust.id,
      partyName: advCust.name,
      allocationMode: 'UNALLOCATED',
      entries: [
        { accountId: 'ACC_CASH', accountName: 'Cash', debit: 1500, credit: 0 },
        { accountId: advCust.id, accountName: advCust.name, debit: 0, credit: 1500 },
      ],
      createdAt: '2026-10-16T10:00:00.000Z',
    } as Voucher;

    // Persist all into db
    [abu, walkIn, supplier, advCust].forEach((p) => db.saveParty(p));
    [abuPaidInv, abuUnpaidInv, walkInInv1, walkInInv2, advCustInv].forEach((i) =>
      db.saveInvoice(i, { skipSettlementDerivation: true, skipParentReconciliation: true })
    );
    [supPur, supReturn].forEach((p) => db.savePurchase(p, { skipSettlementDerivation: true }));
    [abuRcpt, supAdvance, advCustRcpt].forEach((v) => db.saveVoucher(v));

    const allInvoices = db.getInvoices();
    const allPurchases = db.getPurchases();
    const allVouchers = db.getVouchers();

    // Parity assertions for Abu Imran, Supplier, Advance Customer
    for (const [party, expectedNet, expectedDue] of [
      [abu, 3000, 3000],
      [supplier, -1200, 1200],
      [advCust, -1100, 0],
    ] as const) {
      const engine = computePartyBalance(party, {
        invoices: allInvoices,
        purchases: allPurchases,
        vouchers: allVouchers,
      });
      const recalced = db.recalculatePartyBalance(party.id);
      const livePassbook = computePartyLiveBalance(party, undefined, allInvoices, allPurchases, allVouchers);
      const due = getPartyTotalBalanceDue(party, {
        invoices: allInvoices,
        purchases: allPurchases,
        vouchers: allVouchers,
      });

      expect(engine.net).toBe(expectedNet);
      expect(recalced).toBe(expectedNet);
      expect(livePassbook).toBe(expectedNet);
      expect(due).toBe(expectedDue);
    }

    // Walk-in parity: computeWalkInVirtualBalance === 800
    expect(computeWalkInVirtualBalance([walkInInv1, walkInInv2])).toBe(800);

    // syncAllPartyBalances matches recalculatePartyBalance
    db.syncAllPartyBalances();
    expect(db.getParties().find((p) => p.id === abu.id)?.currentBalance).toBe(3000);
    expect(db.getParties().find((p) => p.id === supplier.id)?.currentBalance).toBe(-1200);
    expect(db.getParties().find((p) => p.id === advCust.id)?.currentBalance).toBe(-1100);
  });
});
