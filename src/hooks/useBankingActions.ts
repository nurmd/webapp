import { useCallback } from 'react';
import type React from 'react';
import { db } from '../services/db.ts';
import { rbac, UserProfile } from '../services/rbac.ts';
import { notifyDocumentSaved } from '../services/saveConfirmation.ts';
import { BankAccount, CashBankTransaction } from '../models/bankAccount.ts';
import {
  findBankAccountDeleteBlock,
  describeDeleteBlock,
  EntityReferencedError,
} from '../core/accounting/referenceGuards.ts';
import type { DeleteConfirmationRequest } from './useInvoiceActions.ts';

export interface UseBankingActionsOptions {
  showToast: (message: string) => void;
  activeUserRole?: UserProfile['role'];
  onRequireRoleSwitch?: () => void;
  setDeleteConfirmation?: React.Dispatch<React.SetStateAction<DeleteConfirmationRequest>>;
  onBankingChanged?: () => void;
}

export function useBankingActions({
  showToast,
  activeUserRole,
  onRequireRoleSwitch,
  setDeleteConfirmation,
  onBankingChanged,
}: UseBankingActionsOptions) {
  const handleSaveBankAccount = useCallback(
    (account: BankAccount) => {
      db.saveBankAccount(account);
      notifyDocumentSaved({ kind: 'Bank Account' });
      onBankingChanged?.();
    },
    [onBankingChanged]
  );

  const handleDeleteBankAccount = useCallback(
    (id: string) => {
      const role = activeUserRole ?? rbac.getActiveUser().role;
      if (!rbac.canDeleteBankAccount(role)) {
        alert(
          'Permission Denied: Only Business Owners can delete bank accounts. Please switch user role.'
        );
        onRequireRoleSwitch?.();
        return;
      }
      const acc = db.getBankAccounts().find((a) => a.id === id);
      const block = findBankAccountDeleteBlock(acc || { id, accountName: id }, {
        cashBankTxns: db.getCashBankTransactions(),
        expenses: db.getExpenses(),
        purchases: db.getPurchases(),
        invoices: db.getInvoices(),
        vouchers: db.getVouchers(),
        loans: db.getLoans(),
        loanTransactions: db.getLoanTransactions(),
        salaryPayments: db.getSalaryPayments(),
      });
      if (block) {
        if (setDeleteConfirmation) {
          setDeleteConfirmation({
            isOpen: true,
            title: 'Cannot delete bank account',
            recordName: acc ? `${acc.accountName} (${acc.accountNumber})` : undefined,
            blockedReason: describeDeleteBlock(block),
            onConfirm: () => {},
          });
        }
        return;
      }
      const executeDelete = () => {
        try {
          db.deleteBankAccount(id);
          onBankingChanged?.();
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
          title: 'Delete Bank Account?',
          recordName: acc ? `${acc.accountName} (${acc.accountNumber})` : undefined,
          description:
            'Are you sure you want to delete this bank account? This action cannot be undone.',
          confirmText: 'Delete Account',
          blockedReason: undefined,
          onConfirm: executeDelete,
        });
      } else {
        executeDelete();
      }
    },
    [activeUserRole, onRequireRoleSwitch, setDeleteConfirmation, showToast, onBankingChanged]
  );

  const handleSaveCashBankTxn = useCallback(
    (txn: CashBankTransaction) => {
      db.saveCashBankTransaction(txn);
      notifyDocumentSaved({ kind: 'Cash/Bank Transaction', amount: txn.amount });
      onBankingChanged?.();
    },
    [onBankingChanged]
  );

  const handleDeleteCashBankTxn = useCallback(
    (id: string) => {
      const role = activeUserRole ?? rbac.getActiveUser().role;
      if (!rbac.canDeleteCashBankTxn(role)) {
        alert(
          'Permission Denied: Only Business Owners can delete cash/bank transactions. Please switch user role.'
        );
        onRequireRoleSwitch?.();
        return;
      }
      const txn = db.getCashBankTransactions().find((t) => t.id === id);
      const executeDelete = () => {
        db.deleteCashBankTransaction(id);
        onBankingChanged?.();
      };

      if (setDeleteConfirmation) {
        setDeleteConfirmation({
          isOpen: true,
          title: 'Delete Cash/Bank Transaction?',
          recordName: txn ? `${txn.type}: ₹${txn.amount.toFixed(2)}` : undefined,
          description:
            'Are you sure you want to delete this transaction? This action cannot be undone.',
          confirmText: 'Delete Transaction',
          onConfirm: executeDelete,
        });
      } else {
        executeDelete();
      }
    },
    [activeUserRole, onRequireRoleSwitch, setDeleteConfirmation, onBankingChanged]
  );

  return {
    handleSaveBankAccount,
    handleDeleteBankAccount,
    handleSaveCashBankTxn,
    handleDeleteCashBankTxn,
  };
}
