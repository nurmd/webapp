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
import { computePartyBalance } from '../core/accounting/partyBalance.ts';
import { buildPartyPassbook } from '../components/Parties/partyPassbook.ts';
import type { Party } from '../models/party.ts';
import type { Invoice } from '../models/invoice.ts';
import type { PurchaseBill } from '../models/purchase.ts';
import type { Voucher } from '../core/accounting/voucherTypes.ts';

function makeParty(overrides: Partial<Party> = {}): Party {
  return {
    id: 'PTY-1',
    name: 'Test Party',
    type: 'CUSTOMER',
    phone: '9999999999',
    billingAddress: 'Mumbai',
    stateCode: '27',
    openingBalance: 0,
    currentBalance: 0,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeInvoice(overrides: Partial<Invoice> = {}): Invoice {
  const grandTotal = overrides.grandTotal ?? 1000;
  const paidAmount = overrides.paidAmount ?? 0;
  const balanceAmount = overrides.balanceAmount ?? Math.max(0, grandTotal - paidAmount);
  return {
    id: 'INV-1',
    invoiceNumber: 'INV-001',
    invoiceType: 'B2B',
    date: '2026-11-01',
    partyId: 'PTY-1',
    partyName: 'Test Party',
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
    paidAmount,
    balanceAmount,
    paymentStatus: balanceAmount <= 0 ? 'PAID' : paidAmount > 0 ? 'PARTIAL' : 'UNPAID',
    paymentMode: paidAmount > 0 ? 'CASH' : 'CREDIT',
    createdAt: '2026-11-01T10:00:00.000Z',
    updatedAt: '2026-11-01T10:00:00.000Z',
    ...overrides,
  };
}

function makePurchase(overrides: Partial<PurchaseBill> = {}): PurchaseBill {
  const grandTotal = overrides.grandTotal ?? 1000;
  const paidAmount = overrides.paidAmount ?? 0;
  const balanceAmount = overrides.balanceAmount ?? Math.max(0, grandTotal - paidAmount);
  return {
    id: 'PUR-1',
    billNumber: 'BILL-001',
    purchaseType: 'BILL',
    date: '2026-11-01',
    supplierId: 'PTY-1',
    supplierName: 'Test Party',
    supplierAddress: 'Mumbai',
    supplierStateCode: '27',
    placeOfSupplyStateCode: '27',
    isIntraState: true,
    items: [],
    itcEligibility: 'ALL_OTHER_ITC',
    isRcm: false,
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
    paidAmount,
    balanceAmount,
    paymentStatus: balanceAmount <= 0 ? 'PAID' : paidAmount > 0 ? 'PARTIAL' : 'UNPAID',
    paymentMode: paidAmount > 0 ? 'CASH' : 'CREDIT',
    createdAt: '2026-11-01T10:00:00.000Z',
    updatedAt: '2026-11-01T10:00:00.000Z',
    ...overrides,
  };
}

function makeReceiptVoucher(party: Party, overrides: Partial<Voucher> = {}): Voucher {
  const totalAmount = overrides.totalAmount ?? 400;
  return {
    id: 'VCH-R1',
    voucherNumber: 'RCPT-001',
    voucherType: 'RECEIPT',
    date: '2026-11-02',
    narration: 'Receipt',
    totalAmount,
    partyId: party.id,
    partyName: party.name,
    entries: [
      { accountId: 'ACC_CASH', accountName: 'Cash', debit: totalAmount, credit: 0 },
      { accountId: party.id, accountName: party.name, debit: 0, credit: totalAmount },
    ],
    paymentAllocations: [],
    createdAt: '2026-11-02T10:00:00.000Z',
    ...overrides,
  };
}

function makePaymentVoucher(party: Party, overrides: Partial<Voucher> = {}): Voucher {
  const totalAmount = overrides.totalAmount ?? 400;
  return {
    id: 'VCH-P1',
    voucherNumber: 'PAY-001',
    voucherType: 'PAYMENT',
    date: '2026-11-02',
    narration: 'Payment',
    totalAmount,
    partyId: party.id,
    partyName: party.name,
    entries: [
      { accountId: party.id, accountName: party.name, debit: totalAmount, credit: 0 },
      { accountId: 'ACC_CASH', accountName: 'Cash', debit: 0, credit: totalAmount },
    ],
    paymentAllocations: [],
    createdAt: '2026-11-02T10:00:00.000Z',
    ...overrides,
  };
}

interface Snapshot {
  net: number;
  passbookFinal: number;
  recalced: number;
}

interface ScenarioState {
  party: Party;
  invoices?: Invoice[];
  purchases?: PurchaseBill[];
  vouchers?: Voucher[];
}

function evaluateScenario(state: ScenarioState): Snapshot {
  testStorage.clear();
  inMemoryDocs.clear();
  db.clearMemoryCache();

  const invoices = state.invoices ?? [];
  const purchases = state.purchases ?? [];
  const vouchers = state.vouchers ?? [];

  const net = computePartyBalance(state.party, { invoices, purchases, vouchers }).net;
  const passbook = buildPartyPassbook({ party: state.party, invoices, purchases, vouchers });
  const passbookFinal = passbook.length > 0 ? passbook[passbook.length - 1].runningBalance : 0;

  db.saveParty({ ...state.party });
  for (const inv of invoices) {
    db.saveInvoice({ ...inv }, { skipSettlementDerivation: true, skipParentReconciliation: true });
  }
  for (const pur of purchases) {
    db.savePurchase({ ...pur }, { skipSettlementDerivation: true });
  }
  for (const vch of vouchers) {
    db.savePaymentVoucher({ ...vch }, { skipDocumentUpdate: true });
  }
  const recalced = db.recalculatePartyBalance(state.party.id);

  return { net, passbookFinal, recalced };
}

function assertLinkedEqualsUnlinked(
  linked: ScenarioState,
  unlinkedVariants: Array<{ label: string; state: ScenarioState }>,
  expected: number
): void {
  const a = evaluateScenario(linked);
  expect(a.net, 'linked computePartyBalance.net').toBe(expected);
  expect(a.passbookFinal, 'linked passbook final runningBalance').toBe(expected);
  expect(a.recalced, 'linked recalculatePartyBalance').toBe(expected);

  for (const variant of unlinkedVariants) {
    const b = evaluateScenario(variant.state);
    expect(b.net, `${variant.label} computePartyBalance.net`).toBe(a.net);
    expect(b.passbookFinal, `${variant.label} passbook final runningBalance`).toBe(a.passbookFinal);
    expect(b.recalced, `${variant.label} recalculatePartyBalance`).toBe(a.recalced);
  }
}

describe('Party balance link independence invariant', () => {
  beforeEach(() => {
    testStorage.clear();
    inMemoryDocs.clear();
    db.clearMemoryCache();
  });

  it('basic: supplier bill 1000 + payment 400 gives -600 whether linked or unlinked', () => {
    const supplier = makeParty({ id: 'SUP-BASIC', name: 'Basic Supplier', type: 'SUPPLIER' });

    const linked: ScenarioState = {
      party: supplier,
      purchases: [
        makePurchase({
          id: 'PUR-1',
          supplierId: supplier.id,
          supplierName: supplier.name,
          grandTotal: 1000,
          paidAmount: 400,
          balanceAmount: 600,
          paymentStatus: 'PARTIAL',
          paymentMode: 'CASH',
        }),
      ],
      vouchers: [
        makePaymentVoucher(supplier, {
          totalAmount: 400,
          allocationMode: 'MANUAL',
          paymentAllocations: [
            { documentType: 'PURCHASE', documentId: 'PUR-1', documentNumber: 'BILL-001', amount: 400 },
          ],
        }),
      ],
    };

    const unlinkedBill = makePurchase({
      id: 'PUR-1',
      supplierId: supplier.id,
      supplierName: supplier.name,
      grandTotal: 1000,
      paidAmount: 0,
      balanceAmount: 1000,
    });

    assertLinkedEqualsUnlinked(
      linked,
      [
        {
          label: 'unlinked(UNALLOCATED)',
          state: {
            party: supplier,
            purchases: [unlinkedBill],
            vouchers: [makePaymentVoucher(supplier, { totalAmount: 400, allocationMode: 'UNALLOCATED' })],
          },
        },
        {
          label: 'unlinked(undefined)',
          state: {
            party: supplier,
            purchases: [unlinkedBill],
            vouchers: [makePaymentVoucher(supplier, { totalAmount: 400 })],
          },
        },
      ],
      -600
    );
  });

  it('basic: customer invoice 1000 + receipt 400 gives +600 whether linked or unlinked', () => {
    const customer = makeParty({ id: 'CUST-BASIC', name: 'Basic Customer', type: 'CUSTOMER' });

    const linked: ScenarioState = {
      party: customer,
      invoices: [
        makeInvoice({
          id: 'INV-1',
          partyId: customer.id,
          partyName: customer.name,
          grandTotal: 1000,
          paidAmount: 400,
          balanceAmount: 600,
          paymentStatus: 'PARTIAL',
          paymentMode: 'CASH',
        }),
      ],
      vouchers: [
        makeReceiptVoucher(customer, {
          totalAmount: 400,
          allocationMode: 'MANUAL',
          paymentAllocations: [
            { documentType: 'INVOICE', documentId: 'INV-1', documentNumber: 'INV-001', amount: 400 },
          ],
        }),
      ],
    };

    const unlinkedInv = makeInvoice({
      id: 'INV-1',
      partyId: customer.id,
      partyName: customer.name,
      grandTotal: 1000,
      paidAmount: 0,
      balanceAmount: 1000,
    });

    assertLinkedEqualsUnlinked(
      linked,
      [
        {
          label: 'unlinked(UNALLOCATED)',
          state: {
            party: customer,
            invoices: [unlinkedInv],
            vouchers: [makeReceiptVoucher(customer, { totalAmount: 400, allocationMode: 'UNALLOCATED' })],
          },
        },
        {
          label: 'unlinked(undefined)',
          state: {
            party: customer,
            invoices: [unlinkedInv],
            vouchers: [makeReceiptVoucher(customer, { totalAmount: 400 })],
          },
        },
      ],
      600
    );
  });

  it('trap 1: allocation to OPENING-BALANCE pseudo document (customer & supplier, with and without direct-paid bill)', () => {
    // 1a. Pure customer opening balance 1000 TO_RECEIVE + receipt 400
    const cust = makeParty({
      id: 'CUST-OP',
      name: 'Opening Customer',
      type: 'CUSTOMER',
      openingBalance: 1000,
      openingBalanceType: 'TO_RECEIVE',
    });

    assertLinkedEqualsUnlinked(
      {
        party: cust,
        vouchers: [
          makeReceiptVoucher(cust, {
            totalAmount: 400,
            allocationMode: 'MANUAL',
            paymentAllocations: [
              {
                documentType: 'INVOICE',
                documentId: `OPENING-BALANCE-${cust.id}`,
                documentNumber: 'Opening Balance',
                amount: 400,
              },
            ],
          }),
        ],
      },
      [
        {
          label: 'unlinked(UNALLOCATED)',
          state: {
            party: cust,
            vouchers: [makeReceiptVoucher(cust, { totalAmount: 400, allocationMode: 'UNALLOCATED' })],
          },
        },
        {
          label: 'unlinked(undefined)',
          state: {
            party: cust,
            vouchers: [makeReceiptVoucher(cust, { totalAmount: 400 })],
          },
        },
      ],
      600
    );

    // 1b. Pure supplier opening balance 1000 TO_PAY + payment 400
    const supp = makeParty({
      id: 'SUPP-OP',
      name: 'Opening Supplier',
      type: 'SUPPLIER',
      openingBalance: 1000,
      openingBalanceType: 'TO_PAY',
    });

    assertLinkedEqualsUnlinked(
      {
        party: supp,
        vouchers: [
          makePaymentVoucher(supp, {
            totalAmount: 400,
            allocationMode: 'MANUAL',
            paymentAllocations: [
              {
                documentType: 'PURCHASE',
                documentId: `OPENING-BALANCE-${supp.id}`,
                documentNumber: 'Opening Balance',
                amount: 400,
              },
            ],
          }),
        ],
      },
      [
        {
          label: 'unlinked(UNALLOCATED)',
          state: {
            party: supp,
            vouchers: [makePaymentVoucher(supp, { totalAmount: 400, allocationMode: 'UNALLOCATED' })],
          },
        },
        {
          label: 'unlinked(undefined)',
          state: {
            party: supp,
            vouchers: [makePaymentVoucher(supp, { totalAmount: 400 })],
          },
        },
      ],
      -600
    );

    // 1c. Customer opening 1000 + unrelated direct-paid invoice 350 (distinct amount, no voucher) + receipt 400 (day 5)
    // (Equal-amount unallocated 400 vs paid 400 across dates is intentionally matched by exact-paise reconciliation.)
    const directPaidInv = makeInvoice({
      id: 'INV-DIRECT-OP',
      partyId: cust.id,
      partyName: cust.name,
      date: '2026-11-01',
      grandTotal: 350,
      paidAmount: 350,
      balanceAmount: 0,
      paymentStatus: 'PAID',
      paymentMode: 'CASH',
    });

    // sourceDocumentId pointing to OPENING-BALANCE is never matched even when amounts are equal (400 === 400)
    const equalDirectPaidInv = makeInvoice({
      id: 'INV-DIRECT-OP-EQ',
      partyId: cust.id,
      partyName: cust.name,
      date: '2026-11-01',
      grandTotal: 400,
      paidAmount: 400,
      balanceAmount: 0,
      paymentStatus: 'PAID',
      paymentMode: 'CASH',
    });
    assertLinkedEqualsUnlinked(
      {
        party: cust,
        invoices: [equalDirectPaidInv],
        vouchers: [
          makeReceiptVoucher(cust, {
            date: '2026-11-05',
            totalAmount: 400,
            allocationMode: 'MANUAL',
            paymentAllocations: [
              {
                documentType: 'INVOICE',
                documentId: `OPENING-BALANCE-${cust.id}`,
                documentNumber: 'Opening Balance',
                amount: 400,
              },
            ],
          }),
        ],
      },
      [
        {
          label: 'sourceDocumentId-only(equal amount, OPENING-BALANCE)',
          state: {
            party: cust,
            invoices: [equalDirectPaidInv],
            vouchers: [
              makeReceiptVoucher(cust, {
                date: '2026-11-05',
                totalAmount: 400,
                sourceDocumentType: 'INVOICE',
                sourceDocumentId: `OPENING-BALANCE-${cust.id}`,
                sourceDocumentNumber: 'Opening Balance',
              }),
            ],
          },
        },
      ],
      600
    );

    assertLinkedEqualsUnlinked(
      {
        party: cust,
        invoices: [directPaidInv],
        vouchers: [
          makeReceiptVoucher(cust, {
            date: '2026-11-05',
            totalAmount: 400,
            allocationMode: 'MANUAL',
            paymentAllocations: [
              {
                documentType: 'INVOICE',
                documentId: `OPENING-BALANCE-${cust.id}`,
                documentNumber: 'Opening Balance',
                amount: 400,
              },
            ],
          }),
        ],
      },
      [
        {
          label: 'sourceDocumentId-only(no paymentAllocations)',
          state: {
            party: cust,
            invoices: [directPaidInv],
            vouchers: [
              makeReceiptVoucher(cust, {
                date: '2026-11-05',
                totalAmount: 400,
                sourceDocumentType: 'INVOICE',
                sourceDocumentId: `OPENING-BALANCE-${cust.id}`,
                sourceDocumentNumber: 'Opening Balance',
              }),
            ],
          },
        },
        {
          label: 'unlinked(UNALLOCATED)',
          state: {
            party: cust,
            invoices: [directPaidInv],
            vouchers: [
              makeReceiptVoucher(cust, {
                date: '2026-11-05',
                totalAmount: 400,
                allocationMode: 'UNALLOCATED',
              }),
            ],
          },
        },
        {
          label: 'unlinked(undefined)',
          state: {
            party: cust,
            invoices: [directPaidInv],
            vouchers: [
              makeReceiptVoucher(cust, {
                date: '2026-11-05',
                totalAmount: 400,
              }),
            ],
          },
        },
      ],
      600
    );

    // 1d. Supplier opening 1000 + unrelated direct-paid purchase 350 (distinct amount, no voucher) + payment 400 (day 5)
    const directPaidPur = makePurchase({
      id: 'PUR-DIRECT-OP',
      supplierId: supp.id,
      supplierName: supp.name,
      date: '2026-11-01',
      grandTotal: 350,
      paidAmount: 350,
      balanceAmount: 0,
      paymentStatus: 'PAID',
      paymentMode: 'CASH',
    });

    assertLinkedEqualsUnlinked(
      {
        party: supp,
        purchases: [directPaidPur],
        vouchers: [
          makePaymentVoucher(supp, {
            date: '2026-11-05',
            totalAmount: 400,
            allocationMode: 'MANUAL',
            paymentAllocations: [
              {
                documentType: 'PURCHASE',
                documentId: `OPENING-BALANCE-${supp.id}`,
                documentNumber: 'Opening Balance',
                amount: 400,
              },
            ],
          }),
        ],
      },
      [
        {
          label: 'sourceDocumentId-only(no paymentAllocations)',
          state: {
            party: supp,
            purchases: [directPaidPur],
            vouchers: [
              makePaymentVoucher(supp, {
                date: '2026-11-05',
                totalAmount: 400,
                sourceDocumentType: 'PURCHASE',
                sourceDocumentId: `OPENING-BALANCE-${supp.id}`,
                sourceDocumentNumber: 'Opening Balance',
              }),
            ],
          },
        },
        {
          label: 'unlinked(UNALLOCATED)',
          state: {
            party: supp,
            purchases: [directPaidPur],
            vouchers: [
              makePaymentVoucher(supp, {
                date: '2026-11-05',
                totalAmount: 400,
                allocationMode: 'UNALLOCATED',
              }),
            ],
          },
        },
        {
          label: 'unlinked(undefined)',
          state: {
            party: supp,
            purchases: [directPaidPur],
            vouchers: [
              makePaymentVoucher(supp, {
                date: '2026-11-05',
                totalAmount: 400,
              }),
            ],
          },
        },
      ],
      -600
    );
  });

  it('trap 2: allocation to CREDIT_NOTE / DEBIT_NOTE and its refund voucher (full, partial, and with unrelated direct-paid bill)', () => {
    const cust = makeParty({ id: 'CUST-CN', name: 'CN Customer', type: 'CUSTOMER' });
    const supp = makeParty({ id: 'SUPP-DN', name: 'DN Supplier', type: 'SUPPLIER' });

    // 2a. Full CN 500 refund
    assertLinkedEqualsUnlinked(
      {
        party: cust,
        invoices: [
          makeInvoice({
            id: 'CN-1',
            invoiceNumber: 'CN-001',
            invoiceType: 'CREDIT_NOTE',
            partyId: cust.id,
            partyName: cust.name,
            grandTotal: 500,
            paidAmount: 500,
            balanceAmount: 0,
          }),
        ],
        vouchers: [
          makePaymentVoucher(cust, {
            id: 'VCH-REF-1',
            totalAmount: 500,
            allocationMode: 'MANUAL',
            paymentAllocations: [
              { documentType: 'CREDIT_NOTE', documentId: 'CN-1', documentNumber: 'CN-001', amount: 500 },
            ],
          }),
        ],
      },
      [
        {
          label: 'unlinked(UNALLOCATED)',
          state: {
            party: cust,
            invoices: [
              makeInvoice({
                id: 'CN-1',
                invoiceNumber: 'CN-001',
                invoiceType: 'CREDIT_NOTE',
                partyId: cust.id,
                partyName: cust.name,
                grandTotal: 500,
                paidAmount: 0,
                balanceAmount: 500,
              }),
            ],
            vouchers: [makePaymentVoucher(cust, { id: 'VCH-REF-1', totalAmount: 500, allocationMode: 'UNALLOCATED' })],
          },
        },
        {
          label: 'unlinked(undefined)',
          state: {
            party: cust,
            invoices: [
              makeInvoice({
                id: 'CN-1',
                invoiceNumber: 'CN-001',
                invoiceType: 'CREDIT_NOTE',
                partyId: cust.id,
                partyName: cust.name,
                grandTotal: 500,
                paidAmount: 0,
                balanceAmount: 500,
              }),
            ],
            vouchers: [makePaymentVoucher(cust, { id: 'VCH-REF-1', totalAmount: 500 })],
          },
        },
      ],
      0
    );

    // 2b. Partial CN 500 refund of 200 with an unrelated direct-paid purchase bill 150 (distinct amount)
    const directPur200 = makePurchase({
      id: 'PUR-CN-DIR',
      supplierId: cust.id,
      supplierName: cust.name,
      date: '2026-10-20',
      grandTotal: 150,
      paidAmount: 150,
      balanceAmount: 0,
    });
    assertLinkedEqualsUnlinked(
      {
        party: cust,
        invoices: [
          makeInvoice({
            id: 'CN-2',
            invoiceNumber: 'CN-002',
            invoiceType: 'CREDIT_NOTE',
            partyId: cust.id,
            partyName: cust.name,
            grandTotal: 500,
            paidAmount: 200,
            balanceAmount: 300,
          }),
        ],
        purchases: [directPur200],
        vouchers: [
          makePaymentVoucher(cust, {
            id: 'VCH-REF-2',
            date: '2026-11-05',
            totalAmount: 200,
            allocationMode: 'MANUAL',
            paymentAllocations: [
              { documentType: 'CREDIT_NOTE', documentId: 'CN-2', documentNumber: 'CN-002', amount: 200 },
            ],
          }),
        ],
      },
      [
        {
          label: 'unlinked(UNALLOCATED)',
          state: {
            party: cust,
            invoices: [
              makeInvoice({
                id: 'CN-2',
                invoiceNumber: 'CN-002',
                invoiceType: 'CREDIT_NOTE',
                partyId: cust.id,
                partyName: cust.name,
                grandTotal: 500,
                paidAmount: 0,
                balanceAmount: 500,
              }),
            ],
            purchases: [directPur200],
            vouchers: [
              makePaymentVoucher(cust, {
                id: 'VCH-REF-2',
                date: '2026-11-05',
                totalAmount: 200,
                allocationMode: 'UNALLOCATED',
              }),
            ],
          },
        },
        {
          label: 'unlinked(undefined)',
          state: {
            party: cust,
            invoices: [
              makeInvoice({
                id: 'CN-2',
                invoiceNumber: 'CN-002',
                invoiceType: 'CREDIT_NOTE',
                partyId: cust.id,
                partyName: cust.name,
                grandTotal: 500,
                paidAmount: 0,
                balanceAmount: 500,
              }),
            ],
            purchases: [directPur200],
            vouchers: [
              makePaymentVoucher(cust, {
                id: 'VCH-REF-2',
                date: '2026-11-05',
                totalAmount: 200,
              }),
            ],
          },
        },
      ],
      -300
    );

    // 2c. Full DN 500 refund
    assertLinkedEqualsUnlinked(
      {
        party: supp,
        purchases: [
          makePurchase({
            id: 'DN-1',
            billNumber: 'DN-001',
            purchaseType: 'RETURN',
            noteType: 'D',
            supplierId: supp.id,
            supplierName: supp.name,
            grandTotal: 500,
            paidAmount: 500,
            balanceAmount: 0,
          }),
        ],
        vouchers: [
          makeReceiptVoucher(supp, {
            id: 'VCH-DN-1',
            totalAmount: 500,
            allocationMode: 'MANUAL',
            paymentAllocations: [
              { documentType: 'DEBIT_NOTE', documentId: 'DN-1', documentNumber: 'DN-001', amount: 500 },
            ],
          }),
        ],
      },
      [
        {
          label: 'unlinked(UNALLOCATED)',
          state: {
            party: supp,
            purchases: [
              makePurchase({
                id: 'DN-1',
                billNumber: 'DN-001',
                purchaseType: 'RETURN',
                noteType: 'D',
                supplierId: supp.id,
                supplierName: supp.name,
                grandTotal: 500,
                paidAmount: 0,
                balanceAmount: 500,
              }),
            ],
            vouchers: [makeReceiptVoucher(supp, { id: 'VCH-DN-1', totalAmount: 500, allocationMode: 'UNALLOCATED' })],
          },
        },
        {
          label: 'unlinked(undefined)',
          state: {
            party: supp,
            purchases: [
              makePurchase({
                id: 'DN-1',
                billNumber: 'DN-001',
                purchaseType: 'RETURN',
                noteType: 'D',
                supplierId: supp.id,
                supplierName: supp.name,
                grandTotal: 500,
                paidAmount: 0,
                balanceAmount: 500,
              }),
            ],
            vouchers: [makeReceiptVoucher(supp, { id: 'VCH-DN-1', totalAmount: 500 })],
          },
        },
      ],
      0
    );

    // 2d. Partial DN 500 refund of 200 with an unrelated direct-paid sales invoice 150 (distinct amount)
    const directInv200 = makeInvoice({
      id: 'INV-DN-DIR',
      partyId: supp.id,
      partyName: supp.name,
      date: '2026-10-20',
      grandTotal: 150,
      paidAmount: 150,
      balanceAmount: 0,
    });
    assertLinkedEqualsUnlinked(
      {
        party: supp,
        invoices: [directInv200],
        purchases: [
          makePurchase({
            id: 'DN-2',
            billNumber: 'DN-002',
            purchaseType: 'RETURN',
            noteType: 'D',
            supplierId: supp.id,
            supplierName: supp.name,
            grandTotal: 500,
            paidAmount: 200,
            balanceAmount: 300,
          }),
        ],
        vouchers: [
          makeReceiptVoucher(supp, {
            id: 'VCH-DN-2',
            date: '2026-11-05',
            totalAmount: 200,
            allocationMode: 'MANUAL',
            paymentAllocations: [
              { documentType: 'DEBIT_NOTE', documentId: 'DN-2', documentNumber: 'DN-002', amount: 200 },
            ],
          }),
        ],
      },
      [
        {
          label: 'unlinked(UNALLOCATED)',
          state: {
            party: supp,
            invoices: [directInv200],
            purchases: [
              makePurchase({
                id: 'DN-2',
                billNumber: 'DN-002',
                purchaseType: 'RETURN',
                noteType: 'D',
                supplierId: supp.id,
                supplierName: supp.name,
                grandTotal: 500,
                paidAmount: 0,
                balanceAmount: 500,
              }),
            ],
            vouchers: [
              makeReceiptVoucher(supp, {
                id: 'VCH-DN-2',
                date: '2026-11-05',
                totalAmount: 200,
                allocationMode: 'UNALLOCATED',
              }),
            ],
          },
        },
        {
          label: 'unlinked(undefined)',
          state: {
            party: supp,
            invoices: [directInv200],
            purchases: [
              makePurchase({
                id: 'DN-2',
                billNumber: 'DN-002',
                purchaseType: 'RETURN',
                noteType: 'D',
                supplierId: supp.id,
                supplierName: supp.name,
                grandTotal: 500,
                paidAmount: 0,
                balanceAmount: 500,
              }),
            ],
            vouchers: [
              makeReceiptVoucher(supp, {
                id: 'VCH-DN-2',
                date: '2026-11-05',
                totalAmount: 200,
              }),
            ],
          },
        },
      ],
      300
    );
  });

  it('trap 3: over-allocation (allocation > bill balance) preserves the excess as advance/credit', () => {
    const cust = makeParty({ id: 'CUST-OVER', name: 'Overalloc Customer', type: 'CUSTOMER' });
    const supp = makeParty({ id: 'SUPP-OVER', name: 'Overalloc Supplier', type: 'SUPPLIER' });

    // 3a. Customer invoice 1000, receipt 1200 over-allocated to invoice (bill clamped to balance 0)
    assertLinkedEqualsUnlinked(
      {
        party: cust,
        invoices: [
          makeInvoice({
            id: 'INV-OVER-1',
            partyId: cust.id,
            partyName: cust.name,
            grandTotal: 1000,
            paidAmount: 1000,
            balanceAmount: 0,
            paymentStatus: 'PAID',
          }),
        ],
        vouchers: [
          makeReceiptVoucher(cust, {
            id: 'VCH-OVER-1',
            totalAmount: 1200,
            allocationMode: 'MANUAL',
            paymentAllocations: [
              { documentType: 'INVOICE', documentId: 'INV-OVER-1', documentNumber: 'INV-001', amount: 1200 },
            ],
          }),
        ],
      },
      [
        {
          label: 'unlinked(UNALLOCATED)',
          state: {
            party: cust,
            invoices: [
              makeInvoice({
                id: 'INV-OVER-1',
                partyId: cust.id,
                partyName: cust.name,
                grandTotal: 1000,
                paidAmount: 0,
                balanceAmount: 1000,
              }),
            ],
            vouchers: [makeReceiptVoucher(cust, { id: 'VCH-OVER-1', totalAmount: 1200, allocationMode: 'UNALLOCATED' })],
          },
        },
        {
          label: 'unlinked(undefined)',
          state: {
            party: cust,
            invoices: [
              makeInvoice({
                id: 'INV-OVER-1',
                partyId: cust.id,
                partyName: cust.name,
                grandTotal: 1000,
                paidAmount: 0,
                balanceAmount: 1000,
              }),
            ],
            vouchers: [makeReceiptVoucher(cust, { id: 'VCH-OVER-1', totalAmount: 1200 })],
          },
        },
      ],
      -200
    );

    // 3b. Supplier bill 1000, payment 1200 over-allocated to bill (bill clamped to balance 0)
    assertLinkedEqualsUnlinked(
      {
        party: supp,
        purchases: [
          makePurchase({
            id: 'PUR-OVER-1',
            supplierId: supp.id,
            supplierName: supp.name,
            grandTotal: 1000,
            paidAmount: 1000,
            balanceAmount: 0,
            paymentStatus: 'PAID',
          }),
        ],
        vouchers: [
          makePaymentVoucher(supp, {
            id: 'VCH-OVER-P1',
            totalAmount: 1200,
            allocationMode: 'MANUAL',
            paymentAllocations: [
              { documentType: 'PURCHASE', documentId: 'PUR-OVER-1', documentNumber: 'BILL-001', amount: 1200 },
            ],
          }),
        ],
      },
      [
        {
          label: 'unlinked(UNALLOCATED)',
          state: {
            party: supp,
            purchases: [
              makePurchase({
                id: 'PUR-OVER-1',
                supplierId: supp.id,
                supplierName: supp.name,
                grandTotal: 1000,
                paidAmount: 0,
                balanceAmount: 1000,
              }),
            ],
            vouchers: [makePaymentVoucher(supp, { id: 'VCH-OVER-P1', totalAmount: 1200, allocationMode: 'UNALLOCATED' })],
          },
        },
        {
          label: 'unlinked(undefined)',
          state: {
            party: supp,
            purchases: [
              makePurchase({
                id: 'PUR-OVER-1',
                supplierId: supp.id,
                supplierName: supp.name,
                grandTotal: 1000,
                paidAmount: 0,
                balanceAmount: 1000,
              }),
            ],
            vouchers: [makePaymentVoucher(supp, { id: 'VCH-OVER-P1', totalAmount: 1200 })],
          },
        },
      ],
      200
    );

    // 3c. Over-allocated invoice (1000, receipt 1200) PLUS a second direct-paid invoice (500, no voucher)
    const directInv500 = makeInvoice({
      id: 'INV-OVER-DIR',
      invoiceNumber: 'INV-002',
      partyId: cust.id,
      partyName: cust.name,
      date: '2026-10-20',
      grandTotal: 500,
      paidAmount: 500,
      balanceAmount: 0,
      paymentStatus: 'PAID',
    });
    assertLinkedEqualsUnlinked(
      {
        party: cust,
        invoices: [
          makeInvoice({
            id: 'INV-OVER-2',
            partyId: cust.id,
            partyName: cust.name,
            grandTotal: 1000,
            paidAmount: 1000,
            balanceAmount: 0,
            paymentStatus: 'PAID',
          }),
          directInv500,
        ],
        vouchers: [
          makeReceiptVoucher(cust, {
            id: 'VCH-OVER-2',
            totalAmount: 1200,
            allocationMode: 'MANUAL',
            paymentAllocations: [
              { documentType: 'INVOICE', documentId: 'INV-OVER-2', documentNumber: 'INV-001', amount: 1200 },
            ],
          }),
        ],
      },
      [
        {
          label: 'unlinked(UNALLOCATED)',
          state: {
            party: cust,
            invoices: [
              makeInvoice({
                id: 'INV-OVER-2',
                partyId: cust.id,
                partyName: cust.name,
                grandTotal: 1000,
                paidAmount: 0,
                balanceAmount: 1000,
              }),
              directInv500,
            ],
            vouchers: [makeReceiptVoucher(cust, { id: 'VCH-OVER-2', totalAmount: 1200, allocationMode: 'UNALLOCATED' })],
          },
        },
        {
          label: 'unlinked(undefined)',
          state: {
            party: cust,
            invoices: [
              makeInvoice({
                id: 'INV-OVER-2',
                partyId: cust.id,
                partyName: cust.name,
                grandTotal: 1000,
                paidAmount: 0,
                balanceAmount: 1000,
              }),
              directInv500,
            ],
            vouchers: [makeReceiptVoucher(cust, { id: 'VCH-OVER-2', totalAmount: 1200 })],
          },
        },
      ],
      -200
    );

    // 3d. Over-allocated bill (1000, payment 1200) PLUS a second direct-paid bill (500, no voucher)
    const directPur500 = makePurchase({
      id: 'PUR-OVER-DIR',
      billNumber: 'BILL-002',
      supplierId: supp.id,
      supplierName: supp.name,
      date: '2026-10-20',
      grandTotal: 500,
      paidAmount: 500,
      balanceAmount: 0,
      paymentStatus: 'PAID',
    });
    assertLinkedEqualsUnlinked(
      {
        party: supp,
        purchases: [
          makePurchase({
            id: 'PUR-OVER-2',
            supplierId: supp.id,
            supplierName: supp.name,
            grandTotal: 1000,
            paidAmount: 1000,
            balanceAmount: 0,
            paymentStatus: 'PAID',
          }),
          directPur500,
        ],
        vouchers: [
          makePaymentVoucher(supp, {
            id: 'VCH-OVER-P2',
            totalAmount: 1200,
            allocationMode: 'MANUAL',
            paymentAllocations: [
              { documentType: 'PURCHASE', documentId: 'PUR-OVER-2', documentNumber: 'BILL-001', amount: 1200 },
            ],
          }),
        ],
      },
      [
        {
          label: 'unlinked(UNALLOCATED)',
          state: {
            party: supp,
            purchases: [
              makePurchase({
                id: 'PUR-OVER-2',
                supplierId: supp.id,
                supplierName: supp.name,
                grandTotal: 1000,
                paidAmount: 0,
                balanceAmount: 1000,
              }),
              directPur500,
            ],
            vouchers: [makePaymentVoucher(supp, { id: 'VCH-OVER-P2', totalAmount: 1200, allocationMode: 'UNALLOCATED' })],
          },
        },
        {
          label: 'unlinked(undefined)',
          state: {
            party: supp,
            purchases: [
              makePurchase({
                id: 'PUR-OVER-2',
                supplierId: supp.id,
                supplierName: supp.name,
                grandTotal: 1000,
                paidAmount: 0,
                balanceAmount: 1000,
              }),
              directPur500,
            ],
            vouchers: [makePaymentVoucher(supp, { id: 'VCH-OVER-P2', totalAmount: 1200 })],
          },
        },
      ],
      200
    );
  });

  it('trap 4: partially allocated voucher (alloc 250 of 400) with and without direct-paid bill', () => {
    const cust = makeParty({ id: 'CUST-PART', name: 'Partial Customer', type: 'CUSTOMER' });
    const supp = makeParty({ id: 'SUPP-PART', name: 'Partial Supplier', type: 'SUPPLIER' });

    const directInv150 = makeInvoice({
      id: 'INV-PART-DIR',
      invoiceNumber: 'INV-002',
      partyId: cust.id,
      partyName: cust.name,
      date: '2026-10-20',
      grandTotal: 150,
      paidAmount: 150,
      balanceAmount: 0,
    });

    assertLinkedEqualsUnlinked(
      {
        party: cust,
        invoices: [
          makeInvoice({
            id: 'INV-PART-1',
            partyId: cust.id,
            partyName: cust.name,
            grandTotal: 1000,
            paidAmount: 250,
            balanceAmount: 750,
          }),
          directInv150,
        ],
        vouchers: [
          makeReceiptVoucher(cust, {
            id: 'VCH-PART-1',
            date: '2026-11-05',
            totalAmount: 400,
            allocationMode: 'MANUAL',
            paymentAllocations: [
              { documentType: 'INVOICE', documentId: 'INV-PART-1', documentNumber: 'INV-001', amount: 250 },
            ],
          }),
        ],
      },
      [
        {
          label: 'unlinked(UNALLOCATED)',
          state: {
            party: cust,
            invoices: [
              makeInvoice({
                id: 'INV-PART-1',
                partyId: cust.id,
                partyName: cust.name,
                grandTotal: 1000,
                paidAmount: 0,
                balanceAmount: 1000,
              }),
              directInv150,
            ],
            vouchers: [
              makeReceiptVoucher(cust, {
                id: 'VCH-PART-1',
                date: '2026-11-05',
                totalAmount: 400,
                allocationMode: 'UNALLOCATED',
              }),
            ],
          },
        },
        {
          label: 'unlinked(undefined)',
          state: {
            party: cust,
            invoices: [
              makeInvoice({
                id: 'INV-PART-1',
                partyId: cust.id,
                partyName: cust.name,
                grandTotal: 1000,
                paidAmount: 0,
                balanceAmount: 1000,
              }),
              directInv150,
            ],
            vouchers: [
              makeReceiptVoucher(cust, {
                id: 'VCH-PART-1',
                date: '2026-11-05',
                totalAmount: 400,
              }),
            ],
          },
        },
      ],
      600
    );

    const directPur150 = makePurchase({
      id: 'PUR-PART-DIR',
      billNumber: 'BILL-002',
      supplierId: supp.id,
      supplierName: supp.name,
      date: '2026-10-20',
      grandTotal: 150,
      paidAmount: 150,
      balanceAmount: 0,
    });

    assertLinkedEqualsUnlinked(
      {
        party: supp,
        purchases: [
          makePurchase({
            id: 'PUR-PART-1',
            supplierId: supp.id,
            supplierName: supp.name,
            grandTotal: 1000,
            paidAmount: 250,
            balanceAmount: 750,
          }),
          directPur150,
        ],
        vouchers: [
          makePaymentVoucher(supp, {
            id: 'VCH-PART-P1',
            date: '2026-11-05',
            totalAmount: 400,
            allocationMode: 'MANUAL',
            paymentAllocations: [
              { documentType: 'PURCHASE', documentId: 'PUR-PART-1', documentNumber: 'BILL-001', amount: 250 },
            ],
          }),
        ],
      },
      [
        {
          label: 'unlinked(UNALLOCATED)',
          state: {
            party: supp,
            purchases: [
              makePurchase({
                id: 'PUR-PART-1',
                supplierId: supp.id,
                supplierName: supp.name,
                grandTotal: 1000,
                paidAmount: 0,
                balanceAmount: 1000,
              }),
              directPur150,
            ],
            vouchers: [
              makePaymentVoucher(supp, {
                id: 'VCH-PART-P1',
                date: '2026-11-05',
                totalAmount: 400,
                allocationMode: 'UNALLOCATED',
              }),
            ],
          },
        },
        {
          label: 'unlinked(undefined)',
          state: {
            party: supp,
            purchases: [
              makePurchase({
                id: 'PUR-PART-1',
                supplierId: supp.id,
                supplierName: supp.name,
                grandTotal: 1000,
                paidAmount: 0,
                balanceAmount: 1000,
              }),
              directPur150,
            ],
            vouchers: [
              makePaymentVoucher(supp, {
                id: 'VCH-PART-P1',
                date: '2026-11-05',
                totalAmount: 400,
              }),
            ],
          },
        },
      ],
      -600
    );
  });

  it('trap 5: reversed and cancelled vouchers are excluded on both sides', () => {
    const cust = makeParty({ id: 'CUST-REV', name: 'Reversed Customer', type: 'CUSTOMER' });
    const supp = makeParty({ id: 'SUPP-REV', name: 'Reversed Supplier', type: 'SUPPLIER' });

    const unpaidInv = makeInvoice({
      id: 'INV-REV-1',
      partyId: cust.id,
      partyName: cust.name,
      grandTotal: 1000,
      paidAmount: 0,
      balanceAmount: 1000,
    });
    const unpaidPur = makePurchase({
      id: 'PUR-REV-1',
      supplierId: supp.id,
      supplierName: supp.name,
      grandTotal: 1000,
      paidAmount: 0,
      balanceAmount: 1000,
    });

    for (const flag of [{ isReversed: true }, { isCancelled: true }]) {
      assertLinkedEqualsUnlinked(
        {
          party: cust,
          invoices: [unpaidInv],
          vouchers: [
            makeReceiptVoucher(cust, {
              ...flag,
              totalAmount: 400,
              allocationMode: 'MANUAL',
              paymentAllocations: [
                { documentType: 'INVOICE', documentId: 'INV-REV-1', documentNumber: 'INV-001', amount: 400 },
              ],
            }),
          ],
        },
        [
          {
            label: `unlinked(${flag.isReversed ? 'reversed' : 'cancelled'})`,
            state: {
              party: cust,
              invoices: [unpaidInv],
              vouchers: [makeReceiptVoucher(cust, { ...flag, totalAmount: 400, allocationMode: 'UNALLOCATED' })],
            },
          },
        ],
        1000
      );

      assertLinkedEqualsUnlinked(
        {
          party: supp,
          purchases: [unpaidPur],
          vouchers: [
            makePaymentVoucher(supp, {
              ...flag,
              totalAmount: 400,
              allocationMode: 'MANUAL',
              paymentAllocations: [
                { documentType: 'PURCHASE', documentId: 'PUR-REV-1', documentNumber: 'BILL-001', amount: 400 },
              ],
            }),
          ],
        },
        [
          {
            label: `unlinked(${flag.isReversed ? 'reversed' : 'cancelled'})`,
            state: {
              party: supp,
              purchases: [unpaidPur],
              vouchers: [makePaymentVoucher(supp, { ...flag, totalAmount: 400, allocationMode: 'UNALLOCATED' })],
            },
          },
        ],
        -1000
      );
    }
  });

  it('trap 6: bill already fully paid by direct counter payment (no voucher) does not swallow separate voucher', () => {
    const cust = makeParty({ id: 'CUST-DIR', name: 'Direct Paid Customer', type: 'CUSTOMER' });
    const supp = makeParty({ id: 'SUPP-DIR', name: 'Direct Paid Supplier', type: 'SUPPLIER' });

    const directInv = makeInvoice({
      id: 'INV-DIR-1',
      invoiceNumber: 'INV-DIR-1',
      partyId: cust.id,
      partyName: cust.name,
      date: '2026-11-01',
      grandTotal: 1000,
      paidAmount: 1000,
      balanceAmount: 0,
      paymentStatus: 'PAID',
      paymentMode: 'CASH',
    });

    // Customer: direct-paid inv 1000 (day 1) + unpaid inv 1000 (day 2) + receipt 400 (day 2)
    assertLinkedEqualsUnlinked(
      {
        party: cust,
        invoices: [
          directInv,
          makeInvoice({
            id: 'INV-DIR-2',
            invoiceNumber: 'INV-DIR-2',
            partyId: cust.id,
            partyName: cust.name,
            date: '2026-11-02',
            grandTotal: 1000,
            paidAmount: 400,
            balanceAmount: 600,
          }),
        ],
        vouchers: [
          makeReceiptVoucher(cust, {
            id: 'VCH-DIR-1',
            date: '2026-11-02',
            totalAmount: 400,
            allocationMode: 'MANUAL',
            paymentAllocations: [
              { documentType: 'INVOICE', documentId: 'INV-DIR-2', documentNumber: 'INV-DIR-2', amount: 400 },
            ],
          }),
        ],
      },
      [
        {
          label: 'unlinked(UNALLOCATED, 400)',
          state: {
            party: cust,
            invoices: [
              directInv,
              makeInvoice({
                id: 'INV-DIR-2',
                invoiceNumber: 'INV-DIR-2',
                partyId: cust.id,
                partyName: cust.name,
                date: '2026-11-02',
                grandTotal: 1000,
                paidAmount: 0,
                balanceAmount: 1000,
              }),
            ],
            vouchers: [
              makeReceiptVoucher(cust, {
                id: 'VCH-DIR-1',
                date: '2026-11-02',
                totalAmount: 400,
                allocationMode: 'UNALLOCATED',
              }),
            ],
          },
        },
        {
          label: 'unlinked(undefined, 400)',
          state: {
            party: cust,
            invoices: [
              directInv,
              makeInvoice({
                id: 'INV-DIR-2',
                invoiceNumber: 'INV-DIR-2',
                partyId: cust.id,
                partyName: cust.name,
                date: '2026-11-02',
                grandTotal: 1000,
                paidAmount: 0,
                balanceAmount: 1000,
              }),
            ],
            vouchers: [
              makeReceiptVoucher(cust, {
                id: 'VCH-DIR-1',
                date: '2026-11-02',
                totalAmount: 400,
              }),
            ],
          },
        },
      ],
      600
    );

    // Supplier: direct-paid bill 650 (day 1, distinct amount) + unpaid bill 1000 (day 2) + payment 1000 (day 2)
    // (Equal-amount unallocated 1000 vs earlier paid 1000 is intentionally matched by exact-paise reconciliation.)
    const directPur = makePurchase({
      id: 'PUR-DIR-1',
      billNumber: 'BILL-DIR-1',
      supplierId: supp.id,
      supplierName: supp.name,
      date: '2026-11-01',
      grandTotal: 650,
      paidAmount: 650,
      balanceAmount: 0,
      paymentStatus: 'PAID',
      paymentMode: 'CASH',
    });

    assertLinkedEqualsUnlinked(
      {
        party: supp,
        purchases: [
          directPur,
          makePurchase({
            id: 'PUR-DIR-2',
            billNumber: 'BILL-DIR-2',
            supplierId: supp.id,
            supplierName: supp.name,
            date: '2026-11-02',
            grandTotal: 1000,
            paidAmount: 1000,
            balanceAmount: 0,
          }),
        ],
        vouchers: [
          makePaymentVoucher(supp, {
            id: 'VCH-DIR-P1',
            date: '2026-11-02',
            totalAmount: 1000,
            allocationMode: 'MANUAL',
            paymentAllocations: [
              { documentType: 'PURCHASE', documentId: 'PUR-DIR-2', documentNumber: 'BILL-DIR-2', amount: 1000 },
            ],
          }),
        ],
      },
      [
        {
          label: 'unlinked(UNALLOCATED, 1000)',
          state: {
            party: supp,
            purchases: [
              directPur,
              makePurchase({
                id: 'PUR-DIR-2',
                billNumber: 'BILL-DIR-2',
                supplierId: supp.id,
                supplierName: supp.name,
                date: '2026-11-02',
                grandTotal: 1000,
                paidAmount: 0,
                balanceAmount: 1000,
              }),
            ],
            vouchers: [
              makePaymentVoucher(supp, {
                id: 'VCH-DIR-P1',
                date: '2026-11-02',
                totalAmount: 1000,
                allocationMode: 'UNALLOCATED',
              }),
            ],
          },
        },
        {
          label: 'unlinked(undefined, 1000)',
          state: {
            party: supp,
            purchases: [
              directPur,
              makePurchase({
                id: 'PUR-DIR-2',
                billNumber: 'BILL-DIR-2',
                supplierId: supp.id,
                supplierName: supp.name,
                date: '2026-11-02',
                grandTotal: 1000,
                paidAmount: 0,
                balanceAmount: 1000,
              }),
            ],
            vouchers: [
              makePaymentVoucher(supp, {
                id: 'VCH-DIR-P1',
                date: '2026-11-02',
                totalAmount: 1000,
              }),
            ],
          },
        },
      ],
      0
    );
  });

  it('trap 7: multiple bills and multiple vouchers on the same day with equal amounts', () => {
    const cust = makeParty({ id: 'CUST-MULTI', name: 'Multi Customer', type: 'CUSTOMER' });
    const supp = makeParty({ id: 'SUPP-MULTI', name: 'Multi Supplier', type: 'SUPPLIER' });
    const day = '2026-11-10';

    // 7a. Customer: 2 unpaid invoices of 500 + 2 receipts of 500 on same day -> 0
    assertLinkedEqualsUnlinked(
      {
        party: cust,
        invoices: [
          makeInvoice({ id: 'INV-M1', invoiceNumber: 'INV-M1', partyId: cust.id, partyName: cust.name, date: day, grandTotal: 500, paidAmount: 500, balanceAmount: 0 }),
          makeInvoice({ id: 'INV-M2', invoiceNumber: 'INV-M2', partyId: cust.id, partyName: cust.name, date: day, grandTotal: 500, paidAmount: 500, balanceAmount: 0 }),
        ],
        vouchers: [
          makeReceiptVoucher(cust, {
            id: 'VCH-M1',
            voucherNumber: 'R-M1',
            date: day,
            totalAmount: 500,
            allocationMode: 'MANUAL',
            paymentAllocations: [{ documentType: 'INVOICE', documentId: 'INV-M1', documentNumber: 'INV-M1', amount: 500 }],
          }),
          makeReceiptVoucher(cust, {
            id: 'VCH-M2',
            voucherNumber: 'R-M2',
            date: day,
            totalAmount: 500,
            allocationMode: 'MANUAL',
            paymentAllocations: [{ documentType: 'INVOICE', documentId: 'INV-M2', documentNumber: 'INV-M2', amount: 500 }],
          }),
        ],
      },
      [
        {
          label: 'unlinked(UNALLOCATED)',
          state: {
            party: cust,
            invoices: [
              makeInvoice({ id: 'INV-M1', invoiceNumber: 'INV-M1', partyId: cust.id, partyName: cust.name, date: day, grandTotal: 500, paidAmount: 0, balanceAmount: 500 }),
              makeInvoice({ id: 'INV-M2', invoiceNumber: 'INV-M2', partyId: cust.id, partyName: cust.name, date: day, grandTotal: 500, paidAmount: 0, balanceAmount: 500 }),
            ],
            vouchers: [
              makeReceiptVoucher(cust, { id: 'VCH-M1', voucherNumber: 'R-M1', date: day, totalAmount: 500, allocationMode: 'UNALLOCATED' }),
              makeReceiptVoucher(cust, { id: 'VCH-M2', voucherNumber: 'R-M2', date: day, totalAmount: 500, allocationMode: 'UNALLOCATED' }),
            ],
          },
        },
        {
          label: 'unlinked(undefined)',
          state: {
            party: cust,
            invoices: [
              makeInvoice({ id: 'INV-M1', invoiceNumber: 'INV-M1', partyId: cust.id, partyName: cust.name, date: day, grandTotal: 500, paidAmount: 0, balanceAmount: 500 }),
              makeInvoice({ id: 'INV-M2', invoiceNumber: 'INV-M2', partyId: cust.id, partyName: cust.name, date: day, grandTotal: 500, paidAmount: 0, balanceAmount: 500 }),
            ],
            vouchers: [
              makeReceiptVoucher(cust, { id: 'VCH-M1', voucherNumber: 'R-M1', date: day, totalAmount: 500 }),
              makeReceiptVoucher(cust, { id: 'VCH-M2', voucherNumber: 'R-M2', date: day, totalAmount: 500 }),
            ],
          },
        },
      ],
      0
    );

    // 7b. Customer: 2 unpaid invoices of 500 + 1 receipt of 500 on same day -> +500
    assertLinkedEqualsUnlinked(
      {
        party: cust,
        invoices: [
          makeInvoice({ id: 'INV-M3', invoiceNumber: 'INV-M3', partyId: cust.id, partyName: cust.name, date: day, grandTotal: 500, paidAmount: 500, balanceAmount: 0 }),
          makeInvoice({ id: 'INV-M4', invoiceNumber: 'INV-M4', partyId: cust.id, partyName: cust.name, date: day, grandTotal: 500, paidAmount: 0, balanceAmount: 500 }),
        ],
        vouchers: [
          makeReceiptVoucher(cust, {
            id: 'VCH-M3',
            voucherNumber: 'R-M3',
            date: day,
            totalAmount: 500,
            allocationMode: 'MANUAL',
            paymentAllocations: [{ documentType: 'INVOICE', documentId: 'INV-M3', documentNumber: 'INV-M3', amount: 500 }],
          }),
        ],
      },
      [
        {
          label: 'unlinked(UNALLOCATED)',
          state: {
            party: cust,
            invoices: [
              makeInvoice({ id: 'INV-M3', invoiceNumber: 'INV-M3', partyId: cust.id, partyName: cust.name, date: day, grandTotal: 500, paidAmount: 0, balanceAmount: 500 }),
              makeInvoice({ id: 'INV-M4', invoiceNumber: 'INV-M4', partyId: cust.id, partyName: cust.name, date: day, grandTotal: 500, paidAmount: 0, balanceAmount: 500 }),
            ],
            vouchers: [
              makeReceiptVoucher(cust, { id: 'VCH-M3', voucherNumber: 'R-M3', date: day, totalAmount: 500, allocationMode: 'UNALLOCATED' }),
            ],
          },
        },
        {
          label: 'unlinked(undefined)',
          state: {
            party: cust,
            invoices: [
              makeInvoice({ id: 'INV-M3', invoiceNumber: 'INV-M3', partyId: cust.id, partyName: cust.name, date: day, grandTotal: 500, paidAmount: 0, balanceAmount: 500 }),
              makeInvoice({ id: 'INV-M4', invoiceNumber: 'INV-M4', partyId: cust.id, partyName: cust.name, date: day, grandTotal: 500, paidAmount: 0, balanceAmount: 500 }),
            ],
            vouchers: [
              makeReceiptVoucher(cust, { id: 'VCH-M3', voucherNumber: 'R-M3', date: day, totalAmount: 500 }),
            ],
          },
        },
      ],
      500
    );

    // 7c. Supplier: 2 unpaid bills of 500 + 2 payments of 500 on same day -> 0
    assertLinkedEqualsUnlinked(
      {
        party: supp,
        purchases: [
          makePurchase({ id: 'PUR-M1', billNumber: 'B-M1', supplierId: supp.id, supplierName: supp.name, date: day, grandTotal: 500, paidAmount: 500, balanceAmount: 0 }),
          makePurchase({ id: 'PUR-M2', billNumber: 'B-M2', supplierId: supp.id, supplierName: supp.name, date: day, grandTotal: 500, paidAmount: 500, balanceAmount: 0 }),
        ],
        vouchers: [
          makePaymentVoucher(supp, {
            id: 'VCH-PM1',
            voucherNumber: 'P-M1',
            date: day,
            totalAmount: 500,
            allocationMode: 'MANUAL',
            paymentAllocations: [{ documentType: 'PURCHASE', documentId: 'PUR-M1', documentNumber: 'B-M1', amount: 500 }],
          }),
          makePaymentVoucher(supp, {
            id: 'VCH-PM2',
            voucherNumber: 'P-M2',
            date: day,
            totalAmount: 500,
            allocationMode: 'MANUAL',
            paymentAllocations: [{ documentType: 'PURCHASE', documentId: 'PUR-M2', documentNumber: 'B-M2', amount: 500 }],
          }),
        ],
      },
      [
        {
          label: 'unlinked(UNALLOCATED)',
          state: {
            party: supp,
            purchases: [
              makePurchase({ id: 'PUR-M1', billNumber: 'B-M1', supplierId: supp.id, supplierName: supp.name, date: day, grandTotal: 500, paidAmount: 0, balanceAmount: 500 }),
              makePurchase({ id: 'PUR-M2', billNumber: 'B-M2', supplierId: supp.id, supplierName: supp.name, date: day, grandTotal: 500, paidAmount: 0, balanceAmount: 500 }),
            ],
            vouchers: [
              makePaymentVoucher(supp, { id: 'VCH-PM1', voucherNumber: 'P-M1', date: day, totalAmount: 500, allocationMode: 'UNALLOCATED' }),
              makePaymentVoucher(supp, { id: 'VCH-PM2', voucherNumber: 'P-M2', date: day, totalAmount: 500, allocationMode: 'UNALLOCATED' }),
            ],
          },
        },
        {
          label: 'unlinked(undefined)',
          state: {
            party: supp,
            purchases: [
              makePurchase({ id: 'PUR-M1', billNumber: 'B-M1', supplierId: supp.id, supplierName: supp.name, date: day, grandTotal: 500, paidAmount: 0, balanceAmount: 500 }),
              makePurchase({ id: 'PUR-M2', billNumber: 'B-M2', supplierId: supp.id, supplierName: supp.name, date: day, grandTotal: 500, paidAmount: 0, balanceAmount: 500 }),
            ],
            vouchers: [
              makePaymentVoucher(supp, { id: 'VCH-PM1', voucherNumber: 'P-M1', date: day, totalAmount: 500 }),
              makePaymentVoucher(supp, { id: 'VCH-PM2', voucherNumber: 'P-M2', date: day, totalAmount: 500 }),
            ],
          },
        },
      ],
      0
    );

    // 7d. Supplier: 2 unpaid bills of 500 + 1 payment of 500 on same day -> -500
    assertLinkedEqualsUnlinked(
      {
        party: supp,
        purchases: [
          makePurchase({ id: 'PUR-M3', billNumber: 'B-M3', supplierId: supp.id, supplierName: supp.name, date: day, grandTotal: 500, paidAmount: 500, balanceAmount: 0 }),
          makePurchase({ id: 'PUR-M4', billNumber: 'B-M4', supplierId: supp.id, supplierName: supp.name, date: day, grandTotal: 500, paidAmount: 0, balanceAmount: 500 }),
        ],
        vouchers: [
          makePaymentVoucher(supp, {
            id: 'VCH-PM3',
            voucherNumber: 'P-M3',
            date: day,
            totalAmount: 500,
            allocationMode: 'MANUAL',
            paymentAllocations: [{ documentType: 'PURCHASE', documentId: 'PUR-M3', documentNumber: 'B-M3', amount: 500 }],
          }),
        ],
      },
      [
        {
          label: 'unlinked(UNALLOCATED)',
          state: {
            party: supp,
            purchases: [
              makePurchase({ id: 'PUR-M3', billNumber: 'B-M3', supplierId: supp.id, supplierName: supp.name, date: day, grandTotal: 500, paidAmount: 0, balanceAmount: 500 }),
              makePurchase({ id: 'PUR-M4', billNumber: 'B-M4', supplierId: supp.id, supplierName: supp.name, date: day, grandTotal: 500, paidAmount: 0, balanceAmount: 500 }),
            ],
            vouchers: [
              makePaymentVoucher(supp, { id: 'VCH-PM3', voucherNumber: 'P-M3', date: day, totalAmount: 500, allocationMode: 'UNALLOCATED' }),
            ],
          },
        },
        {
          label: 'unlinked(undefined)',
          state: {
            party: supp,
            purchases: [
              makePurchase({ id: 'PUR-M3', billNumber: 'B-M3', supplierId: supp.id, supplierName: supp.name, date: day, grandTotal: 500, paidAmount: 0, balanceAmount: 500 }),
              makePurchase({ id: 'PUR-M4', billNumber: 'B-M4', supplierId: supp.id, supplierName: supp.name, date: day, grandTotal: 500, paidAmount: 0, balanceAmount: 500 }),
            ],
            vouchers: [
              makePaymentVoucher(supp, { id: 'VCH-PM3', voucherNumber: 'P-M3', date: day, totalAmount: 500 }),
            ],
          },
        },
      ],
      -500
    );

    // 7e. Mixed same-day equal-amount: 1 paid inv (500, via rcpt1) + 1 unpaid inv (500) + 1 unallocated rcpt (500, extra advance)
    // vs both paid via allocated vouchers:
    // Both represent 2 invoices of 500 and 2 receipts of 500 on the same day -> net MUST be 0!
    assertLinkedEqualsUnlinked(
      {
        party: cust,
        invoices: [
          makeInvoice({ id: 'INV-M5', invoiceNumber: 'INV-M5', partyId: cust.id, partyName: cust.name, date: day, grandTotal: 500, paidAmount: 500, balanceAmount: 0 }),
          makeInvoice({ id: 'INV-M6', invoiceNumber: 'INV-M6', partyId: cust.id, partyName: cust.name, date: day, grandTotal: 500, paidAmount: 500, balanceAmount: 0 }),
        ],
        vouchers: [
          makeReceiptVoucher(cust, {
            id: 'VCH-M5',
            voucherNumber: 'R-M5',
            date: day,
            totalAmount: 500,
            allocationMode: 'MANUAL',
            paymentAllocations: [{ documentType: 'INVOICE', documentId: 'INV-M5', documentNumber: 'INV-M5', amount: 500 }],
          }),
          makeReceiptVoucher(cust, {
            id: 'VCH-M6',
            voucherNumber: 'R-M6',
            date: day,
            totalAmount: 500,
            allocationMode: 'MANUAL',
            paymentAllocations: [{ documentType: 'INVOICE', documentId: 'INV-M6', documentNumber: 'INV-M6', amount: 500 }],
          }),
        ],
      },
      [
        {
          label: 'one-linked-one-unlinked(UNALLOCATED)',
          state: {
            party: cust,
            invoices: [
              makeInvoice({ id: 'INV-M5', invoiceNumber: 'INV-M5', partyId: cust.id, partyName: cust.name, date: day, grandTotal: 500, paidAmount: 500, balanceAmount: 0 }),
              makeInvoice({ id: 'INV-M6', invoiceNumber: 'INV-M6', partyId: cust.id, partyName: cust.name, date: day, grandTotal: 500, paidAmount: 0, balanceAmount: 500 }),
            ],
            vouchers: [
              makeReceiptVoucher(cust, {
                id: 'VCH-M5',
                voucherNumber: 'R-M5',
                date: day,
                totalAmount: 500,
                allocationMode: 'MANUAL',
                paymentAllocations: [{ documentType: 'INVOICE', documentId: 'INV-M5', documentNumber: 'INV-M5', amount: 500 }],
              }),
              makeReceiptVoucher(cust, {
                id: 'VCH-M6',
                voucherNumber: 'R-M6',
                date: day,
                totalAmount: 500,
                allocationMode: 'UNALLOCATED',
              }),
            ],
          },
        },
        {
          label: 'one-linked-one-unlinked(undefined)',
          state: {
            party: cust,
            invoices: [
              makeInvoice({ id: 'INV-M5', invoiceNumber: 'INV-M5', partyId: cust.id, partyName: cust.name, date: day, grandTotal: 500, paidAmount: 500, balanceAmount: 0 }),
              makeInvoice({ id: 'INV-M6', invoiceNumber: 'INV-M6', partyId: cust.id, partyName: cust.name, date: day, grandTotal: 500, paidAmount: 0, balanceAmount: 500 }),
            ],
            vouchers: [
              makeReceiptVoucher(cust, {
                id: 'VCH-M5',
                voucherNumber: 'R-M5',
                date: day,
                totalAmount: 500,
                allocationMode: 'MANUAL',
                paymentAllocations: [{ documentType: 'INVOICE', documentId: 'INV-M5', documentNumber: 'INV-M5', amount: 500 }],
              }),
              makeReceiptVoucher(cust, {
                id: 'VCH-M6',
                voucherNumber: 'R-M6',
                date: day,
                totalAmount: 500,
              }),
            ],
          },
        },
      ],
      0
    );
  });
});
