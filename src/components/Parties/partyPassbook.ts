import { Party } from '../../models/party.ts';
import { Invoice } from '../../models/invoice.ts';
import { PurchaseBill } from '../../models/purchase.ts';
import { CompanyProfile } from '../../models/company.ts';
import { Voucher } from '../../core/accounting/voucherTypes.ts';
import { fromPaise } from '../../core/money.ts';
import { computePartyBalance } from '../../core/accounting/partyBalance.ts';
import {
  getCreditNoteParentOffsetPaiseMap,
  getInvoiceNonCnPaidPaise,
  getPurchasePaidPaise,
  getVoucherAllocatedPaiseByDocumentId,
  matchUnallocatedReceipts,
  matchUnallocatedPaymentsToPurchases,
  matchUnallocatedPaymentsToCreditNotes,
  matchUnallocatedReceiptsToDebitNotes,
} from '../../core/accounting/receiptInvoiceMatching.ts';

export interface PassbookEntry {
  id: string;
  rawId?: string;
  date: string;
  createdAt?: string;
  docNumber: string;
  type: 'SALE' | 'PURCHASE' | 'PAYMENT_IN' | 'PAYMENT_OUT' | 'OPENING';
  description: string;
  debit: number;
  credit: number;
  runningBalance: number;
  paymentMode?: string;
  status?: string;
  rawInvoice?: Invoice;
  rawPurchase?: PurchaseBill;
  rawVoucher?: Voucher;
  isOpening?: boolean;
  billAmount?: number;
}

export interface BuildPartyPassbookParams {
  party: Party;
  company?: CompanyProfile;
  invoices?: Invoice[];
  purchases?: PurchaseBill[];
  vouchers?: Voucher[];
}

export interface PassbookDocAnchor {
  date: string;
  createdAt?: string;
}

/**
 * Returns the document ID a payment entry is directly linked to (if any),
 * via synthetic direct-payment metadata, `sourceDocumentId`, or a single
 * non-opening entry in `paymentAllocations`. Unlinked payments return undefined.
 */
function getLinkedDocumentId(entry: Omit<PassbookEntry, 'runningBalance'>): string | undefined {
  if (entry.type !== 'PAYMENT_IN' && entry.type !== 'PAYMENT_OUT') return undefined;
  if (entry.rawVoucher) {
    const v = entry.rawVoucher;
    if (v.sourceDocumentId && !v.sourceDocumentId.startsWith('OPENING-BALANCE-')) {
      return v.sourceDocumentId;
    }
    if (Array.isArray(v.paymentAllocations) && v.paymentAllocations.length > 0) {
      const nonOpeningDocIds = Array.from(
        new Set(
          v.paymentAllocations
            .map((a) => a.documentId)
            .filter((id): id is string => Boolean(id) && !id.startsWith('OPENING-BALANCE-'))
        )
      );
      if (nonOpeningDocIds.length === 1) {
        return nonOpeningDocIds[0];
      }
    }
    return undefined;
  }
  if (entry.rawInvoice?.id) return entry.rawInvoice.id;
  if (entry.rawPurchase?.id) return entry.rawPurchase.id;
  return undefined;
}

function getDocumentAnchorId(entry: Omit<PassbookEntry, 'runningBalance'>): string | undefined {
  if (entry.type === 'SALE') return entry.rawInvoice?.id || entry.rawId || entry.id;
  if (entry.type === 'PURCHASE') return entry.rawPurchase?.id || entry.rawId || entry.id;
  return undefined;
}

interface PassbookSortKey {
  date: string;
  createdAt?: string;
  anchorDocId?: string;
  seqRank: 0 | 1;
}

