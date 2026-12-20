import { db } from '../db.ts';
import { toPaise } from '../../core/money.ts';
import { createSalesInvoiceVoucher } from '../../core/accounting/ledger.ts';
import {
  hasGeneratedSplitNote,
  stripGeneratedSplitNote,
} from '../../core/accounting/paymentSplitUtils.ts';
import { auditTrail } from '../auditTrail.ts';
import { rbac } from '../rbac.ts';
import type { Invoice } from '../../models/invoice.ts';

export const CREDIT_INVOICE_STALE_TENDER_REPAIR_MARKER_KEY =
  'gst_credit_invoice_stale_tender_repair_v2';

export const CREDIT_INVOICE_STALE_TENDER_REPAIR_V1_MARKER_KEY =
  'gst_credit_invoice_stale_tender_repair_v1';

export interface CreditInvoiceStaleTenderRepairReport {
  skipped: boolean;
  invoicesRepaired: number;
  vouchersRebooked: number;
  repairedInvoiceIds: string[];
  affectedPartyIds: string[];
}

function isNonPayableOrReturnInvoice(inv: Invoice): boolean {
  return (
    inv.invoiceType === 'CREDIT_NOTE' ||
    inv.invoiceType === 'ESTIMATE' ||
    inv.invoiceType === 'SALES_ORDER' ||
    inv.invoiceType === 'DELIVERY_CHALLAN'
  );
}

function hasStaleNonCreditSplit(inv: Invoice): boolean {
  if (!Array.isArray(inv.paymentSplits) || inv.paymentSplits.length === 0) {
    return false;
  }
  return inv.paymentSplits.some((s) => {
    const modeUpper = (s.mode || '').toUpperCase();
    return modeUpper !== 'CREDIT' && modeUpper !== 'CREDIT_NOTE' && toPaise(Number(s.amount) || 0) > 0;
  });
}

function isCreditOnlySplits(inv: Invoice): boolean {
  if (!Array.isArray(inv.paymentSplits) || inv.paymentSplits.length === 0) {
    return false;
  }
  return inv.paymentSplits.every((s) => (s.mode || '').toUpperCase() === 'CREDIT');
}

function bumpUpdatedAt(prev: string | undefined): string {
  const nowMs = Date.now();
  const prevMs = prev ? Date.parse(prev) : NaN;
  const nextMs = !Number.isNaN(prevMs) && nowMs <= prevMs ? prevMs + 1 : nowMs;
  return new Date(nextMs).toISOString();
}

/**
 * One-time idempotent startup repair (v2) for:
 * 1. Invoices edited to Credit/UNPAID that still carry stale non-credit
 *    `paymentSplits`, `paymentMode`, generated split notes, and a cash/bank-debited
 *    `VCH-SAL-*` sales voucher.
 * 2. Invoices already normalized to Credit/UNPAID with CREDIT-only `paymentSplits`
 *    whose `notes` still contain a generated split note segment (e.g. from an
 *    interrupted v1 repair or stale sync revision). Strips only the generated
 *    segment and persists `''` when emptied so three-way sync merge will not
 *    silently reintroduce a stale remote note.
 *
 * Strictly skips cancelled invoices, CREDIT_NOTE documents, CREDIT_NOTE splits,
 * estimates/orders/challans, and reversed/cancelled vouchers.
 */
