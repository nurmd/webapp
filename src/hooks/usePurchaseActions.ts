import { useCallback } from 'react';
import type React from 'react';
import { db } from '../services/db.ts';
import { rbac, UserProfile } from '../services/rbac.ts';
import { notifyDocumentSaved } from '../services/saveConfirmation.ts';
import { PurchaseBill } from '../models/purchase.ts';
import { Voucher } from '../core/accounting/voucherTypes.ts';
import {
  createPurchaseInvoiceVoucher,
  createPaymentOutVoucher,
  createReversalVoucher,
  getLinkedPaymentCreatedAt,
} from '../core/accounting/ledger.ts';
import {
  validatePurchasePreSave,
  resolveSourceVoucherSplits,
} from '../core/accounting/paymentAllocation.ts';
import {
  DEFAULT_MARGIN_ALERT_THRESHOLD_PERCENT,
  getMarginAlertsAfterPurchase,
} from '../core/inventory/marginAlerts.ts';
import { getPurchaseKindLabel } from '../core/utils/documentLabels.ts';
import type { DeleteConfirmationRequest } from './useInvoiceActions.ts';

export interface UsePurchaseActionsOptions {
  showToast: (message: string) => void;
  activeUserRole?: UserProfile['role'];
  onRequireRoleSwitch?: () => void;
  setDeleteConfirmation?: React.Dispatch<React.SetStateAction<DeleteConfirmationRequest>>;
  onPurchaseSaved?: (savedBill: PurchaseBill) => void;
}

