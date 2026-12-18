import React, { useState, useEffect, useMemo } from 'react';
import { Employee } from '../../models/employee.ts';
import { db } from '../../services/db.ts';
import { useBankAccounts } from '../../core/store/useDataStore.ts';
import { notifyDocumentSaved } from '../../services/saveConfirmation.ts';
import { useBackNavigation } from '../../core/utils/backNavigation.ts';
import { todayLocalISODate } from '../../core/utils/localDate.ts';

export type EmployeePaymentMode = 'CASH' | 'UPI' | 'BANK_TRANSFER' | 'CREDIT_CARD';

export interface EmployeeAdvanceSheetProps {
  isOpen: boolean;
  employee: Employee;
  onClose: () => void;
  onSaved?: () => void;
}

export const EmployeeAdvanceSheet: React.FC<EmployeeAdvanceSheetProps> = ({
  isOpen,
  employee,
  onClose,
  onSaved,
}) => {
  const bankAccounts = useBankAccounts();
  const todayStr = todayLocalISODate();

  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(todayStr);
  const [paymentMode, setPaymentMode] = useState<EmployeePaymentMode>('CASH');
  const [selectedAccountId, setSelectedAccountId] = useState('ACC_CASH');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);

  const accountOptions = useMemo(() => {
    const list = bankAccounts.length > 0 ? bankAccounts : db.getBankAccounts();
    const hasCash = list.some((a) => a.id === 'ACC_CASH');
    const options = hasCash
      ? list
      : [
          {
            id: 'ACC_CASH',
            accountName: 'Cash in Hand',
            accountType: 'CASH' as const,
            openingBalance: 0,
            createdAt: '',
            updatedAt: '',
          },
          ...list,
        ];
    return options;
  }, [bankAccounts]);

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    setAmount('');
    setDate(todayStr);
    setPaymentMode('CASH');
    setSelectedAccountId('ACC_CASH');
    setNotes('');
  }, [isOpen, todayStr]);

  useEffect(() => {
    if (paymentMode === 'CASH') {
      setSelectedAccountId('ACC_CASH');
    } else {
      const bankAcc =
        accountOptions.find((a) => a.accountType === 'BANK' && a.isDefault) ||
        accountOptions.find((a) => a.accountType === 'BANK');
      if (bankAcc) setSelectedAccountId(bankAcc.id);
    }
  }, [paymentMode, accountOptions]);

  useBackNavigation(() => {
    onClose();
    return true;
  }, isOpen, 40);

  if (!isOpen) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const numAmount = Number(amount);
    if (!Number.isFinite(numAmount) || numAmount <= 0) {
      setError('Enter a valid advance amount greater than 0.');
      return;
    }

    try {
      db.recordEmployeeAdvance({
        employeeId: employee.id,
        amount: numAmount,
        date: date || todayStr,
        paymentMode,
        cashAccountId: paymentMode === 'CASH' ? selectedAccountId : undefined,
        bankAccountId: paymentMode !== 'CASH' ? selectedAccountId : undefined,
        notes: notes.trim() || undefined,
      });
      notifyDocumentSaved({
        kind: 'Salary Advance',
        number: employee.name,
        amount: numAmount,
      });
      onSaved?.();
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to record advance.');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 animate-fade-in"
      onClick={onClose}
    >
      <div
        className="bg-surface-container-lowest text-on-surface w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl border border-outline-variant/30 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3.5 border-b border-outline-variant/20 flex items-center justify-between">
          <div>
            <h3 className="font-bold text-base">Record Salary Advance</h3>
            <p className="text-xs text-on-surface-variant">{employee.name}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close advance form"
            className="w-11 h-11 rounded-full flex items-center justify-center hover:bg-surface-container-high text-on-surface-variant cursor-pointer shrink-0"
          >
            <span className="material-symbols-outlined text-[20px]">close</span>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-4 space-y-3.5">
          {error && (
            <div className="p-2.5 rounded-xl bg-error-container/40 text-error text-xs font-semibold">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                Advance Amount *
              </label>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm font-semibold text-on-surface-variant">
                  ₹
                </span>
                <input
                  type="number"
                  inputMode="decimal"
                  min="1"
                  step="any"
                  required
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  placeholder="0"
                  className="w-full pl-7 pr-3 py-2.5 min-h-[44px] rounded-xl border border-outline-variant/40 bg-surface text-sm font-mono focus:outline-none focus:ring-2 focus:ring-primary/40"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                Date
              </label>
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-full px-3 py-2.5 min-h-[44px] rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                Payment Mode
              </label>
              <select
                value={paymentMode}
                onChange={(e) => setPaymentMode(e.target.value as EmployeePaymentMode)}
                className="w-full px-3 py-2.5 min-h-[44px] rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
              >
                <option value="CASH">Cash</option>
                <option value="UPI">UPI</option>
                <option value="BANK_TRANSFER">Bank Transfer</option>
                <option value="CREDIT_CARD">Card</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                Account
              </label>
              <select
                value={selectedAccountId}
                onChange={(e) => setSelectedAccountId(e.target.value)}
                className="w-full px-3 py-2.5 min-h-[44px] rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
              >
                {accountOptions.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.accountName}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-on-surface-variant mb-1">
              Notes
            </label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Optional reason or note"
              className="w-full px-3 py-2.5 min-h-[44px] rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
          </div>

          <div className="pt-2 flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 min-h-[44px] rounded-xl border border-outline-variant/40 text-sm font-semibold text-on-surface-variant hover:bg-surface-container cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-2.5 min-h-[44px] rounded-xl bg-primary text-on-primary text-sm font-bold hover:opacity-95 cursor-pointer"
            >
              Record Advance
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
