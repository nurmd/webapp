import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  comparePassbookEntries,
  usePartyPassbook,
  type PassbookEntry,
  type UsePartyPassbookParams,
} from '../components/Parties/usePartyPassbook.ts';
import {
  buildPartyPassbook,
  formatRunningBalanceLabel,
} from '../components/Parties/partyPassbook.ts';
import { getLinkedPaymentCreatedAt } from '../core/accounting/ledger.ts';
import type { Invoice } from '../models/invoice.ts';
import { PartyPassbookTable } from '../components/Parties/PartyPassbookTable.tsx';
import { formatINR } from '../core/utils/formatters.ts';
import type { Party } from '../models/party.ts';
import type { CompanyProfile } from '../models/company.ts';
import type { Voucher } from '../core/accounting/voucherTypes.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type SortableEntry = Omit<PassbookEntry, 'runningBalance'>;

const makeEntry = (
  id: string,
  type: SortableEntry['type'],
  amount: number,
  date: string,
  createdAt?: string
): SortableEntry => ({
  id,
  rawId: id,
  date,
  createdAt,
  docNumber: id.toUpperCase(),
  type,
  description: id,
  debit: type === 'PAYMENT_OUT' ? amount : 0,
  credit: type === 'PAYMENT_IN' ? amount : 0,
  status: 'PAID',
});

const makeSupplier = (): Party => ({
  id: 'PARTY-SUP-1',
  name: 'Sanu',
  type: 'SUPPLIER',
  phone: '9999999999',
  stateCode: '27',
  billingAddress: 'Market Road',
  currentBalance: 0,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
});

const makeCompany = (): CompanyProfile => ({
  id: 'COMP-1',
  businessName: 'Acme Enterprises',
  gstin: '27AABCA1234A1Z5',
  pan: 'AABCA1234A',
  email: 'info@acme.com',
  phone: '9999999999',
  address: '123 Market St',
  pincode: '400001',
  stateCode: '27',
  isGstEnabled: true,
});

const makePaymentVoucher = (
  id: string,
  voucherNumber: string,
  amount: number,
  date: string,
  createdAt: string,
  party: Party
): Voucher => ({
  id,
  voucherNumber,
  voucherType: 'PAYMENT',
  date,
  createdAt,
  narration: `Payment to ${party.name}`,
  totalAmount: amount,
  partyId: party.id,
  partyName: party.name,
  entries: [
    {
      accountId: party.id,
      accountName: party.name,
      debit: amount,
      credit: 0,
      narration: `Payment to ${party.name}`,
    },
    {
      accountId: 'ACC_CASH',
      accountName: 'Cash-in-hand',
      debit: 0,
      credit: amount,
      narration: `Payment to ${party.name}`,
    },
  ],
});

describe('comparePassbookEntries tie-breaking', () => {
  it('orders same-day entries deterministically by createdAt and reverses on descending', () => {
    const early = makeEntry('a', 'PAYMENT_OUT', 1000, '2026-11-10', '2026-11-10T09:15:00.000Z');
    const late = makeEntry('b', 'PAYMENT_OUT', 1500, '2026-11-10', '2026-11-10T09:16:00.000Z');

    expect(comparePassbookEntries(early, late, false)).toBeLessThan(0);
    expect(comparePassbookEntries(early, late, true)).toBeGreaterThan(0);
    expect(comparePassbookEntries(early, late, true)).toBe(
      -comparePassbookEntries(early, late, false)
    );
    expect(comparePassbookEntries(late, early, true)).toBeLessThan(0);
  });

  it('falls back to id when date and createdAt are identical', () => {
    const first = makeEntry('vchr-1', 'PAYMENT_OUT', 500, '2026-11-10', '2026-11-10T09:15:00.000Z');
    const second = makeEntry('vchr-2', 'PAYMENT_OUT', 700, '2026-11-10', '2026-11-10T09:15:00.000Z');

    expect(comparePassbookEntries(first, second, false)).toBeLessThan(0);
    expect(comparePassbookEntries(first, second, true)).toBeGreaterThan(0);
  });

  it('keeps the OPENING baseline first ascending and last descending', () => {
    const opening = makeEntry('opening-1', 'OPENING', 0, '2026-01-01');
    const payment = makeEntry('vchr-1', 'PAYMENT_OUT', 500, '2026-11-10', '2026-11-10T09:15:00.000Z');

    expect(comparePassbookEntries(opening, payment, false)).toBeLessThan(0);
    expect(comparePassbookEntries(opening, payment, true)).toBeGreaterThan(0);
  });
});

