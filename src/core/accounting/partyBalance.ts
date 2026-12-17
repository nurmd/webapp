import type { Party } from '../../models/party.ts';
import type { Invoice } from '../../models/invoice.ts';
import type { PurchaseBill } from '../../models/purchase.ts';
import type { Voucher } from './voucherTypes.ts';
import { toPaise, fromPaise } from '../money.ts';
import {
  matchUnallocatedReceipts,
  matchUnallocatedPaymentsToPurchases,
} from './receiptInvoiceMatching.ts';

export interface PartyBalanceCollections {
  invoices?: Invoice[];
  purchases?: PurchaseBill[];
  vouchers?: Voucher[];
}

export interface PartyBalanceBreakdown {
  net: number;
  receivable: number;
  advance: number;
  opening: number;
  invoiceUnpaid: number;
  creditNotes: number;
  receipts: number;
  advances: number;
}

/**
 * Single authoritative party balance engine.
 *
 * Sign convention for `net`:
 * - CUSTOMER: positive = receivable (customer owes us), negative = credit/advance
 * - SUPPLIER: negative = payable (we owe supplier), positive = advance/receivable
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

  // 1. Explicit Opening Balance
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
  let invoiceUnpaidPaise = 0;
  let creditNotesPaise = 0;
  let receiptsPaise = 0;
  let advancesPaise = 0;

  if (isCustomer) {
    // Invoices: customer owes remaining unpaid balance (positive = receivable)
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
      // Estimates, Sales Orders, and Delivery Challans do not post to accounting balances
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
    invoiceUnpaidPaise = unpaidInvoicesPaise;
    creditNotesPaise = unpaidCreditNotesPaise;
    balancePaise += unpaidInvoicesPaise;
    balancePaise -= unpaidCreditNotesPaise;

    // Receipts
    const partyReceipts = vouchers.filter(
      (v) =>
        !v.isCancelled &&
        !v.isReversed &&
        v.voucherType === 'RECEIPT' &&
        (v.partyId === party.id ||
          (v.partyName && v.partyName.trim().toLowerCase() === partyNameNorm) ||
          v.entries.some(
            (e) =>
              e.accountId === party.id ||
              (e.accountName && e.accountName.toLowerCase() === partyNameNorm)
          ))
    );

    const { matchedReceiptIds } = matchUnallocatedReceipts(partyInvoices, partyReceipts);

    let openingAllocatedPaise = 0;
    let explicitAdvancePaise = 0;
    let legacyReceiptTotalsPaise = 0;
    const legacyOpeningAllocatedPaise = 0;

    for (const v of partyReceipts) {
      if (matchedReceiptIds.has(v.id)) continue;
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
            openingAllocatedPaise += allocPaise;
          }
        }
        explicitAdvancePaise += Math.max(0, vTotalPaise - totalAllocPaise);
      } else {
        legacyReceiptTotalsPaise += vTotalPaise;
      }
    }

    const legacyAdvancePaise = Math.max(
      0,
      legacyReceiptTotalsPaise - invoicePaidTotalPaise - legacyOpeningAllocatedPaise
    );
    advancesPaise = explicitAdvancePaise + legacyAdvancePaise;
    balancePaise -= openingAllocatedPaise + explicitAdvancePaise + legacyAdvancePaise;
  } else {
    // Sales invoices to this supplier (we sold to them) are receivables.
    const partyInvoices = invoices.filter(
      (inv) =>
        !inv.isCancelled &&
        (inv.partyId === party.id ||
          (inv.partyName && inv.partyName.trim().toLowerCase() === partyNameNorm))
    );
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
        balancePaise -= toPaise(unpaid);
      } else {
        balancePaise += toPaise(unpaid);
      }
    }

    // Purchases: we owe vendor remaining unpaid balance (negative = payable)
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
      // Purchase Orders and Purchase Challans do not affect vendor payable balances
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
    invoiceUnpaidPaise = unpaidPurchasesPaise;
    creditNotesPaise = unpaidDebitNotesPaise;
    balancePaise -= unpaidPurchasesPaise;
    balancePaise += unpaidDebitNotesPaise;

    // Payments
    const partyPayments = vouchers.filter(
      (v) =>
        !v.isCancelled &&
        !v.isReversed &&
        v.voucherType === 'PAYMENT' &&
        (v.partyId === party.id ||
          (v.partyName && v.partyName.trim().toLowerCase() === partyNameNorm) ||
          v.entries.some(
            (e) =>
              e.accountId === party.id ||
              (e.accountName && e.accountName.toLowerCase() === partyNameNorm)
          ))
    );

    const { matchedPaymentIds } = matchUnallocatedPaymentsToPurchases(partyPurchases, partyPayments);

    let openingAllocatedPaise = 0;
    let explicitAdvanceOutPaise = 0;
    let legacyPaymentTotalsPaise = 0;
    const legacyOpeningAllocatedPaise = 0;

    for (const v of partyPayments) {
      if (matchedPaymentIds.has(v.id)) continue;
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
      receiptsPaise += effectiveTotalPaise;
      const hasAllocations = Array.isArray(v.paymentAllocations) && v.paymentAllocations.length > 0;
      const isExplicitAdvance = v.allocationMode === 'UNALLOCATED';
      if (hasAllocations || isExplicitAdvance) {
        let totalAllocPaise = 0;
        for (const alloc of v.paymentAllocations || []) {
          const allocPaise = toPaise(Number(alloc.amount) || 0);
          totalAllocPaise += allocPaise;
          if (alloc.documentId?.startsWith('OPENING-BALANCE-')) {
            openingAllocatedPaise += allocPaise;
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

    const legacyAdvanceOutPaise = Math.max(
      0,
      legacyPaymentTotalsPaise - purchasePaidTotalPaise - legacyOpeningAllocatedPaise
    );
    advancesPaise = explicitAdvanceOutPaise + legacyAdvanceOutPaise;
    balancePaise += openingAllocatedPaise + explicitAdvanceOutPaise + legacyAdvanceOutPaise;
  }

  const net = Math.round(fromPaise(balancePaise) * 100) / 100;
  const receivable = isCustomer ? Math.max(0, net) : Math.max(0, -net);
  const advance = isCustomer ? Math.max(0, -net) : Math.max(0, net);

  return {
    net,
    receivable,
    advance,
    opening: Math.round(fromPaise(openingPaise) * 100) / 100,
    invoiceUnpaid: Math.round(fromPaise(invoiceUnpaidPaise) * 100) / 100,
    creditNotes: Math.round(fromPaise(creditNotesPaise) * 100) / 100,
    receipts: Math.round(fromPaise(receiptsPaise) * 100) / 100,
    advances: Math.round(fromPaise(advancesPaise) * 100) / 100,
  };
}
