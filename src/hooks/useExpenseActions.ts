import { useCallback } from 'react';
import type React from 'react';
import { db } from '../services/db.ts';
import { rbac, UserProfile } from '../services/rbac.ts';
import { notifyDocumentSaved } from '../services/saveConfirmation.ts';
import { Expense } from '../models/expense.ts';
import type { DeleteConfirmationRequest } from './useInvoiceActions.ts';

export interface UseExpenseActionsOptions {
  showToast?: (message: string) => void;
  activeUserRole?: UserProfile['role'];
  onRequireRoleSwitch?: () => void;
  setDeleteConfirmation?: React.Dispatch<React.SetStateAction<DeleteConfirmationRequest>>;
  onExpenseChanged?: () => void;
}

export function useExpenseActions({
  activeUserRole,
  onRequireRoleSwitch,
  setDeleteConfirmation,
  onExpenseChanged,
}: UseExpenseActionsOptions) {
  const handleSaveExpense = useCallback(
    (newExpense: Expense) => {
      db.saveExpense(newExpense);
      notifyDocumentSaved({ kind: 'Expense', amount: newExpense.amount });
      onExpenseChanged?.();
    },
    [onExpenseChanged]
  );

  const handleDeleteExpense = useCallback(
    (id: string) => {
      const role = activeUserRole ?? rbac.getActiveUser().role;
      if (!rbac.canDeleteExpense(role)) {
        alert(
          'Permission Denied: Only Business Owners can delete expense vouchers. Please switch user role.'
        );
        onRequireRoleSwitch?.();
        return;
      }
      const exp = db.getExpenses().find((e) => e.id === id);
      const executeDelete = () => {
        db.deleteExpense(id);
        onExpenseChanged?.();
      };

      if (setDeleteConfirmation) {
        setDeleteConfirmation({
          isOpen: true,
          title: 'Delete Expense Voucher?',
          recordName: exp ? `${exp.category}: ₹${exp.amount.toFixed(2)}` : undefined,
          description:
            'Are you sure you want to delete this expense voucher? This action cannot be undone.',
          confirmText: 'Delete Expense',
          onConfirm: executeDelete,
        });
      } else {
        executeDelete();
      }
    },
    [activeUserRole, onRequireRoleSwitch, setDeleteConfirmation, onExpenseChanged]
  );

  return { handleSaveExpense, handleDeleteExpense };
}