describe('usePartyPassbook closing balance and total paid', () => {
  let container: HTMLDivElement;
  let root: Root;
  let latest: ReturnType<typeof usePartyPassbook> | null;

  const Harness = (props: UsePartyPassbookParams) => {
    latest = usePartyPassbook(props);
    return null;
  };

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    latest = null;
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('shows the closing balance on the top NEWEST row for same-day vouchers and counts them in totalPaid', () => {
    const party = makeSupplier();
    const company = makeCompany();
    const vouchers: Voucher[] = [
      makePaymentVoucher('v1', 'PV/1', 150, '2026-11-05', '2026-11-05T19:15:00.000Z', party),
      makePaymentVoucher('v2', 'PV/2', 200, '2026-11-08', '2026-11-08T18:40:00.000Z', party),
      makePaymentVoucher('v3', 'PV/3', 1000, '2026-11-10', '2026-11-10T09:15:20.000Z', party),
      makePaymentVoucher('v4', 'PV/4', 1500, '2026-11-10', '2026-11-10T09:15:40.000Z', party),
    ];

    act(() => {
      root.render(<Harness party={party} company={company} vouchers={vouchers} />);
    });

    expect(latest).not.toBeNull();
    const result = latest!;

    expect(result.totalPaid).toBe(2850);
    expect(result.totalBilled).toBe(0);
    expect(result.passbook).toHaveLength(4);
    // Unified sign convention: debit - credit (+ = advance/receivable, - = payable/credit)
    expect(result.passbook[result.passbook.length - 1].runningBalance).toBe(2850);
    expect(result.liveNetBalance).toBe(2850);

    // NEWEST view must be the exact reverse of the chronological order, so the top row
    // carries the closing running balance rather than a stale one.
    const newest = result.filteredPassbook;
    expect(newest).toHaveLength(4);
    expect(newest[0].id).toBe('vchr-v4');
    expect(newest[0].runningBalance).toBe(2850);
    expect(newest[newest.length - 1].id).toBe('vchr-v1');
    expect(newest[newest.length - 1].runningBalance).toBe(150);

    const chronologicalIds = result.passbook.map((e) => e.id);
    expect(newest.map((e) => e.id)).toEqual([...chronologicalIds].reverse());
  });
});

describe('formatRunningBalanceLabel & PartyPassbookTable running balance sign', () => {
  it('formats customer and supplier running balances with Receivable/Credit, Payable/Advance, and Settled', () => {
    expect(formatRunningBalanceLabel(500, 'CUSTOMER', formatINR)).toBe(`${formatINR(500)} Receivable`);
    expect(formatRunningBalanceLabel(-500, 'CUSTOMER', formatINR)).toBe(`${formatINR(500)} Credit`);
    expect(formatRunningBalanceLabel(0, 'CUSTOMER', formatINR)).toBe('Settled');

    expect(formatRunningBalanceLabel(500, 'SUPPLIER', formatINR)).toBe(`${formatINR(500)} Advance`);
    expect(formatRunningBalanceLabel(-500, 'SUPPLIER', formatINR)).toBe(`${formatINR(500)} Payable`);
    expect(formatRunningBalanceLabel(0, 'SUPPLIER', formatINR)).toBe('Settled');
  });

  it('renders Bal: with Credit, Settled, and Receivable in PartyPassbookTable for a customer', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    const entries: PassbookEntry[] = [
      {
        id: 'e-neg',
        date: '2026-11-01',
        docNumber: 'RCPT-1',
        type: 'PAYMENT_IN',
        description: 'Advance',
        debit: 0,
        credit: 500,
        runningBalance: -500,
      },
      {
        id: 'e-zero',
        date: '2026-11-02',
        docNumber: 'INV-1',
        type: 'SALE',
        description: 'Settled sale',
        debit: 500,
        credit: 0,
        runningBalance: 0,
      },
      {
        id: 'e-pos',
        date: '2026-11-03',
        docNumber: 'INV-2',
        type: 'SALE',
        description: 'Due sale',
        debit: 300,
        credit: 0,
        runningBalance: 300,
      },
    ];

    try {
      act(() => {
        root.render(
          <PartyPassbookTable
            filteredPassbook={entries}
            partyType="CUSTOMER"
            txnFilter="ALL"
            setTxnFilter={() => {}}
            txnSortOrder="NEWEST"
            setTxnSortOrder={() => {}}
            searchTxn=""
            setSearchTxn={() => {}}
            onTransactionClick={() => {}}
          />
        );
      });

      const text = container.textContent || '';
      expect(text).toContain(`Bal: ${formatINR(500)} Credit`);
      expect(text).toContain('Bal: Settled');
      expect(text).toContain(`Bal: ${formatINR(300)} Receivable`);
    } finally {
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  });
});

