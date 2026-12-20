import { describe, it, expect } from 'vitest';
import { computePartyBalance } from '../core/accounting/partyBalance.ts';
import { matchUnallocatedReceipts } from '../core/accounting/receiptInvoiceMatching.ts';
import type { Party } from '../models/party.ts';
import type { Invoice } from '../models/invoice.ts';
import type { Voucher } from '../core/accounting/voucherTypes.ts';

function makeCustomer(id = 'CUST-FARHAN', name = 'Farhan'): Party {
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

function makeInv(party: Party, overrides: Partial<Invoice> & { id: string; date: string; grandTotal: number }): Invoice {
  const paidAmount = overrides.paidAmount ?? overrides.grandTotal;
  const balanceAmount = overrides.balanceAmount ?? Math.max(0, overrides.grandTotal - paidAmount);
  return {
    invoiceNumber: overrides.id,
    invoiceType: 'B2CS',
    partyId: party.id,
    partyName: party.name,
    partyAddress: 'Mumbai',
    partyStateCode: '27',
    placeOfSupplyStateCode: '27',
    isIntraState: true,
    items: [],
    totalGrossAmount: overrides.grandTotal,
    totalDiscount: 0,
    totalTaxableAmount: overrides.grandTotal,
    totalCgst: 0,
    totalSgst: 0,
    totalIgst: 0,
    totalCess: 0,
    totalTax: 0,
    roundOff: 0,
    amountInWords: '',
    paidAmount,
    balanceAmount,
    paymentStatus: balanceAmount <= 0 ? 'PAID' : paidAmount > 0 ? 'PARTIAL' : 'UNPAID',
    paymentMode: paidAmount > 0 ? 'CASH' : 'CREDIT',
    createdAt: `${overrides.date}T10:00:00.000Z`,
    updatedAt: `${overrides.date}T10:00:00.000Z`,
    ...overrides,
  };
}

function makeRcpt(party: Party, overrides: Partial<Voucher> & { id: string; date: string; totalAmount: number }): Voucher {
  return {
    voucherNumber: overrides.id,
    voucherType: 'RECEIPT',
    narration: overrides.id,
    partyId: party.id,
    partyName: party.name,
    entries: [
      { accountId: 'ACC_CASH', accountName: 'Cash', debit: overrides.totalAmount, credit: 0 },
      { accountId: party.id, accountName: party.name, debit: 0, credit: overrides.totalAmount },
    ],
    paymentAllocations: [],
    createdAt: `${overrides.date}T10:00:00.000Z`,
    ...overrides,
  };
}

function buildFarhanInvoices(party: Party): Invoice[] {
  return [
    makeInv(party, {
      id: 'INV-A',
      date: '2026-10-12',
      grandTotal: 1560,
      paidAmount: 1560,
      balanceAmount: 0,
      paymentMode: 'SPLIT',
      paymentSplits: [
        { id: 'sa1', mode: 'CASH', amount: 1500 },
        { id: 'sa2', mode: 'CASH', amount: 60 },
      ],
    }),
    makeInv(party, {
      id: 'INV-B',
      date: '2026-10-13',
      grandTotal: 960,
      paidAmount: 960,
      balanceAmount: 0,
      paymentSplits: [{ id: 'sb1', mode: 'CASH', amount: 960 }],
    }),
    makeInv(party, {
      id: 'INV-C',
      date: '2026-10-13',
      grandTotal: 25,
      paidAmount: 25,
      balanceAmount: 0,
      paymentSplits: [{ id: 'sc1', mode: 'CASH', amount: 25 }],
    }),
    makeInv(party, {
      id: 'INV-D',
      date: '2026-10-13',
      grandTotal: 960,
      paidAmount: 960,
      balanceAmount: 0,
      paymentSplits: [{ id: 'sd1', mode: 'CASH', amount: 960 }],
    }),
    makeInv(party, {
      id: 'INV-E',
      date: '2026-11-06',
      grandTotal: 450,
      paidAmount: 190,
      balanceAmount: 260,
      paymentStatus: 'PARTIAL',
      paymentMode: 'SPLIT',
      paymentSplits: [
        { id: 'se1', mode: 'UPI', amount: 190 },
        { id: 'se2', mode: 'CREDIT', amount: 260 },
      ],
    }),
    makeInv(party, {
      id: 'INV-F',
      date: '2026-11-05',
      grandTotal: 450,
      paidAmount: 450,
      balanceAmount: 0,
      paymentMode: 'UPI',
    }),
    makeInv(party, {
      id: 'INV-G',
      date: '2026-10-26',
      grandTotal: 360,
      paidAmount: 360,
      balanceAmount: 0,
      paymentMode: 'UPI',
    }),
  ];
}

function buildFarhanVouchers(party: Party, linkRcpt1 = false): Voucher[] {
  return [
    makeRcpt(party, {
      id: 'RCPT-1',
      date: '2026-10-13',
      totalAmount: 1500,
      ...(linkRcpt1
        ? {
            allocationMode: 'MANUAL',
            paymentAllocations: [
              { documentType: 'INVOICE', documentId: 'INV-A', documentNumber: 'INV-A', amount: 1500 },
            ],
          }
        : {}),
    }),
    makeRcpt(party, {
      id: 'RCPT-2',
      date: '2026-10-19',
      totalAmount: 2005,
    }),
    makeRcpt(party, {
      id: 'RCPT-3',
      date: '2026-11-28',
      totalAmount: 1000,
      allocationMode: 'MANUAL',
      paymentAllocations: [
        { documentType: 'INVOICE', documentId: 'INV-E', documentNumber: 'INV-E', amount: 190 },
        { documentType: 'INVOICE', documentId: 'INV-F', documentNumber: 'INV-F', amount: 450 },
        { documentType: 'INVOICE', documentId: 'INV-G', documentNumber: 'INV-G', amount: 360 },
      ],
    }),
  ];
}

describe('Farhan split & pool unallocated receipt matching', () => {
  it('Farhan-shaped dataset yields net === 260 and excludes matched receipts from advances', () => {
    const farhan = makeCustomer();
    const invoices = buildFarhanInvoices(farhan);
    const vouchers = buildFarhanVouchers(farhan, false);

    const match = matchUnallocatedReceipts(invoices, vouchers);
    expect(match.matchedReceiptIds.has('RCPT-1')).toBe(true);
    expect(match.matchedReceiptIds.has('RCPT-2')).toBe(true);
    expect(match.matchedPaidByInvoiceId.get('INV-A')).toBe(156000);
    expect(match.matchedPaidByInvoiceId.get('INV-B')).toBe(96000);
    expect(match.matchedPaidByInvoiceId.get('INV-C')).toBe(2500);
    expect(match.matchedPaidByInvoiceId.get('INV-D')).toBe(96000);

    const balance = computePartyBalance(farhan, { invoices, vouchers });
    expect(balance.net).toBe(260);
    expect(balance.advances).toBe(0);
  });

  it('linking invariance: explicit 1500 allocation on RCPT-1 yields identical net === 260', () => {
    const farhan = makeCustomer();
    const invoices = buildFarhanInvoices(farhan);
    const unlinkedBalance = computePartyBalance(farhan, {
      invoices,
      vouchers: buildFarhanVouchers(farhan, false),
    });
    const linkedBalance = computePartyBalance(farhan, {
      invoices,
      vouchers: buildFarhanVouchers(farhan, true),
    });

    expect(linkedBalance.net).toBe(260);
    expect(linkedBalance.advances).toBe(0);
    expect(unlinkedBalance.net).toBe(linkedBalance.net);
    expect(unlinkedBalance.advances).toBe(linkedBalance.advances);
  });

  it('receipt 2005 alone (without 1500 receipt) does NOT match anything and stays an advance', () => {
    const farhan = makeCustomer();
    const invoices = buildFarhanInvoices(farhan);
    const vouchers = [
      makeRcpt(farhan, { id: 'RCPT-2', date: '2026-10-19', totalAmount: 2005 }),
      buildFarhanVouchers(farhan, false)[2],
    ];

    const match = matchUnallocatedReceipts(invoices, vouchers);
    expect(match.matchedReceiptIds.has('RCPT-2')).toBe(false);
    expect(match.matchedPaidByInvoiceId.size).toBe(0);

    const balance = computePartyBalance(farhan, { invoices, vouchers });
    expect(balance.advances).toBe(2005);
    expect(balance.net).toBe(260 - 2005);
  });

  it('receipt dated BEFORE the invoice(s) does not split-match or pool-match them', () => {
    const cust = makeCustomer('CUST-EARLY', 'Early');
    const invoices = [
      makeInv(cust, {
        id: 'INV-FUTURE-1',
        date: '2026-10-20',
        grandTotal: 1560,
        paidAmount: 1560,
        balanceAmount: 0,
        paymentMode: 'SPLIT',
        paymentSplits: [
          { id: 'sf1', mode: 'CASH', amount: 1500 },
          { id: 'sf2', mode: 'CASH', amount: 60 },
        ],
      }),
      makeInv(cust, {
        id: 'INV-FUTURE-2',
        date: '2026-10-21',
        grandTotal: 400,
        paidAmount: 400,
        balanceAmount: 0,
      }),
    ];
    const vouchers = [
      makeRcpt(cust, { id: 'RCPT-EARLY-SPLIT', date: '2026-10-10', totalAmount: 1500 }),
      makeRcpt(cust, { id: 'RCPT-EARLY-POOL', date: '2026-10-11', totalAmount: 460 }),
    ];

    const match = matchUnallocatedReceipts(invoices, vouchers);
    expect(match.matchedReceiptIds.size).toBe(0);
    expect(match.matchedPaidByInvoiceId.size).toBe(0);

    const balance = computePartyBalance(cust, { invoices, vouchers });
    expect(balance.advances).toBe(1960);
    expect(balance.net).toBe(-1960);
  });

  it('genuine extra receipt (777) stays an advance and reduces net by 777', () => {
    const farhan = makeCustomer();
    const invoices = buildFarhanInvoices(farhan);
    const vouchers = [
      ...buildFarhanVouchers(farhan, false),
      makeRcpt(farhan, { id: 'RCPT-EXTRA-777', date: '2026-10-25', totalAmount: 777 }),
    ];

    const match = matchUnallocatedReceipts(invoices, vouchers);
    expect(match.matchedReceiptIds.has('RCPT-EXTRA-777')).toBe(false);

    const balance = computePartyBalance(farhan, { invoices, vouchers });
    expect(balance.net).toBe(260 - 777);
    expect(balance.advances).toBe(777);
  });

  it('no double use: two identical 1500 receipts vs one 1500 split matches only one and leaves the other as advance', () => {
    const cust = makeCustomer('CUST-NODUP', 'NoDup');
    const invoices = [
      makeInv(cust, {
        id: 'INV-ONE-SPLIT',
        date: '2026-10-12',
        grandTotal: 1560,
        paidAmount: 1560,
        balanceAmount: 0,
        paymentMode: 'SPLIT',
        paymentSplits: [
          { id: 's1', mode: 'CASH', amount: 1500 },
          { id: 's2', mode: 'CASH', amount: 60 },
        ],
      }),
    ];
    const vouchers = [
      makeRcpt(cust, { id: 'RCPT-1500-A', date: '2026-10-13', totalAmount: 1500 }),
      makeRcpt(cust, { id: 'RCPT-1500-B', date: '2026-10-14', totalAmount: 1500 }),
    ];

    const match = matchUnallocatedReceipts(invoices, vouchers);
    expect(match.matchedReceiptIds.has('RCPT-1500-A')).toBe(true);
    expect(match.matchedReceiptIds.has('RCPT-1500-B')).toBe(false);
    expect(match.matchedPaidByInvoiceId.get('INV-ONE-SPLIT')).toBe(150000);

    const balance = computePartyBalance(cust, { invoices, vouchers });
    // INV-ONE-SPLIT (1560) - directPaid(60) - RCPT-1500-A(1500) - RCPT-1500-B(1500) = -1500
    expect(balance.net).toBe(-1500);
    expect(balance.advances).toBe(1500);
  });
});
