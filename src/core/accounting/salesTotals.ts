import type { Invoice } from '../../models/invoice.ts';
import { toPaise, fromPaise, addPaise, subPaise } from '../money.ts';

const NON_SALE_INVOICE_TYPES = new Set([
  'ESTIMATE',
  'SALES_ORDER',
  'DELIVERY_CHALLAN',
]);

/**
 * Computes net sales total in rupees:
 * - excludes cancelled invoices
 * - excludes non-sale commercial documents (ESTIMATE, SALES_ORDER, DELIVERY_CHALLAN)
 * - subtracts CREDIT_NOTE grand totals (sales returns)
 */
export function computeNetSalesTotal(invoices: Invoice[] = []): number {
  let totalPaise = 0;
  for (const inv of invoices) {
    if (!inv || inv.isCancelled) continue;
    if (NON_SALE_INVOICE_TYPES.has(inv.invoiceType)) continue;
    const amtPaise = toPaise(Number(inv.grandTotal) || 0);
    if (inv.invoiceType === 'CREDIT_NOTE') {
      totalPaise = subPaise(totalPaise, amtPaise);
    } else {
      totalPaise = addPaise(totalPaise, amtPaise);
    }
  }
  return fromPaise(totalPaise);
}