describe('linked invoice and payment passbook ordering', () => {
  const customer: Party = {
    id: 'PARTY-CUST-ORD',
    name: 'Order Test Customer',
    type: 'CUSTOMER',
    phone: '9876500000',
    stateCode: '27',
    billingAddress: 'Pune',
    currentBalance: 0,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
  };

  const makeInv = (id: string, date: string, createdAt: string, total = 1000, paid = 1000): Invoice => ({
    id,
    invoiceNumber: id,
    invoiceType: 'B2B',
    date,
    partyId: customer.id,
    partyName: customer.name,
    partyAddress: 'Pune',
    partyStateCode: '27',
    placeOfSupplyStateCode: '27',
    isIntraState: true,
    items: [],
    totalGrossAmount: total,
    totalDiscount: 0,
    totalTaxableAmount: total,
    totalCgst: 0,
    totalSgst: 0,
    totalIgst: 0,
    totalCess: 0,
    totalTax: 0,
    roundOff: 0,
    grandTotal: total,
    amountInWords: '',
    paidAmount: paid,
    balanceAmount: Math.max(0, total - paid),
    paymentStatus: paid >= total ? 'PAID' : paid > 0 ? 'PARTIAL' : 'UNPAID',
    paymentMode: paid > 0 ? 'UPI' : 'CREDIT',
    createdAt,
    updatedAt: createdAt,
  });

  it('sorts same-day linked payment strictly by its own stored createdAt timestamp', () => {
    const inv = makeInv('INV-ORD-1', '2026-11-10', '2026-11-10T10:05:00.000Z', 1000, 1000);
    const linkedRcpt: Voucher = {
      id: 'VCH-ORD-1',
      voucherNumber: 'RCPT-ORD-1',
      voucherType: 'RECEIPT',
      date: '2026-11-10',
      createdAt: '2026-11-10T10:00:00.000Z', // created before invoice timestamp
      narration: 'Linked receipt',
      totalAmount: 1000,
      partyId: customer.id,
      partyName: customer.name,
      paymentAllocations: [
        { documentType: 'INVOICE', documentId: inv.id, documentNumber: inv.invoiceNumber, amount: 1000 },
      ],
      entries: [
        { accountId: 'ACC_BANK', accountName: 'Bank', debit: 1000, credit: 0 },
        { accountId: customer.id, accountName: customer.name, debit: 0, credit: 1000 },
      ],
    };
    const otherInv = makeInv('INV-ORD-2', '2026-11-10', '2026-11-10T10:02:00.000Z', 500, 0);

    const asc = buildPartyPassbook({
      party: customer,
      invoices: [inv, otherInv],
      vouchers: [linkedRcpt],
    });
    expect(asc.map((e) => e.id)).toEqual(['vchr-VCH-ORD-1', 'sale-INV-ORD-2', 'sale-INV-ORD-1']);
    expect(asc.find((e) => e.id === 'vchr-VCH-ORD-1')?.date).toBe('2026-11-10');
    expect(asc[asc.length - 1].runningBalance).toBe(500);

    const desc = [...asc].sort((a, b) => comparePassbookEntries(a, b, true));
    expect(desc.map((e) => e.id)).toEqual(['sale-INV-ORD-1', 'sale-INV-ORD-2', 'vchr-VCH-ORD-1']);

    // Direct comparator strictly follows createdAt in both directions
    const invEntry = asc.find((e) => e.id === 'sale-INV-ORD-1')!;
    const payEntry = asc.find((e) => e.id === 'vchr-VCH-ORD-1')!;
    expect(comparePassbookEntries(payEntry, invEntry, false)).toBeLessThan(0);
    expect(comparePassbookEntries(invEntry, payEntry, false)).toBeGreaterThan(0);
    expect(comparePassbookEntries(invEntry, payEntry, true)).toBeLessThan(0);
    expect(comparePassbookEntries(payEntry, invEntry, true)).toBeGreaterThan(0);
  });

  it('keeps source-linked receipt on its own stored date without moving it to the invoice date', () => {
    const inv = makeInv('INV-SRC-1', '2026-11-05', '2026-11-05T10:00:00.000Z', 800, 800);
    const srcRcpt: Voucher = {
      id: 'VCH-SRC-1',
      voucherNumber: 'RCPT-SRC-1',
      voucherType: 'RECEIPT',
      date: '2026-11-07',
      createdAt: '2026-11-07T09:00:00.000Z',
      narration: 'Source-linked receipt',
      totalAmount: 800,
      partyId: customer.id,
      partyName: customer.name,
      sourceDocumentType: 'INVOICE',
      sourceDocumentId: inv.id,
      sourceDocumentNumber: inv.invoiceNumber,
      entries: [
        { accountId: 'ACC_CASH', accountName: 'Cash', debit: 800, credit: 0 },
        { accountId: customer.id, accountName: customer.name, debit: 0, credit: 800 },
      ],
    };
    const laterInv = makeInv('INV-LATER-1', '2026-11-06', '2026-11-06T10:00:00.000Z', 200, 0);

    const asc = buildPartyPassbook({
      party: customer,
      invoices: [inv, laterInv],
      vouchers: [srcRcpt],
    });
    expect(asc.map((e) => e.id)).toEqual(['sale-INV-SRC-1', 'sale-INV-LATER-1', 'vchr-VCH-SRC-1']);
    // Stored voucher date is untouched and stays on 2026-11-07
    expect(srcRcpt.date).toBe('2026-11-07');
    expect(asc.find((e) => e.id === 'vchr-VCH-SRC-1')?.date).toBe('2026-11-07');

    // Descending via usePartyPassbook places 2026-11-07 payment above 2026-11-06 and 2026-11-05 invoices
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    let latest: ReturnType<typeof usePartyPassbook> | null = null;
    const Harness = (props: UsePartyPassbookParams) => {
      latest = usePartyPassbook(props);
      return null;
    };
    try {
      act(() => {
        root.render(
          <Harness
            party={customer}
            company={makeCompany()}
            invoices={[inv, laterInv]}
            vouchers={[srcRcpt]}
          />
        );
      });
      expect(latest!.filteredPassbook.map((e) => e.id)).toEqual([
        'vchr-VCH-SRC-1',
        'sale-INV-LATER-1',
        'sale-INV-SRC-1',
      ]);
    } finally {
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('stamps upfront payment vouchers exactly 1s newer via getLinkedPaymentCreatedAt so NEWEST puts payment above its bill', () => {
    const baseIso = '2026-11-12T10:15:30.000Z';
    expect(getLinkedPaymentCreatedAt(baseIso)).toBe('2026-11-12T10:15:31.000Z');

    const before = Date.now();
    const fallbackMs = new Date(getLinkedPaymentCreatedAt('not-a-date')).getTime();
    const after = Date.now();
    expect(fallbackMs).toBeGreaterThanOrEqual(before + 1000);
    expect(fallbackMs).toBeLessThanOrEqual(after + 1000);

    const inv = makeInv('INV-UP-1', '2026-11-12', baseIso, 1200, 1200);
    const upfrontRcpt: Voucher = {
      id: 'VCH-UP-1',
      voucherNumber: 'INV-INV-UP-1',
      voucherType: 'RECEIPT',
      date: inv.date,
      createdAt: getLinkedPaymentCreatedAt(inv.createdAt),
      narration: 'Upfront payment',
      totalAmount: 1200,
      partyId: customer.id,
      partyName: customer.name,
      sourceDocumentType: 'INVOICE',
      sourceDocumentId: inv.id,
      sourceDocumentNumber: inv.invoiceNumber,
      entries: [
        { accountId: 'ACC_CASH', accountName: 'Cash', debit: 1200, credit: 0 },
        { accountId: customer.id, accountName: customer.name, debit: 0, credit: 1200 },
      ],
    };

    const asc = buildPartyPassbook({
      party: customer,
      invoices: [inv],
      vouchers: [upfrontRcpt],
    });
    expect(asc.map((e) => e.id)).toEqual(['sale-INV-UP-1', 'vchr-VCH-UP-1']);

    const desc = [...asc].sort((a, b) => comparePassbookEntries(a, b, true));
    expect(desc.map((e) => e.id)).toEqual(['vchr-VCH-UP-1', 'sale-INV-UP-1']);
    expect(upfrontRcpt.date).toBe('2026-11-12');

    // Supplier purchase side: upfront payment voucher +1s newer also sorts above bill in NEWEST
    const supplier: Party = { ...customer, id: 'PARTY-SUP-UP', type: 'SUPPLIER', name: 'Upfront Supplier' };
    const bill: any = {
      id: 'PUR-UP-1',
      billNumber: 'PUR-UP-1',
      date: '2026-11-12',
      createdAt: baseIso,
      updatedAt: baseIso,
      supplierId: supplier.id,
      supplierName: supplier.name,
      purchaseType: 'BILL',
      items: [],
      grandTotal: 900,
      paidAmount: 900,
      balanceAmount: 0,
      paymentStatus: 'PAID',
      paymentMode: 'CASH',
    };
    const upfrontPay: Voucher = {
      id: 'VCH-PAY-UP-1',
      voucherNumber: 'PUR-PUR-UP-1',
      voucherType: 'PAYMENT',
      date: bill.date,
      createdAt: getLinkedPaymentCreatedAt(bill.createdAt),
      narration: 'Upfront payment',
      totalAmount: 900,
      partyId: supplier.id,
      partyName: supplier.name,
      sourceDocumentType: 'PURCHASE',
      sourceDocumentId: bill.id,
      sourceDocumentNumber: bill.billNumber,
      entries: [
        { accountId: supplier.id, accountName: supplier.name, debit: 900, credit: 0 },
        { accountId: 'ACC_CASH', accountName: 'Cash', debit: 0, credit: 900 },
      ],
    };
    const supAsc = buildPartyPassbook({ party: supplier, purchases: [bill], vouchers: [upfrontPay] });
    expect(supAsc.map((e) => e.id)).toEqual(['pur-PUR-UP-1', 'vchr-VCH-PAY-UP-1']);
    const supDesc = [...supAsc].sort((a, b) => comparePassbookEntries(a, b, true));
    expect(supDesc.map((e) => e.id)).toEqual(['vchr-VCH-PAY-UP-1', 'pur-PUR-UP-1']);
  });

  it('keeps unlinked payments strictly in their own date order', () => {
    const earlyUnlinked: SortableEntry = makeEntry('u-1', 'PAYMENT_IN', 300, '2026-11-02', '2026-11-02T10:00:00.000Z');
    const midSale: SortableEntry = {
      id: 'sale-1',
      rawId: 'INV-MID',
      date: '2026-11-05',
      createdAt: '2026-11-05T10:00:00.000Z',
      docNumber: 'INV-MID',
      type: 'SALE',
      description: 'Mid sale',
      debit: 500,
      credit: 0,
    };
    const lateUnlinked: SortableEntry = makeEntry('u-2', 'PAYMENT_IN', 400, '2026-11-08', '2026-11-08T10:00:00.000Z');

    const asc = [lateUnlinked, midSale, earlyUnlinked].sort((a, b) => comparePassbookEntries(a, b, false));
    expect(asc.map((e) => e.id)).toEqual(['u-1', 'sale-1', 'u-2']);

    const desc = [earlyUnlinked, midSale, lateUnlinked].sort((a, b) => comparePassbookEntries(a, b, true));
    expect(desc.map((e) => e.id)).toEqual(['u-2', 'sale-1', 'u-1']);
  });
});
