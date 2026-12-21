// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { computePartyDues } from '../core/accounting/partyDues.ts';
import { computePartyBalance } from '../core/accounting/partyBalance.ts';
import { computeNetSalesTotal } from '../core/accounting/salesTotals.ts';
import type { Party } from '../models/party.ts';
import type { Invoice } from '../models/invoice.ts';

const makeParty = (overrides: Partial<Party>): Party => ({
  id: 'PTY-TEST',
  name: 'Test Party',
  type: 'CUSTOMER',
  phone: '',
  stateCode: '18',
  billingAddress: '',
  currentBalance: 0,
  createdAt: '2026-04-01T00:00:00.000Z',
  updatedAt: '2026-04-01T00:00:00.000Z',
  ...overrides,
});

describe('computePartyDues', () => {
  it('keeps customer credits and supplier advances out of due totals', () => {
    const summary = computePartyDues([
      makeParty({ id: 'C-1', name: 'Customer Due', currentBalance: 5000 }),
      makeParty({ id: 'C-2', name: 'Customer Credit', currentBalance: -500 }),
      makeParty({ id: 'S-1', name: 'Supplier Due', type: 'SUPPLIER', currentBalance: -3000 }),
      makeParty({ id: 'S-2', name: 'Supplier Advance', type: 'SUPPLIER', currentBalance: 200 }),
      makeParty({ id: 'C-3', name: 'Settled Customer', currentBalance: 0 }),
    ]);

    expect(summary.totalReceivables).toBe(5000);
    expect(summary.totalPayables).toBe(3000);
    expect(summary.debtorParties.map((p) => p.id)).toEqual(['C-1']);
    expect(summary.creditorParties.map((p) => p.id)).toEqual(['S-1']);
    expect(summary.creditCustomers.map((p) => p.id)).toEqual(['C-2']);
    expect(summary.advanceSuppliers.map((p) => p.id)).toEqual(['S-2']);
  });

  it('delegates to computePartyBalance when collections are provided and classifies strictly by sign', () => {
    const custDue = makeParty({ id: 'C-DUE', name: 'Customer Due', type: 'CUSTOMER', openingBalance: 1000, openingBalanceType: 'TO_RECEIVE' });
    const custCredit = makeParty({ id: 'C-CRD', name: 'Customer Credit', type: 'CUSTOMER', openingBalance: 150, openingBalanceType: 'TO_PAY' });
    const suppPayable = makeParty({ id: 'S-PAY', name: 'Supplier Payable', type: 'SUPPLIER', openingBalance: 400, openingBalanceType: 'TO_PAY' });
    const suppReceivable = makeParty({ id: 'S-RCV', name: 'Supplier Receivable', type: 'SUPPLIER', openingBalance: 300, openingBalanceType: 'TO_RECEIVE' });

    const parties = [custDue, custCredit, suppPayable, suppReceivable];
    const collections = { invoices: [], purchases: [], vouchers: [] };
    const summary = computePartyDues(parties, collections);

    // Supplier with net +300 -> counted as receivable/debtor (and advanceSuppliers), not payable
    expect(summary.debtorParties.map((p) => p.id)).toEqual(['C-DUE', 'S-RCV']);
    expect(summary.advanceSuppliers.map((p) => p.id)).toEqual(['S-RCV']);

    // Customer with net -150 -> counted as payable/creditor and in creditCustomers
    expect(summary.creditorParties.map((p) => p.id)).toEqual(['C-CRD', 'S-PAY']);
    expect(summary.creditCustomers.map((p) => p.id)).toEqual(['C-CRD']);

    // Totals equal the sum of per-party engine nets
    const expectedReceivables = parties
      .map((p) => computePartyBalance(p, collections).net)
      .filter((n) => n > 0)
      .reduce((s, n) => s + n, 0);
    const expectedPayables = parties
      .map((p) => computePartyBalance(p, collections).net)
      .filter((n) => n < 0)
      .reduce((s, n) => s + -n, 0);

    expect(summary.totalReceivables).toBe(expectedReceivables);
    expect(summary.totalReceivables).toBe(1300);
    expect(summary.totalPayables).toBe(expectedPayables);
    expect(summary.totalPayables).toBe(550);
  });
});

describe('computeNetSalesTotal', () => {
  it('subtracts CREDIT_NOTE grand totals and excludes cancelled invoices', () => {
    const base: Invoice = {
      id: 'INV-1',
      invoiceNumber: 'INV/26-27/0001',
      invoiceType: 'B2CS',
      date: '2026-11-01',
      partyName: 'Aarav Traders',
      partyAddress: '',
      partyStateCode: '18',
      placeOfSupplyStateCode: '18',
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
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
    };

    const sale1000: Invoice = { ...base, id: 'INV-1000', grandTotal: 1000 };
    const cn200: Invoice = { ...base, id: 'CN-200', invoiceType: 'CREDIT_NOTE', grandTotal: 200 };
    const cancelled500: Invoice = { ...base, id: 'INV-CAN-500', grandTotal: 500, isCancelled: true };

    expect(computeNetSalesTotal([sale1000, cn200, cancelled500])).toBe(800);
  });
});
