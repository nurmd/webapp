import type { Invoice } from '../../models/invoice.ts';
import type { PurchaseBill } from '../../models/purchase.ts';
import type { PaymentAllocationDocumentType, Voucher } from './voucherTypes.ts';
import { toPaise } from '../money.ts';

export function getInvoiceNonCnPaidPaise(inv: Invoice): number {
  if (inv.paymentSplits && inv.paymentSplits.length > 0) {
    return inv.paymentSplits
      .filter((s) => s.mode !== 'CREDIT' && s.mode !== 'CREDIT_NOTE')
      .reduce((sum, s) => sum + toPaise(Number(s.amount) || 0), 0);
  }
  if (typeof inv.paidAmount === 'number') {
    return toPaise(inv.paidAmount);
  }
  if (typeof inv.balanceAmount === 'number') {
    return Math.max(0, toPaise(inv.grandTotal) - toPaise(inv.balanceAmount));
  }
  return 0;
}

export function getPurchasePaidPaise(pur: PurchaseBill): number {
  if (typeof pur.paidAmount === 'number') {
    return toPaise(pur.paidAmount);
  }
  if (typeof pur.balanceAmount === 'number') {
    return Math.max(0, toPaise(pur.grandTotal) - toPaise(pur.balanceAmount));
  }
  return 0;
}

/**
 * Computes how much of each linked CREDIT_NOTE's paidAmount is actually a
 * parent-invoice CREDIT_NOTE tender offset (not a cash refund), so linked
 * credit notes reduce the party balance exactly once.
 */
export function getCreditNoteParentOffsetPaiseMap(
  invoices: Invoice[],
  allocatedOutByDocId: Map<string, number>
): Map<string, number> {
  const offsetByCnId = new Map<string, number>();
  const remainingCnSplitByParentId = new Map<string, number>();

  for (const inv of invoices) {
    if (
      inv.isCancelled ||
      inv.invoiceType === 'CREDIT_NOTE' ||
      inv.invoiceType === 'ESTIMATE' ||
      inv.invoiceType === 'SALES_ORDER' ||
      inv.invoiceType === 'DELIVERY_CHALLAN'
    ) {
      continue;
    }
    const cnSplitPaise = (inv.paymentSplits || [])
      .filter((s) => (s.mode || '').toUpperCase() === 'CREDIT_NOTE')
      .reduce((sum, s) => sum + Math.max(0, toPaise(Number(s.amount) || 0)), 0);
    if (cnSplitPaise > 0) {
      remainingCnSplitByParentId.set(inv.id, cnSplitPaise);
    }
  }

  if (remainingCnSplitByParentId.size === 0) {
    return offsetByCnId;
  }

  const linkedCns = invoices
    .filter(
      (inv) =>
        !inv.isCancelled &&
        inv.invoiceType === 'CREDIT_NOTE' &&
        Boolean(inv.originalInvoiceId) &&
        remainingCnSplitByParentId.has(inv.originalInvoiceId!)
    )
    .sort((a, b) => (a.date || '').localeCompare(b.date || '') || a.id.localeCompare(b.id));

  for (const cn of linkedCns) {
    const parentId = cn.originalInvoiceId!;
    const pool = remainingCnSplitByParentId.get(parentId) || 0;
    if (pool <= 0) continue;
    const cnPaidPaise = getInvoiceNonCnPaidPaise(cn);
    const allocatedPaise = allocatedOutByDocId.get(cn.id) || 0;
    const unvoucheredPaidPaise = Math.max(0, cnPaidPaise - allocatedPaise);
    const offsetPaise = Math.min(unvoucheredPaidPaise, pool);
    if (offsetPaise > 0) {
      offsetByCnId.set(cn.id, offsetPaise);
      remainingCnSplitByParentId.set(parentId, pool - offsetPaise);
    }
  }

  return offsetByCnId;
}

/**
 * Aggregates active (non-cancelled, non-reversed) voucher allocations per document ID,
 * capped at each voucher's totalAmount so a corrupt allocation cannot claim more cash
 * than the voucher actually moved. Excludes OPENING-BALANCE pseudo documents.
 */
