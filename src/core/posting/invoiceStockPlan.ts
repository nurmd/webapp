import type { Invoice } from '../../models/invoice.ts';
import type { InventoryItem } from '../../models/item.ts';
import {
  applyInvoiceStockDecrement,
  restoreInvoiceStock,
  revertInvoiceStockAdjustment,
} from '../inventory/stockEngine.ts';

export type InvoiceStockAdjustmentKind =
  | 'NONE_NON_SALE'
  | 'NONE_ALREADY_CANCELLED'
  | 'NONE_NO_PREVIOUS_CANCEL'
  | 'SALE_DECREMENT'
  | 'SALE_EDIT_REVERT'
  | 'SALE_CANCEL_RESTORE'
  | 'SALE_UNCANCEL_DECREMENT'
  | 'CREDIT_NOTE_RESTORE'
  | 'CREDIT_NOTE_EDIT_REVERT'
  | 'CREDIT_NOTE_CANCEL_DECREMENT'
  | 'CREDIT_NOTE_UNCANCEL_RESTORE';

export interface PlanInvoiceStockAdjustmentInput {
  currentItems: InventoryItem[];
  invoice: Invoice;
  previousInvoice: Invoice | null;
  allowNegativeStock: boolean;
}

export interface PlanInvoiceStockAdjustmentResult {
  nextItems: InventoryItem[];
  changed: boolean;
  kind: InvoiceStockAdjustmentKind;
}

/**
 * Pure planner for invoice inventory stock adjustments.
 * Replicates the exact branch semantics for sales, credit notes, edits,
 * cancellations, un-cancellations, and non-sale operational documents.
 */
export function planInvoiceStockAdjustment({
  currentItems,
  invoice,
  previousInvoice,
  allowNegativeStock,
}: PlanInvoiceStockAdjustmentInput): PlanInvoiceStockAdjustmentResult {
  const isNonSaleDoc =
    invoice.invoiceType === 'ESTIMATE' ||
    invoice.invoiceType === 'SALES_ORDER' ||
    invoice.invoiceType === 'DELIVERY_CHALLAN';

  if (isNonSaleDoc) {
    return {
      nextItems: currentItems,
      changed: false,
      kind: 'NONE_NON_SALE',
    };
  }

  const isCreditNote = invoice.invoiceType === 'CREDIT_NOTE';
  const isCancelled = Boolean(invoice.isCancelled);
  const wasCancelled = Boolean(previousInvoice?.isCancelled);

  let nextItems: InventoryItem[] = currentItems;
  let kind: InvoiceStockAdjustmentKind = 'NONE_ALREADY_CANCELLED';

  if (isCreditNote) {
    if (isCancelled && !wasCancelled) {
      if (previousInvoice) {
        nextItems = applyInvoiceStockDecrement(currentItems, previousInvoice.items, allowNegativeStock);
        kind = 'CREDIT_NOTE_CANCEL_DECREMENT';
      } else {
        kind = 'NONE_NO_PREVIOUS_CANCEL';
      }
    } else if (!isCancelled && wasCancelled) {
      nextItems = restoreInvoiceStock(currentItems, invoice.items);
      kind = 'CREDIT_NOTE_UNCANCEL_RESTORE';
    } else if (!isCancelled) {
      if (previousInvoice) {
        nextItems = revertInvoiceStockAdjustment(
          currentItems,
          invoice.items,
          previousInvoice.items,
          allowNegativeStock
        );
        kind = 'CREDIT_NOTE_EDIT_REVERT';
      } else {
        nextItems = restoreInvoiceStock(currentItems, invoice.items);
        kind = 'CREDIT_NOTE_RESTORE';
      }
    }
  } else {
    if (isCancelled && !wasCancelled) {
      if (previousInvoice) {
        nextItems = restoreInvoiceStock(currentItems, previousInvoice.items);
        kind = 'SALE_CANCEL_RESTORE';
      } else {
        kind = 'NONE_NO_PREVIOUS_CANCEL';
      }
    } else if (!isCancelled && wasCancelled) {
      nextItems = applyInvoiceStockDecrement(currentItems, invoice.items, allowNegativeStock);
      kind = 'SALE_UNCANCEL_DECREMENT';
    } else if (!isCancelled) {
      if (previousInvoice) {
        nextItems = revertInvoiceStockAdjustment(
          currentItems,
          previousInvoice.items,
          invoice.items,
          allowNegativeStock
        );
        kind = 'SALE_EDIT_REVERT';
      } else {
        nextItems = applyInvoiceStockDecrement(currentItems, invoice.items, allowNegativeStock);
        kind = 'SALE_DECREMENT';
      }
    }
  }

  return {
    nextItems,
    changed: nextItems !== currentItems,
    kind,
  };
}
