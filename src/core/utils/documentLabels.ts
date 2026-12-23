import type { InvoiceType } from '../../models/invoice.ts';
import type { PurchaseBill } from '../../models/purchase.ts';

export function getInvoiceKindLabel(invoiceType: InvoiceType): string {
  switch (invoiceType) {
    case 'CREDIT_NOTE':
      return 'Credit Note';
    case 'DEBIT_NOTE':
      return 'Debit Note';
    case 'SALES_ORDER':
      return 'Sales Order';
    case 'ESTIMATE':
      return 'Estimate';
    case 'DELIVERY_CHALLAN':
      return 'Delivery Challan';
    default:
      return 'Invoice';
  }
}

export function getPurchaseKindLabel(purchaseType?: PurchaseBill['purchaseType']): string {
  switch (purchaseType) {
    case 'RETURN':
    case ('PURCHASE_RETURN' as PurchaseBill['purchaseType']):
      return 'Purchase Return';
    case 'PO':
      return 'Purchase Order';
    case 'CHALLAN':
      return 'Delivery Challan (inward)';
    default:
      return 'Purchase Bill';
  }
}