function buildPassbookSortKey(
  entry: Omit<PassbookEntry, 'runningBalance'>,
  docAnchors?: ReadonlyMap<string, PassbookDocAnchor>
): PassbookSortKey {
  const docId = getDocumentAnchorId(entry);
  if (docId) {
    return {
      date: entry.date,
      createdAt: entry.createdAt,
      anchorDocId: docId,
      seqRank: 0,
    };
  }
  const linkedDocId = getLinkedDocumentId(entry);
  if (linkedDocId) {
    const anchor = docAnchors?.get(linkedDocId);
    return {
      date: anchor?.date ?? entry.date,
      createdAt: anchor?.createdAt ?? entry.createdAt,
      anchorDocId: linkedDocId,
      seqRank: 1,
    };
  }
  return {
    date: entry.date,
    createdAt: entry.createdAt,
    seqRank: 1,
  };
}

export function buildPassbookDocAnchors(
  entries: ReadonlyArray<Omit<PassbookEntry, 'runningBalance'>>
): Map<string, PassbookDocAnchor> {
  const anchors = new Map<string, PassbookDocAnchor>();
  for (const entry of entries) {
    const docId = getDocumentAnchorId(entry);
    if (docId) {
      anchors.set(docId, { date: entry.date, createdAt: entry.createdAt });
    }
  }
  return anchors;
}

export function comparePassbookEntries(
  a: Omit<PassbookEntry, 'runningBalance'>,
  b: Omit<PassbookEntry, 'runningBalance'>,
  descending = false,
  docAnchors?: ReadonlyMap<string, PassbookDocAnchor>
): number {
  // Opening balance must always be the baseline transaction of the passbook / ledger statement
  if (a.type === 'OPENING' && b.type === 'OPENING') return 0;
  if (!descending) {
    if (a.type === 'OPENING') return -1;
    if (b.type === 'OPENING') return 1;
  }

  const keyA = buildPassbookSortKey(a, docAnchors);
  const keyB = buildPassbookSortKey(b, docAnchors);

  // Prefer the business transaction date (anchor document date for linked payments);
  // fall back to createdAt only when date is missing/invalid. Stored dates are never mutated.
  const tsA = keyA.date ? new Date(keyA.date).getTime() : (keyA.createdAt ? new Date(keyA.createdAt).getTime() : 0);
  const tsB = keyB.date ? new Date(keyB.date).getTime() : (keyB.createdAt ? new Date(keyB.createdAt).getTime() : 0);
  const tA = isNaN(tsA) ? 0 : tsA;
  const tB = isNaN(tsB) ? 0 : tsB;
  const tsDiff = descending ? tB - tA : tA - tB;
  if (tsDiff !== 0) return tsDiff;

  // On the same date, OPENING is the day's start (oldest), so in descending order it appears after other entries
  if (descending) {
    if (a.type === 'OPENING') return 1;
    if (b.type === 'OPENING') return -1;
  }

  // A document and its linked payment always keep sequence: document first, payment immediately after
  // (in both Oldest-first and Newest-first views).
  if (keyA.anchorDocId && keyA.anchorDocId === keyB.anchorDocId) {
    if (keyA.seqRank !== keyB.seqRank) {
      return keyA.seqRank - keyB.seqRank;
    }
  }

  // Tie-break on the same business date by record creation time (createdAt), then id
  const cA = keyA.createdAt ? new Date(keyA.createdAt).getTime() : 0;
  const cB = keyB.createdAt ? new Date(keyB.createdAt).getTime() : 0;
  const cDiff = descending ? cB - cA : cA - cB;
  if (cDiff !== 0 && !isNaN(cA) && !isNaN(cB)) {
    return cDiff;
  }

  // On identical timestamps, bills before their payments (tie-breaker only)
  if ((a.type === 'SALE' || a.type === 'PURCHASE') && (b.type === 'PAYMENT_IN' || b.type === 'PAYMENT_OUT')) return -1;
  if ((b.type === 'SALE' || b.type === 'PURCHASE') && (a.type === 'PAYMENT_IN' || a.type === 'PAYMENT_OUT')) return 1;

  // Normal sales come before sales returns (Credit Notes) on the same instant
  if (a.type === 'SALE' && b.type === 'SALE') {
    const aIsCN = a.rawInvoice?.invoiceType === 'CREDIT_NOTE';
    const bIsCN = b.rawInvoice?.invoiceType === 'CREDIT_NOTE';
    if (!aIsCN && bIsCN) return -1;
    if (aIsCN && !bIsCN) return 1;
  }

  // Keep distinct anchor groups adjacent on identical timestamps (after document type priority)
  if (keyA.anchorDocId && keyB.anchorDocId && keyA.anchorDocId !== keyB.anchorDocId) {
    const grpDiff = keyA.anchorDocId < keyB.anchorDocId ? -1 : 1;
    return descending ? -grpDiff : grpDiff;
  }

  const idA = a.id || '';
  const idB = b.id || '';
  if (idA !== idB) {
    const idDiff = idA < idB ? -1 : 1;
    return descending ? -idDiff : idDiff;
  }

  return 0;
}