export function usePurchaseActions({
  showToast,
  activeUserRole,
  onRequireRoleSwitch,
  setDeleteConfirmation,
  onPurchaseSaved,
}: UsePurchaseActionsOptions) {
  const handleSavePurchase = useCallback(
    (newBill: PurchaseBill) => {
      const validation = validatePurchasePreSave({
        newBill,
        existingPurchases: db.getPurchases(),
        vouchers: db.getVouchers(),
      });
      if (!validation.valid) {
        const msg = validation.error || 'Cannot save purchase bill: conflicting payment allocations.';
        showToast(msg);
        alert(msg);
        return;
      }

      const {
        isNew: isNewBill,
        existingSourceVoucher: existingSourcePaymentVoucher,
        otherActiveLinked,
        otherAllocatedTotal,
      } = validation;

      const isPurchaseReturn =
        newBill.purchaseType === 'RETURN' ||
        (newBill.purchaseType as string) === 'PURCHASE_RETURN';
      const isPurchaseOrder = newBill.purchaseType === 'PO';
      const isPurchaseChallan = newBill.purchaseType === 'CHALLAN';
      const isPurCredit = newBill.paymentMode === 'CREDIT';
      const isPurUnpaidOrCancelled =
        isPurchaseReturn ||
        isPurchaseOrder ||
        isPurchaseChallan ||
        newBill.isCancelled ||
        (newBill.paidAmount || 0) <= 0 ||
        isPurCredit;

      const itemsBeforePurchase = db.getItems();
      db.savePurchase(newBill);
      notifyDocumentSaved({
        kind: getPurchaseKindLabel(newBill.purchaseType),
        number: newBill.billNumber,
        amount: newBill.grandTotal,
      });
      const postPurchaseMarginAlerts = getMarginAlertsAfterPurchase(
        itemsBeforePurchase,
        db.getItems(),
        DEFAULT_MARGIN_ALERT_THRESHOLD_PERCENT
      );
      if (postPurchaseMarginAlerts.length > 0) {
        showToast(
          `Margin alert: ${postPurchaseMarginAlerts.length} item(s) now below ${DEFAULT_MARGIN_ALERT_THRESHOLD_PERCENT}% margin`
        );
      }

      // Auto-create Double-Entry Accounting Voucher for Purchase (only for inward bills, not purchase orders or challans)
      const existingVoucher = db.getVouchers().find(
        (v) =>
          !v.isReversed &&
          !v.isCancelled &&
          v.voucherType === 'PURCHASE' &&
          !v.voucherNumber.startsWith('VCH-REV-') &&
          !v.voucherNumber.startsWith('VCH-RCM-') &&
          (v.referenceNo === newBill.billNumber || v.voucherNumber === `VCH-PUR-${newBill.billNumber}`)
      );

      if (!isPurchaseOrder && !isPurchaseChallan && !newBill.isCancelled) {
        const voucher = createPurchaseInvoiceVoucher({
          id: existingVoucher?.id,
          billNumber: newBill.billNumber,
          date: newBill.date,
          supplierName: newBill.supplierName,
          supplierId: newBill.supplierId,
          taxableAmount: newBill.totalTaxableAmount,
          cgstAmount: newBill.totalCgst,
          sgstAmount: newBill.totalSgst,
          igstAmount: newBill.totalIgst,
          cessAmount: newBill.totalCess,
          grandTotal: newBill.grandTotal,
          isCashPurchase: newBill.paymentMode === 'CASH',
          roundOff: newBill.roundOff,
          paymentSplits: newBill.paymentSplits,
        });
        db.saveVoucher(voucher);
      } else if (existingVoucher) {
        // Document was converted/edited to a PO or cancelled: reverse any existing active voucher
        const rev = createReversalVoucher({
          originalVoucher: existingVoucher,
          reason: `Reversal of Purchase Voucher #${existingVoucher.voucherNumber} for non-inward/cancelled bill`,
        });
        db.saveVoucher(rev);
        db.saveVoucher({
          ...existingVoucher,
          isReversed: true,
          reversalVoucherId: rev.id,
        });
      }

      if (isNewBill) {
        // On NEW bill creation: create exactly one source voucher if paidAmount > 0
        if (!isPurUnpaidOrCancelled) {
          const sourceAmount = Number((newBill.paidAmount || 0).toFixed(2));
          const { paymentSplits: sourceSplits, paymentMode: sourceMode } = resolveSourceVoucherSplits(
            sourceAmount,
            newBill.paymentSplits,
            newBill.paymentMode
          );

          const rawReceiptNum = `PUR-${newBill.billNumber}`;
          const paymentVoucher = createPaymentOutVoucher({
            receiptNumber: rawReceiptNum,
            date: newBill.date,
            supplierName: newBill.supplierName,
            supplierId: newBill.supplierId || 'ACC_CASH',
            amount: sourceAmount,
            paymentMode: sourceMode,
            paymentSplits: sourceSplits,
            narration: `Upfront payment made for Bill #${newBill.billNumber}`,
          });

          paymentVoucher.createdAt = getLinkedPaymentCreatedAt(newBill.createdAt);
          paymentVoucher.partyId = newBill.supplierId;
          paymentVoucher.partyName = newBill.supplierName;
          paymentVoucher.sourceDocumentType = 'PURCHASE';
          paymentVoucher.sourceDocumentId = newBill.id;
          paymentVoucher.sourceDocumentNumber = newBill.billNumber;
          paymentVoucher.allocationMode = 'SOURCE_DOCUMENT';
          paymentVoucher.paymentAllocations = [
            {
              documentType: 'PURCHASE',
              documentId: newBill.id,
              documentNumber: newBill.billNumber,
              amount: sourceAmount,
              date: newBill.date,
            },
          ];

          db.savePaymentVoucher(paymentVoucher, { skipDocumentUpdate: true });
        }
      } else {
        // On EDITING an existing bill:
        // Purchase returns do not create or update source vouchers.
        // When other active payment vouchers exist, do not rebuild source voucher with document paymentSplits.
        if (!isPurchaseReturn && existingSourcePaymentVoucher && otherActiveLinked.length === 0) {
          const newSourceAmount = Number(((newBill.paidAmount || 0) - otherAllocatedTotal).toFixed(2));
          if (isPurUnpaidOrCancelled || newSourceAmount <= 0) {
            const rev = createReversalVoucher({
              originalVoucher: existingSourcePaymentVoucher,
              reason: `Reversal of source payment #${existingSourcePaymentVoucher.voucherNumber} for bill #${newBill.billNumber}`,
            });
            db.saveVoucher(rev);
            db.saveVoucher({
              ...existingSourcePaymentVoucher,
              isReversed: true,
              reversalVoucherId: rev.id,
            });
          } else if (
            newSourceAmount !== existingSourcePaymentVoucher.totalAmount ||
            newBill.date !== existingSourcePaymentVoucher.date ||
            newBill.supplierId !== existingSourcePaymentVoucher.partyId
          ) {
            const { paymentSplits: sourceSplits, paymentMode: sourceMode } = resolveSourceVoucherSplits(
              newSourceAmount,
              newBill.paymentSplits,
              newBill.paymentMode
            );

            const rawNum = existingSourcePaymentVoucher.voucherNumber.replace(/^VCH-PYMT-/, '');
            const updatedVoucher = createPaymentOutVoucher({
              voucherId: existingSourcePaymentVoucher.id,
              receiptNumber: rawNum,
              date: newBill.date,
              supplierName: newBill.supplierName,
              supplierId: newBill.supplierId || 'ACC_CASH',
              amount: newSourceAmount,
              paymentMode: sourceMode,
              paymentSplits: sourceSplits,
              narration: `Upfront payment made for Bill #${newBill.billNumber}`,
            });

            updatedVoucher.createdAt = existingSourcePaymentVoucher.createdAt;
            updatedVoucher.partyId = newBill.supplierId;
            updatedVoucher.partyName = newBill.supplierName;
            updatedVoucher.sourceDocumentType = 'PURCHASE';
            updatedVoucher.sourceDocumentId = newBill.id;
            updatedVoucher.sourceDocumentNumber = newBill.billNumber;
            updatedVoucher.allocationMode = 'SOURCE_DOCUMENT';
            updatedVoucher.paymentAllocations = [
              {
                documentType: 'PURCHASE',
                documentId: newBill.id,
                documentNumber: newBill.billNumber,
                amount: newSourceAmount,
                date: newBill.date,
              },
            ];

            db.savePaymentVoucher(updatedVoucher, { skipDocumentUpdate: true });
          }
        } else if (!isPurchaseReturn && existingSourcePaymentVoucher && otherActiveLinked.length > 0) {
          // When other vouchers are also linked:
          // Update the source voucher's date (and narration if applicable) without recreating entries or changing the allocation amount
          if (newBill.date !== existingSourcePaymentVoucher.date) {
            const updatedVoucher: Voucher = {
              ...existingSourcePaymentVoucher,
              date: newBill.date,
              paymentAllocations: (existingSourcePaymentVoucher.paymentAllocations || []).map((a) =>
                a.documentId === newBill.id ? { ...a, date: newBill.date } : { ...a }
              ),
            };
            db.savePaymentVoucher(updatedVoucher, { skipDocumentUpdate: true });
          }
        }
      }

      if (newBill.supplierId) {
        db.recalculatePartyBalance(newBill.supplierId);
      }
      onPurchaseSaved?.(newBill);
    },
    [showToast, onPurchaseSaved]
  );

  const handleDeletePurchase = useCallback(
    (id: string) => {
      const role = activeUserRole ?? rbac.getActiveUser().role;
      if (!rbac.canDeletePurchase(role)) {
        alert('Permission Denied: Only Business Owners can delete purchase bills. Please switch user role.');
        onRequireRoleSwitch?.();
        return;
      }
      const bill = db.getPurchases().find((b) => b.id === id);
      const executeDelete = () => {
        try {
          db.deletePurchase(id);
          if (bill?.supplierId) {
            db.recalculatePartyBalance(bill.supplierId);
          }
        } catch (err: any) {
          alert(err.message || 'Cannot delete purchase bill.');
        }
      };

      if (setDeleteConfirmation) {
        setDeleteConfirmation({
          isOpen: true,
          title: 'Delete Purchase Bill?',
          recordName: bill ? `Bill #${bill.billNumber}` : undefined,
          description:
            'Are you sure you want to delete this purchase bill? This will revert inventory stock and recalculate party balance.',
          confirmText: 'Delete Purchase',
          onConfirm: executeDelete,
        });
      } else {
        executeDelete();
      }
    },
    [activeUserRole, onRequireRoleSwitch, setDeleteConfirmation]
  );

  return { handleSavePurchase, handleDeletePurchase };
}
