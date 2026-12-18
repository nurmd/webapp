import React, { useState, useMemo, useEffect } from 'react';
import { Employee } from '../../models/employee.ts';
import { formatINR } from '../../core/utils/formatters.ts';
import { useBackNavigation } from '../../core/utils/backNavigation.ts';

export interface EmployeeAdvancePickerSheetProps {
  isOpen: boolean;
  employees: Employee[];
  advanceByEmployee: Map<string, number>;
  onSelect: (employee: Employee) => void;
  onClose: () => void;
}

export const EmployeeAdvancePickerSheet: React.FC<EmployeeAdvancePickerSheetProps> = ({
  isOpen,
  employees,
  advanceByEmployee,
  onSelect,
  onClose,
}) => {
  const [search, setSearch] = useState('');

  useEffect(() => {
    if (isOpen) {
      setSearch('');
    }
  }, [isOpen]);

  useBackNavigation(() => {
    onClose();
    return true;
  }, isOpen, 35);

  const filtered = useMemo(() => {
    const tokens = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return employees;
    return employees.filter((emp) => {
      const haystack = [
        emp.name,
        emp.designation || '',
        emp.department || '',
        emp.phone || '',
      ]
        .join(' ')
        .toLowerCase();
      return tokens.every((tok) => haystack.includes(tok));
    });
  }, [employees, search]);

  if (!isOpen) return null;

  const showSearch = employees.length > 5;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 animate-fade-in"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-label="Select employee for advance"
        className="bg-surface-container-lowest text-on-surface w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl border border-outline-variant/30 shadow-2xl max-h-[85dvh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3 border-b border-outline-variant/20 flex items-center justify-between flex-shrink-0">
          <div>
            <h2 className="font-bold text-base">Pay Advance</h2>
            <p className="text-xs text-on-surface-variant">Select an active employee</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close employee picker"
            className="w-11 h-11 rounded-full flex items-center justify-center hover:bg-surface-container-high text-on-surface-variant cursor-pointer shrink-0"
          >
            <span className="material-symbols-outlined text-[20px]">close</span>
          </button>
        </div>

        {showSearch && (
          <div className="px-4 pt-3 pb-1 flex-shrink-0">
            <div className="relative">
              <span className="material-symbols-outlined text-[18px] text-on-surface-variant absolute left-3 top-1/2 -translate-y-1/2">
                search
              </span>
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search active employees..."
                aria-label="Search active employees"
                className="w-full pl-9 pr-11 py-2.5 min-h-[44px] rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  aria-label="Clear employee picker search"
                  className="absolute right-0.5 top-1/2 -translate-y-1/2 w-11 h-11 rounded-full flex items-center justify-center hover:bg-surface-container text-on-surface-variant cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[16px]">close</span>
                </button>
              )}
            </div>
          </div>
        )}

        <div className="p-3 overflow-y-auto space-y-1.5 flex-1">
          {filtered.length === 0 ? (
            <p className="text-xs text-on-surface-variant text-center py-6">
              No matching active employees.
            </p>
          ) : (
            filtered.map((emp) => {
              const initial = (emp.name || '?').trim().charAt(0).toUpperCase() || '?';
              const adv = advanceByEmployee.get(emp.id) || 0;
              return (
                <button
                  key={emp.id}
                  type="button"
                  onClick={() => onSelect(emp)}
                  className="w-full text-left p-2.5 min-h-[44px] rounded-xl border border-outline-variant/25 bg-surface hover:bg-surface-container hover:border-primary/40 transition-colors cursor-pointer flex items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="w-9 h-9 rounded-full bg-primary/10 text-primary font-bold text-sm flex items-center justify-center shrink-0">
                      {initial}
                    </span>
                    <div className="min-w-0">
                      <div className="font-bold text-sm text-on-surface truncate">
                        {emp.name}
                      </div>
                      <div className="text-xs text-on-surface-variant truncate">
                        {[emp.designation, emp.department].filter(Boolean).join(' • ') || 'Staff'}
                      </div>
                    </div>
                  </div>
                  {adv > 0 && (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[11px] font-semibold whitespace-nowrap shrink-0">
                      Adv: {formatINR(adv)}
                    </span>
                  )}
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
