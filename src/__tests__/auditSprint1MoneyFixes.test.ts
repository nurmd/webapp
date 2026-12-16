import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { computeCashBankSummary } from '../core/accounting/cashBankCalculator.ts';
import { computeCashFlowStatement } from '../core/accounting/cashFlowCalculator.ts';
import { aggregateGstr3b } from '../components/Reports/utils/reportAggregations.ts';
import { buildPartyPassbook, computePartyLiveBalance } from '../components/Parties/partyPassbook.ts';
import { BankAccount, CashBankTransaction } from '../models/bankAccount.ts';
import { Invoice } from '../models/invoice.ts';
import { PurchaseBill } from '../models/purchase.ts';
import { Voucher } from '../core/accounting/voucherTypes.ts';
import { Party } from '../models/party.ts';
import { CompanyProfile } from '../models/company.ts';
import { InventoryItem } from '../models/item.ts';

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

Object.defineProperty(globalThis, 'localStorage', {
  value: new TestStorage(),
  writable: true,
  configurable: true,
});

vi.mock('../services/pouchdb.ts', () => ({
  pouch: {
    putDoc: vi.fn().mockResolvedValue(undefined),
    putDocStrict: vi.fn().mockResolvedValue(undefined),
    deleteDoc: vi.fn().mockResolvedValue(undefined),
    deleteDocStrict: vi.fn().mockResolvedValue(undefined),
    getAllDocs: vi.fn().mockResolvedValue([]),
    getAllTombstones: vi.fn().mockResolvedValue([]),
    putTombstone: vi.fn().mockResolvedValue(undefined),
    deleteTombstone: vi.fn().mockResolvedValue(undefined),
    getSyncState: vi.fn().mockReturnValue({ status: 'idle' }),
    syncNow: vi.fn().mockResolvedValue(undefined),
    startSync: vi.fn(),
    migrateFromLocalStorage: vi.fn().mockResolvedValue(undefined),
    subscribeDataChange: vi.fn().mockReturnValue(() => {}),
    getStoredRemoteUrl: vi.fn().mockReturnValue(''),
    getActiveDbName: vi.fn().mockReturnValue('gst_billing_db'),
  },
}));

import { db } from '../services/db.ts';

