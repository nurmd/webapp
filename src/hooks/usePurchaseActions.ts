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
import { resolveBankAttribution } from '../core/accounting/paymentSplitUtils.ts';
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

      const savedBill = db.getPurchases().find((b) => b.id === newBill.id) || newBill;

      // Auto-create Double-Entry Accounting Voucher for Purchase (only for inward bills, not purchase orders or challans)
      const existingVoucher = db.getVouchers().find(
        (v) =>
          !v.isReversed &&
          !v.isCancelled &&
          v.voucherType === 'PURCHASE' &&
          !v.voucherNumber.startsWith('VCH-REV-') &&
          !v.voucherNumber.startsWith('VCH-RCM-') &&
          (v.referenceNo === savedBill.billNumber || v.voucherNumber === `VCH-PUR-${savedBill.billNumber}`)
      );

      if (!isPurchaseOrder && !isPurchaseChallan && !savedBill.isCancelled) {
        const purchaseAttribution = resolveBankAttribution({
          accounts: db.getBankAccounts(),
          paymentMode: savedBill.paymentMode,
          paymentSplits: savedBill.paymentSplits,
          bankAccountId: savedBill.bankAccountId,
        });
        const voucher = createPurchaseInvoiceVoucher({
          id: existingVoucher?.id,
          billNumber: savedBill.billNumber,
          date: savedBill.date,
          supplierName: savedBill.supplierName,
          supplierId: savedBill.supplierId,
          taxableAmount: savedBill.totalTaxableAmount,
          cgstAmount: savedBill.totalCgst,
          sgstAmount: savedBill.totalSgst,
          igstAmount: savedBill.totalIgst,
          cessAmount: savedBill.totalCess,
          grandTotal: savedBill.grandTotal,
          isCashPurchase: savedBill.paymentMode === 'CASH',
          bankAccountId: purchaseAttribution.bankAccountId,
          bankAccountName: purchaseAttribution.bankAccountName,
          roundOff: savedBill.roundOff,
          paymentSplits: purchaseAttribution.paymentSplits,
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
          const sourceAmount = Number((savedBill.paidAmount || 0).toFixed(2));
          const { paymentSplits: sourceSplits, paymentMode: sourceMode } = resolveSourceVoucherSplits(
            sourceAmount,
            savedBill.paymentSplits,
            savedBill.paymentMode
          );
          const sourceAttribution = resolveBankAttribution({
            accounts: db.getBankAccounts(),
            paymentMode: sourceMode,
            paymentSplits: sourceSplits,
            bankAccountId: savedBill.bankAccountId,
          });

          const rawReceiptNum = `PUR-${savedBill.billNumber}`;
          const paymentVoucher = createPaymentOutVoucher({
            receiptNumber: rawReceiptNum,
            date: savedBill.date,
            supplierName: savedBill.supplierName,
            supplierId: savedBill.supplierId || 'ACC_CASH',
            amount: sourceAmount,
            paymentMode: sourceMode,
            bankAccountId: sourceAttribution.bankAccountId,
            bankAccountName: sourceAttribution.bankAccountName,
            paymentSplits: sourceAttribution.paymentSplits,
            narration: `Upfront payment made for Bill #${savedBill.billNumber}`,
          });

          paymentVoucher.createdAt = getLinkedPaymentCreatedAt(savedBill.createdAt);
          paymentVoucher.partyId = savedBill.supplierId;
          paymentVoucher.partyName = savedBill.supplierName;
          paymentVoucher.sourceDocumentType = 'PURCHASE';
          paymentVoucher.sourceDocumentId = savedBill.id;
          paymentVoucher.sourceDocumentNumber = savedBill.billNumber;
          paymentVoucher.allocationMode = 'SOURCE_DOCUMENT';
          paymentVoucher.paymentAllocations = [
            {
              documentType: 'PURCHASE',
              documentId: savedBill.id,
              documentNumber: savedBill.billNumber,
              amount: sourceAmount,
              date: savedBill.date,
            },
          ];

          db.savePaymentVoucher(paymentVoucher, { skipDocumentUpdate: true });
        }
      } else {
        // On EDITING an existing bill:
        // Purchase returns do not create or update source vouchers.
        // When other active payment vouchers exist, do not rebuild source voucher with document paymentSplits.
        if (!isPurchaseReturn && existingSourcePaymentVoucher && otherActiveLinked.length === 0) {
          const newSourceAmount = Number(((savedBill.paidAmount || 0) - otherAllocatedTotal).toFixed(2));
          if (isPurUnpaidOrCancelled || newSourceAmount <= 0) {
            const rev = createReversalVoucher({
              originalVoucher: existingSourcePaymentVoucher,
              reason: `Reversal of source payment #${existingSourcePaymentVoucher.voucherNumber} for bill #${savedBill.billNumber}`,
            });
            db.saveVoucher(rev);
            db.saveVoucher({
              ...existingSourcePaymentVoucher,
              isReversed: true,
              reversalVoucherId: rev.id,
            });
          } else if (
            newSourceAmount !== existingSourcePaymentVoucher.totalAmount ||
            savedBill.date !== existingSourcePaymentVoucher.date ||
            savedBill.supplierId !== existingSourcePaymentVoucher.partyId
          ) {
            const { paymentSplits: sourceSplits, paymentMode: sourceMode } = resolveSourceVoucherSplits(
              newSourceAmount,
              savedBill.paymentSplits,
              savedBill.paymentMode
            );
            const sourceAttribution = resolveBankAttribution({
              accounts: db.getBankAccounts(),
              paymentMode: sourceMode,
              paymentSplits: sourceSplits,
              bankAccountId: savedBill.bankAccountId,
            });

            const rawNum = existingSourcePaymentVoucher.voucherNumber.replace(/^VCH-PYMT-/, '');
            const updatedVoucher = createPaymentOutVoucher({
              voucherId: existingSourcePaymentVoucher.id,
              receiptNumber: rawNum,
              date: savedBill.date,
              supplierName: savedBill.supplierName,
              supplierId: savedBill.supplierId || 'ACC_CASH',
              amount: newSourceAmount,
              paymentMode: sourceMode,
              bankAccountId: sourceAttribution.bankAccountId,
              bankAccountName: sourceAttribution.bankAccountName,
              paymentSplits: sourceAttribution.paymentSplits,
              narration: `Upfront payment made for Bill #${savedBill.billNumber}`,
            });

            updatedVoucher.createdAt = existingSourcePaymentVoucher.createdAt;
            updatedVoucher.partyId = savedBill.supplierId;
            updatedVoucher.partyName = savedBill.supplierName;
            updatedVoucher.sourceDocumentType = 'PURCHASE';
            updatedVoucher.sourceDocumentId = savedBill.id;
            updatedVoucher.sourceDocumentNumber = savedBill.billNumber;
            updatedVoucher.allocationMode = 'SOURCE_DOCUMENT';
            updatedVoucher.paymentAllocations = [
              {
                documentType: 'PURCHASE',
                documentId: savedBill.id,
                documentNumber: savedBill.billNumber,
                amount: newSourceAmount,
                date: savedBill.date,
              },
            ];

            db.savePaymentVoucher(updatedVoucher, { skipDocumentUpdate: true });
          }
        } else if (!isPurchaseReturn && existingSourcePaymentVoucher && otherActiveLinked.length > 0) {
          // When other vouchers are also linked:
          // Update the source voucher's date (and narration if applicable) without recreating entries or changing the allocation amount
          if (savedBill.date !== existingSourcePaymentVoucher.date) {
            const updatedVoucher: Voucher = {
              ...existingSourcePaymentVoucher,
              date: savedBill.date,
              paymentAllocations: (existingSourcePaymentVoucher.paymentAllocations || []).map((a) =>
                a.documentId === savedBill.id ? { ...a, date: savedBill.date } : { ...a }
              ),
            };
            db.savePaymentVoucher(updatedVoucher, { skipDocumentUpdate: true });
          }
        }
      }

      if (savedBill.supplierId) {
        db.recalculatePartyBalance(savedBill.supplierId);
      }
      onPurchaseSaved?.(savedBill);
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
