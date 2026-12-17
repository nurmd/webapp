import { db } from '../db.ts';
import { toPaise, fromPaise } from '../../core/money.ts';
import { applyAllocations, inferVoucherPaymentMode } from '../../core/accounting/paymentAllocation.ts';
import type { PaymentAllocation } from '../../core/accounting/voucherTypes.ts';
import type { PaymentMode } from '../../models/invoice.ts';

export const ALLOCATION_BALANCE_REPAIR_MARKER_KEY = 'gst_allocation_balance_repair_v1';

export interface AllocationBalanceRepairReport {
  skipped: boolean;
  invoicesRepaired: number;
  purchasesRepaired: number;
  overAllocatedDocs: string[];
}

/**
 * One-time idempotent startup repair:
 * Ensures every active INVOICE / PURCHASE referenced by active RECEIPT / PAYMENT
 * `paymentAllocations` has `paidAmount` >= sum(active allocations) (clamped to `grandTotal`).
 * Never lowers an existing `paidAmount`, skips deleted/converted/OPENING-BALANCE-* targets,
 * and persists repairs through `db.saveInvoice` / `db.savePurchase` (audited + synced).
 */
export function runAllocationBalanceRepair(): AllocationBalanceRepairReport {
  const hasMarker =
    typeof localStorage !== 'undefined' &&
    Boolean(localStorage.getItem(ALLOCATION_BALANCE_REPAIR_MARKER_KEY));
  if (hasMarker) {
    return {
      skipped: true,
      invoicesRepaired: 0,
      purchasesRepaired: 0,
      overAllocatedDocs: [],
    };
  }

  const expectedInvoicePaidPaise = new Map<string, number>();
  const expectedPurchasePaidPaise = new Map<string, number>();
  const lastVoucherModeForDoc = new Map<string, string>();

  for (const v of db.getVouchers()) {
    if (!v || v.isCancelled || v.isReversed) continue;
    if (v.voucherType !== 'RECEIPT' && v.voucherType !== 'PAYMENT') continue;
    if (!Array.isArray(v.paymentAllocations) || v.paymentAllocations.length === 0) continue;

    const vMode = inferVoucherPaymentMode(v);
    for (const alloc of v.paymentAllocations) {
      if (!alloc.documentId || alloc.documentId.startsWith('OPENING-BALANCE-')) continue;
      const amtPaise = toPaise(Number(alloc.amount) || 0);
      if (amtPaise <= 0) continue;

      if (alloc.documentType === 'INVOICE' || alloc.documentType === 'CREDIT_NOTE') {
        expectedInvoicePaidPaise.set(
          alloc.documentId,
          (expectedInvoicePaidPaise.get(alloc.documentId) || 0) + amtPaise
        );
        lastVoucherModeForDoc.set(alloc.documentId, vMode);
      } else if (alloc.documentType === 'PURCHASE' || alloc.documentType === 'DEBIT_NOTE') {
        expectedPurchasePaidPaise.set(
          alloc.documentId,
          (expectedPurchasePaidPaise.get(alloc.documentId) || 0) + amtPaise
        );
        lastVoucherModeForDoc.set(alloc.documentId, vMode);
      }
    }
  }

  let invoicesRepaired = 0;
  let purchasesRepaired = 0;
  const overAllocatedDocs: string[] = [];

  // 1. Repair Invoices
  for (const inv of db.getInvoices()) {
    if (inv.isCancelled) continue;
    if (
      inv.invoiceType === 'ESTIMATE' ||
      inv.invoiceType === 'SALES_ORDER' ||
      inv.invoiceType === 'DELIVERY_CHALLAN'
    ) {
      continue;
    }

    const expectedPaise = expectedInvoicePaidPaise.get(inv.id) || 0;
    if (expectedPaise <= 0) continue;

    const grandTotalPaise = Math.max(0, toPaise(Number(inv.grandTotal) || 0));
    const currentPaidPaise = Math.max(0, toPaise(Number(inv.paidAmount) || 0));

    if (expectedPaise > grandTotalPaise) {
      overAllocatedDocs.push(inv.id);
      console.warn(
        `[AllocationBalanceRepair] Over-allocation on invoice #${inv.invoiceNumber} (${inv.id}): expected ${fromPaise(expectedPaise)} > grandTotal ${inv.grandTotal}; clamping to grandTotal.`
      );
    }

    const targetPaidPaise = Math.min(expectedPaise, grandTotalPaise);
    if (currentPaidPaise < targetPaidPaise) {
      const delta = fromPaise(targetPaidPaise - currentPaidPaise);
      const deltaAlloc: PaymentAllocation = {
        documentType: inv.invoiceType === 'CREDIT_NOTE' ? 'CREDIT_NOTE' : 'INVOICE',
        documentId: inv.id,
        documentNumber: inv.invoiceNumber,
        amount: delta,
      };
      const [updatedInv] = applyAllocations([inv], [deltaAlloc], {
        paymentMode: (lastVoucherModeForDoc.get(inv.id) || 'CASH') as PaymentMode,
      });
      db.saveInvoice(updatedInv, {
        skipSettlementDerivation: true,
        skipParentReconciliation: true,
      });
      invoicesRepaired++;
    }
  }

  // 2. Repair Purchases
  for (const pur of db.getPurchases()) {
    if (pur.isCancelled) continue;
    if (pur.purchaseType === 'PO' || pur.purchaseType === 'CHALLAN') continue;

    const expectedPaise = expectedPurchasePaidPaise.get(pur.id) || 0;
    if (expectedPaise <= 0) continue;

    const grandTotalPaise = Math.max(0, toPaise(Number(pur.grandTotal) || 0));
    const currentPaidPaise = Math.max(0, toPaise(Number(pur.paidAmount) || 0));

    if (expectedPaise > grandTotalPaise) {
      overAllocatedDocs.push(pur.id);
      console.warn(
        `[AllocationBalanceRepair] Over-allocation on purchase #${pur.billNumber} (${pur.id}): expected ${fromPaise(expectedPaise)} > grandTotal ${pur.grandTotal}; clamping to grandTotal.`
      );
    }

    const targetPaidPaise = Math.min(expectedPaise, grandTotalPaise);
    if (currentPaidPaise < targetPaidPaise) {
      const delta = fromPaise(targetPaidPaise - currentPaidPaise);
      const isReturn = pur.purchaseType === 'RETURN' || pur.noteType === 'D';
      const deltaAlloc: PaymentAllocation = {
        documentType: isReturn ? 'DEBIT_NOTE' : 'PURCHASE',
        documentId: pur.id,
        documentNumber: pur.billNumber,
        amount: delta,
      };
      const [updatedPur] = applyAllocations([pur], [deltaAlloc], {
        paymentMode: (lastVoucherModeForDoc.get(pur.id) || 'CASH') as PaymentMode,
      });
      db.savePurchase(updatedPur, { skipSettlementDerivation: true });
      purchasesRepaired++;
    }
  }

  if (invoicesRepaired > 0 || purchasesRepaired > 0) {
    db.syncAllPartyBalances();
  }

  const report: AllocationBalanceRepairReport = {
    skipped: false,
    invoicesRepaired,
    purchasesRepaired,
    overAllocatedDocs,
  };

  console.info('[AllocationBalanceRepair]', report);

  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(ALLOCATION_BALANCE_REPAIR_MARKER_KEY, new Date().toISOString());
  }

  return report;
}