export function buildPartyPassbook({
  party,
  invoices = [],
  purchases = [],
  vouchers = [],
}: BuildPartyPassbookParams): PassbookEntry[] {
  const isCustomer = party.type === 'CUSTOMER';

  const partyInvoices = invoices.filter(
    (inv) =>
      !inv.isCancelled &&
      inv.invoiceType !== 'ESTIMATE' &&
      inv.invoiceType !== 'SALES_ORDER' &&
      inv.invoiceType !== 'DELIVERY_CHALLAN' &&
      (inv.partyId === party.id || inv.partyName.toLowerCase() === party.name.toLowerCase())
  );

  const partyPurchases = purchases.filter(
    (pur) =>
      !pur.isCancelled &&
      (pur.purchaseType === undefined || pur.purchaseType === 'BILL' || pur.purchaseType === 'RETURN') &&
      (pur.supplierId === party.id || (pur.supplierName && pur.supplierName.toLowerCase() === party.name.toLowerCase()))
  );

  const rawEntries: Omit<PassbookEntry, 'runningBalance'>[] = [];

  // Sales Invoices (Debit the full billed amount for sales, Credit for sales returns/Credit Notes)
  partyInvoices.forEach((inv) => {
    const isCreditNote = inv.invoiceType === 'CREDIT_NOTE';
    rawEntries.push({
      id: `sale-${inv.id}`,
      rawId: inv.id,
      date: inv.date,
      createdAt: inv.createdAt,
      docNumber: inv.invoiceNumber,
      type: 'SALE',
      description: isCreditNote
        ? (inv.returnReason ? `Sales Return (${inv.returnReason})` : `Sales Return #${inv.invoiceNumber}`)
        : inv.items && inv.items.length > 0
        ? `${inv.items.length} items (${inv.items.map((i) => i.name).slice(0, 2).join(', ')})`
        : `Sale #${inv.invoiceNumber}`,
      debit: isCreditNote ? 0 : inv.grandTotal,
      credit: isCreditNote ? inv.grandTotal : 0,
      billAmount: inv.grandTotal,
      status: inv.paymentStatus,
      paymentMode: inv.paymentMode,
      rawInvoice: inv,
    });
  });

  // Purchase Bills (Credit the full billed amount for BILL, debit for RETURN)
  partyPurchases.forEach((pur) => {
    const isReturn = pur.purchaseType === 'RETURN' || pur.noteType === 'D';
    rawEntries.push({
      id: `pur-${pur.id}`,
      rawId: pur.id,
      date: pur.date,
      createdAt: pur.createdAt,
      docNumber: pur.billNumber,
      type: 'PURCHASE',
      description: isReturn
        ? (pur.returnReason ? `Purchase Return (${pur.returnReason})` : `Purchase Return #${pur.billNumber}`)
        : pur.items && pur.items.length > 0
        ? `${pur.items.length} items (${pur.items.map((i) => i.name).slice(0, 2).join(', ')})`
        : `Purchase Bill #${pur.billNumber}`,
      debit: isReturn ? pur.grandTotal : 0,
      credit: isReturn ? 0 : pur.grandTotal,
      billAmount: pur.grandTotal,
      status: pur.paymentStatus,
      paymentMode: pur.paymentMode,
      rawPurchase: pur,
    });
  });

  // Accounting Vouchers (Receipts / Payments)
  const partyVouchers: Voucher[] = [];

  vouchers.forEach((v) => {
    if (v.isCancelled || v.isReversed) return;
    const isPartyVoucher =
      v.partyId === party.id ||
      (v.partyName && v.partyName.toLowerCase() === party.name.toLowerCase()) ||
      v.entries.some(
        (e) => e.accountId === party.id || (e.accountName && e.accountName.toLowerCase() === party.name.toLowerCase())
      );

    if (isPartyVoucher) {
      const isDupe = rawEntries.some(
        (e) => e.docNumber === v.voucherNumber || e.rawId === v.id
      );
      if (!isDupe) {
        partyVouchers.push(v);
        const cashLines = v.entries.filter((e) => e.accountId === 'ACC_CASH' && (e.debit > 0 || e.credit > 0));
        const bankLines = v.entries.filter((e) => e.accountId === 'ACC_BANK' && (e.debit > 0 || e.credit > 0));
        const isSplitVoucher = (cashLines.length + bankLines.length) > 1;
        const vMode = isSplitVoucher
          ? 'SPLIT'
          : cashLines.length > 0
          ? 'CASH'
          : bankLines.length > 0
          ? (v.narration?.toUpperCase().includes('BANK') ? 'BANK' : 'UPI')
          : 'UPI';

        const linkedDocsText = v.paymentAllocations && v.paymentAllocations.length > 0
          ? v.paymentAllocations.map((a) => a.documentNumber).join(', ')
          : v.sourceDocumentNumber || '';

        if (v.voucherType === 'RECEIPT') {
          const desc = linkedDocsText
            ? (v.narration ? `${v.narration} (Linked: ${linkedDocsText})` : `Linked to: ${linkedDocsText}`)
            : (v.narration || (isSplitVoucher ? 'Split Payment received' : 'Payment received'));
          rawEntries.push({
            id: `vchr-${v.id}`,
            rawId: v.id,
            date: v.date,
            createdAt: v.createdAt,
            docNumber: v.voucherNumber,
            type: 'PAYMENT_IN',
            description: desc,
            debit: 0,
            credit: v.totalAmount,
            status: 'PAID',
            paymentMode: vMode,
            rawVoucher: v,
          });
        } else if (v.voucherType === 'PAYMENT') {
          const desc = linkedDocsText
            ? (v.narration ? `${v.narration} (Linked: ${linkedDocsText})` : `Linked to: ${linkedDocsText}`)
            : (v.narration || (isSplitVoucher ? 'Split Payment disbursed' : 'Payment made'));
          rawEntries.push({
            id: `vchr-${v.id}`,
            rawId: v.id,
            date: v.date,
            createdAt: v.createdAt,
            docNumber: v.voucherNumber,
            type: 'PAYMENT_OUT',
            description: desc,
            debit: v.totalAmount,
            credit: 0,
            status: 'PAID',
            paymentMode: vMode,
            rawVoucher: v,
          });
        }
      }
    }
  });

  // Account for unvouchered direct payments on all active party documents (both sides, per-document)
  const partyReceipts = partyVouchers.filter((v) => v.voucherType === 'RECEIPT');
  const partyPayments = partyVouchers.filter((v) => v.voucherType === 'PAYMENT');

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

  const { matchedInvoiceIds, matchedReceiptIds } = matchUnallocatedReceipts(
    partyInvoices,
    partyReceipts
  );
  const { matchedDebitNoteIds } = matchUnallocatedReceiptsToDebitNotes(
    partyPurchases,
    partyReceipts.filter((v) => !matchedReceiptIds.has(v.id))
  );
  const { matchedPurchaseIds, matchedPaymentIds } = matchUnallocatedPaymentsToPurchases(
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

  for (const inv of partyInvoices) {
    const paidPaise = getInvoiceNonCnPaidPaise(inv);
    if (inv.invoiceType === 'CREDIT_NOTE') {
      const parentCnOffsetPaise = parentCnOffsetByCnId.get(inv.id) || 0;
      const directPaidPaise = matchedCreditNoteIds.has(inv.id)
        ? 0
        : Math.max(0, paidPaise - (allocatedOutByDocId.get(inv.id) || 0) - parentCnOffsetPaise);
      if (directPaidPaise > 0) {
        const nonCnSplits = inv.paymentSplits?.filter((s) => s.mode !== 'CREDIT' && s.mode !== 'CREDIT_NOTE') || [];
        const hasSplits = nonCnSplits.length > 1;
        const invMode = hasSplits
          ? 'SPLIT'
          : nonCnSplits.length === 1
          ? nonCnSplits[0].mode
          : (inv.paymentMode || 'Cash');
        rawEntries.push({
          id: `pay-inv-${inv.id}`,
          rawId: inv.id,
          date: inv.date,
          createdAt: inv.createdAt,
          docNumber: `PAY-${inv.invoiceNumber}`,
          type: 'PAYMENT_OUT',
          description: hasSplits
            ? `Refund (Split on #${inv.invoiceNumber})`
            : `Refund (${invMode} on #${inv.invoiceNumber})`,
          debit: fromPaise(directPaidPaise),
          credit: 0,
          status: 'PAID',
          paymentMode: invMode,
          rawInvoice: inv,
        });
      }
    } else {
      const directPaidPaise = matchedInvoiceIds.has(inv.id)
        ? 0
        : Math.max(0, paidPaise - (allocatedInByDocId.get(inv.id) || 0));
      if (directPaidPaise > 0) {
        const nonCnSplits = inv.paymentSplits?.filter((s) => s.mode !== 'CREDIT' && s.mode !== 'CREDIT_NOTE') || [];
        const hasSplits = nonCnSplits.length > 1;
        const invMode = hasSplits
          ? 'SPLIT'
          : nonCnSplits.length === 1
          ? nonCnSplits[0].mode
          : (inv.paymentMode || 'Cash');
        rawEntries.push({
          id: `pay-inv-${inv.id}`,
          rawId: inv.id,
          date: inv.date,
          createdAt: inv.createdAt,
          docNumber: `PAY-${inv.invoiceNumber}`,
          type: 'PAYMENT_IN',
          description: hasSplits
            ? `Payment (Split on #${inv.invoiceNumber})`
            : `Payment (${invMode} on #${inv.invoiceNumber})`,
          debit: 0,
          credit: fromPaise(directPaidPaise),
          status: 'PAID',
          paymentMode: invMode,
          rawInvoice: inv,
        });
      }
    }
  }

  for (const pur of partyPurchases) {
    const paidPaise = getPurchasePaidPaise(pur);
    if (pur.purchaseType === 'RETURN' || pur.noteType === 'D') {
      const directPaidPaise = matchedDebitNoteIds.has(pur.id)
        ? 0
        : Math.max(0, paidPaise - (allocatedInByDocId.get(pur.id) || 0));
      if (directPaidPaise > 0) {
        const hasSplits = pur.paymentSplits && pur.paymentSplits.filter((s) => s.mode !== 'CREDIT').length > 1;
        const purMode = hasSplits ? 'SPLIT' : (pur.paymentMode || 'Cash');
        rawEntries.push({
          id: `pay-pur-${pur.id}`,
          rawId: pur.id,
          date: pur.date,
          createdAt: pur.createdAt,
          docNumber: `PAY-${pur.billNumber}`,
          type: 'PAYMENT_IN',
          description: hasSplits
            ? `Refund (Split on #${pur.billNumber})`
            : `Refund (${pur.paymentMode || 'Cash'} on #${pur.billNumber})`,
          debit: 0,
          credit: fromPaise(directPaidPaise),
          status: 'PAID',
          paymentMode: purMode,
          rawPurchase: pur,
        });
      }
    } else {
      const directPaidPaise = matchedPurchaseIds.has(pur.id)
        ? 0
        : Math.max(0, paidPaise - (allocatedOutByDocId.get(pur.id) || 0));
      if (directPaidPaise > 0) {
        const hasSplits = pur.paymentSplits && pur.paymentSplits.filter((s) => s.mode !== 'CREDIT').length > 1;
        const purMode = hasSplits ? 'SPLIT' : (pur.paymentMode || 'Cash');
        rawEntries.push({
          id: `pay-pur-${pur.id}`,
          rawId: pur.id,
          date: pur.date,
          createdAt: pur.createdAt,
          docNumber: `PAY-${pur.billNumber}`,
          type: 'PAYMENT_OUT',
          description: hasSplits
            ? `Payment (Split on #${pur.billNumber})`
            : `Payment (${pur.paymentMode || 'Cash'} on #${pur.billNumber})`,
          debit: fromPaise(directPaidPaise),
          credit: 0,
          status: 'PAID',
          paymentMode: purMode,
          rawPurchase: pur,
        });
      }
    }
  }

  // Genuine explicit opening balance
  const hasExplicitOpening = typeof party.openingBalance === 'number' && party.openingBalance !== 0;
  const openingDate = party.openingBalanceDate || (party.createdAt ? party.createdAt.split('T')[0] : '2026-01-01');

  if (hasExplicitOpening) {
    const absAmt = Math.abs(party.openingBalance!);
    const opType = party.openingBalanceType || (party.openingBalance! > 0 ? (isCustomer ? 'TO_RECEIVE' : 'TO_PAY') : (isCustomer ? 'TO_PAY' : 'TO_RECEIVE'));
    const isRec = opType === 'TO_RECEIVE';
    rawEntries.push({
      id: `opening-${party.id}`,
      rawId: party.id,
      date: openingDate,
      createdAt: party.createdAt,
      docNumber: 'OPENING',
      type: 'OPENING',
      description: `Opening Balance (${isRec ? "You'll Get" : "You'll Give"})`,
      debit: isRec ? absAmt : 0,
      credit: isRec ? 0 : absAmt,
      status: 'OPENING',
      isOpening: true,
    });
  }

  const docAnchors = buildPassbookDocAnchors(rawEntries);
  rawEntries.sort((a, b) => comparePassbookEntries(a, b, false, docAnchors));

  let running = 0;
  return rawEntries.map((entry) => {
    running += entry.debit - entry.credit;
    return { ...entry, runningBalance: Math.round(running * 100) / 100 };
  });
}

export function formatRunningBalanceLabel(
  runningBalance: number,
  partyType: Party['type'],
  formatAmount: (val: number) => string
): string {
  const rounded = Math.round(runningBalance * 100) / 100;
  if (rounded === 0) return 'Settled';
  const suffix =
    rounded > 0
      ? partyType === 'SUPPLIER'
        ? 'Advance'
        : 'Receivable'
      : partyType === 'SUPPLIER'
      ? 'Payable'
      : 'Credit';
  return `${formatAmount(Math.abs(rounded))} ${suffix}`;
}

export function computePartyLiveBalance(
  party: Party,
  _company?: CompanyProfile,
  invoices: Invoice[] = [],
  purchases: PurchaseBill[] = [],
  vouchers: Voucher[] = []
): number {
  const result = computePartyBalance(party, { invoices, purchases, vouchers });
  const hasOpening = typeof party.openingBalance === 'number' && party.openingBalance !== 0;
  const partyNameNorm = (party.name || '').trim().toLowerCase();
  const hasPartyActivity =
    hasOpening ||
    invoices.some(
      (inv) =>
        !inv.isCancelled &&
        (inv.partyId === party.id ||
          (inv.partyName && inv.partyName.trim().toLowerCase() === partyNameNorm))
    ) ||
    purchases.some(
      (pur) =>
        !pur.isCancelled &&
        (pur.supplierId === party.id ||
          (pur.supplierName && pur.supplierName.trim().toLowerCase() === partyNameNorm))
    ) ||
    vouchers.some(
      (v) =>
        !v.isCancelled &&
        !v.isReversed &&
        (v.partyId === party.id ||
          (v.partyName && v.partyName.trim().toLowerCase() === partyNameNorm) ||
          v.entries.some(
            (e) =>
              e.accountId === party.id ||
              (e.accountName && e.accountName.toLowerCase() === partyNameNorm)
          ))
    );

  if (!hasPartyActivity) {
    return party.currentBalance || 0;
  }
  return result.net;
}
