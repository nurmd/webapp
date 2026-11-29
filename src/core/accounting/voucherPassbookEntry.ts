import { Voucher } from './voucherTypes.ts';
import { inferVoucherPaymentMode } from './paymentAllocation.ts';
import type { PassbookEntry } from '../../components/Parties/usePartyPassbook.ts';

export function buildVoucherPassbookEntry(voucher: Voucher): PassbookEntry {
  return {
    id: `vchr-${voucher.id}`,
    rawId: voucher.id,
    date: voucher.date,
    docNumber: voucher.voucherNumber,
    type: voucher.voucherType === 'RECEIPT' ? 'PAYMENT_IN' : 'PAYMENT_OUT',
    description: voucher.narration || '',
    debit: voucher.voucherType === 'PAYMENT' ? voucher.totalAmount : 0,
    credit: voucher.voucherType === 'RECEIPT' ? voucher.totalAmount : 0,
    runningBalance: 0,
    status: 'PAID',
    paymentMode: inferVoucherPaymentMode(voucher),
    rawVoucher: voucher,
  };
}
