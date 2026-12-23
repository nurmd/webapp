import { describe, it, expect } from 'vitest';
import { getInvoiceKindLabel, getPurchaseKindLabel } from '../core/utils/documentLabels.ts';
import type { InvoiceType } from '../models/invoice.ts';

describe('documentLabels', () => {
  it('getInvoiceKindLabel maps all invoice types cleanly', () => {
    expect(getInvoiceKindLabel('CREDIT_NOTE')).toBe('Credit Note');
    expect(getInvoiceKindLabel('DEBIT_NOTE')).toBe('Debit Note');
    expect(getInvoiceKindLabel('SALES_ORDER')).toBe('Sales Order');
    expect(getInvoiceKindLabel('ESTIMATE')).toBe('Estimate');
    expect(getInvoiceKindLabel('DELIVERY_CHALLAN')).toBe('Delivery Challan');
    for (const t of ['B2B', 'B2CS', 'B2CL', 'EXPORT', 'SEZ'] as InvoiceType[]) {
      expect(getInvoiceKindLabel(t)).toBe('Invoice');
    }
  });

  it('getPurchaseKindLabel maps all purchase types cleanly', () => {
    expect(getPurchaseKindLabel('RETURN')).toBe('Purchase Return');
    expect(getPurchaseKindLabel('PURCHASE_RETURN' as any)).toBe('Purchase Return');
    expect(getPurchaseKindLabel('PO')).toBe('Purchase Order');
    expect(getPurchaseKindLabel('CHALLAN')).toBe('Delivery Challan (inward)');
    expect(getPurchaseKindLabel('BILL')).toBe('Purchase Bill');
    expect(getPurchaseKindLabel(undefined)).toBe('Purchase Bill');
  });
});