export function getVoucherAllocatedPaiseByDocumentId(
  vouchers: Voucher[],
  voucherType: 'RECEIPT' | 'PAYMENT',
  documentTypes: PaymentAllocationDocumentType[]
): Map<string, number> {
  const allocatedByDocId = new Map<string, number>();

  for (const v of vouchers) {
    if (v.isCancelled || v.isReversed || v.voucherType !== voucherType) continue;
    const voucherCapPaise = Math.max(0, toPaise(Number(v.totalAmount) || 0));
    if (voucherCapPaise <= 0) continue;

    if (Array.isArray(v.paymentAllocations) && v.paymentAllocations.length > 0) {
      let remainingPaise = voucherCapPaise;
      for (const alloc of v.paymentAllocations) {
        if (remainingPaise <= 0) break;
        if (!alloc.documentId || alloc.documentId.startsWith('OPENING-BALANCE-')) continue;
        if (!documentTypes.includes(alloc.documentType)) continue;
        const rawAllocPaise = Math.max(0, toPaise(Number(alloc.amount) || 0));
        if (rawAllocPaise <= 0) continue;
        const appliedPaise = Math.min(rawAllocPaise, remainingPaise);
        allocatedByDocId.set(
          alloc.documentId,
          (allocatedByDocId.get(alloc.documentId) || 0) + appliedPaise
        );
        remainingPaise -= appliedPaise;
      }
    } else if (
      v.sourceDocumentId &&
      !v.sourceDocumentId.startsWith('OPENING-BALANCE-') &&
      v.sourceDocumentType &&
      documentTypes.includes(v.sourceDocumentType)
    ) {
      allocatedByDocId.set(
        v.sourceDocumentId,
        (allocatedByDocId.get(v.sourceDocumentId) || 0) + voucherCapPaise
      );
    }
  }

  return allocatedByDocId;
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
    !v.sourceDocumentId &&
    v.sourceDocumentNumber !== 'Opening Balance' &&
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
  const allocatedByInvId = getVoucherAllocatedPaiseByDocumentId(receipts, 'RECEIPT', ['INVOICE']);
  const eligibleInvoices = invoices
    .filter(
      (inv) =>
        !inv.isCancelled &&
        inv.invoiceType !== 'ESTIMATE' &&
        inv.invoiceType !== 'SALES_ORDER' &&
        inv.invoiceType !== 'DELIVERY_CHALLAN' &&
        inv.invoiceType !== 'CREDIT_NOTE' &&
        Boolean(inv.date)
    )
    .map((inv) => ({
      id: inv.id,
      date: inv.date,
      paise: Math.max(0, getInvoiceNonCnPaidPaise(inv) - (allocatedByInvId.get(inv.id) || 0)),
    }))
    .filter((doc) => doc.paise > 0);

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
  const allocatedByPurId = getVoucherAllocatedPaiseByDocumentId(payments, 'PAYMENT', ['PURCHASE']);
  const eligiblePurchases = purchases
    .filter(
      (pur) =>
        !pur.isCancelled &&
        pur.purchaseType !== 'PO' &&
        pur.purchaseType !== 'CHALLAN' &&
        pur.purchaseType !== 'RETURN' &&
        pur.noteType !== 'D' &&
        Boolean(pur.date)
    )
    .map((pur) => ({
      id: pur.id,
      date: pur.date,
      paise: Math.max(0, getPurchasePaidPaise(pur) - (allocatedByPurId.get(pur.id) || 0)),
    }))
    .filter((doc) => doc.paise > 0);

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
  const allocatedByCnId = getVoucherAllocatedPaiseByDocumentId(payments, 'PAYMENT', ['CREDIT_NOTE']);
  const eligibleCreditNotes = invoices
    .filter(
      (inv) =>
        !inv.isCancelled &&
        inv.invoiceType === 'CREDIT_NOTE' &&
        Boolean(inv.date)
    )
    .map((inv) => ({
      id: inv.id,
      date: inv.date,
      paise: Math.max(0, getInvoiceNonCnPaidPaise(inv) - (allocatedByCnId.get(inv.id) || 0)),
    }))
    .filter((doc) => doc.paise > 0);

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
  const allocatedByDnId = getVoucherAllocatedPaiseByDocumentId(receipts, 'RECEIPT', ['DEBIT_NOTE']);
  const eligibleDebitNotes = purchases
    .filter(
      (pur) =>
        !pur.isCancelled &&
        (pur.purchaseType === 'RETURN' || pur.noteType === 'D') &&
        Boolean(pur.date)
    )
    .map((pur) => ({
      id: pur.id,
      date: pur.date,
      paise: Math.max(0, getPurchasePaidPaise(pur) - (allocatedByDnId.get(pur.id) || 0)),
    }))
    .filter((doc) => doc.paise > 0);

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