const cashAccount: BankAccount = {
  id: 'ACC_CASH',
  accountName: 'Cash in Hand',
  accountType: 'CASH',
  openingBalance: 0,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

const bankAccount: BankAccount = {
  id: 'BANK_1',
  accountName: 'HDFC Bank',
  accountType: 'BANK',
  openingBalance: 0,
  isDefault: true,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

const sampleCompany: CompanyProfile = {
  id: 'COMP-1',
  businessName: 'Test Store',
  gstin: '27AABCU9603R1ZM',
  pan: 'AABCU9603R',
  stateCode: '27',
  address: 'Mumbai',
  pincode: '400001',
  phone: '9999999999',
  email: 'test@example.com',
  isGstEnabled: true,
};

function makeInvoice(overrides: Partial<Invoice> = {}): Invoice {
  return {
    id: 'inv-1',
    invoiceNumber: 'INV-001',
    invoiceType: 'B2CS',
    date: '2026-12-01',
    partyId: 'party-1',
    partyName: 'Alpha Customer',
    partyAddress: '',
    partyStateCode: '27',
    placeOfSupplyStateCode: '27',
    isIntraState: true,
    items: [],
    totalGrossAmount: 1000,
    totalDiscount: 0,
    totalTaxableAmount: 1000,
    totalCgst: 0,
    totalSgst: 0,
    totalIgst: 0,
    totalCess: 0,
    totalTax: 0,
    roundOff: 0,
    grandTotal: 1000,
    amountInWords: '',
    paymentMode: 'CASH',
    paymentStatus: 'PAID',
    paidAmount: 1000,
    balanceAmount: 0,
    createdAt: '2026-12-01T10:00:00Z',
    updatedAt: '2026-12-01T10:00:00Z',
    ...overrides,
  };
}

function makePurchase(overrides: Partial<PurchaseBill> = {}): PurchaseBill {
  return {
    id: 'pur-1',
    billNumber: 'PUR-001',
    purchaseType: 'BILL',
    date: '2026-12-01',
    supplierId: 'supp-1',
    supplierName: 'Beta Supplier',
    supplierAddress: '',
    supplierStateCode: '27',
    placeOfSupplyStateCode: '27',
    isIntraState: true,
    itcEligibility: 'ELIGIBLE_INPUTS',
    isRcm: false,
    items: [],
    totalGrossAmount: 800,
    totalDiscount: 0,
    totalTaxableAmount: 800,
    totalCgst: 0,
    totalSgst: 0,
    totalIgst: 0,
    totalCess: 0,
    totalTax: 0,
    roundOff: 0,
    grandTotal: 800,
    paymentMode: 'CASH',
    paymentStatus: 'PAID',
    paidAmount: 800,
    balanceAmount: 0,
    createdAt: '2026-12-01T10:00:00Z',
    updatedAt: '2026-12-01T10:00:00Z',
    ...overrides,
  };
}

describe('Sprint 1 Money Correctness Acceptance Suite (U1–U5)', () => {
  beforeEach(() => {
    localStorage.clear();
    db.clearMemoryCache();
    vi.clearAllMocks();
  });

  afterEach(() => {
    localStorage.clear();
    db.clearMemoryCache();
  });

  describe('U1 — computeCashBankSummary document filtering & return directions', () => {
    it.each([
      {
        label: 'Sale ₹1000 paid, isCancelled: true -> 0',
        invoices: [makeInvoice({ grandTotal: 1000, paidAmount: 1000, isCancelled: true })],
        purchases: [],
        expectedCash: 0,
      },
      {
        label: 'Linked CREDIT_NOTE ₹500 paid -> -500',
        invoices: [
          makeInvoice({
            id: 'cn-1',
            invoiceNumber: 'CN-001',
            invoiceType: 'CREDIT_NOTE',
            grandTotal: 500,
            paidAmount: 500,
            paymentMode: 'CASH',
            paymentSplits: [{ id: 'split-1', mode: 'CASH', amount: 500 }],
          }),
        ],
        purchases: [],
        expectedCash: -500,
      },
      {
        label: 'Purchase RETURN ₹300 paid -> +300',
        invoices: [],
        purchases: [
          makePurchase({
            id: 'pr-1',
            billNumber: 'DN-001',
            purchaseType: 'RETURN',
            noteType: 'D',
            grandTotal: 300,
            paidAmount: 300,
            paymentMode: 'CASH',
          }),
        ],
        expectedCash: 300,
      },
      {
        label: 'Purchase BILL ₹800 paid, isCancelled: true -> 0',
        invoices: [],
        purchases: [makePurchase({ grandTotal: 800, paidAmount: 800, isCancelled: true })],
        expectedCash: 0,
      },
      {
        label: 'ESTIMATE ₹400 with paidAmount -> 0',
        invoices: [
          makeInvoice({
            id: 'est-1',
            invoiceType: 'ESTIMATE',
            grandTotal: 400,
            paidAmount: 400,
          }),
        ],
        purchases: [],
        expectedCash: 0,
      },
    ])('$label', ({ invoices, purchases, expectedCash }) => {
      const summary = computeCashBankSummary({
        accounts: [cashAccount, bankAccount],
        invoices,
        purchases,
        expenses: [],
        vouchers: [],
        transactions: [],
      });
      expect(summary.accountBalances['ACC_CASH']).toBe(expectedCash);
    });
  });

  describe('U2 — computeCashFlowStatement double counting & contra', () => {
    it('does not double-count an invoice settled by an allocated receipt voucher, ignores contra, and ignores cancelled docs', () => {
      const inv = makeInvoice({ id: 'inv-cf-1', grandTotal: 1000, paidAmount: 1000, paymentMode: 'CASH' });
      const cancelledInv = makeInvoice({ id: 'inv-cf-canc', grandTotal: 700, paidAmount: 700, isCancelled: true });
      const receiptVoucher: Voucher = {
        id: 'v-rcpt-1',
        voucherNumber: 'REC-001',
        voucherType: 'RECEIPT',
        date: '2026-12-01',
        partyId: 'party-1',
        partyName: 'Alpha Customer',
        totalAmount: 1000,
        paymentAllocations: [
          {
            documentId: 'inv-cf-1',
            documentType: 'INVOICE',
            documentNumber: 'INV-001',
            amount: 1000,
          },
        ],
        entries: [
          { accountId: 'ACC_CASH', accountName: 'Cash in Hand', debit: 1000, credit: 0 },
          { accountId: 'party-1', accountName: 'Alpha Customer', debit: 0, credit: 1000 },
        ],
        narration: 'Receipt',
        createdAt: '2026-12-01T10:05:00Z',
      };
      const contraDeposit: CashBankTransaction = {
        id: 'cb-1',
        txnNumber: 'TXN-001',
        date: '2026-12-01',
        type: 'DEPOSIT',
        fromAccountId: 'ACC_CASH',
        toAccountId: 'BANK_1',
        amount: 500,
        description: 'Cash deposit to HDFC',
        createdAt: '2026-12-01T11:00:00Z',
      };

      const cf = computeCashFlowStatement({
        accounts: [cashAccount, bankAccount],
        invoices: [inv, cancelledInv],
        purchases: [],
        expenses: [],
        vouchers: [receiptVoucher],
        transactions: [contraDeposit],
      });

      expect(cf.operatingActivities.totalInflow).toBe(1000);
      expect(cf.totalInflows).toBe(1000);
      expect(cf.totalOutflows).toBe(0);
      expect(cf.netCashFlow).toBe(1000);
      expect(cf.investingActivities.items).toHaveLength(0);
    });
  });

  describe('U3 — Unallocated advance vouchers with upfront-paid POS invoices', () => {
    it('produces -500 in both recalculatePartyBalance and buildPartyPassbook for ₹1000 upfront invoice + ₹500 advance receipt (paymentAllocations: [])', () => {
      const party: Party = {
        id: 'cust-adv',
        name: 'Advance Customer',
        type: 'CUSTOMER',
        phone: '9000000000',
        stateCode: '27',
        billingAddress: '',
        currentBalance: 0,
        openingBalance: 0,
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-01T00:00:00Z',
      };

      const upfrontInvoice = makeInvoice({
        id: 'inv-upfront',
        invoiceNumber: 'POS-001',
        partyId: 'cust-adv',
        partyName: 'Advance Customer',
        grandTotal: 1000,
        paidAmount: 1000,
        balanceAmount: 0,
        paymentMode: 'CASH',
        paymentStatus: 'PAID',
      });

      const advanceVoucher: Voucher = {
        id: 'v-adv-500',
        voucherNumber: 'REC-ADV-1',
        voucherType: 'RECEIPT',
        date: '2026-12-02',
        partyId: 'cust-adv',
        partyName: 'Advance Customer',
        totalAmount: 500,
        paymentAllocations: [],
        allocationMode: 'UNALLOCATED',
        entries: [
          { accountId: 'ACC_CASH', accountName: 'Cash in Hand', debit: 500, credit: 0 },
          { accountId: 'cust-adv', accountName: 'Advance Customer', debit: 0, credit: 500 },
        ],
        narration: 'Advance deposit',
        createdAt: '2026-12-02T10:00:00Z',
      };

      db.saveParty(party);
      db.saveInvoice(upfrontInvoice);
      db.saveVoucher(advanceVoucher);

      const recalculated = db.recalculatePartyBalance('cust-adv');
      expect(recalculated).toBe(-500);

      db.syncAllPartyBalances();
      const syncedParty = db.getParties().find((p) => p.id === 'cust-adv');
      expect(syncedParty?.currentBalance).toBe(-500);

      const passbookBalance = computePartyLiveBalance(
        party,
        sampleCompany,
        [upfrontInvoice],
        [],
        [advanceVoucher]
      );
      expect(passbookBalance).toBe(-500);

      const passbook = buildPartyPassbook({
        party,
        company: sampleCompany,
        invoices: [upfrontInvoice],
        purchases: [],
        vouchers: [advanceVoucher],
      });
      expect(passbook[passbook.length - 1].runningBalance).toBe(-500);
    });
  });

  describe('U4 — aggregateGstr3b document filtering & purchase return ITC', () => {
    it('excludes ESTIMATE/SALES_ORDER/DELIVERY_CHALLAN from Table 3.1 and subtracts purchase RETURN tax from totalItc', () => {
      const est = makeInvoice({
        id: 'est-gstr',
        invoiceType: 'ESTIMATE',
        totalTaxableAmount: 1000,
        totalCgst: 90,
        totalSgst: 90,
        totalTax: 180,
        grandTotal: 1180,
      });
      const challan = makeInvoice({
        id: 'dc-gstr',
        invoiceType: 'DELIVERY_CHALLAN',
        totalTaxableAmount: 1000,
        totalCgst: 90,
        totalSgst: 90,
        totalTax: 180,
        grandTotal: 1180,
      });
      const purchaseBill = makePurchase({
        id: 'pur-gstr-1',
        purchaseType: 'BILL',
        totalTaxableAmount: 1000,
        totalCgst: 90,
        totalSgst: 90,
        totalTax: 180,
        grandTotal: 1180,
      });
      const purchaseReturn = makePurchase({
        id: 'pur-ret-1',
        purchaseType: 'RETURN',
        noteType: 'D',
        totalTaxableAmount: 500,
        totalCgst: 45,
        totalSgst: 45,
        totalTax: 90,
        grandTotal: 590,
      });
      const purchaseOrder = makePurchase({
        id: 'po-gstr-1',
        purchaseType: 'PO',
        totalTaxableAmount: 2000,
        totalCgst: 180,
        totalSgst: 180,
        totalTax: 360,
        grandTotal: 2360,
      });

      const gstr3b = aggregateGstr3b([est, challan], [purchaseBill, purchaseReturn, purchaseOrder], []);
      expect(gstr3b.outwardTaxable).toBe(0);
      expect(gstr3b.totalOutwardTax).toBe(0);
      expect(gstr3b.totalItc).toBe(90);
    });

    it('preserves negative signed net ITC on a return-only period (single purchase RETURN with ₹90 tax -> -90)', () => {
      const purchaseReturnOnly = makePurchase({
        id: 'pur-ret-only',
        purchaseType: 'RETURN',
        noteType: 'D',
        totalTaxableAmount: 500,
        totalCgst: 45,
        totalSgst: 45,
        totalTax: 90,
        grandTotal: 590,
      });

      const gstr3b = aggregateGstr3b([], [purchaseReturnOnly], []);
      expect(gstr3b.itcCgst).toBe(-45);
      expect(gstr3b.itcSgst).toBe(-45);
      expect(gstr3b.totalItc).toBe(-90);
    });
  });

  describe('U5 — saveInvoice & savePurchase cancellation stock transitions', () => {
    function makeItem(stock: number): InventoryItem {
      return {
        id: 'itm-stock-1',
        name: 'Test Stock Item',
        sku: 'TSI-1',
        hsnSacCode: '8539',
        category: 'General',
        unit: 'PCS',
        salePrice: 100,
        purchasePrice: 60,
        gstRate: 0,
        currentStock: stock,
        minStockAlert: 1,
        isActive: true,
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-01T00:00:00Z',
      };
    }

    it('restores stock on sale cancel, re-deducts on un-cancel, skips on create-cancelled, and reverses purchase return on cancel', () => {
      db.saveItem(makeItem(20));

      // Create cancelled sale -> stock stays 20
      const cancelledSale = makeInvoice({
        id: 'inv-canc-create',
        invoiceNumber: 'INV-CANC-1',
        isCancelled: true,
        items: [
          {
            itemId: 'itm-stock-1',
            name: 'Test Stock Item',
            hsnSacCode: '8539',
            unit: 'PCS',
            quantity: 5,
            unitPrice: 100,
            taxableAmount: 500,
            gstRate: 0,
            cgstAmount: 0,
            sgstAmount: 0,
            igstAmount: 0,
            cessAmount: 0,
            totalAmount: 500,
          },
        ],
      });
      db.saveInvoice(cancelledSale);
      expect(db.getItems().find((i) => i.id === 'itm-stock-1')?.currentStock).toBe(20);

      // Create active 5-unit sale -> stock becomes 15
      const activeSale = makeInvoice({
        id: 'inv-stock-1',
        invoiceNumber: 'INV-STOCK-1',
        isCancelled: false,
        items: cancelledSale.items,
      });
      db.saveInvoice(activeSale);
      expect(db.getItems().find((i) => i.id === 'itm-stock-1')?.currentStock).toBe(15);

      // Cancel 5-unit sale -> stock returns to 20
      db.saveInvoice({ ...activeSale, isCancelled: true });
      expect(db.getItems().find((i) => i.id === 'itm-stock-1')?.currentStock).toBe(20);

      // Un-cancel 5-unit sale -> stock deducted back to 15
      db.saveInvoice({ ...activeSale, isCancelled: false });
      expect(db.getItems().find((i) => i.id === 'itm-stock-1')?.currentStock).toBe(15);

      // Create 5-unit purchase return -> stock drops to 10
      const purReturn = makePurchase({
        id: 'pur-ret-stock',
        purchaseType: 'RETURN',
        noteType: 'D',
        items: [
          {
            itemId: 'itm-stock-1',
            name: 'Test Stock Item',
            hsnSacCode: '8539',
            unit: 'PCS',
            quantity: 5,
            unitPrice: 60,
            taxableAmount: 300,
            gstRate: 0,
            cgstAmount: 0,
            sgstAmount: 0,
            igstAmount: 0,
            cessAmount: 0,
            totalAmount: 300,
          },
        ],
      });
      db.savePurchase(purReturn);
      expect(db.getItems().find((i) => i.id === 'itm-stock-1')?.currentStock).toBe(10);

      // Cancel purchase return -> returned stock removed (restored back to 15)
      db.savePurchase({ ...purReturn, isCancelled: true });
      expect(db.getItems().find((i) => i.id === 'itm-stock-1')?.currentStock).toBe(15);
    });
  });
});
