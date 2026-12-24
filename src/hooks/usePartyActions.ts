import { useCallback } from 'react';
import type React from 'react';
import { db } from '../services/db.ts';
import { rbac, UserProfile } from '../services/rbac.ts';
import { notifyDocumentSaved } from '../services/saveConfirmation.ts';
import { CompanyProfile } from '../models/company.ts';
import { Party } from '../models/party.ts';
import { PaymentSplit } from '../models/invoice.ts';
import { PaymentAllocation } from '../core/accounting/voucherTypes.ts';
import {
  createPaymentReceiptVoucher,
  createPaymentOutVoucher,
} from '../core/accounting/ledger.ts';
import {
  getOutstandingDocuments,
  allocateOldestFirst,
} from '../core/accounting/paymentAllocation.ts';
import { resolveBankAttribution } from '../core/accounting/paymentSplitUtils.ts';
import {
  getDocumentSeriesConfig,
  formatDocumentNumberPreview,
} from '../core/utils/invoiceNumber.ts';
import { isSystemParty } from '../core/utils/systemParties.ts';
import { findDuplicateParty } from '../core/utils/entityUniqueness.ts';
import { todayLocalISODate } from '../core/utils/localDate.ts';
import {
  findPartyDeleteBlock,
  describeDeleteBlock,
  EntityReferencedError,
} from '../core/accounting/referenceGuards.ts';
import type { DeleteConfirmationRequest } from './useInvoiceActions.ts';

export interface UsePartyActionsOptions {
  showToast: (message: string) => void;
  company?: CompanyProfile;
  activeUserRole?: UserProfile['role'];
  onRequireRoleSwitch?: () => void;
  setDeleteConfirmation?: React.Dispatch<React.SetStateAction<DeleteConfirmationRequest>>;
  onPartyChanged?: (party?: Party) => void;
  onOpenVoucherEditor?: () => void;
}

