import { useCallback } from 'react';
import type React from 'react';
import { db } from '../services/db.ts';
import { rbac, UserProfile } from '../services/rbac.ts';
import { notifyDocumentSaved } from '../services/saveConfirmation.ts';
import {
  InventoryItem,
  StockAdjustment,
  UnitConversionLockedError,
} from '../models/item.ts';
import { isItemInBills } from '../core/utils/itemStatus.ts';
import { findDuplicateItem } from '../core/utils/entityUniqueness.ts';
import type { DeleteConfirmationRequest } from './useInvoiceActions.ts';

export interface UseInventoryActionsOptions {
  showToast: (message: string) => void;
  activeUserRole?: UserProfile['role'];
  onRequireRoleSwitch?: () => void;
  setDeleteConfirmation?: React.Dispatch<React.SetStateAction<DeleteConfirmationRequest>>;
  onInventoryChanged?: () => void;
}

export function useInventoryActions({
  showToast,
  activeUserRole,
  onRequireRoleSwitch,
  setDeleteConfirmation,
  onInventoryChanged,
}: UseInventoryActionsOptions) {
  const handleSaveItem = useCallback(
    (item: InventoryItem) => {
      const dup = findDuplicateItem(item.name, db.getItems(), item.id);
      if (dup) {
        showToast('An item with this name already exists in inventory');
        return false;
      }
      try {
        db.saveItem(item);
        notifyDocumentSaved({ kind: 'Item' });
        onInventoryChanged?.();
        return true;
      } catch (err) {
        if (err instanceof UnitConversionLockedError) {
          showToast(err.message);
          return false;
        }
        throw err;
      }
    },
    [showToast, onInventoryChanged]
  );

  const handleDeleteItem = useCallback(
    (id: string) => {
      const role = activeUserRole ?? rbac.getActiveUser().role;
      if (!rbac.canDeleteItem(role)) {
        alert(
          'Permission Denied: Only Business Owners can delete inventory items. Please switch user role.'
        );
        onRequireRoleSwitch?.();
        return;
      }
      if (isItemInBills(id, db.getInvoices(), db.getPurchases())) {
        showToast('Cannot delete: This item exists in bills. You can disable it instead.');
        return;
      }
      const item = db.getItems().find((it) => it.id === id);
      const executeDelete = () => {
        db.deleteItem(id);
        onInventoryChanged?.();
      };

      if (setDeleteConfirmation) {
        setDeleteConfirmation({
          isOpen: true,
          title: 'Delete Inventory Item?',
          recordName: item ? item.name : undefined,
          description: 'Are you sure you want to delete this item? This action cannot be undone.',
          confirmText: 'Delete Item',
          onConfirm: executeDelete,
        });
      } else {
        executeDelete();
      }
    },
    [activeUserRole, onRequireRoleSwitch, setDeleteConfirmation, showToast, onInventoryChanged]
  );

  const handleSaveAdjustment = useCallback(
    (adj: StockAdjustment) => {
      db.saveStockAdjustment(adj);
      notifyDocumentSaved({ kind: 'Stock Adjustment' });
      onInventoryChanged?.();
    },
    [onInventoryChanged]
  );

  return { handleSaveItem, handleDeleteItem, handleSaveAdjustment };
}