export function runCreditInvoiceStaleTenderRepair(): CreditInvoiceStaleTenderRepairReport {
  const hasMarker =
    typeof localStorage !== 'undefined' &&
    Boolean(localStorage.getItem(CREDIT_INVOICE_STALE_TENDER_REPAIR_MARKER_KEY));
  if (hasMarker) {
    return {
      skipped: true,
      invoicesRepaired: 0,
      vouchersRebooked: 0,
      repairedInvoiceIds: [],
      affectedPartyIds: [],
    };
  }

  const repairedInvoiceIds: string[] = [];
  const affectedPartyIds = new Set<string>();
  let vouchersRebooked = 0;
  let dataWritesSucceeded = false;

  try {
    const invoices = db.getInvoices();
    const vouchers = db.getVouchers();

    for (const inv of invoices) {
      if (!inv || inv.isCancelled) continue;
      if (isNonPayableOrReturnInvoice(inv)) continue;
      if (inv.paymentStatus !== 'UNPAID') continue;
      if ((Number(inv.paidAmount) || 0) > 0) continue;
      const grandTotal = Number(inv.grandTotal) || 0;
      const balanceAmount = typeof inv.balanceAmount === 'number' ? inv.balanceAmount : 0;
      if (balanceAmount < grandTotal - 0.01) continue;

      if (hasStaleNonCreditSplit(inv)) {
        const hasSplitNote = hasGeneratedSplitNote(inv.notes);
        const cleanedNotes = hasSplitNote ? stripGeneratedSplitNote(inv.notes) : inv.notes;
        const repairedNotes = hasSplitNote ? (cleanedNotes ?? '') : inv.notes;

        const repairedInv: Invoice = {
          ...inv,
          paymentMode: 'CREDIT',
          paymentStatus: 'UNPAID',
          paidAmount: 0,
          balanceAmount: grandTotal,
          paymentSplits: [{ id: 'split-credit', mode: 'CREDIT', amount: grandTotal }],
          notes: repairedNotes,
          updatedAt: bumpUpdatedAt(inv.updatedAt),
        };

        db.saveInvoice(repairedInv, { skipParentReconciliation: true });
        repairedInvoiceIds.push(repairedInv.id);
        if (repairedInv.partyId) {
          affectedPartyIds.add(repairedInv.partyId);
        }

        const existingVoucher = vouchers.find(
          (v) =>
            !v.isReversed &&
            !v.isCancelled &&
            v.voucherType === 'SALES' &&
            !v.voucherNumber.startsWith('VCH-REV-') &&
            (v.referenceNo === repairedInv.invoiceNumber ||
              v.voucherNumber === `VCH-SAL-${repairedInv.invoiceNumber}`)
        );

        if (existingVoucher) {
          const rebooked = createSalesInvoiceVoucher({
            id: existingVoucher.id,
            invoiceNumber: repairedInv.invoiceNumber,
            date: repairedInv.date,
            customerName: repairedInv.partyName,
            customerId: repairedInv.partyId || 'ACC_CASH',
            taxableAmount: repairedInv.totalTaxableAmount,
            cgstAmount: repairedInv.totalCgst,
            sgstAmount: repairedInv.totalSgst,
            igstAmount: repairedInv.totalIgst,
            cessAmount: repairedInv.totalCess,
            grandTotal: repairedInv.grandTotal,
            isCashSale: false,
            roundOff: repairedInv.roundOff,
            paymentSplits: repairedInv.paymentSplits,
          });
          db.saveVoucher(rebooked);
          vouchersRebooked += 1;
        }
        continue;
      }

      // Already normalized to CREDIT/UNPAID with CREDIT-only splits, but stale generated note survived
      if (
        inv.paymentMode === 'CREDIT' &&
        isCreditOnlySplits(inv) &&
        hasGeneratedSplitNote(inv.notes)
      ) {
        const cleanedNotes = stripGeneratedSplitNote(inv.notes);
        const repairedInv: Invoice = {
          ...inv,
          notes: cleanedNotes ?? '',
          updatedAt: bumpUpdatedAt(inv.updatedAt),
        };
        db.saveInvoice(repairedInv, {
          skipParentReconciliation: true,
          skipSettlementDerivation: true,
        });
        repairedInvoiceIds.push(repairedInv.id);
      }
    }

    for (const partyId of affectedPartyIds) {
      db.recalculatePartyBalance(partyId);
    }

    dataWritesSucceeded = true;
  } finally {
    if (dataWritesSucceeded && typeof localStorage !== 'undefined') {
      localStorage.setItem(CREDIT_INVOICE_STALE_TENDER_REPAIR_MARKER_KEY, new Date().toISOString());
    }
  }

  const report: CreditInvoiceStaleTenderRepairReport = {
    skipped: false,
    invoicesRepaired: repairedInvoiceIds.length,
    vouchersRebooked,
    repairedInvoiceIds,
    affectedPartyIds: Array.from(affectedPartyIds),
  };

  if (repairedInvoiceIds.length > 0) {
    try {
      const user = rbac.getActiveUser();
      const logResult = auditTrail.logEvent({
        userId: user?.id || 'usr_repair',
        userName: user?.name || 'System Repair',
        userRole: user?.role || 'OWNER',
        actionType: 'INVOICE_UPDATE',
        documentId: `REPAIR-CREDIT-STALE-TENDER-V2-${Date.now()}`,
        documentType: 'INVOICE',
        summary: `Normalized ${repairedInvoiceIds.length} credit invoice(s) with stale non-credit tenders/notes and rebooked ${vouchersRebooked} sales voucher(s) to party receivable.`,
        newSnapshot: report,
      });
      void Promise.resolve(logResult).catch((err) =>
        console.warn('[CreditInvoiceStaleTenderRepair] Audit log failed:', err)
      );
    } catch (err) {
      console.warn('[CreditInvoiceStaleTenderRepair] Audit log failed synchronously:', err);
    }
  }

  console.info('[CreditInvoiceStaleTenderRepair]', report);

  return report;
}