export function usePartyActions({
  showToast,
  company,
  activeUserRole,
  onRequireRoleSwitch,
  setDeleteConfirmation,
  onPartyChanged,
}: UsePartyActionsOptions) {
  const handleSaveParty = useCallback(
    (party: Party) => {
      const dup = findDuplicateParty(party.name, db.getParties(), party.id);
      if (dup) {
        showToast('A party with this name already exists');
        return;
      }
      db.saveParty(party);
      notifyDocumentSaved({ kind: 'Party' });
      onPartyChanged?.(party);
    },
    [showToast, onPartyChanged]
  );

  const handleRecordPartyPayment = useCallback(
    (
      party: Party,
      amount: number,
      paymentMode: string,
      notes: string,
      paymentType?: 'IN' | 'OUT',
      paymentSplits?: PaymentSplit[],
      discount: number = 0,
      bankAccountId?: string,
      allocations?: PaymentAllocation[],
      allocationMode?: 'MANUAL' | 'AUTO_FIFO' | 'UNALLOCATED' | 'SOURCE_DOCUMENT',
      paymentDate?: string
    ) => {
      const activeCompany = company ?? db.getCompany();
      const isPaymentIn = paymentType ? paymentType === 'IN' : party.type === 'CUSTOMER';
      const disc = Number((discount || 0).toFixed(2));
      const totalSettled = Number((amount + disc).toFixed(2));
      const dateStr = paymentDate || todayLocalISODate();
      const docId = Date.now().toString().slice(-6);
      const bankAttribution = resolveBankAttribution({
        accounts: db.getBankAccounts(),
        paymentMode,
        paymentSplits,
        bankAccountId,
      });

      const receiptConfig = getDocumentSeriesConfig(activeCompany, 'PAYMENT_RECEIPT');
      const paymentConfig = getDocumentSeriesConfig(activeCompany, 'PAYMENT_VOUCHER');
      const voucherDate = new Date(dateStr);
      const receiptNumber = formatDocumentNumberPreview(
        receiptConfig,
        parseInt(docId, 10) || 1,
        voucherDate
      );
      const paymentNumber = formatDocumentNumberPreview(
        paymentConfig,
        parseInt(docId, 10) || 1,
        voucherDate
      );

      let resolvedAllocations = allocations;
      let resolvedMode = allocationMode;

      if (resolvedAllocations === undefined && resolvedMode === undefined) {
        // Legacy programmatic call without allocation params defaults to deterministic FIFO auto-allocation
        const outstanding = getOutstandingDocuments({
          partyId: party.id,
          partyName: party.name,
          documentType: isPaymentIn ? 'INVOICE' : 'PURCHASE',
          invoices: db.getInvoices(),
          purchases: db.getPurchases(),
          parties: db.getParties(),
          vouchers: db.getVouchers(),
        });
        resolvedAllocations = allocateOldestFirst(outstanding, totalSettled);
        resolvedMode = resolvedAllocations.length > 0 ? 'AUTO_FIFO' : 'UNALLOCATED';
      } else if (
        resolvedMode === 'UNALLOCATED' ||
        !resolvedAllocations ||
        resolvedAllocations.length === 0
      ) {
        resolvedAllocations = [];
        resolvedMode = 'UNALLOCATED';
      }

      try {
        if (isPaymentIn) {
          const voucher = createPaymentReceiptVoucher({
            receiptNumber: receiptNumber,
            date: dateStr,
            customerName: party.name,
            customerId: party.id,
            amount,
            discount: disc,
            paymentMode,
            bankAccountId: bankAttribution.bankAccountId,
            bankAccountName: bankAttribution.bankAccountName,
            paymentSplits: bankAttribution.paymentSplits,
            narration:
              notes ||
              `Payment received from ${party.name}${disc > 0 ? ` (Discount: ₹${disc.toFixed(2)})` : ''}`,
          });

          voucher.partyId = party.id;
          voucher.partyName = party.name;
          voucher.paymentAllocations = resolvedAllocations;
          voucher.allocationMode = resolvedMode;

          db.savePaymentVoucher(voucher);
          notifyDocumentSaved({ kind: 'Payment Receipt', number: receiptNumber, amount });
        } else {
          const voucher = createPaymentOutVoucher({
            voucherNumber: paymentNumber,
            date: dateStr,
            supplierName: party.name,
            supplierId: party.id,
            amount,
            discount: disc,
            paymentMode,
            bankAccountId: bankAttribution.bankAccountId,
            bankAccountName: bankAttribution.bankAccountName,
            paymentSplits: bankAttribution.paymentSplits,
            narration:
              notes ||
              `Payment disbursed to ${party.name}${disc > 0 ? ` (Discount: ₹${disc.toFixed(2)})` : ''}`,
          });

          voucher.partyId = party.id;
          voucher.partyName = party.name;
          voucher.paymentAllocations = resolvedAllocations;
          voucher.allocationMode = resolvedMode;

          db.savePaymentVoucher(voucher);
          notifyDocumentSaved({ kind: 'Payment Voucher', number: paymentNumber, amount });
        }
        onPartyChanged?.(party);
        return true;
      } catch (err: any) {
        showToast(err.message || 'Cannot save payment voucher.');
        return false;
      }
    },
    [company, showToast, onPartyChanged]
  );

  const handleDeleteParty = useCallback(
    (id: string) => {
      if (isSystemParty(id)) {
        alert('System party cannot be deleted.');
        return;
      }
      const role = activeUserRole ?? rbac.getActiveUser().role;
      if (!rbac.canDeleteParty(role)) {
        alert(
          'Permission Denied: Only Business Owners can delete customer/supplier accounts. Please switch user role.'
        );
        onRequireRoleSwitch?.();
        return;
      }
      const party = db.getParties().find((p) => p.id === id);
      const block = findPartyDeleteBlock(party || { id, name: id }, {
        invoices: db.getInvoices(),
        purchases: db.getPurchases(),
        vouchers: db.getVouchers(),
        loans: db.getLoans(),
        cashBankTxns: db.getCashBankTransactions(),
      });
      if (block) {
        if (setDeleteConfirmation) {
          setDeleteConfirmation({
            isOpen: true,
            title: 'Cannot delete party',
            recordName: party ? party.name : undefined,
            blockedReason: describeDeleteBlock(block),
            onConfirm: () => {},
          });
        }
        return;
      }
      const executeDelete = () => {
        try {
          db.deleteParty(id);
          onPartyChanged?.(party);
        } catch (err) {
          if (err instanceof EntityReferencedError) {
            showToast(err.message);
            return;
          }
          throw err;
        }
      };

      if (setDeleteConfirmation) {
        setDeleteConfirmation({
          isOpen: true,
          title: 'Delete Party Account?',
          recordName: party ? party.name : undefined,
          description:
            'Are you sure you want to delete this party? This removes them from your active contacts list.',
          confirmText: 'Delete Party',
          blockedReason: undefined,
          onConfirm: executeDelete,
        });
      } else {
        executeDelete();
      }
    },
    [activeUserRole, onRequireRoleSwitch, setDeleteConfirmation, showToast, onPartyChanged]
  );

  return { handleSaveParty, handleDeleteParty, handleRecordPartyPayment };
}
