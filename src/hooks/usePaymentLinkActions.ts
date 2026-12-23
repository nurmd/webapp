import { useCallback } from 'react';
import { db } from '../services/db.ts';
import { PaymentAllocationDocumentType } from '../core/accounting/voucherTypes.ts';

export interface UsePaymentLinkActionsOptions {
  showToast: (message: string) => void;
  onLinksChanged?: () => void;
}

export function usePaymentLinkActions({
  showToast,
  onLinksChanged,
}: UsePaymentLinkActionsOptions) {
  const handleUnlinkPaymentAllocation = useCallback(
    (voucherId: string, documentType: PaymentAllocationDocumentType, documentId: string) => {
      try {
        db.unlinkPaymentAllocation(voucherId, documentType, documentId);
        const docLabel =
          documentType === 'INVOICE'
            ? 'invoice'
            : documentType === 'CREDIT_NOTE'
            ? 'credit note'
            : documentType === 'DEBIT_NOTE'
            ? 'debit note'
            : 'purchase bill';
        showToast(`Payment allocation for ${docLabel} unlinked.`);
        onLinksChanged?.();
      } catch (err: any) {
        showToast(err.message || 'Failed to unlink payment allocation.');
      }
    },
    [showToast, onLinksChanged]
  );

  return { handleUnlinkPaymentAllocation };
}
