import type { Party } from '../../models/party.ts';
import type { Invoice } from '../../models/invoice.ts';
import type { PurchaseBill } from '../../models/purchase.ts';
import type { Voucher } from './voucherTypes.ts';
import { toPaise, fromPaise } from '../money.ts';
import {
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

  let balancePaise = openingPaise;

  // 2. Sales Invoices (+) and Sales Credit Notes (-)
  const partyInvoices = invoices.filter(
    (inv) =>
      !inv.isCancelled &&
      (inv.partyId === party.id ||
        (inv.partyName && inv.partyName.trim().toLowerCase() === partyNameNorm))
  );
  let unpaidInvoicesPaise = 0;
  let unpaidCreditNotesPaise = 0;
  let invoicePaidTotalPaise = 0;

  for (const inv of partyInvoices) {
    if (
      inv.invoiceType === 'ESTIMATE' ||
      inv.invoiceType === 'SALES_ORDER' ||
      inv.invoiceType === 'DELIVERY_CHALLAN'
    ) {
      continue;
    }
    const unpaid =
      typeof inv.balanceAmount === 'number'
        ? inv.balanceAmount
        : Math.max(0, inv.grandTotal - (inv.paidAmount || 0));
    if (inv.invoiceType === 'CREDIT_NOTE') {
      unpaidCreditNotesPaise += toPaise(unpaid);
    } else {
      unpaidInvoicesPaise += toPaise(unpaid);
      const nonCnPaidPaise =
        inv.paymentSplits && inv.paymentSplits.length > 0
          ? inv.paymentSplits
              .filter((s) => s.mode !== 'CREDIT' && s.mode !== 'CREDIT_NOTE')
              .reduce((s, x) => s + toPaise(Number(x.amount) || 0), 0)
          : toPaise(inv.paidAmount || 0);
      invoicePaidTotalPaise += nonCnPaidPaise;
    }
  }
  balancePaise += unpaidInvoicesPaise;
  balancePaise -= unpaidCreditNotesPaise;

  // 3. Purchase Bills (-) and Purchase Returns / Debit Notes (+)
  const partyPurchases = purchases.filter(
    (pur) =>
      !pur.isCancelled &&
      (pur.supplierId === party.id ||
        (pur.supplierName && pur.supplierName.trim().toLowerCase() === partyNameNorm))
  );
  let unpaidPurchasesPaise = 0;
  let unpaidDebitNotesPaise = 0;
  let purchasePaidTotalPaise = 0;

  for (const pur of partyPurchases) {
    if (pur.purchaseType === 'PO' || pur.purchaseType === 'CHALLAN') {
      continue;
    }
    const unpaid =
      typeof pur.balanceAmount === 'number'
        ? pur.balanceAmount
        : Math.max(0, pur.grandTotal - (pur.paidAmount || 0));
    if (pur.purchaseType === 'RETURN' || pur.noteType === 'D') {
      unpaidDebitNotesPaise += toPaise(unpaid);
    } else {
      unpaidPurchasesPaise += toPaise(unpaid);
      purchasePaidTotalPaise += toPaise(pur.paidAmount || 0);
    }
  }
  balancePaise -= unpaidPurchasesPaise;
  balancePaise += unpaidDebitNotesPaise;

  // Helper to match party vouchers
  const matchesPartyVoucher = (v: Voucher) =>
    v.partyId === party.id ||
    (v.partyName && v.partyName.trim().toLowerCase() === partyNameNorm) ||
    v.entries.some(
      (e) =>
        e.accountId === party.id ||
        (e.accountName && e.accountName.toLowerCase() === partyNameNorm)
    );

  // 4. RECEIPT Vouchers (-)
  const partyReceipts = vouchers.filter(
    (v) => !v.isCancelled && !v.isReversed && v.voucherType === 'RECEIPT' && matchesPartyVoucher(v)
  );
  const { matchedReceiptIds } = matchUnallocatedReceipts(partyInvoices, partyReceipts);
  const { matchedReceiptIds: matchedDnReceiptIds } = matchUnallocatedReceiptsToDebitNotes(
    partyPurchases,
    partyReceipts.filter((v) => !matchedReceiptIds.has(v.id))
  );

  let receiptsPaise = 0;
  let openingAllocatedInPaise = 0;
  let explicitAdvanceInPaise = 0;
  let legacyReceiptTotalsPaise = 0;

  for (const v of partyReceipts) {
    if (matchedReceiptIds.has(v.id) || matchedDnReceiptIds.has(v.id)) continue;
    const vTotalPaise = toPaise(Number(v.totalAmount) || 0);
    receiptsPaise += vTotalPaise;
    const hasAllocations = Array.isArray(v.paymentAllocations) && v.paymentAllocations.length > 0;
    const isExplicitAdvance = v.allocationMode === 'UNALLOCATED';
    if (hasAllocations || isExplicitAdvance) {
      let totalAllocPaise = 0;
      for (const alloc of v.paymentAllocations || []) {
        const allocPaise = toPaise(Number(alloc.amount) || 0);
        totalAllocPaise += allocPaise;
        if (alloc.documentId?.startsWith('OPENING-BALANCE-')) {
          openingAllocatedInPaise += allocPaise;
        }
      }
      explicitAdvanceInPaise += Math.max(0, vTotalPaise - totalAllocPaise);
    } else {
      legacyReceiptTotalsPaise += vTotalPaise;
    }
  }

  const legacyAdvanceInPaise = Math.max(0, legacyReceiptTotalsPaise - invoicePaidTotalPaise);
  balancePaise -= openingAllocatedInPaise + explicitAdvanceInPaise + legacyAdvanceInPaise;

  // 5. PAYMENT Vouchers (+)
  const partyPayments = vouchers.filter(
    (v) => !v.isCancelled && !v.isReversed && v.voucherType === 'PAYMENT' && matchesPartyVoucher(v)
  );
  const { matchedPaymentIds } = matchUnallocatedPaymentsToPurchases(partyPurchases, partyPayments);
  const { matchedPaymentIds: matchedCnPaymentIds } = matchUnallocatedPaymentsToCreditNotes(
    partyInvoices,
    partyPayments.filter((v) => !matchedPaymentIds.has(v.id))
  );

  let openingAllocatedOutPaise = 0;
  let explicitAdvanceOutPaise = 0;
  let legacyPaymentTotalsPaise = 0;

  for (const v of partyPayments) {
    if (matchedPaymentIds.has(v.id) || matchedCnPaymentIds.has(v.id)) continue;
    let grnAllocatedPaise = 0;
    for (const alloc of v.paymentAllocations || []) {
      if (alloc.documentType === 'PURCHASE' && alloc.documentId) {
        const pur = purchases.find((pp) => pp.id === alloc.documentId);
        if (pur && pur.purchaseType === 'CHALLAN') {
          grnAllocatedPaise += toPaise(Number(alloc.amount) || 0);
        }
      }
    }
    const effectiveTotalPaise = Math.max(0, toPaise(Number(v.totalAmount) || 0) - grnAllocatedPaise);
    if (effectiveTotalPaise <= 0) continue;
    const hasAllocations = Array.isArray(v.paymentAllocations) && v.paymentAllocations.length > 0;
    const isExplicitAdvance = v.allocationMode === 'UNALLOCATED';
    if (hasAllocations || isExplicitAdvance) {
      let totalAllocPaise = 0;
      for (const alloc of v.paymentAllocations || []) {
        const allocPaise = toPaise(Number(alloc.amount) || 0);
        totalAllocPaise += allocPaise;
        if (alloc.documentId?.startsWith('OPENING-BALANCE-')) {
          openingAllocatedOutPaise += allocPaise;
        }
      }
      explicitAdvanceOutPaise += Math.max(
        0,
        effectiveTotalPaise - Math.max(0, totalAllocPaise - grnAllocatedPaise)
      );
    } else {
      legacyPaymentTotalsPaise += effectiveTotalPaise;
    }
  }

  const legacyAdvanceOutPaise = Math.max(0, legacyPaymentTotalsPaise - purchasePaidTotalPaise);
  balancePaise += openingAllocatedOutPaise + explicitAdvanceOutPaise + legacyAdvanceOutPaise;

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
    advances: Math.round(fromPaise(explicitAdvanceInPaise + legacyAdvanceInPaise) * 100) / 100,
  };
}
