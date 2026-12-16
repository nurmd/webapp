import React, { useState, useMemo } from 'react';
import { todayLocalISODate } from '../../core/utils/localDate.ts';
import { Employee } from '../../models/employee.ts';
import {
  useEmployeeLedger,
  useEmployees,
  useSalaryPayments,
} from '../../core/store/useDataStore.ts';
import { calculateEmployeeAdvanceBalance } from '../../core/employees/salary.ts';
import { formatINR } from '../../core/utils/formatters.ts';
import { EmployeeFormSheet } from './EmployeeFormSheet.tsx';
import { EmployeeDetailSheet } from './EmployeeDetailSheet.tsx';

type StatusFilter = 'ACTIVE' | 'INACTIVE' | 'ALL';

export const EmployeesView: React.FC = React.memo(() => {
  const employees = useEmployees();
  const ledger = useEmployeeLedger();
  const salaryPayments = useSalaryPayments();

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ACTIVE');
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingEmployee, setEditingEmployee] = useState<Employee | null>(null);
  const [selectedEmployee, setSelectedEmployee] = useState<Employee | null>(null);

  const currentMonth = todayLocalISODate().slice(0, 7);

  const advanceByEmployee = useMemo(() => {
    const map = new Map<string, number>();
    for (const emp of employees) {
      map.set(emp.id, calculateEmployeeAdvanceBalance(emp, ledger));
    }
    return map;
  }, [employees, ledger]);

  const activeCount = useMemo(
    () => employees.filter((e) => e.status === 'ACTIVE').length,
    [employees]
  );

  const totalAdvanceOutstanding = useMemo(() => {
    let sum = 0;
    advanceByEmployee.forEach((val) => {
      sum += val;
    });
    return sum;
  }, [advanceByEmployee]);

  const paidThisMonth = useMemo(() => {
    return salaryPayments
      .filter((p) => p.month === currentMonth)
      .reduce((sum, p) => sum + (p.netPayable || 0), 0);
  }, [salaryPayments, currentMonth]);

  const filteredEmployees = useMemo(() => {
    const tokens = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return employees.filter((emp) => {
      if (statusFilter !== 'ALL' && emp.status !== statusFilter) return false;
      if (tokens.length === 0) return true;
      const haystack = [
        emp.name,
        emp.phone || '',
        emp.designation || '',
        emp.department || '',
      ]
        .join(' ')
        .toLowerCase();
      return tokens.every((tok) => haystack.includes(tok));
    });
  }, [employees, statusFilter, search]);

  return (
    <div className="p-2 sm:p-4 max-w-6xl mx-auto space-y-3 pb-28 sm:pb-8">
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div>
          <h1 className="text-lg sm:text-xl font-extrabold tracking-tight text-on-surface">
            Employees &amp; Payroll
          </h1>
          <p className="text-xs text-on-surface-variant">
            Manage staff attendance, advances &amp; monthly salaries
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setEditingEmployee(null);
            setIsFormOpen(true);
          }}
          className="px-3.5 py-2 rounded-xl bg-primary text-on-primary text-xs sm:text-sm font-bold shadow-xs hover:opacity-95 cursor-pointer flex items-center gap-1.5"
        >
          <span className="material-symbols-outlined text-[18px]">person_add</span>
          Add Employee
        </button>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
        <div className="p-3.5 rounded-2xl bg-surface-container-lowest border border-outline-variant/25 shadow-2xs">
          <div className="text-[11px] font-semibold text-on-surface-variant uppercase tracking-wider">
            Active Employees
          </div>
          <div className="text-xl font-black font-mono mt-1 text-on-surface">
            {activeCount}
          </div>
        </div>
        <div className="p-3.5 rounded-2xl bg-surface-container-lowest border border-outline-variant/25 shadow-2xs">
          <div className="text-[11px] font-semibold text-on-surface-variant uppercase tracking-wider">
            Total Advance Outstanding
          </div>
          <div className="text-xl font-black font-mono mt-1 text-amber-600">
            {formatINR(totalAdvanceOutstanding)}
          </div>
        </div>
        <div className="p-3.5 rounded-2xl bg-surface-container-lowest border border-outline-variant/25 shadow-2xs">
          <div className="text-[11px] font-semibold text-on-surface-variant uppercase tracking-wider">
            Paid This Month ({currentMonth})
          </div>
          <div className="text-xl font-black font-mono mt-1 text-emerald-600">
            {formatINR(paidThisMonth)}
          </div>
        </div>
      </div>

      {/* Sticky Search & Filter Bar */}
      <div className="sticky top-0 z-20 bg-surface/95 backdrop-blur-sm py-2 space-y-2">
        <div className="relative">
          <span className="material-symbols-outlined text-[18px] text-on-surface-variant absolute left-3 top-1/2 -translate-y-1/2">
            search
          </span>
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name, phone, designation..."
            className="w-full pl-9 pr-9 py-2 rounded-xl border border-outline-variant/40 bg-surface-container-lowest text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              aria-label="Clear search"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 w-6 h-6 rounded-full flex items-center justify-center hover:bg-surface-container text-on-surface-variant cursor-pointer"
            >
              <span className="material-symbols-outlined text-[16px]">close</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {(['ACTIVE', 'INACTIVE', 'ALL'] as StatusFilter[]).map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`px-3 py-1 rounded-full text-xs font-bold cursor-pointer transition-colors ${
                statusFilter === st
                  ? 'bg-primary text-on-primary'
                  : 'bg-surface-container text-on-surface-variant hover:bg-surface-container-high'
              }`}
            >
              {st === 'ACTIVE' ? 'Active' : st === 'INACTIVE' ? 'Inactive' : 'All'}
            </button>
          ))}
        </div>
      </div>

      {/* Employee List */}
      {filteredEmployees.length === 0 ? (
        <div className="p-8 rounded-2xl bg-surface-container-lowest border border-outline-variant/25 text-center space-y-2">
          <span className="material-symbols-outlined text-[36px] text-on-surface-variant/60">
            badge
          </span>
          <div className="font-bold text-sm text-on-surface">No employees found</div>
          <p className="text-xs text-on-surface-variant">
            {employees.length === 0
              ? 'Add your first employee to track attendance, advances, and salaries.'
              : 'Try adjusting your search or status filter.'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          {filteredEmployees.map((emp) => {
            const advBalance = advanceByEmployee.get(emp.id) || 0;
            const rate = emp.salaryType === 'MONTHLY' ? emp.monthlySalary : emp.dailyWage;
            return (
              <button
                key={emp.id}
                type="button"
                onClick={() => setSelectedEmployee(emp)}
                className="w-full text-left p-3.5 rounded-2xl bg-surface-container-lowest border border-outline-variant/25 hover:border-primary/40 shadow-2xs transition-all cursor-pointer flex items-center justify-between gap-3"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-sm text-on-surface truncate">
                      {emp.name}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                        emp.status === 'ACTIVE'
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                          : 'bg-slate-500/15 text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      {emp.status}
                    </span>
                  </div>
                  <div className="text-xs text-on-surface-variant truncate">
                    {[emp.designation, emp.phone].filter(Boolean).join(' • ') || 'Staff'}
                  </div>
                  {advBalance > 0 && (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[11px] font-semibold">
                      Adv: {formatINR(advBalance)}
                    </span>
                  )}
                </div>

                <div className="text-right shrink-0">
                  <div className="font-mono font-bold text-sm text-on-surface">
                    {formatINR(rate)}
                  </div>
                  <div className="text-[10px] text-on-surface-variant font-semibold uppercase">
                    {emp.salaryType === 'MONTHLY' ? 'Per Month' : 'Per Day'}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}

      <EmployeeFormSheet
        isOpen={isFormOpen}
        employee={editingEmployee}
        onClose={() => {
          setIsFormOpen(false);
          setEditingEmployee(null);
        }}
      />

      {selectedEmployee && (
        <EmployeeDetailSheet
          isOpen={Boolean(selectedEmployee)}
          employee={selectedEmployee}
          onClose={() => setSelectedEmployee(null)}
          onEdit={(emp) => {
            setSelectedEmployee(null);
            setEditingEmployee(emp);
            setIsFormOpen(true);
          }}
        />
      )}
    </div>
  );
});
