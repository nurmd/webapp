import type { Invoice } from '../../models/invoice.ts';
import type { PurchaseBill } from '../../models/purchase.ts';
import type { Voucher } from './voucherTypes.ts';
import { toPaise } from '../money.ts';

function getInvoiceNonCnPaidPaise(inv: Invoice): number {
  if (inv.paymentSplits && inv.paymentSplits.length > 0) {
    return inv.paymentSplits
      .filter((s) => s.mode !== 'CREDIT' && s.mode !== 'CREDIT_NOTE')
      .reduce((sum, s) => sum + toPaise(Number(s.amount) || 0), 0);
  }
  return toPaise(Number(inv.paidAmount) || 0);
}

function isEligibleUnallocatedVoucher(
  v: Voucher,
  voucherType: 'RECEIPT' | 'PAYMENT'
): boolean {
  return (
    !v.isCancelled &&
    !v.isReversed &&
    v.voucherType === voucherType &&
    (!v.paymentAllocations || v.paymentAllocations.length === 0) &&
    Boolean(v.date) &&
    toPaise(Number(v.totalAmount) || 0) > 0
  );
}

interface DatedPaiseItem {
  id: string;
  date: string;
  paise: number;
}

function matchOneToOneByDateAndPaise(
  documents: DatedPaiseItem[],
  vouchers: DatedPaiseItem[]
): { matchedVoucherIds: Set<string>; matchedDocumentIds: Set<string> } {
  const matchedVoucherIds = new Set<string>();
  const matchedDocumentIds = new Set<string>();

  const sortedDocs = [...documents].sort(
    (a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)
  );
  const sortedVouchers = [...vouchers].sort(
    (a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)
  );

  for (const vch of sortedVouchers) {
    const match = sortedDocs.find(
      (doc) =>
        !matchedDocumentIds.has(doc.id) &&
        doc.date === vch.date &&
        doc.paise === vch.paise
    );
    if (match) {
      matchedVoucherIds.add(vch.id);
      matchedDocumentIds.add(match.id);
    }
  }

  return { matchedVoucherIds, matchedDocumentIds };
}

/**
 * Conservative one-to-one matcher linking unallocated receipt vouchers
 * (no paymentAllocations entries) to active paid sales invoices on the exact
 * same calendar date with the exact same paid amount in paise.
 *
 * Prevents an unallocated receipt that represents an invoice's own payment
 * from being double-counted as a customer advance.
 */
export function matchUnallocatedReceipts(
  invoices: Invoice[],
  receipts: Voucher[]
): { matchedReceiptIds: Set<string>; matchedInvoiceIds: Set<string> } {
  const eligibleInvoices = invoices
    .filter(
      (inv) =>
        !inv.isCancelled &&
        inv.invoiceType !== 'ESTIMATE' &&
        inv.invoiceType !== 'SALES_ORDER' &&
        inv.invoiceType !== 'DELIVERY_CHALLAN' &&
        inv.invoiceType !== 'CREDIT_NOTE' &&
        Boolean(inv.date) &&
        getInvoiceNonCnPaidPaise(inv) > 0
    )
    .map((inv) => ({
      id: inv.id,
      date: inv.date,
      paise: getInvoiceNonCnPaidPaise(inv),
    }));

  const eligibleReceipts = receipts
    .filter((v) => isEligibleUnallocatedVoucher(v, 'RECEIPT'))
    .map((v) => ({
      id: v.id,
      date: v.date,
      paise: toPaise(Number(v.totalAmount) || 0),
    }));

  const { matchedVoucherIds, matchedDocumentIds } = matchOneToOneByDateAndPaise(
    eligibleInvoices,
    eligibleReceipts
  );

  return {
    matchedReceiptIds: matchedVoucherIds,
    matchedInvoiceIds: matchedDocumentIds,
  };
}

/**
 * Symmetric conservative one-to-one matcher for unallocated supplier payment
 * vouchers against active paid purchase bills.
 */
