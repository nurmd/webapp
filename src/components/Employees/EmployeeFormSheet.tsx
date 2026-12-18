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
            className="w-11 h-11 rounded-full flex items-center justify-center hover:bg-surface-container-high text-on-surface-variant cursor-pointer"
          >
            <span className="material-symbols-outlined text-[20px]">close</span>
          </button>
        </div>

        <form onSubmit={handleSubmit} noValidate className="flex flex-col flex-1 min-h-0">
          <div className="p-4 overflow-y-auto space-y-5 flex-1">
            {/* Section 1: Identity */}
            <section className="space-y-3">
              <h3 className="text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
                Identity
              </h3>
              <div>
                <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                  Full Name *
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    if (error && e.target.value.trim()) setError(null);
                  }}
                  placeholder="e.g., Ramesh Kumar"
                  aria-invalid={Boolean(error)}
                  className={`w-full px-3 py-2.5 min-h-[44px] rounded-xl border bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40 ${
                    error ? 'border-error' : 'border-outline-variant/40'
                  }`}
                />
                {error && (
                  <p role="alert" className="mt-1 text-xs font-semibold text-error">
                    {error}
                  </p>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                    Phone
                  </label>
                  <input
                    type="tel"
                    inputMode="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="10-digit mobile"
                    className="w-full px-3 py-2.5 min-h-[44px] rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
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
                    className="w-full px-3 py-2.5 min-h-[44px] rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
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
                    className="w-full px-3 py-2.5 min-h-[44px] rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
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
                    className="w-full px-3 py-2.5 min-h-[44px] rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
                  />
                </div>
              </div>
            </section>

            {/* Section 2: Compensation */}
            <section className="space-y-3 pt-2 border-t border-outline-variant/20">
              <h3 className="text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
                Compensation
              </h3>
              <div>
                <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                  Salary Type
                </label>
                <div
                  role="group"
                  aria-label="Salary Type"
                  className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-surface-container border border-outline-variant/30"
                >
                  {(['MONTHLY', 'DAILY'] as EmployeeSalaryType[]).map((type) => (
                    <button
                      key={type}
                      type="button"
                      onClick={() => setSalaryType(type)}
                      aria-pressed={salaryType === type}
                      className={`min-h-[44px] px-3 py-2 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                        salaryType === type
                          ? 'bg-primary text-on-primary shadow-2xs'
                          : 'text-on-surface-variant hover:bg-surface-container-high'
                      }`}
                    >
                      {type === 'MONTHLY' ? 'Monthly' : 'Daily Wage'}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {salaryType === 'MONTHLY' ? (
                  <div>
                    <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                      Monthly Salary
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
                        value={monthlySalary}
                        onChange={(e) => setMonthlySalary(e.target.value)}
                        placeholder="0"
                        className="w-full pl-7 pr-3 py-2.5 min-h-[44px] rounded-xl border border-outline-variant/40 bg-surface text-sm font-mono focus:outline-none focus:ring-2 focus:ring-primary/40"
                      />
                    </div>
                  </div>
                ) : (
                  <div>
                    <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                      Daily Wage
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
                        value={dailyWage}
                        onChange={(e) => setDailyWage(e.target.value)}
                        placeholder="0"
                        className="w-full pl-7 pr-3 py-2.5 min-h-[44px] rounded-xl border border-outline-variant/40 bg-surface text-sm font-mono focus:outline-none focus:ring-2 focus:ring-primary/40"
                      />
                    </div>
                  </div>
                )}
                <div>
                  <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                    Overtime Rate / Hr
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
                      value={overtimeRatePerHour}
                      onChange={(e) => setOvertimeRatePerHour(e.target.value)}
                      placeholder="0"
                      className="w-full pl-7 pr-3 py-2.5 min-h-[44px] rounded-xl border border-outline-variant/40 bg-surface text-sm font-mono focus:outline-none focus:ring-2 focus:ring-primary/40"
                    />
                  </div>
                </div>
              </div>
            </section>

            {/* Section 3: Opening */}
            <section className="space-y-3 pt-2 border-t border-outline-variant/20">
              <h3 className="text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
                Opening
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                    Opening Advance Balance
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
                      value={openingAdvance}
                      onChange={(e) => setOpeningAdvance(e.target.value)}
                      placeholder="0"
                      className="w-full pl-7 pr-3 py-2.5 min-h-[44px] rounded-xl border border-outline-variant/40 bg-surface text-sm font-mono focus:outline-none focus:ring-2 focus:ring-primary/40"
                    />
                  </div>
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
                    className="w-full px-3 py-2.5 min-h-[44px] rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
                  />
                </div>
              </div>
            </section>

            {/* Section 4: Status */}
            <section className="space-y-2 pt-2 border-t border-outline-variant/20">
              <h3 className="text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
                Status
              </h3>
              <div
                role="group"
                aria-label="Employee Status"
                className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-surface-container border border-outline-variant/30"
              >
                {(['ACTIVE', 'INACTIVE'] as EmployeeStatus[]).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setStatus(st)}
                    aria-pressed={status === st}
                    className={`min-h-[44px] px-3 py-2 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                      status === st
                        ? 'bg-primary text-on-primary shadow-2xs'
                        : 'text-on-surface-variant hover:bg-surface-container-high'
                    }`}
                  >
                    {st === 'ACTIVE' ? 'Active' : 'Inactive'}
                  </button>
                ))}
              </div>
            </section>
          </div>

          <div className="px-4 py-3 border-t border-outline-variant/20 bg-surface-container-lowest flex items-center justify-end gap-2 flex-shrink-0">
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
              {isEditing ? 'Update Employee' : 'Save Employee'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
