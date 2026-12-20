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

function parseCalendarDateMs(dateStr: string): number {
  const ts = Date.parse(dateStr);
  return Number.isNaN(ts) ? Number.POSITIVE_INFINITY : ts;
}

/**
 * Conservative one-to-one matcher by exact amount in paise, preferring pairs
 * with the smallest absolute calendar date difference (deterministic tie-break
 * by dates then IDs).
 */
function matchOneToOneByExactPaise(
  documents: DatedPaiseItem[],
  vouchers: DatedPaiseItem[]
): { matchedVoucherIds: Set<string>; matchedDocumentIds: Set<string> } {
  const matchedVoucherIds = new Set<string>();
  const matchedDocumentIds = new Set<string>();

  const docsByPaise = new Map<number, DatedPaiseItem[]>();
  for (const doc of documents) {
    const bucket = docsByPaise.get(doc.paise);
    if (bucket) {
      bucket.push(doc);
    } else {
      docsByPaise.set(doc.paise, [doc]);
    }
  }

  const vouchersByPaise = new Map<number, DatedPaiseItem[]>();
  for (const vch of vouchers) {
    if (!docsByPaise.has(vch.paise)) continue;
    const bucket = vouchersByPaise.get(vch.paise);
    if (bucket) {
      bucket.push(vch);
    } else {
      vouchersByPaise.set(vch.paise, [vch]);
    }
  }

  interface CandidatePair {
    docId: string;
    vchId: string;
    docDate: string;
    vchDate: string;
    diffMs: number;
  }

  for (const [paise, vchBucket] of vouchersByPaise) {
    const docBucket = docsByPaise.get(paise);
    if (!docBucket) continue;

    const pairs: CandidatePair[] = [];
    for (const vch of vchBucket) {
      const vchMs = parseCalendarDateMs(vch.date);
      for (const doc of docBucket) {
        const docMs = parseCalendarDateMs(doc.date);
        const diffMs =
          Number.isFinite(vchMs) && Number.isFinite(docMs)
            ? Math.abs(vchMs - docMs)
            : Number.POSITIVE_INFINITY;
        pairs.push({
          docId: doc.id,
          vchId: vch.id,
          docDate: doc.date,
          vchDate: vch.date,
          diffMs,
        });
      }
    }

    pairs.sort(
      (a, b) =>
        a.diffMs - b.diffMs ||
        a.vchDate.localeCompare(b.vchDate) ||
        a.docDate.localeCompare(b.docDate) ||
        a.vchId.localeCompare(b.vchId) ||
        a.docId.localeCompare(b.docId)
    );

    for (const pair of pairs) {
      if (matchedVoucherIds.has(pair.vchId) || matchedDocumentIds.has(pair.docId)) {
        continue;
      }
      matchedVoucherIds.add(pair.vchId);
      matchedDocumentIds.add(pair.docId);
    }
  }

  return { matchedVoucherIds, matchedDocumentIds };
}

export interface UnallocatedReceiptMatchResult {
  matchedReceiptIds: Set<string>;
  matchedInvoiceIds: Set<string>;
  /**
   * Per-invoice matched paid reduction in paise (whole-paid, split, and pool matches).
   * Capped so `allocated + matchedPaidByInvoiceId` never exceeds `getInvoiceNonCnPaidPaise(inv)`.
   */
  matchedPaidByInvoiceId: Map<string, number>;
}

interface InvoiceSplitCandidate {
  key: string;
  invoiceId: string;
  date: string;
  dateMs: number;
  paise: number;
  splitIndex: number;
}

/**
 * Conservative one-to-one matcher linking unallocated receipt vouchers
 * (no paymentAllocations entries) to active paid sales invoices:
 *  0. Exact whole-paid unvouchered amount match (nearest date, one-to-one).
 *  A. Exact single non-credit payment-split match (invoice dated <= receipt date,
 *     nearest date, deterministic tie-break by invoice id then split index).
 *  B. Exact pool-sum match against all remaining unvouchered invoice paid
 *     remainders dated <= receipt date (deterministic fixed-point loop).
 *
 * Prevents unallocated receipts that represent invoice/split payments from
 * being double-counted as customer advances.
 */
