import React, { useState, useMemo } from 'react';
import { todayLocalISODate } from '../../core/utils/localDate.ts';
import {
  AttendanceRecord,
  AttendanceStatus,
  Employee,
} from '../../models/employee.ts';
import { db } from '../../services/db.ts';
import { rbac } from '../../services/rbac.ts';
import {
  useAttendance,
  useEmployeeLedger,
  useEmployees,
  useSalaryPayments,
} from '../../core/store/useDataStore.ts';
import {
  calculateEmployeeAdvanceBalance,
  calculateSalary,
  getMonthDateRange,
} from '../../core/employees/salary.ts';
import { formatDate, formatINR } from '../../core/utils/formatters.ts';
import { notifyDocumentSaved } from '../../services/saveConfirmation.ts';
import { useBackNavigation } from '../../core/utils/backNavigation.ts';
import { ConfirmDeleteModal } from '../Common/ConfirmDeleteModal.tsx';
import { EmployeeAdvanceSheet } from './EmployeeAdvanceSheet.tsx';
import { SalaryPaymentSheet } from './SalaryPaymentSheet.tsx';

export interface EmployeeDetailSheetProps {
  isOpen: boolean;
  employee: Employee;
  onClose: () => void;
  onEdit: (employee: Employee) => void;
}

const ATTENDANCE_BUTTONS: Array<{
  status: AttendanceStatus;
  short: string;
  label: string;
  activeClass: string;
}> = [
  { status: 'PRESENT', short: 'P', label: 'Present', activeClass: 'bg-emerald-600 text-white border-emerald-600' },
  { status: 'ABSENT', short: 'A', label: 'Absent', activeClass: 'bg-rose-600 text-white border-rose-600' },
  { status: 'HALF_DAY', short: 'H', label: 'Half Day', activeClass: 'bg-amber-500 text-white border-amber-500' },
  { status: 'LEAVE', short: 'L', label: 'Leave', activeClass: 'bg-sky-600 text-white border-sky-600' },
  { status: 'HOLIDAY', short: 'HO', label: 'Holiday', activeClass: 'bg-violet-600 text-white border-violet-600' },
];

