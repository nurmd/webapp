import type { Party } from '../../models/party.ts';
import type { Invoice } from '../../models/invoice.ts';
import type { PurchaseBill } from '../../models/purchase.ts';
import type { Voucher } from './voucherTypes.ts';
import { toPaise, fromPaise } from '../money.ts';
import {
  getCreditNoteParentOffsetPaiseMap,
  getInvoiceNonCnPaidPaise,
  getPurchasePaidPaise,
  getVoucherAllocatedPaiseByDocumentId,
  matchUnallocatedReceipts,
  matchUnallocatedPaymentsToPurchases,
  matchUnallocatedPaymentsToCreditNotes,
  matchUnallocatedReceiptsToDebitNotes,
} from './receiptInvoiceMatching.ts';

export interface PartyBalanceCollections {
  invoices?: Invoice[];
  purchases?: PurchaseBill[];
  vouchers?: Voucher[];
}

export interface PartyBalanceBreakdown {
  net: number;
  receivable: number;
  payable: number;
  advance: number;
  credit: number;
  opening: number;
  invoiceUnpaid: number;
  creditNotes: number;
  receipts: number;
  advances: number;
}

/**
 * Single authoritative party balance engine (type-independent true net).
 *
 * Ledger-derived formula (link-independent):
 *   net = opening
 *       + sum_inv(inv.grandTotal - directPaid(inv))
 *       - sum_cn(cn.grandTotal - directPaid(cn))
 *       - sum_pur(pur.grandTotal - directPaid(pur))
 *       + sum_dn(dn.grandTotal - directPaid(dn))
 *       - sum_receipt_vouchers(v.totalAmount)
 *       + sum_payment_vouchers(effectiveTotal(v))
 *
 * where directPaid(doc) is the unvouchered portion of doc's paid amount after
 * subtracting explicit voucher allocations (including sourceDocumentId links)
 * and exact same-day/same-paise matched unallocated vouchers, clamped at >= 0.
 *
 * Because every document enters at full grandTotal and every active voucher
 * enters at full effectiveTotal, linking/unlinking or over-allocating a voucher
 * only changes bookkeeping attribution and cannot change `net`.
 *
 * Sign convention for `net`:
 * - positive (> 0): party owes us (receivable)
 * - negative (< 0): we owe party (payable / credit / advance)
 */
