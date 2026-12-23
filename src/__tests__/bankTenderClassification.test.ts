import { describe, it, expect } from 'vitest';
import {
  isBankTenderMode,
  isBankAccountId,
} from '../core/accounting/paymentSplitUtils.ts';
import { inferVoucherPaymentMode } from '../core/accounting/paymentAllocation.ts';
import { buildPartyPassbook } from '../components/Parties/partyPassbook.ts';
import type { Voucher } from '../core/accounting/voucherTypes.ts';
import type { Party } from '../models/party.ts';

describe('Canonical Bank-Tender & Bank-Account Classification (Phase 6)', () => {
  it('isBankTenderMode classifies BANK_TRANSFER and standard bank modes as true and CASH as false', () => {
    expect(isBankTenderMode('BANK_TRANSFER')).toBe(true);
    expect(isBankTenderMode('UPI')).toBe(true);
    expect(isBankTenderMode('NET_BANKING')).toBe(true);
    expect(isBankTenderMode('BANK')).toBe(true);
    expect(isBankTenderMode('CARD')).toBe(true);
    expect(isBankTenderMode('CHEQUE')).toBe(true);
    expect(isBankTenderMode('CASH')).toBe(false);
    expect(isBankTenderMode('CREDIT')).toBe(false);
  });

  it('isBankAccountId handles BANK*, ACC_BANK*, ACC_CASH, empty, and custom knownAccounts', () => {
    expect(isBankAccountId('BANK-HDFC')).toBe(true);
    expect(isBankAccountId('ACC_BANK_123')).toBe(true);
    expect(isBankAccountId('bank-icici')).toBe(true);
    expect(isBankAccountId('ACC_CASH')).toBe(false);
    expect(isBankAccountId(undefined)).toBe(false);
    expect(isBankAccountId('')).toBe(false);

    const customAccounts = [{ id: 'CUSTOM-LEDGER-9' }, { id: 'ACC_CASH' }];
    expect(isBankAccountId('CUSTOM-LEDGER-9', customAccounts)).toBe(true);
    expect(isBankAccountId('ACC_CASH', customAccounts)).toBe(false);
  });

  it('inferVoucherPaymentMode classifies BANK-HDFC as BANK, UPI narration as UPI, and cash-only as CASH', () => {
    const bankVoucher: Voucher = {
      id: 'V-1',
      voucherNumber: 'RCP-1',
      voucherType: 'RECEIPT',
      date: '2026-05-10',
      totalAmount: 1000,
      narration: 'NEFT receipt',
      entries: [
        { accountId: 'BANK-HDFC', accountName: 'HDFC Current', debit: 1000, credit: 0 },
        { accountId: 'PTY-1', accountName: 'Customer', debit: 0, credit: 1000 },
      ],
      createdAt: '2026-05-10T10:00:00.000Z',
    };
    expect(inferVoucherPaymentMode(bankVoucher)).toBe('BANK');

    const upiVoucher: Voucher = {
      ...bankVoucher,
      id: 'V-2',
      entries: [
        { accountId: 'BANK-HDFC', accountName: 'HDFC Current', debit: 1000, credit: 0, narration: 'Received via UPI' },
        { accountId: 'PTY-1', accountName: 'Customer', debit: 0, credit: 1000 },
      ],
    };
    expect(inferVoucherPaymentMode(upiVoucher)).toBe('UPI');

    const cashVoucher: Voucher = {
      ...bankVoucher,
      id: 'V-3',
      entries: [
        { accountId: 'ACC_CASH', accountName: 'Cash-in-hand', debit: 1000, credit: 0 },
        { accountId: 'PTY-1', accountName: 'Customer', debit: 0, credit: 1000 },
      ],
    };
    expect(inferVoucherPaymentMode(cashVoucher)).toBe('CASH');
  });

  it('buildPartyPassbook classifies ACC_CASH + BANK-HDFC as SPLIT and bank-only BANK-HDFC as BANK', () => {
    const party: Party = {
      id: 'PTY-1',
      name: 'Acme Customer',
      type: 'CUSTOMER',
      phone: '9876543210',
      stateCode: '27',
      billingAddress: 'Pune',
      currentBalance: 0,
      createdAt: '2026-04-01T00:00:00.000Z',
      updatedAt: '2026-04-01T00:00:00.000Z',
    };

    const splitVoucher: Voucher = {
      id: 'V-SPLIT',
      voucherNumber: 'RCP-SPLIT',
      voucherType: 'RECEIPT',
      date: '2026-05-10',
      partyId: party.id,
      partyName: party.name,
      totalAmount: 1000,
      narration: 'Split payment',
      entries: [
        { accountId: 'ACC_CASH', accountName: 'Cash-in-hand', debit: 400, credit: 0 },
        { accountId: 'BANK-HDFC', accountName: 'HDFC Current', debit: 600, credit: 0 },
        { accountId: party.id, accountName: party.name, debit: 0, credit: 1000 },
      ],
      createdAt: '2026-05-10T10:00:00.000Z',
    };

    const bankOnlyVoucher: Voucher = {
      id: 'V-BANK',
      voucherNumber: 'RCP-BANK',
      voucherType: 'RECEIPT',
      date: '2026-05-11',
      partyId: party.id,
      partyName: party.name,
      totalAmount: 500,
      narration: 'NEFT transfer',
      entries: [
        { accountId: 'BANK-HDFC', accountName: 'HDFC Current', debit: 500, credit: 0 },
        { accountId: party.id, accountName: party.name, debit: 0, credit: 500 },
      ],
      createdAt: '2026-05-11T10:00:00.000Z',
    };

    const entries = buildPartyPassbook({
      party,
      invoices: [],
      purchases: [],
      vouchers: [splitVoucher, bankOnlyVoucher],
    });

    const splitEntry = entries.find((e) => e.rawId === 'V-SPLIT');
    const bankEntry = entries.find((e) => e.rawId === 'V-BANK');
    expect(splitEntry?.paymentMode).toBe('SPLIT');
    expect(bankEntry?.paymentMode).toBe('BANK');
  });
});
