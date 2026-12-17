import { Party } from '../../models/party.ts';
import { Invoice } from '../../models/invoice.ts';
import { PurchaseBill } from '../../models/purchase.ts';
import { CompanyProfile } from '../../models/company.ts';
import { Voucher } from '../../core/accounting/voucherTypes.ts';
import { toPaise, fromPaise } from '../../core/money.ts';
import { computePartyBalance } from '../../core/accounting/partyBalance.ts';
import {
  matchUnallocatedReceipts,
  matchUnallocatedPaymentsToPurchases,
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

export function comparePassbookEntries(
  a: Omit<PassbookEntry, 'runningBalance'>,
  b: Omit<PassbookEntry, 'runningBalance'>,
  descending = false
): number {
  // Opening balance must always be the baseline transaction of the passbook / ledger statement
  if (a.type === 'OPENING' && b.type === 'OPENING') return 0;
  if (!descending) {
    if (a.type === 'OPENING') return -1;
    if (b.type === 'OPENING') return 1;
  }

  // Prefer the business transaction date; fall back to createdAt only when date is missing/invalid
  const tsA = a.date ? new Date(a.date).getTime() : (a.createdAt ? new Date(a.createdAt).getTime() : 0);
  const tsB = b.date ? new Date(b.date).getTime() : (b.createdAt ? new Date(b.createdAt).getTime() : 0);
  const tA = isNaN(tsA) ? 0 : tsA;
  const tB = isNaN(tsB) ? 0 : tsB;
  const tsDiff = descending ? tB - tA : tA - tB;
  if (tsDiff !== 0) return tsDiff;

  // On the same date, OPENING is the day's start (oldest), so in descending order it appears after other entries
  if (descending) {
    if (a.type === 'OPENING') return 1;
    if (b.type === 'OPENING') return -1;
  }

  // Tie-break on the same business date by record creation time (createdAt), then id
  const cA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
  const cB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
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

  const idA = a.id || '';
  const idB = b.id || '';
  if (idA !== idB) {
    const idDiff = idA < idB ? -1 : 1;
    return descending ? -idDiff : idDiff;
  }

  return 0;
}

// Helper to get actual cash/bank/UPI paid amount on invoice (excluding CREDIT_NOTE tender which is already a passbook doc)
function getNonCreditNotePaid(inv: Invoice): number {
  if (inv.paymentSplits && inv.paymentSplits.length > 0) {
    return inv.paymentSplits
      .filter((s) => s.mode !== 'CREDIT' && s.mode !== 'CREDIT_NOTE')
      .reduce((s, x) => s + (Number(x.amount) || 0), 0);
  }
  return inv.paidAmount || 0;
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
  const voucherReceiptContributions = new Map<string, number>();
  const voucherPaymentContributions = new Map<string, number>();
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
          const hasAllocations = Array.isArray(v.paymentAllocations) && v.paymentAllocations.length > 0;
          const isExplicitAdvance = v.allocationMode === 'UNALLOCATED';
          if (hasAllocations || isExplicitAdvance) {
            let appliedToInvoicesPaise = 0;
            for (const a of v.paymentAllocations || []) {
              if (
                (a.documentType === 'INVOICE' || a.documentType === 'CREDIT_NOTE') &&
                !a.documentId?.startsWith('OPENING-BALANCE-')
              ) {
                appliedToInvoicesPaise += toPaise(Number(a.amount) || 0);
              }
            }
            voucherReceiptContributions.set(v.id, (voucherReceiptContributions.get(v.id) || 0) + fromPaise(appliedToInvoicesPaise));
          } else if (v.sourceDocumentType === 'INVOICE' && v.sourceDocumentId && !v.sourceDocumentId.startsWith('OPENING-BALANCE-')) {
            voucherReceiptContributions.set(v.id, (voucherReceiptContributions.get(v.id) || 0) + (Number(v.totalAmount) || 0));
          } else {
            const isOpening = (v.sourceDocumentId && v.sourceDocumentId.startsWith('OPENING-BALANCE-')) ||
              (v.sourceDocumentNumber === 'Opening Balance');
            if (!isOpening) {
              voucherReceiptContributions.set(v.id, (voucherReceiptContributions.get(v.id) || 0) + (Number(v.totalAmount) || 0));
            }
          }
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
          const hasAllocations = Array.isArray(v.paymentAllocations) && v.paymentAllocations.length > 0;
          const isExplicitAdvance = v.allocationMode === 'UNALLOCATED';
          if (hasAllocations || isExplicitAdvance) {
            let appliedToPurchasesPaise = 0;
            for (const a of v.paymentAllocations || []) {
              if (
                (a.documentType === 'PURCHASE' || a.documentType === 'DEBIT_NOTE') &&
                !a.documentId?.startsWith('OPENING-BALANCE-')
              ) {
                appliedToPurchasesPaise += toPaise(Number(a.amount) || 0);
              }
            }
            voucherPaymentContributions.set(v.id, (voucherPaymentContributions.get(v.id) || 0) + fromPaise(appliedToPurchasesPaise));
          } else if (v.sourceDocumentType === 'PURCHASE' && v.sourceDocumentId && !v.sourceDocumentId.startsWith('OPENING-BALANCE-')) {
            voucherPaymentContributions.set(v.id, (voucherPaymentContributions.get(v.id) || 0) + (Number(v.totalAmount) || 0));
          } else {
            const isOpening = (v.sourceDocumentId && v.sourceDocumentId.startsWith('OPENING-BALANCE-')) ||
              (v.sourceDocumentNumber === 'Opening Balance');
            if (!isOpening) {
              voucherPaymentContributions.set(v.id, (voucherPaymentContributions.get(v.id) || 0) + (Number(v.totalAmount) || 0));
            }
          }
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

  // Account for upfront payments made directly on invoices/bills without separate vouchers
  if (isCustomer) {
    const { matchedInvoiceIds, matchedReceiptIds } = matchUnallocatedReceipts(partyInvoices, partyVouchers);
    let totalVoucherReceipts = 0;
    for (const [vId, amt] of voucherReceiptContributions) {
      if (!matchedReceiptIds.has(vId)) {
        totalVoucherReceipts += amt;
      }
    }
    const totalPaidOnInvoices = partyInvoices
      .filter((inv) => inv.invoiceType !== 'CREDIT_NOTE' && !matchedInvoiceIds.has(inv.id))
      .reduce((s, inv) => s + getNonCreditNotePaid(inv), 0);
    let unvoucheredPaid = fromPaise(Math.max(0, toPaise(totalPaidOnInvoices) - toPaise(totalVoucherReceipts)));

    if (unvoucheredPaid > 0) {
      const sortedInvs = [...partyInvoices]
        .filter((inv) => inv.invoiceType !== 'CREDIT_NOTE' && !matchedInvoiceIds.has(inv.id) && getNonCreditNotePaid(inv) > 0)
        .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

      for (const inv of sortedInvs) {
        if (unvoucheredPaid <= 0) break;
        const directPaid = getNonCreditNotePaid(inv);
        const amt = Math.min(unvoucheredPaid, directPaid);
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
          credit: amt,
          status: 'PAID',
          paymentMode: invMode,
          rawInvoice: inv,
        });
        unvoucheredPaid = fromPaise(Math.max(0, toPaise(unvoucheredPaid) - toPaise(amt)));
      }
    }
  } else {
    const { matchedPurchaseIds, matchedPaymentIds } = matchUnallocatedPaymentsToPurchases(partyPurchases, partyVouchers);
    let totalVoucherPayments = 0;
    for (const [vId, amt] of voucherPaymentContributions) {
      if (!matchedPaymentIds.has(vId)) {
        totalVoucherPayments += amt;
      }
    }
    const totalPaidOnPurchases = partyPurchases
      .filter((pur) => pur.purchaseType !== 'RETURN' && pur.noteType !== 'D' && !matchedPurchaseIds.has(pur.id))
      .reduce((s, pur) => s + (pur.paidAmount || 0), 0);
    let unvoucheredPaid = fromPaise(Math.max(0, toPaise(totalPaidOnPurchases) - toPaise(totalVoucherPayments)));

    if (unvoucheredPaid > 0) {
      const sortedPurs = [...partyPurchases]
        .filter((pur) => pur.purchaseType !== 'RETURN' && pur.noteType !== 'D' && !matchedPurchaseIds.has(pur.id) && (pur.paidAmount || 0) > 0)
        .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

      for (const pur of sortedPurs) {
        if (unvoucheredPaid <= 0) break;
        const amt = Math.min(unvoucheredPaid, pur.paidAmount || 0);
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
          debit: amt,
          credit: 0,
          status: 'PAID',
          paymentMode: purMode,
          rawPurchase: pur,
        });
        unvoucheredPaid = fromPaise(Math.max(0, toPaise(unvoucheredPaid) - toPaise(amt)));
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

  rawEntries.sort((a, b) => comparePassbookEntries(a, b, false));

  let running = 0;
  return rawEntries.map((entry) => {
    if (isCustomer) {
      running += entry.debit - entry.credit;
    } else {
      running += entry.credit - entry.debit;
    }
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
        ? 'Payable'
        : 'Receivable'
      : partyType === 'SUPPLIER'
      ? 'Advance'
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
