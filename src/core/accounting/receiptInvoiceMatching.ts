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
  const matchedReceiptIds = new Set<string>();
  const matchedInvoiceIds = new Set<string>();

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
      paidPaise: getInvoiceNonCnPaidPaise(inv),
    }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));

  const eligibleReceipts = receipts
    .filter(
      (v) =>
        !v.isCancelled &&
        !v.isReversed &&
        v.voucherType === 'RECEIPT' &&
        (!v.paymentAllocations || v.paymentAllocations.length === 0) &&
        Boolean(v.date) &&
        toPaise(Number(v.totalAmount) || 0) > 0
    )
    .map((v) => ({
      id: v.id,
      date: v.date,
      amountPaise: toPaise(Number(v.totalAmount) || 0),
    }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));

  for (const rcpt of eligibleReceipts) {
    const match = eligibleInvoices.find(
      (inv) =>
        !matchedInvoiceIds.has(inv.id) &&
        inv.date === rcpt.date &&
        inv.paidPaise === rcpt.amountPaise
    );
    if (match) {
      matchedReceiptIds.add(rcpt.id);
      matchedInvoiceIds.add(match.id);
    }
  }

  return { matchedReceiptIds, matchedInvoiceIds };
}

/**
 * Symmetric conservative one-to-one matcher for unallocated supplier payment
 * vouchers against active paid purchase bills.
 */
export function matchUnallocatedPaymentsToPurchases(
  purchases: PurchaseBill[],
  payments: Voucher[]
): { matchedPaymentIds: Set<string>; matchedPurchaseIds: Set<string> } {
  const matchedPaymentIds = new Set<string>();
  const matchedPurchaseIds = new Set<string>();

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
      paidPaise: toPaise(Number(pur.paidAmount) || 0),
    }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));

  const eligiblePayments = payments
    .filter(
      (v) =>
        !v.isCancelled &&
        !v.isReversed &&
        v.voucherType === 'PAYMENT' &&
        (!v.paymentAllocations || v.paymentAllocations.length === 0) &&
        Boolean(v.date) &&
        toPaise(Number(v.totalAmount) || 0) > 0
    )
    .map((v) => ({
      id: v.id,
      date: v.date,
      amountPaise: toPaise(Number(v.totalAmount) || 0),
    }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));

  for (const pay of eligiblePayments) {
    const match = eligiblePurchases.find(
      (pur) =>
        !matchedPurchaseIds.has(pur.id) &&
        pur.date === pay.date &&
        pur.paidPaise === pay.amountPaise
    );
    if (match) {
      matchedPaymentIds.add(pay.id);
      matchedPurchaseIds.add(match.id);
    }
  }

  return { matchedPaymentIds, matchedPurchaseIds };
}