export function computePartyBalance(
  party: Party,
  collections: PartyBalanceCollections = {}
): PartyBalanceBreakdown {
  const invoices = collections.invoices || [];
  const purchases = collections.purchases || [];
  const vouchers = collections.vouchers || [];

  const isCustomer = party.type === 'CUSTOMER';
  const partyNameNorm = (party.name || '').trim().toLowerCase();

  // 1. Explicit Opening Balance: TO_RECEIVE -> +, TO_PAY -> -
  let openingPaise = 0;
  if (typeof party.openingBalance === 'number' && party.openingBalance !== 0) {
    const absAmtPaise = toPaise(Math.abs(party.openingBalance));
    let opType = party.openingBalanceType;
    if (!opType) {
      if (party.openingBalance > 0) {
        opType = isCustomer ? 'TO_RECEIVE' : 'TO_PAY';
      } else {
        opType = isCustomer ? 'TO_PAY' : 'TO_RECEIVE';
      }
    }
    if (opType === 'TO_RECEIVE') {
      openingPaise += absAmtPaise;
    } else {
      openingPaise -= absAmtPaise;
    }
  }

  // Filter party documents
  const partyInvoices = invoices.filter(
    (inv) =>
      !inv.isCancelled &&
      inv.invoiceType !== 'ESTIMATE' &&
      inv.invoiceType !== 'SALES_ORDER' &&
      inv.invoiceType !== 'DELIVERY_CHALLAN' &&
      (inv.partyId === party.id ||
        (inv.partyName && inv.partyName.trim().toLowerCase() === partyNameNorm))
  );

  const partyPurchases = purchases.filter(
    (pur) =>
      !pur.isCancelled &&
      pur.purchaseType !== 'PO' &&
      pur.purchaseType !== 'CHALLAN' &&
      (pur.supplierId === party.id ||
        (pur.supplierName && pur.supplierName.trim().toLowerCase() === partyNameNorm))
  );

  // Helper to match party vouchers
  const matchesPartyVoucher = (v: Voucher): boolean =>
    v.partyId === party.id ||
    (Boolean(v.partyName) && v.partyName!.trim().toLowerCase() === partyNameNorm) ||
    v.entries.some(
      (e) =>
        e.accountId === party.id ||
        (Boolean(e.accountName) && e.accountName.toLowerCase() === partyNameNorm)
    );

  const partyReceipts = vouchers.filter(
    (v) => !v.isCancelled && !v.isReversed && v.voucherType === 'RECEIPT' && matchesPartyVoucher(v)
  );
  const partyPayments = vouchers.filter(
    (v) => !v.isCancelled && !v.isReversed && v.voucherType === 'PAYMENT' && matchesPartyVoucher(v)
  );

  // Explicit per-document allocations from active vouchers (capped per voucher)
  const allocatedInByDocId = getVoucherAllocatedPaiseByDocumentId(
    partyReceipts,
    'RECEIPT',
    ['INVOICE', 'DEBIT_NOTE']
  );
  const allocatedOutByDocId = getVoucherAllocatedPaiseByDocumentId(
    partyPayments,
    'PAYMENT',
    ['PURCHASE', 'CREDIT_NOTE']
  );

  // Conservative exact/split/pool matching for unallocated vouchers against unvouchered paid amounts
  const { matchedReceiptIds, matchedInvoiceIds, matchedPaidByInvoiceId } = matchUnallocatedReceipts(
    partyInvoices,
    partyReceipts
  );
  const { matchedReceiptIds: matchedDnReceiptIds, matchedDebitNoteIds } =
    matchUnallocatedReceiptsToDebitNotes(
      partyPurchases,
      partyReceipts.filter((v) => !matchedReceiptIds.has(v.id))
    );
  const { matchedPaymentIds, matchedPurchaseIds } = matchUnallocatedPaymentsToPurchases(
    partyPurchases,
    partyPayments
  );
  const { matchedCreditNoteIds } = matchUnallocatedPaymentsToCreditNotes(
    partyInvoices,
    partyPayments.filter((v) => !matchedPaymentIds.has(v.id))
  );
  const parentCnOffsetByCnId = getCreditNoteParentOffsetPaiseMap(
    partyInvoices,
    allocatedOutByDocId
  );

  // Build CHALLAN id lookup for GRN exclusion on payment vouchers
  const challanIds = new Set<string>(
    purchases
      .filter((pur) => !pur.isCancelled && pur.purchaseType === 'CHALLAN')
      .map((pur) => pur.id)
  );

  let balancePaise = openingPaise;
  let unpaidInvoicesPaise = 0;
  let unpaidCreditNotesPaise = 0;

  // 2. Sales Invoices (+grandTotal - directPaid) and Sales Credit Notes (-grandTotal + directPaid)
  for (const inv of partyInvoices) {
    const hasGrandTotal = typeof inv.grandTotal === 'number';
    const grandTotalPaise = hasGrandTotal
      ? toPaise(inv.grandTotal)
      : typeof inv.balanceAmount === 'number'
      ? toPaise(inv.balanceAmount)
      : 0;
    const paidPaise = hasGrandTotal ? getInvoiceNonCnPaidPaise(inv) : 0;
    const unpaid =
      typeof inv.balanceAmount === 'number'
        ? inv.balanceAmount
        : Math.max(0, (inv.grandTotal || 0) - (inv.paidAmount || 0));

    if (inv.invoiceType === 'CREDIT_NOTE') {
      const allocatedPaise = allocatedOutByDocId.get(inv.id) || 0;
      const parentCnOffsetPaise = parentCnOffsetByCnId.get(inv.id) || 0;
      const directPaidPaise = matchedCreditNoteIds.has(inv.id)
        ? 0
        : Math.max(0, paidPaise - allocatedPaise - parentCnOffsetPaise);
      balancePaise -= grandTotalPaise - directPaidPaise;
      unpaidCreditNotesPaise += toPaise(unpaid);
    } else {
      const allocatedPaise = allocatedInByDocId.get(inv.id) || 0;
      const matchedReductionPaise = matchedPaidByInvoiceId.get(inv.id) || 0;
      const directPaidPaise = matchedInvoiceIds.has(inv.id)
        ? 0
        : Math.max(0, paidPaise - allocatedPaise - matchedReductionPaise);
      balancePaise += grandTotalPaise - directPaidPaise;
      unpaidInvoicesPaise += toPaise(unpaid);
    }
  }

  // 3. Purchase Bills (-grandTotal + directPaid) and Purchase Returns / Debit Notes (+grandTotal - directPaid)
  for (const pur of partyPurchases) {
    const hasGrandTotal = typeof pur.grandTotal === 'number';
    const grandTotalPaise = hasGrandTotal
      ? toPaise(pur.grandTotal)
      : typeof pur.balanceAmount === 'number'
      ? toPaise(pur.balanceAmount)
      : 0;
    const paidPaise = hasGrandTotal ? getPurchasePaidPaise(pur) : 0;

    if (pur.purchaseType === 'RETURN' || pur.noteType === 'D') {
      const allocatedPaise = allocatedInByDocId.get(pur.id) || 0;
      const directPaidPaise = matchedDebitNoteIds.has(pur.id)
        ? 0
        : Math.max(0, paidPaise - allocatedPaise);
      balancePaise += grandTotalPaise - directPaidPaise;
    } else {
      const allocatedPaise = allocatedOutByDocId.get(pur.id) || 0;
      const directPaidPaise = matchedPurchaseIds.has(pur.id)
        ? 0
        : Math.max(0, paidPaise - allocatedPaise);
      balancePaise -= grandTotalPaise - directPaidPaise;
    }
  }

  // 4. Active RECEIPT Vouchers (-)
  let receiptsPaise = 0;
  let advancesInPaise = 0;
  const activeInvoiceGrandTotalById = new Map<string, number>();
  for (const inv of partyInvoices) {
    if (inv.invoiceType !== 'CREDIT_NOTE') {
      activeInvoiceGrandTotalById.set(inv.id, toPaise(Number(inv.grandTotal) || 0));
    }
  }
  const activeDebitNoteGrandTotalById = new Map<string, number>();
  for (const pur of partyPurchases) {
    if (pur.purchaseType === 'RETURN' || pur.noteType === 'D') {
      activeDebitNoteGrandTotalById.set(pur.id, toPaise(Number(pur.grandTotal) || 0));
    }
  }

  for (const v of partyReceipts) {
    const vTotalPaise = toPaise(Number(v.totalAmount) || 0);
    balancePaise -= vTotalPaise;
    if (matchedReceiptIds.has(v.id) || matchedDnReceiptIds.has(v.id)) continue;
    receiptsPaise += vTotalPaise;

    let appliedToActiveDocsPaise = 0;
    if (Array.isArray(v.paymentAllocations) && v.paymentAllocations.length > 0) {
      for (const alloc of v.paymentAllocations) {
        if (!alloc.documentId || alloc.documentId.startsWith('OPENING-BALANCE-')) continue;
        const docCap =
          activeInvoiceGrandTotalById.get(alloc.documentId) ??
          activeDebitNoteGrandTotalById.get(alloc.documentId);
        if (docCap !== undefined) {
          appliedToActiveDocsPaise += Math.min(toPaise(Number(alloc.amount) || 0), docCap);
        }
      }
    } else if (v.sourceDocumentId && !v.sourceDocumentId.startsWith('OPENING-BALANCE-')) {
      const docCap =
        activeInvoiceGrandTotalById.get(v.sourceDocumentId) ??
        activeDebitNoteGrandTotalById.get(v.sourceDocumentId);
      if (docCap !== undefined) {
        appliedToActiveDocsPaise += Math.min(vTotalPaise, docCap);
      }
    }
    advancesInPaise += Math.max(0, vTotalPaise - appliedToActiveDocsPaise);
  }

  // 5. Active PAYMENT Vouchers (+), excluding non-payable GRN/CHALLAN allocations
  for (const v of partyPayments) {
    let grnAllocatedPaise = 0;
    for (const alloc of v.paymentAllocations || []) {
      if (alloc.documentType === 'PURCHASE' && alloc.documentId && challanIds.has(alloc.documentId)) {
        grnAllocatedPaise += toPaise(Number(alloc.amount) || 0);
      }
    }
    const effectiveTotalPaise = Math.max(0, toPaise(Number(v.totalAmount) || 0) - grnAllocatedPaise);
    if (effectiveTotalPaise <= 0) continue;
    balancePaise += effectiveTotalPaise;
  }

  const net = Math.round(fromPaise(balancePaise) * 100) / 100;
  const receivable = Math.max(0, net);
  const payable = Math.max(0, -net);

  return {
    net,
    receivable,
    payable,
    advance: payable,
    credit: payable,
    opening: Math.round(fromPaise(openingPaise) * 100) / 100,
    invoiceUnpaid: Math.round(fromPaise(unpaidInvoicesPaise) * 100) / 100,
    creditNotes: Math.round(fromPaise(unpaidCreditNotesPaise) * 100) / 100,
    receipts: Math.round(fromPaise(receiptsPaise) * 100) / 100,
    advances: Math.round(fromPaise(advancesInPaise) * 100) / 100,
  };
}