export function matchUnallocatedPaymentsToPurchases(
  purchases: PurchaseBill[],
  payments: Voucher[]
): { matchedPaymentIds: Set<string>; matchedPurchaseIds: Set<string> } {
  const eligiblePurchases = purchases
    .filter(
      (pur) =>
        !pur.isCancelled &&
        pur.purchaseType !== 'PO' &&
        pur.purchaseType !== 'CHALLAN' &&
        pur.purchaseType !== 'RETURN' &&
        pur.noteType !== 'D' &&
        Boolean(pur.date) &&
        toPaise(Number(pur.paidAmount) || 0) > 0
    )
    .map((pur) => ({
      id: pur.id,
      date: pur.date,
      paise: toPaise(Number(pur.paidAmount) || 0),
    }));

  const eligiblePayments = payments
    .filter((v) => isEligibleUnallocatedVoucher(v, 'PAYMENT'))
    .map((v) => ({
      id: v.id,
      date: v.date,
      paise: toPaise(Number(v.totalAmount) || 0),
    }));

  const { matchedVoucherIds, matchedDocumentIds } = matchOneToOneByDateAndPaise(
    eligiblePurchases,
    eligiblePayments
  );

  return {
    matchedPaymentIds: matchedVoucherIds,
    matchedPurchaseIds: matchedDocumentIds,
  };
}

/**
 * Symmetric conservative one-to-one matcher linking unallocated payment vouchers
 * (refunds) to active settled sales credit notes on the exact same calendar date
 * with the exact same paid amount in paise.
 */
export function matchUnallocatedPaymentsToCreditNotes(
  invoices: Invoice[],
  payments: Voucher[]
): { matchedPaymentIds: Set<string>; matchedCreditNoteIds: Set<string> } {
  const eligibleCreditNotes = invoices
    .filter(
      (inv) =>
        !inv.isCancelled &&
        inv.invoiceType === 'CREDIT_NOTE' &&
        Boolean(inv.date) &&
        getInvoiceNonCnPaidPaise(inv) > 0
    )
    .map((inv) => ({
      id: inv.id,
      date: inv.date,
      paise: getInvoiceNonCnPaidPaise(inv),
    }));

  const eligiblePayments = payments
    .filter((v) => isEligibleUnallocatedVoucher(v, 'PAYMENT'))
    .map((v) => ({
      id: v.id,
      date: v.date,
      paise: toPaise(Number(v.totalAmount) || 0),
    }));

  const { matchedVoucherIds, matchedDocumentIds } = matchOneToOneByDateAndPaise(
    eligibleCreditNotes,
    eligiblePayments
  );

  return {
    matchedPaymentIds: matchedVoucherIds,
    matchedCreditNoteIds: matchedDocumentIds,
  };
}

/**
 * Mirror conservative one-to-one matcher linking unallocated receipt vouchers
 * (supplier refunds) to active settled purchase debit notes / returns.
 */
export function matchUnallocatedReceiptsToDebitNotes(
  purchases: PurchaseBill[],
  receipts: Voucher[]
): { matchedReceiptIds: Set<string>; matchedDebitNoteIds: Set<string> } {
  const eligibleDebitNotes = purchases
    .filter(
      (pur) =>
        !pur.isCancelled &&
        (pur.purchaseType === 'RETURN' || pur.noteType === 'D') &&
        Boolean(pur.date) &&
        toPaise(Number(pur.paidAmount) || 0) > 0
    )
    .map((pur) => ({
      id: pur.id,
      date: pur.date,
      paise: toPaise(Number(pur.paidAmount) || 0),
    }));

  const eligibleReceipts = receipts
    .filter((v) => isEligibleUnallocatedVoucher(v, 'RECEIPT'))
    .map((v) => ({
      id: v.id,
      date: v.date,
      paise: toPaise(Number(v.totalAmount) || 0),
    }));

  const { matchedVoucherIds, matchedDocumentIds } = matchOneToOneByDateAndPaise(
    eligibleDebitNotes,
    eligibleReceipts
  );

  return {
    matchedReceiptIds: matchedVoucherIds,
    matchedDebitNoteIds: matchedDocumentIds,
  };
}
