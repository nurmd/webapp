import { useCallback } from 'react';
import type React from 'react';
import { db } from '../services/db.ts';
import { rbac, UserProfile } from '../services/rbac.ts';
import { notifyDocumentSaved } from '../services/saveConfirmation.ts';
import { Invoice } from '../models/invoice.ts';
import { Voucher } from '../core/accounting/voucherTypes.ts';
import {
  createSalesInvoiceVoucher,
  createPaymentReceiptVoucher,
  createPaymentOutVoucher,
  createReversalVoucher,
  getLinkedPaymentCreatedAt,
} from '../core/accounting/ledger.ts';
import {
  validateInvoicePreSave,
  resolveSourceVoucherSplits,
} from '../core/accounting/paymentAllocation.ts';
import { resolveBankAttribution } from '../core/accounting/paymentSplitUtils.ts';
import { findConflictingInvoice } from '../core/utils/invoiceNumber.ts';
import { getInvoiceKindLabel } from '../core/utils/documentLabels.ts';

export interface SaveInvoiceOptions {
  openPreview?: boolean;
  openPrint?: boolean;
  paymentChanged?: boolean;
}

export interface DeleteConfirmationRequest {
  isOpen: boolean;
  title: string;
  description?: string;
  blockedReason?: string;
  recordName?: string;
  confirmText?: string;
  onConfirm: () => void;
}

export interface UseInvoiceActionsOptions {
  showToast: (message: string) => void;
  activeUserRole?: UserProfile['role'];
  onRequireRoleSwitch?: () => void;
  setDeleteConfirmation?: React.Dispatch<React.SetStateAction<DeleteConfirmationRequest>>;
  onInvoiceSaved?: (savedInvoice: Invoice, options?: SaveInvoiceOptions) => void;
}

export function reconcileInvoiceSourceVoucher(params: {
  newInvoice: Invoice;
  existingSourceVoucher: Voucher;
  otherActiveLinked: Voucher[];
  otherAllocatedTotal: number;
  isSpecialDocument: boolean;
  isUnpaidOrCancelled: boolean;
}): void {
  const {
    newInvoice,
    existingSourceVoucher,
    otherActiveLinked,
    otherAllocatedTotal,
    isSpecialDocument,
    isUnpaidOrCancelled,
  } = params;

  if (!isSpecialDocument && existingSourceVoucher && otherActiveLinked.length === 0) {
    const newSourceAmount = Number(((newInvoice.paidAmount || 0) - otherAllocatedTotal).toFixed(2));
    if (isUnpaidOrCancelled || newSourceAmount <= 0) {
      const rev = createReversalVoucher({
        originalVoucher: existingSourceVoucher,
        reason: `Reversal of source receipt #${existingSourceVoucher.voucherNumber} for invoice #${newInvoice.invoiceNumber}`,
      });
      db.saveVoucher(rev);
      db.saveVoucher({
        ...existingSourceVoucher,
        isReversed: true,
        reversalVoucherId: rev.id,
      });
    } else {
      const { paymentSplits: sourceSplits, paymentMode: sourceMode } = resolveSourceVoucherSplits(
        newSourceAmount,
        newInvoice.paymentSplits,
        newInvoice.paymentMode
      );
      const bankAttribution = resolveBankAttribution({
        accounts: db.getBankAccounts(),
        paymentMode: sourceMode,
        paymentSplits: sourceSplits,
        bankAccountId: newInvoice.bankAccountId,
      });

      const updatedSourceVoucher = createPaymentReceiptVoucher({
        voucherId: existingSourceVoucher.id,
        receiptNumber: existingSourceVoucher.voucherNumber.replace(/^VCH-RCPT-/, ''),
        date: newInvoice.date,
        customerName: newInvoice.partyName,
        customerId: newInvoice.partyId || 'ACC_CASH',
        amount: newSourceAmount,
        paymentMode: sourceMode,
        bankAccountId: bankAttribution.bankAccountId,
        bankAccountName: bankAttribution.bankAccountName,
        paymentSplits: bankAttribution.paymentSplits,
        narration: `Upfront payment received for Invoice #${newInvoice.invoiceNumber}`,
      });

      const entriesSignature = (entries: Voucher['entries']) =>
        entries
          .filter((e) => e.debit > 0 && e.accountId !== 'ACC_EXPENSE_DISCOUNT')
          .map((e) => `${e.accountId}|${Number(e.debit).toFixed(2)}|${e.narration || ''}`)
          .join(';');

      const paymentDetailsChanged =
        newSourceAmount !== existingSourceVoucher.totalAmount ||
        newInvoice.date !== existingSourceVoucher.date ||
        newInvoice.partyId !== existingSourceVoucher.partyId ||
        entriesSignature(updatedSourceVoucher.entries) !== entriesSignature(existingSourceVoucher.entries);

      if (paymentDetailsChanged) {
        updatedSourceVoucher.createdAt = existingSourceVoucher.createdAt;
        updatedSourceVoucher.partyId = newInvoice.partyId;
        updatedSourceVoucher.partyName = newInvoice.partyName;
        updatedSourceVoucher.sourceDocumentType = 'INVOICE';
        updatedSourceVoucher.sourceDocumentId = newInvoice.id;
        updatedSourceVoucher.sourceDocumentNumber = newInvoice.invoiceNumber;
        updatedSourceVoucher.allocationMode = 'SOURCE_DOCUMENT';
        updatedSourceVoucher.paymentAllocations = [
          {
            documentType: 'INVOICE',
            documentId: newInvoice.id,
            documentNumber: newInvoice.invoiceNumber,
            amount: newSourceAmount,
            date: newInvoice.date,
          },
        ];

        db.savePaymentVoucher(updatedSourceVoucher, { skipDocumentUpdate: true });
      }
    }
  }
}