export const EmployeeDetailSheet: React.FC<EmployeeDetailSheetProps> = ({
  isOpen,
  employee: propEmployee,
  onClose,
  onEdit,
}) => {
  const employees = useEmployees();
  const attendance = useAttendance();
  const ledger = useEmployeeLedger();
  const salaryPayments = useSalaryPayments();

  const employee = useMemo(
    () => employees.find((e) => e.id === propEmployee.id) || propEmployee,
    [employees, propEmployee]
  );

  const currentMonth = todayLocalISODate().slice(0, 7);
  const [selectedMonth, setSelectedMonth] = useState(currentMonth);
  const [isAdvanceOpen, setIsAdvanceOpen] = useState(false);
  const [isPaySalaryOpen, setIsPaySalaryOpen] = useState(false);
  const [isDeleteConfirmOpen, setIsDeleteConfirmOpen] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const canDelete = rbac.canDeleteEmployee();

  useBackNavigation(() => {
    if (isDeleteConfirmOpen) {
      setIsDeleteConfirmOpen(false);
      return true;
    }
    if (isAdvanceOpen) {
      setIsAdvanceOpen(false);
      return true;
    }
    if (isPaySalaryOpen) {
      setIsPaySalaryOpen(false);
      return true;
    }
    onClose();
    return true;
  }, isOpen && !isAdvanceOpen && !isPaySalaryOpen && !isDeleteConfirmOpen, 25);

  const empLedger = useMemo(
    () => ledger.filter((l) => l.employeeId === employee.id),
    [ledger, employee.id]
  );

  const empPayments = useMemo(
    () => salaryPayments.filter((p) => p.employeeId === employee.id),
    [salaryPayments, employee.id]
  );

  const advanceOutstanding = useMemo(() => {
    if (empLedger.length > 0 || employees.some((e) => e.id === employee.id)) {
      return calculateEmployeeAdvanceBalance(employee, empLedger);
    }
    return db.getEmployeeAdvanceBalance(employee.id);
  }, [employee, empLedger, employees]);

  const monthAttendanceMap = useMemo(() => {
    const map = new Map<string, AttendanceRecord>();
    for (const rec of attendance) {
      if (rec.employeeId === employee.id && rec.date.startsWith(`${selectedMonth}-`)) {
        map.set(rec.date, rec);
      }
    }
    return map;
  }, [attendance, employee.id, selectedMonth]);

  const monthDays = useMemo(() => {
    const { end } = getMonthDateRange(selectedMonth);
    const totalDays = Number(end.split('-')[2]) || 30;
    const days: string[] = [];
    for (let d = 1; d <= totalDays; d++) {
      days.push(`${selectedMonth}-${String(d).padStart(2, '0')}`);
    }
    return days;
  }, [selectedMonth]);

  const salaryPreview = useMemo(() => {
    return calculateSalary({
      employee,
      month: selectedMonth,
      attendance,
      advanceOutstanding,
    });
  }, [employee, selectedMonth, attendance, advanceOutstanding]);

  if (!isOpen) return null;

  const handleMarkAttendance = (
    date: string,
    status: AttendanceStatus,
    overtimeHours?: number
  ) => {
    const existing = monthAttendanceMap.get(date);
    const now = new Date().toISOString();
    db.saveAttendance({
      id: `${employee.id}_${date}`,
      employeeId: employee.id,
      date,
      status,
      overtimeHours:
        overtimeHours !== undefined ? overtimeHours : existing?.overtimeHours || 0,
      note: existing?.note,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    });
  };

  const handleOvertimeChange = (date: string, hoursRaw: string) => {
    const existing = monthAttendanceMap.get(date);
    const hours = Math.max(0, Number(hoursRaw) || 0);
    handleMarkAttendance(date, existing?.status || 'PRESENT', hours);
  };

  const handleToggleStatus = () => {
    const nextStatus = employee.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE';
    db.saveEmployee({
      ...employee,
      status: nextStatus,
      updatedAt: new Date().toISOString(),
    });
    notifyDocumentSaved({ kind: 'Employee Status', number: `${employee.name} (${nextStatus})` });
  };

  const handleConfirmDelete = () => {
    try {
      setDeleteError(null);
      db.deleteEmployee(employee.id);
      setIsDeleteConfirmOpen(false);
      onClose();
    } catch (err: any) {
      setIsDeleteConfirmOpen(false);
      setDeleteError(
        err?.message || 'Cannot delete employee. Mark inactive instead.'
      );
    }
  };

  return (
    <>
      <div
        className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 animate-fade-in"
        onClick={onClose}
      >
        <div
          className="bg-surface-container-lowest text-on-surface w-full sm:max-w-2xl rounded-t-2xl sm:rounded-2xl border border-outline-variant/30 shadow-2xl max-h-[92dvh] flex flex-col overflow-hidden"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Header */}
          <div className="px-4 py-3.5 border-b border-outline-variant/20 flex items-center justify-between flex-shrink-0">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="font-bold text-base truncate">{employee.name}</h2>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                    employee.status === 'ACTIVE'
                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                      : 'bg-slate-500/15 text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {employee.status}
                </span>
              </div>
              <p className="text-xs text-on-surface-variant truncate">
                {[employee.designation, employee.department, employee.phone]
                  .filter(Boolean)
                  .join(' • ') || 'Staff Member'}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close employee details"
              className="w-11 h-11 rounded-full flex items-center justify-center hover:bg-surface-container-high text-on-surface-variant cursor-pointer shrink-0"
            >
              <span className="material-symbols-outlined text-[20px]">close</span>
            </button>
          </div>

          {/* Scrollable Body */}
          <div className="p-4 overflow-y-auto space-y-4 flex-1">
            {deleteError && (
              <div
                role="alert"
                className="p-3 rounded-xl bg-error-container/40 border border-error/30 text-error text-xs font-semibold flex items-center gap-2"
              >
                <span className="material-symbols-outlined text-[18px]">error</span>
                <span>{deleteError}</span>
              </div>
            )}

            {/* Quick Stats */}
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
              <div className="p-3 rounded-xl bg-surface-container border border-outline-variant/20">
                <div className="text-[11px] text-on-surface-variant font-medium">
                  {employee.salaryType === 'MONTHLY' ? 'Monthly Salary' : 'Daily Wage'}
                </div>
                <div className="text-sm font-bold font-mono mt-0.5">
                  {formatINR(
                    employee.salaryType === 'MONTHLY'
                      ? employee.monthlySalary
                      : employee.dailyWage
                  )}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-surface-container border border-outline-variant/20">
                <div className="text-[11px] text-on-surface-variant font-medium">
                  Advance Balance
                </div>
                <div className="text-sm font-bold font-mono text-amber-600 mt-0.5">
                  {formatINR(advanceOutstanding)}
                </div>
              </div>
              <div className="col-span-2 sm:col-span-1 p-3 rounded-xl bg-surface-container border border-outline-variant/20">
                <div className="text-[11px] text-on-surface-variant font-medium">
                  Joined
                </div>
                <div className="text-sm font-semibold mt-0.5">
                  {formatDate(employee.joinDate)}
                </div>
              </div>
            </div>

            {/* Action Buttons */}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setIsAdvanceOpen(true)}
                disabled={employee.status !== 'ACTIVE'}
                className="px-3.5 py-2.5 min-h-[44px] rounded-xl bg-amber-500/15 text-amber-700 dark:text-amber-300 text-xs font-bold hover:bg-amber-500/25 disabled:opacity-40 cursor-pointer flex items-center gap-1.5"
              >
                <span className="material-symbols-outlined text-[16px]">payments</span>
                Record Advance
              </button>
              <button
                type="button"
                onClick={() => setIsPaySalaryOpen(true)}
                className="px-3.5 py-2.5 min-h-[44px] rounded-xl bg-primary text-on-primary text-xs font-bold hover:opacity-95 cursor-pointer flex items-center gap-1.5"
              >
                <span className="material-symbols-outlined text-[16px]">account_balance_wallet</span>
                Pay Salary
              </button>
              <button
                type="button"
                onClick={() => onEdit(employee)}
                className="px-3.5 py-2.5 min-h-[44px] rounded-xl border border-outline-variant/40 text-xs font-semibold hover:bg-surface-container cursor-pointer flex items-center gap-1.5"
              >
                <span className="material-symbols-outlined text-[16px]">edit</span>
                Edit
              </button>
              <button
                type="button"
                onClick={handleToggleStatus}
                className="px-3.5 py-2.5 min-h-[44px] rounded-xl border border-outline-variant/40 text-xs font-semibold hover:bg-surface-container cursor-pointer"
              >
                {employee.status === 'ACTIVE' ? 'Mark Inactive' : 'Mark Active'}
              </button>
              {canDelete && (
                <button
                  type="button"
                  onClick={() => {
                    setDeleteError(null);
                    setIsDeleteConfirmOpen(true);
                  }}
                  className="px-3.5 py-2.5 min-h-[44px] rounded-xl bg-error-container/30 text-error text-xs font-bold hover:bg-error-container/50 cursor-pointer flex items-center gap-1"
                >
                  <span className="material-symbols-outlined text-[16px]">delete</span>
                  Delete
                </button>
              )}
            </div>

            {/* Month Selector & Salary Preview */}
            <div className="p-3.5 rounded-2xl bg-surface-container border border-outline-variant/25 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="font-bold text-sm">Salary Preview ({selectedMonth})</h3>
                  <p className="text-[11px] text-on-surface-variant">
                    Present {salaryPreview.presentDays} • Half {salaryPreview.halfDays} • Absent{' '}
                    {salaryPreview.absentDays} • Leave {salaryPreview.leaveDays}
                  </p>
                </div>
                <input
                  type="month"
                  aria-label="Select salary month"
                  value={selectedMonth}
                  onChange={(e) => setSelectedMonth(e.target.value)}
                  className="px-3 py-2 min-h-[44px] rounded-xl border border-outline-variant/40 bg-surface text-xs font-semibold"
                />
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                <div className="p-2 rounded-lg bg-surface">
                  <div className="text-[10px] text-on-surface-variant">Gross</div>
                  <div className="font-mono font-bold">{formatINR(salaryPreview.grossSalary)}</div>
                </div>
                <div className="p-2 rounded-lg bg-surface">
                  <div className="text-[10px] text-on-surface-variant">Overtime</div>
                  <div className="font-mono font-bold">{formatINR(salaryPreview.overtimeAmount)}</div>
                </div>
                <div className="p-2 rounded-lg bg-surface">
                  <div className="text-[10px] text-on-surface-variant">Adv. Deduction</div>
                  <div className="font-mono font-bold text-amber-600">
                    {formatINR(salaryPreview.advanceDeducted)}
                  </div>
                </div>
                <div className="p-2 rounded-lg bg-surface border border-primary/20">
                  <div className="text-[10px] text-on-surface-variant">Net Payable</div>
                  <div className="font-mono font-bold text-primary">
                    {formatINR(salaryPreview.netPayable)}
                  </div>
                </div>
              </div>
            </div>

            {/* Monthly Attendance Quick Mark */}
            <div className="space-y-2">
              <h3 className="font-bold text-sm">Attendance ({selectedMonth})</h3>
              <div className="max-h-56 overflow-y-auto rounded-xl border border-outline-variant/25 divide-y divide-outline-variant/15">
                {monthDays.map((dateStr) => {
                  const rec = monthAttendanceMap.get(dateStr);
                  return (
                    <div
                      key={dateStr}
                      className="px-3 py-2 flex items-center justify-between gap-2 text-xs bg-surface-container-lowest"
                    >
                      <span className="font-mono text-[11px] font-semibold w-24 shrink-0">
                        {formatDate(dateStr)}
                      </span>
                      <div className="flex items-center gap-1">
                        {ATTENDANCE_BUTTONS.map((btn) => {
                          const isSelected = rec?.status === btn.status;
                          return (
                            <button
                              key={btn.status}
                              type="button"
                              title={btn.label}
                              aria-label={`${btn.label} for ${dateStr}`}
                              onClick={() => handleMarkAttendance(dateStr, btn.status)}
                              className={`min-w-[44px] min-h-[44px] px-2 rounded-lg border text-[11px] font-bold cursor-pointer transition-colors ${
                                isSelected
                                  ? btn.activeClass
                                  : 'border-outline-variant/40 text-on-surface-variant hover:bg-surface-container'
                              }`}
                            >
                              {btn.short}
                            </button>
                          );
                        })}
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <span className="text-[10px] text-on-surface-variant">OT</span>
                        <input
                          type="number"
                          inputMode="decimal"
                          min="0"
                          step="0.5"
                          aria-label={`Overtime hours for ${dateStr}`}
                          value={rec?.overtimeHours ?? 0}
                          onChange={(e) => handleOvertimeChange(dateStr, e.target.value)}
                          className="w-14 px-2 py-2 min-h-[44px] rounded-lg border border-outline-variant/40 bg-surface text-xs font-mono text-right"
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Recent Salary Payments */}
            <div className="space-y-2">
              <h3 className="font-bold text-sm">Salary Payments ({empPayments.length})</h3>
              {empPayments.length === 0 ? (
                <p className="text-xs text-on-surface-variant">No salary payments recorded yet.</p>
              ) : (
                <div className="space-y-1.5">
                  {empPayments.slice(0, 6).map((p) => (
                    <div
                      key={p.id}
                      className="p-2.5 rounded-xl bg-surface-container border border-outline-variant/20 flex items-center justify-between text-xs"
                    >
                      <div>
                        <div className="font-semibold">
                          {p.month} • {p.paymentMode}
                        </div>
                        <div className="text-[11px] text-on-surface-variant">
                          Paid {formatDate(p.paidDate)} • Adv deducted {formatINR(p.advanceDeducted)}
                        </div>
                      </div>
                      <div className="font-mono font-bold text-primary">
                        {formatINR(p.netPayable)}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Advance & Ledger History */}
            <div className="space-y-2">
              <h3 className="font-bold text-sm">Advance Ledger ({empLedger.length})</h3>
              {empLedger.length === 0 ? (
                <p className="text-xs text-on-surface-variant">No advance ledger entries yet.</p>
              ) : (
                <div className="space-y-1.5">
                  {empLedger.slice(0, 8).map((entry) => (
                    <div
                      key={entry.id}
                      className="p-2.5 rounded-xl bg-surface-container border border-outline-variant/20 flex items-center justify-between text-xs"
                    >
                      <div>
                        <div className="font-semibold">{entry.description}</div>
                        <div className="text-[11px] text-on-surface-variant">
                          {formatDate(entry.date)} • {entry.type}
                        </div>
                      </div>
                      <div
                        className={`font-mono font-bold ${
                          entry.amount >= 0 ? 'text-amber-600' : 'text-emerald-600'
                        }`}
                      >
                        {entry.amount >= 0 ? '+' : ''}
                        {formatINR(entry.amount)}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      <EmployeeAdvanceSheet
        isOpen={isAdvanceOpen}
        employee={employee}
        onClose={() => setIsAdvanceOpen(false)}
      />

      <SalaryPaymentSheet
        isOpen={isPaySalaryOpen}
        employee={employee}
        initialMonth={selectedMonth}
        onClose={() => setIsPaySalaryOpen(false)}
      />

      <ConfirmDeleteModal
        isOpen={isDeleteConfirmOpen}
        title="Delete Employee?"
        description="This removes the employee and their attendance/ledger history. Employees with salary payments cannot be deleted."
        recordName={employee.name}
        onConfirm={handleConfirmDelete}
        onClose={() => setIsDeleteConfirmOpen(false)}
      />
    </>
  );
};
