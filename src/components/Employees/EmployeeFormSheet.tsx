import React, { useState, useEffect } from 'react';
import { Employee, EmployeeSalaryType, EmployeeStatus } from '../../models/employee.ts';
import { db } from '../../services/db.ts';
import { notifyDocumentSaved } from '../../services/saveConfirmation.ts';
import { useBackNavigation } from '../../core/utils/backNavigation.ts';
import { todayLocalISODate } from '../../core/utils/localDate.ts';

export interface EmployeeFormSheetProps {
  isOpen: boolean;
  employee?: Employee | null;
  onClose: () => void;
  onSaved?: (employee: Employee) => void;
}

export const EmployeeFormSheet: React.FC<EmployeeFormSheetProps> = ({
  isOpen,
  employee,
  onClose,
  onSaved,
}) => {
  const isEditing = Boolean(employee);
  const todayStr = todayLocalISODate();

  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [designation, setDesignation] = useState('');
  const [department, setDepartment] = useState('');
  const [joinDate, setJoinDate] = useState(todayStr);
  const [salaryType, setSalaryType] = useState<EmployeeSalaryType>('MONTHLY');
  const [monthlySalary, setMonthlySalary] = useState('');
  const [dailyWage, setDailyWage] = useState('');
  const [overtimeRatePerHour, setOvertimeRatePerHour] = useState('');
  const [openingAdvance, setOpeningAdvance] = useState('');
  const [status, setStatus] = useState<EmployeeStatus>('ACTIVE');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    if (employee) {
      setName(employee.name || '');
      setPhone(employee.phone || '');
      setDesignation(employee.designation || '');
      setDepartment(employee.department || '');
      setJoinDate(employee.joinDate || todayStr);
      setSalaryType(employee.salaryType || 'MONTHLY');
      setMonthlySalary(employee.monthlySalary ? String(employee.monthlySalary) : '');
      setDailyWage(employee.dailyWage ? String(employee.dailyWage) : '');
      setOvertimeRatePerHour(
        employee.overtimeRatePerHour ? String(employee.overtimeRatePerHour) : ''
      );
      setOpeningAdvance(employee.openingAdvance ? String(employee.openingAdvance) : '');
      setStatus(employee.status || 'ACTIVE');
      setNotes(employee.notes || '');
    } else {
      setName('');
      setPhone('');
      setDesignation('');
      setDepartment('');
      setJoinDate(todayStr);
      setSalaryType('MONTHLY');
      setMonthlySalary('');
      setDailyWage('');
      setOvertimeRatePerHour('');
      setOpeningAdvance('');
      setStatus('ACTIVE');
      setNotes('');
    }
  }, [isOpen, employee, todayStr]);

  useBackNavigation(() => {
    onClose();
    return true;
  }, isOpen, 30);

  if (!isOpen) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError('Employee name is required.');
      return;
    }

    const now = new Date().toISOString();
    const record: Employee = {
      id: employee?.id || `emp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      name: trimmedName,
      phone: phone.trim() || undefined,
      designation: designation.trim() || undefined,
      department: department.trim() || undefined,
      joinDate: joinDate || todayStr,
      salaryType,
      monthlySalary: Math.max(0, Number(monthlySalary || 0)),
      dailyWage: Math.max(0, Number(dailyWage || 0)),
      overtimeRatePerHour: Math.max(0, Number(overtimeRatePerHour || 0)),
      openingAdvance: Math.max(0, Number(openingAdvance || 0)),
      notes: notes.trim() || undefined,
      status,
      createdAt: employee?.createdAt || now,
      updatedAt: now,
    };

    db.saveEmployee(record);
    notifyDocumentSaved({ kind: 'Employee', number: record.name });
    onSaved?.(record);
    onClose();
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
          <div className="flex items-center gap-2.5">
            <span className="material-symbols-outlined text-primary text-[22px]">badge</span>
            <h2 className="font-bold text-base">
              {isEditing ? 'Edit Employee' : 'Add Employee'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close employee form"
            className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-surface-container-high text-on-surface-variant cursor-pointer"
          >
            <span className="material-symbols-outlined text-[20px]">close</span>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-4 overflow-y-auto space-y-3.5 flex-1">
          {error && (
            <div className="p-2.5 rounded-xl bg-error-container/40 text-error text-xs font-semibold">
              {error}
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-on-surface-variant mb-1">
              Full Name *
            </label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g., Ramesh Kumar"
              className="w-full px-3 py-2 rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                Phone
              </label>
              <input
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="10-digit mobile"
                className="w-full px-3 py-2 rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                Join Date
              </label>
              <input
                type="date"
                value={joinDate}
                onChange={(e) => setJoinDate(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                Designation
              </label>
              <input
                type="text"
                value={designation}
                onChange={(e) => setDesignation(e.target.value)}
                placeholder="e.g., Sales Executive"
                className="w-full px-3 py-2 rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                Department
              </label>
              <input
                type="text"
                value={department}
                onChange={(e) => setDepartment(e.target.value)}
                placeholder="e.g., Operations"
                className="w-full px-3 py-2 rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                Salary Type
              </label>
              <select
                value={salaryType}
                onChange={(e) => setSalaryType(e.target.value as EmployeeSalaryType)}
                className="w-full px-3 py-2 rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
              >
                <option value="MONTHLY">Monthly</option>
                <option value="DAILY">Daily Wage</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                Status
              </label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value as EmployeeStatus)}
                className="w-full px-3 py-2 rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
              >
                <option value="ACTIVE">Active</option>
                <option value="INACTIVE">Inactive</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {salaryType === 'MONTHLY' ? (
              <div>
                <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                  Monthly Salary (₹)
                </label>
                <input
                  type="number"
                  min="0"
                  step="any"
                  value={monthlySalary}
                  onChange={(e) => setMonthlySalary(e.target.value)}
                  placeholder="0"
                  className="w-full px-3 py-2 rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
                />
              </div>
            ) : (
              <div>
                <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                  Daily Wage (₹)
                </label>
                <input
                  type="number"
                  min="0"
                  step="any"
                  value={dailyWage}
                  onChange={(e) => setDailyWage(e.target.value)}
                  placeholder="0"
                  className="w-full px-3 py-2 rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
                />
              </div>
            )}
            <div>
              <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                Overtime Rate / Hr (₹)
              </label>
              <input
                type="number"
                min="0"
                step="any"
                value={overtimeRatePerHour}
                onChange={(e) => setOvertimeRatePerHour(e.target.value)}
                placeholder="0"
                className="w-full px-3 py-2 rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-on-surface-variant mb-1">
              Opening Advance Balance (₹)
            </label>
            <input
              type="number"
              min="0"
              step="any"
              value={openingAdvance}
              onChange={(e) => setOpeningAdvance(e.target.value)}
              placeholder="0"
              className="w-full px-3 py-2 rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-on-surface-variant mb-1">
              Notes
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Optional notes"
              className="w-full px-3 py-2 rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
          </div>

          <div className="pt-2 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-outline-variant/40 text-sm font-semibold text-on-surface-variant hover:bg-surface-container cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-2 rounded-xl bg-primary text-on-primary text-sm font-bold hover:opacity-95 cursor-pointer"
            >
              {isEditing ? 'Update Employee' : 'Save Employee'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