export function useInvoiceActions({
  showToast,
  activeUserRole,
  onRequireRoleSwitch,
  setDeleteConfirmation,
  onInvoiceSaved,
}: UseInvoiceActionsOptions) {
  const handleSaveInvoice = useCallback(
    (newInvoice: Invoice, options?: SaveInvoiceOptions) => {
      // Enforce uniqueness of invoice number under GST compliance
      const conflict = findConflictingInvoice(newInvoice.invoiceNumber, newInvoice.id, db.getInvoices());
      if (conflict) {
        showToast(
          `Conflict: Invoice #${newInvoice.invoiceNumber} already exists for ${conflict.partyName} (${conflict.date}). Only unique numbers allowed.`
        );
        return;
      }

      // Reject if new grand total is less than the total amount currently allocated to the invoice
      const allActiveLinkedVouchers = db.getVouchers().filter(
        (v) =>
          !v.isCancelled &&
          !v.isReversed &&
          v.paymentAllocations?.some((a) => a.documentType === 'INVOICE' && a.documentId === newInvoice.id)
      );
      const totalAllocatedAmount = Number(
        allActiveLinkedVouchers
          .reduce((sum, v) => {
            const vAllocSum = (v.paymentAllocations || [])
              .filter((x) => x.documentType === 'INVOICE' && x.documentId === newInvoice.id)
              .reduce((aSum, a) => aSum + (Number(a.amount) || 0), 0);
            return sum + vAllocSum;
          }, 0)
          .toFixed(2)
      );
      if (newInvoice.grandTotal < totalAllocatedAmount - 0.01) {
        showToast(
          `Cannot reduce invoice grand total (₹${newInvoice.grandTotal.toFixed(2)}) below total linked payment allocations (₹${totalAllocatedAmount.toFixed(2)}). Unlink or adjust payments first.`
        );
        return;
      }

      const validation = validateInvoicePreSave({
        newInvoice,
        existingInvoices: db.getInvoices(),
        vouchers: db.getVouchers(),
      });
      if (!validation.valid) {
        showToast(validation.error || 'Cannot save invoice: conflicting payment allocations.');
        return;
      }

      const {
        isNew: isNewInvoice,
        existingSourceVoucher,
        existingRefundVoucher,
        otherActiveLinked,
        otherAllocatedTotal,
      } = validation;

      // Detect a real party change against stored invoice and reassign linked payment vouchers
      const storedInvoice = db.getInvoices().find((i) => i.id === newInvoice.id);
      let partyMovedWithPayments = false;
      if (storedInvoice && storedInvoice.partyId !== newInvoice.partyId) {
        try {
          const reassignedCount = db.reassignLinkedPaymentParty(
            newInvoice.id,
            newInvoice.partyId || 'ACC_CASH',
            newInvoice.partyName || 'Retail Customer'
          );
          if (reassignedCount > 0) {
            partyMovedWithPayments = true;
          }
        } catch (err: any) {
          showToast(err.message || 'Cannot change party on invoice with linked payments.');
          return;
        }
      }

      const isSpecialDocument =
        newInvoice.invoiceType === 'CREDIT_NOTE' ||
        newInvoice.invoiceType === 'DEBIT_NOTE';
      const isOrderOrEstimate =
        newInvoice.invoiceType === 'ESTIMATE' ||
        newInvoice.invoiceType === 'SALES_ORDER' ||
        newInvoice.invoiceType === 'DELIVERY_CHALLAN';
      const isCredit = newInvoice.paymentMode === 'CREDIT';
      const isUnpaidOrCancelled =
        isSpecialDocument ||
        isOrderOrEstimate ||
        newInvoice.isCancelled ||
        (newInvoice.paidAmount || 0) <= 0 ||
        isCredit;

      try {
        db.saveInvoice(newInvoice);
        notifyDocumentSaved({
          kind: getInvoiceKindLabel(newInvoice.invoiceType),
          number: newInvoice.invoiceNumber,
          amount: newInvoice.grandTotal,
        });
      } catch (err: any) {
        showToast(err.message || 'Cannot save invoice.');
        return;
      }

      // Use the settlement-normalized persisted invoice so edits to CREDIT never leak stale tenders into VCH-SAL
      const savedInvoice = db.getInvoices().find((i) => i.id === newInvoice.id) || newInvoice;

      // Auto-create Double-Entry Accounting Voucher for Sales (only for taxable sales, not quotes or orders)
      const existingVoucher = db.getVouchers().find(
        (v) =>
          !v.isReversed &&
          !v.isCancelled &&
          v.voucherType === 'SALES' &&
          !v.voucherNumber.startsWith('VCH-REV-') &&
          (v.referenceNo === savedInvoice.invoiceNumber ||
            v.voucherNumber === `VCH-SAL-${savedInvoice.invoiceNumber}`)
      );

      if (!isOrderOrEstimate && !savedInvoice.isCancelled) {
        const salesAttribution = resolveBankAttribution({
          accounts: db.getBankAccounts(),
          paymentMode: savedInvoice.paymentMode,
          paymentSplits: savedInvoice.paymentSplits,
          bankAccountId: savedInvoice.bankAccountId,
        });
        const voucher = createSalesInvoiceVoucher({
          id: existingVoucher?.id,
          invoiceNumber: savedInvoice.invoiceNumber,
          date: savedInvoice.date,
          customerName: savedInvoice.partyName,
          customerId: savedInvoice.partyId || 'ACC_CASH',
          taxableAmount: savedInvoice.totalTaxableAmount,
          cgstAmount: savedInvoice.totalCgst,
          sgstAmount: savedInvoice.totalSgst,
          igstAmount: savedInvoice.totalIgst,
          cessAmount: savedInvoice.totalCess,
          grandTotal: savedInvoice.grandTotal,
          isCashSale: savedInvoice.paymentMode === 'CASH',
          bankAccountId: salesAttribution.bankAccountId,
          bankAccountName: salesAttribution.bankAccountName,
          roundOff: savedInvoice.roundOff,
          paymentSplits: salesAttribution.paymentSplits,
        });
        db.saveVoucher(voucher);
      } else if (existingVoucher) {
        // Document was converted/edited to an estimate/order or cancelled: reverse any existing active voucher
        const rev = createReversalVoucher({
          originalVoucher: existingVoucher,
          reason: `Reversal of Sales Voucher #${existingVoucher.voucherNumber} for non-taxable/cancelled document`,
        });
        db.saveVoucher(rev);
        db.saveVoucher({
          ...existingVoucher,
          isReversed: true,
          reversalVoucherId: rev.id,
        });
      }

      if (isNewInvoice) {
        // On NEW document creation: create exactly one source voucher if paidAmount > 0
        if (!isUnpaidOrCancelled) {
          const sourceAmount = Number((savedInvoice.paidAmount || 0).toFixed(2));
          const { paymentSplits: sourceSplits, paymentMode: sourceMode } = resolveSourceVoucherSplits(
            sourceAmount,
            savedInvoice.paymentSplits,
            savedInvoice.paymentMode
          );
          const sourceAttribution = resolveBankAttribution({
            accounts: db.getBankAccounts(),
            paymentMode: sourceMode,
            paymentSplits: sourceSplits,
            bankAccountId: savedInvoice.bankAccountId,
          });

          const receiptVoucher = createPaymentReceiptVoucher({
            receiptNumber: `INV-${savedInvoice.invoiceNumber}`,
            date: savedInvoice.date,
            customerName: savedInvoice.partyName,
            customerId: savedInvoice.partyId || 'ACC_CASH',
            amount: sourceAmount,
            paymentMode: sourceMode,
            bankAccountId: sourceAttribution.bankAccountId,
            bankAccountName: sourceAttribution.bankAccountName,
            paymentSplits: sourceAttribution.paymentSplits,
            narration: `Upfront payment received for Invoice #${savedInvoice.invoiceNumber}`,
          });

          receiptVoucher.createdAt = getLinkedPaymentCreatedAt(savedInvoice.createdAt);
          receiptVoucher.partyId = savedInvoice.partyId;
          receiptVoucher.partyName = savedInvoice.partyName;
          receiptVoucher.sourceDocumentType = 'INVOICE';
          receiptVoucher.sourceDocumentId = savedInvoice.id;
          receiptVoucher.sourceDocumentNumber = savedInvoice.invoiceNumber;
          receiptVoucher.allocationMode = 'SOURCE_DOCUMENT';
          receiptVoucher.paymentAllocations = [
            {
              documentType: 'INVOICE',
              documentId: savedInvoice.id,
              documentNumber: savedInvoice.invoiceNumber,
              amount: sourceAmount,
              date: savedInvoice.date,
            },
          ];

          // Save voucher with skipDocumentUpdate since savedInvoice already holds the paidAmount/balance
          db.savePaymentVoucher(receiptVoucher, { skipDocumentUpdate: true });
        } else if (
          isSpecialDocument &&
          savedInvoice.invoiceType === 'CREDIT_NOTE' &&
          !savedInvoice.originalInvoiceId &&
          (savedInvoice.paidAmount || 0) > 0
        ) {
          // Sales Return (Credit Note) / Purchase Return (Debit Note) refund:
          // record the refund payment so it appears in the cash/bank book and party passbook.
          const refundAmount = Number((savedInvoice.paidAmount || 0).toFixed(2));
          const refundMode =
            savedInvoice.paymentMode && savedInvoice.paymentMode !== 'CREDIT'
              ? savedInvoice.paymentMode
              : 'CASH';
          const refundAttribution = resolveBankAttribution({
            accounts: db.getBankAccounts(),
            paymentMode: refundMode,
            paymentSplits: savedInvoice.paymentSplits,
            bankAccountId: savedInvoice.bankAccountId,
          });
          const paymentVoucher = createPaymentOutVoucher({
            voucherNumber: `CN-${savedInvoice.invoiceNumber}`,
            date: savedInvoice.date,
            supplierName: savedInvoice.partyName,
            supplierId: savedInvoice.partyId || 'ACC_CASH',
            amount: refundAmount,
            paymentMode: refundMode,
            bankAccountId: refundAttribution.bankAccountId,
            bankAccountName: refundAttribution.bankAccountName,
            paymentSplits: refundAttribution.paymentSplits,
            narration: `Refund disbursed for Sales Return #${savedInvoice.invoiceNumber}`,
          });
          paymentVoucher.createdAt = getLinkedPaymentCreatedAt(savedInvoice.createdAt);
          paymentVoucher.partyId = savedInvoice.partyId;
          paymentVoucher.partyName = savedInvoice.partyName;
          paymentVoucher.sourceDocumentType = 'CREDIT_NOTE';
          paymentVoucher.sourceDocumentId = savedInvoice.id;
          paymentVoucher.sourceDocumentNumber = savedInvoice.invoiceNumber;
          paymentVoucher.allocationMode = 'SOURCE_DOCUMENT';
          paymentVoucher.paymentAllocations = [
            {
              documentType: 'CREDIT_NOTE',
              documentId: savedInvoice.id,
              documentNumber: savedInvoice.invoiceNumber,
              amount: refundAmount,
              date: savedInvoice.date,
            },
          ];
          db.savePaymentVoucher(paymentVoucher, { skipDocumentUpdate: true });
        }
      } else {
        // On EDITING an existing document:
        // Status change: Cancellation or conversion to estimate/order reverses the source voucher
        if (isOrderOrEstimate || newInvoice.isCancelled) {
          if (existingSourceVoucher && !existingSourceVoucher.isReversed) {
            const rev = createReversalVoucher({
              originalVoucher: existingSourceVoucher,
              reason: `Reversal of source receipt #${existingSourceVoucher.voucherNumber} for non-taxable/cancelled document`,
            });
            db.saveVoucher(rev);
            db.saveVoucher({
              ...existingSourceVoucher,
              isReversed: true,
              reversalVoucherId: rev.id,
            });
          }
          if (existingRefundVoucher && !existingRefundVoucher.isReversed) {
            const rev = createReversalVoucher({
              originalVoucher: existingRefundVoucher,
              reason: `Reversal of refund payment #${existingRefundVoucher.voucherNumber} for cancelled credit note #${newInvoice.invoiceNumber}`,
            });
            db.saveVoucher(rev);
            db.saveVoucher({
              ...existingRefundVoucher,
              isReversed: true,
              reversalVoucherId: rev.id,
            });
          }
        } else if (options?.paymentChanged) {
          // Only reconcile/create/update/reverse source vouchers when paymentChanged is true
          if (existingSourceVoucher) {
            reconcileInvoiceSourceVoucher({
              newInvoice: savedInvoice,
              existingSourceVoucher,
              otherActiveLinked,
              otherAllocatedTotal,
              isSpecialDocument,
              isUnpaidOrCancelled,
            });
          }
        }
        // If !options?.paymentChanged and not cancelled/order: plain save leaves linked vouchers untouched
      }

      if (savedInvoice.partyId) {
        db.recalculatePartyBalance(savedInvoice.partyId);
      }
      if (partyMovedWithPayments) {
        showToast(`Invoice party updated to ${savedInvoice.partyName} and linked payments reassigned.`);
      }
      onInvoiceSaved?.(savedInvoice, options);
    },
    [showToast, onInvoiceSaved]
  );

  const handleDeleteInvoice = useCallback(
    (id: string) => {
      const role = activeUserRole ?? rbac.getActiveUser().role;
      if (!rbac.canDeleteInvoice(role)) {
        alert('Permission Denied: Only Business Owners can delete invoices. Please switch user role.');
        onRequireRoleSwitch?.();
        return;
      }
      const inv = db.getInvoices().find((i) => i.id === id);
      const executeDelete = () => {
        try {
          db.deleteInvoice(id);
          if (inv?.partyId) {
            db.recalculatePartyBalance(inv.partyId);
          }
        } catch (err: any) {
          alert(err.message || 'Cannot delete invoice.');
        }
      };

      if (setDeleteConfirmation) {
        setDeleteConfirmation({
          isOpen: true,
          title: 'Delete Invoice?',
          recordName: inv ? `Invoice #${inv.invoiceNumber}` : undefined,
          description:
            'Are you sure you want to delete this invoice? This will restore inventory stock and recalculate party balance.',
          confirmText: 'Delete Invoice',
          onConfirm: executeDelete,
        });
      } else {
        executeDelete();
      }
    },
    [activeUserRole, onRequireRoleSwitch, setDeleteConfirmation]
  );

  return { handleSaveInvoice, handleDeleteInvoice };
}
