import React, { useState, useEffect, useMemo } from 'react';
import { todayLocalISODate } from '../../core/utils/localDate.ts';
import { Employee } from '../../models/employee.ts';
import { db } from '../../services/db.ts';
import {
  useAttendance,
  useBankAccounts,
  useEmployeeLedger,
  useSalaryPayments,
} from '../../core/store/useDataStore.ts';
import {
  calculateEmployeeAdvanceBalance,
  calculateSalary,
} from '../../core/employees/salary.ts';
import { formatINR } from '../../core/utils/formatters.ts';
import { notifyDocumentSaved } from '../../services/saveConfirmation.ts';
import { useBackNavigation } from '../../core/utils/backNavigation.ts';
import type { EmployeePaymentMode } from './EmployeeAdvanceSheet.tsx';

export interface SalaryPaymentSheetProps {
  isOpen: boolean;
  employee: Employee;
  initialMonth?: string;
  onClose: () => void;
  onSaved?: () => void;
}

export const SalaryPaymentSheet: React.FC<SalaryPaymentSheetProps> = ({
  isOpen,
  employee,
  initialMonth,
  onClose,
  onSaved,
}) => {
  const attendance = useAttendance();
  const ledger = useEmployeeLedger();
  const salaryPayments = useSalaryPayments();
  const bankAccounts = useBankAccounts();

  const todayStr = todayLocalISODate();
  const currentMonth = todayStr.slice(0, 7);

  const [month, setMonth] = useState(initialMonth || currentMonth);
  const [paidDate, setPaidDate] = useState(todayStr);
  const [paymentMode, setPaymentMode] = useState<EmployeePaymentMode>('CASH');
  const [selectedAccountId, setSelectedAccountId] = useState('ACC_CASH');
  const [advanceDeductionInput, setAdvanceDeductionInput] = useState<string>('');
  const [otherDeductionsInput, setOtherDeductionsInput] = useState<string>('0');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);

  const accountOptions = useMemo(() => {
    const list = bankAccounts.length > 0 ? bankAccounts : db.getBankAccounts();
    const hasCash = list.some((a) => a.id === 'ACC_CASH');
    return hasCash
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
  }, [bankAccounts]);

  const advanceOutstanding = useMemo(() => {
    return calculateEmployeeAdvanceBalance(
      employee,
      ledger.filter((l) => l.employeeId === employee.id)
    );
  }, [employee, ledger]);

  const duplicatePaymentExists = useMemo(() => {
    return salaryPayments.some(
      (p) => p.employeeId === employee.id && p.month === month
    );
  }, [salaryPayments, employee.id, month]);

  const calc = useMemo(() => {
    const parsedAdvance =
      advanceDeductionInput.trim() === ''
        ? undefined
        : Math.max(0, Number(advanceDeductionInput) || 0);
    const parsedOther = Math.max(0, Number(otherDeductionsInput) || 0);
    return calculateSalary({
      employee,
      month,
      attendance,
      advanceOutstanding,
      advanceDeduction: parsedAdvance,
      otherDeductions: parsedOther,
    });
  }, [
    employee,
    month,
    attendance,
    advanceOutstanding,
    advanceDeductionInput,
    otherDeductionsInput,
  ]);

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    setMonth(initialMonth || currentMonth);
    setPaidDate(todayStr);
    setPaymentMode('CASH');
    setSelectedAccountId('ACC_CASH');
    setAdvanceDeductionInput('');
    setOtherDeductionsInput('0');
    setNotes('');
  }, [isOpen, initialMonth, currentMonth, todayStr]);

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
    if (duplicatePaymentExists) {
      setError(`Salary for ${month} has already been paid to ${employee.name}.`);
      return;
    }

    try {
      const parsedAdvance =
        advanceDeductionInput.trim() === ''
          ? undefined
          : Math.max(0, Number(advanceDeductionInput) || 0);
      const parsedOther = Math.max(0, Number(otherDeductionsInput) || 0);

      const result = db.recordSalaryPayment({
        employeeId: employee.id,
        month,
        paidDate: paidDate || todayStr,
        paymentMode,
        cashAccountId: paymentMode === 'CASH' ? selectedAccountId : undefined,
        bankAccountId: paymentMode !== 'CASH' ? selectedAccountId : undefined,
        advanceDeduction: parsedAdvance,
        otherDeductions: parsedOther,
        notes: notes.trim() || undefined,
      });

      notifyDocumentSaved({
        kind: 'Salary Payment',
        number: `${employee.name} (${month})`,
        amount: result.salaryPayment.netPayable,
      });
      onSaved?.();
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to record salary payment.');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 animate-fade-in"
      onClick={onClose}
    >
      <div
        className="bg-surface-container-lowest text-on-surface w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl border border-outline-variant/30 shadow-2xl max-h-[92dvh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3.5 border-b border-outline-variant/20 flex items-center justify-between flex-shrink-0">
          <div>
            <h3 className="font-bold text-base">Pay Salary</h3>
            <p className="text-xs text-on-surface-variant">{employee.name}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close salary payment form"
            className="w-11 h-11 rounded-full flex items-center justify-center hover:bg-surface-container-high text-on-surface-variant cursor-pointer shrink-0"
          >
            <span className="material-symbols-outlined text-[20px]">close</span>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col flex-1 min-h-0">
          <div className="p-4 overflow-y-auto space-y-3.5 flex-1">
          {duplicatePaymentExists && (
            <div className="p-2.5 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-800 dark:text-amber-300 text-xs font-semibold flex items-center gap-2">
              <span className="material-symbols-outlined text-[18px]">warning</span>
              <span>
                Salary payment already recorded for {month}. Duplicate month payments are blocked.
              </span>
            </div>
          )}

          {error && (
            <div className="p-2.5 rounded-xl bg-error-container/40 text-error text-xs font-semibold">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                Salary Month
              </label>
              <input
                type="month"
                value={month}
                onChange={(e) => setMonth(e.target.value)}
                className="w-full px-3 py-2.5 min-h-[44px] rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                Paid Date
              </label>
              <input
                type="date"
                value={paidDate}
                onChange={(e) => setPaidDate(e.target.value)}
                className="w-full px-3 py-2.5 min-h-[44px] rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
          </div>

          <div className="p-3 rounded-xl bg-surface-container border border-outline-variant/20 space-y-1.5 text-xs">
            <div className="flex justify-between">
              <span className="text-on-surface-variant">Gross Salary</span>
              <span className="font-mono font-semibold">{formatINR(calc.grossSalary)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-on-surface-variant">
                Overtime ({calc.overtimeHours} hrs)
              </span>
              <span className="font-mono font-semibold">{formatINR(calc.overtimeAmount)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-on-surface-variant">Advance Outstanding</span>
              <span className="font-mono font-semibold text-amber-600">
                {formatINR(advanceOutstanding)}
              </span>
            </div>
            <div className="pt-1.5 border-t border-outline-variant/20 flex justify-between text-sm font-bold">
              <span>Net Payable</span>
              <span className="font-mono text-primary">{formatINR(calc.netPayable)}</span>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                Advance Deduction
              </label>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm font-semibold text-on-surface-variant">
                  ₹
                </span>
                <input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="any"
                  value={advanceDeductionInput}
                  onChange={(e) => setAdvanceDeductionInput(e.target.value)}
                  placeholder={`Auto (${calc.advanceDeducted})`}
                  className="w-full pl-7 pr-3 py-2.5 min-h-[44px] rounded-xl border border-outline-variant/40 bg-surface text-sm font-mono focus:outline-none focus:ring-2 focus:ring-primary/40"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                Other Deductions
              </label>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm font-semibold text-on-surface-variant">
                  ₹
                </span>
                <input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="any"
                  value={otherDeductionsInput}
                  onChange={(e) => setOtherDeductionsInput(e.target.value)}
                  placeholder="0"
                  className="w-full pl-7 pr-3 py-2.5 min-h-[44px] rounded-xl border border-outline-variant/40 bg-surface text-sm font-mono focus:outline-none focus:ring-2 focus:ring-primary/40"
                />
              </div>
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
              placeholder="Optional salary remarks"
              className="w-full px-3 py-2.5 min-h-[44px] rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
          </div>
          </div>

          <div className="px-4 py-3 border-t border-outline-variant/20 bg-surface-container-lowest flex justify-end gap-2 flex-shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 min-h-[44px] rounded-xl border border-outline-variant/40 text-sm font-semibold text-on-surface-variant hover:bg-surface-container cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={duplicatePaymentExists}
              className="px-4 py-2.5 min-h-[44px] rounded-xl bg-primary text-on-primary text-sm font-bold hover:opacity-95 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
            >
              Confirm & Pay {formatINR(calc.netPayable)}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