export function matchUnallocatedReceipts(
  invoices: Invoice[],
  receipts: Voucher[]
): UnallocatedReceiptMatchResult {
  const allocatedByInvId = getVoucherAllocatedPaiseByDocumentId(receipts, 'RECEIPT', ['INVOICE']);
  const activeInvoices = invoices.filter(
    (inv) =>
      !inv.isCancelled &&
      inv.invoiceType !== 'ESTIMATE' &&
      inv.invoiceType !== 'SALES_ORDER' &&
      inv.invoiceType !== 'DELIVERY_CHALLAN' &&
      inv.invoiceType !== 'CREDIT_NOTE' &&
      Boolean(inv.date)
  );

  const remainingByInvId = new Map<string, number>();
  const matchedPaidByInvoiceId = new Map<string, number>();
  const eligibleInvoices: DatedPaiseItem[] = [];

  for (const inv of activeInvoices) {
    const remainingPaise = Math.max(
      0,
      getInvoiceNonCnPaidPaise(inv) - (allocatedByInvId.get(inv.id) || 0)
    );
    remainingByInvId.set(inv.id, remainingPaise);
    if (remainingPaise > 0) {
      eligibleInvoices.push({
        id: inv.id,
        date: inv.date,
        paise: remainingPaise,
      });
    }
  }

  const eligibleReceipts = receipts
    .filter((v) => isEligibleUnallocatedVoucher(v, 'RECEIPT'))
    .map((v) => ({
      id: v.id,
      date: v.date,
      paise: toPaise(Number(v.totalAmount) || 0),
    }));

  // Pass 0: existing exact whole-paid match (nearest date, strictly one-to-one)
  const { matchedVoucherIds, matchedDocumentIds } = matchOneToOneByExactPaise(
    eligibleInvoices,
    eligibleReceipts
  );

  for (const invId of matchedDocumentIds) {
    const fullRemaining = remainingByInvId.get(invId) || 0;
    if (fullRemaining > 0) {
      matchedPaidByInvoiceId.set(invId, fullRemaining);
    }
    remainingByInvId.set(invId, 0);
  }

  // Build non-credit payment split candidates for Step A
  const splitCandidates: InvoiceSplitCandidate[] = [];
  for (const inv of activeInvoices) {
    if (!Array.isArray(inv.paymentSplits) || inv.paymentSplits.length === 0) continue;
    const invDateMs = parseCalendarDateMs(inv.date);
    if (!Number.isFinite(invDateMs)) continue;
    for (let idx = 0; idx < inv.paymentSplits.length; idx += 1) {
      const split = inv.paymentSplits[idx];
      if (!split || split.mode === 'CREDIT' || split.mode === 'CREDIT_NOTE') continue;
      const splitPaise = toPaise(Number(split.amount) || 0);
      if (splitPaise <= 0) continue;
      splitCandidates.push({
        key: `${inv.id}#${idx}`,
        invoiceId: inv.id,
        date: inv.date,
        dateMs: invDateMs,
        paise: splitPaise,
        splitIndex: idx,
      });
    }
  }

  const sortedUnmatchedReceipts = (): DatedPaiseItem[] =>
    eligibleReceipts
      .filter((v) => !matchedVoucherIds.has(v.id))
      .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));

  const usedSplitKeys = new Set<string>();
  const maxIterations = Math.max(1, eligibleReceipts.length + 1);

  for (let iter = 0; iter < maxIterations; iter += 1) {
    let madeProgress = false;

    // Step A: exact single non-credit split match (invoice.date <= receipt.date)
    for (const vch of sortedUnmatchedReceipts()) {
      const vchMs = parseCalendarDateMs(vch.date);
      if (!Number.isFinite(vchMs)) continue;

      let best: { candidate: InvoiceSplitCandidate; diffMs: number } | null = null;
      for (const candidate of splitCandidates) {
        if (usedSplitKeys.has(candidate.key)) continue;
        if (candidate.paise !== vch.paise) continue;
        if (candidate.dateMs > vchMs) continue;
        const remaining = remainingByInvId.get(candidate.invoiceId) || 0;
        if (remaining < candidate.paise) continue;

        const diffMs = vchMs - candidate.dateMs;
        if (
          !best ||
          diffMs < best.diffMs ||
          (diffMs === best.diffMs &&
            (candidate.invoiceId.localeCompare(best.candidate.invoiceId) < 0 ||
              (candidate.invoiceId === best.candidate.invoiceId &&
                candidate.splitIndex < best.candidate.splitIndex)))
        ) {
          best = { candidate, diffMs };
        }
      }

      if (best) {
        const { invoiceId, key, paise } = best.candidate;
        const remaining = remainingByInvId.get(invoiceId) || 0;
        const newRemaining = Math.max(0, remaining - paise);
        usedSplitKeys.add(key);
        matchedVoucherIds.add(vch.id);
        remainingByInvId.set(invoiceId, newRemaining);
        matchedPaidByInvoiceId.set(
          invoiceId,
          (matchedPaidByInvoiceId.get(invoiceId) || 0) + paise
        );
        if (newRemaining === 0) {
          matchedDocumentIds.add(invoiceId);
        }
        madeProgress = true;
      }
    }

    // Step B: exact pool-sum match over remaining invoices dated <= receipt.date
    for (const vch of sortedUnmatchedReceipts()) {
      const vchMs = parseCalendarDateMs(vch.date);
      if (!Number.isFinite(vchMs)) continue;

      const poolInvoices: Array<{ id: string; remaining: number }> = [];
      let poolSumPaise = 0;
      for (const inv of activeInvoices) {
        const invMs = parseCalendarDateMs(inv.date);
        if (!Number.isFinite(invMs) || invMs > vchMs) continue;
        const remaining = remainingByInvId.get(inv.id) || 0;
        if (remaining > 0) {
          poolInvoices.push({ id: inv.id, remaining });
          poolSumPaise += remaining;
        }
      }

      if (poolSumPaise > 0 && poolSumPaise === vch.paise) {
        matchedVoucherIds.add(vch.id);
        for (const item of poolInvoices) {
          remainingByInvId.set(item.id, 0);
          matchedPaidByInvoiceId.set(
            item.id,
            (matchedPaidByInvoiceId.get(item.id) || 0) + item.remaining
          );
          matchedDocumentIds.add(item.id);
        }
        madeProgress = true;
      }
    }

    if (!madeProgress) break;
  }

  return {
    matchedReceiptIds: matchedVoucherIds,
    matchedInvoiceIds: matchedDocumentIds,
    matchedPaidByInvoiceId,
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

  const { matchedVoucherIds, matchedDocumentIds } = matchOneToOneByExactPaise(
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
 * (refunds) to active settled sales credit notes with the exact same paid
 * amount in paise, preferring the smallest absolute date difference.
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

  const { matchedVoucherIds, matchedDocumentIds } = matchOneToOneByExactPaise(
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

  const { matchedVoucherIds, matchedDocumentIds } = matchOneToOneByExactPaise(
    eligibleDebitNotes,
    eligibleReceipts
  );

  return {
    matchedReceiptIds: matchedVoucherIds,
    matchedDebitNoteIds: matchedDocumentIds,
  };
}
