import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Employee } from '../models/employee.ts';

class TestStorage implements Storage {
  private store: Map<string, string> = new Map();
  get length(): number {
    return this.store.size;
  }
  clear(): void {
    this.store.clear();
  }
  getItem(key: string): string | null {
    return this.store.has(key) ? this.store.get(key)! : null;
  }
  key(index: number): string | null {
    return Array.from(this.store.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.store.delete(key);
  }
  setItem(key: string, value: string): void {
    this.store.set(key, String(value));
  }
}

Object.defineProperty(globalThis, 'localStorage', {
  value: new TestStorage(),
  writable: true,
  configurable: true,
});

vi.mock('../services/pouchdb.ts', () => ({
  pouch: {
    putDoc: vi.fn().mockResolvedValue(undefined),
    putDocStrict: vi.fn().mockResolvedValue(undefined),
    deleteDoc: vi.fn().mockResolvedValue(undefined),
    deleteDocStrict: vi.fn().mockResolvedValue(undefined),
    getAllDocs: vi.fn().mockResolvedValue([]),
    getAllTombstones: vi.fn().mockResolvedValue([]),
    putTombstone: vi.fn().mockResolvedValue(undefined),
    deleteTombstone: vi.fn().mockResolvedValue(undefined),
    getSyncState: vi.fn().mockReturnValue({ status: 'idle' }),
    syncNow: vi.fn().mockResolvedValue(undefined),
    startSync: vi.fn(),
    migrateFromLocalStorage: vi.fn().mockResolvedValue(undefined),
    subscribeDataChange: vi.fn().mockReturnValue(() => {}),
    getStoredRemoteUrl: vi.fn().mockReturnValue(''),
    getActiveDbName: vi.fn().mockReturnValue('gst_billing_db'),
  },
}));

import { db } from '../services/db.ts';
import { rbac } from '../services/rbac.ts';
import { EmployeesView } from '../components/Employees/EmployeesView.tsx';
import { resetBackNavigationForTesting } from '../core/utils/backNavigation.ts';

function setNativeInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) {
    setter.call(input, value);
  } else {
    input.value = value;
  }
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

function makeEmployee(overrides: Partial<Employee> = {}): Employee {
  return {
    id: 'emp_ui_1',
    name: 'Ramesh Kumar',
    phone: '9876543210',
    designation: 'Sales Executive',
    department: 'Sales',
    joinDate: '2026-01-01',
    salaryType: 'MONTHLY',
    monthlySalary: 30000,
    dailyWage: 0,
    overtimeRatePerHour: 200,
    openingAdvance: 0,
    status: 'ACTIVE',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('EmployeesView UI Integration Suite (employeesView.test.tsx)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.clear();
    db.clearMemoryCache();
    resetBackNavigationForTesting();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    resetBackNavigationForTesting();
    act(() => {
      root.unmount();
    });
    container.remove();
    localStorage.clear();
    db.clearMemoryCache();
    vi.restoreAllMocks();
  });

  it('1. renders employee list with summary metrics', () => {
    db.saveEmployee(makeEmployee({ id: 'e1', name: 'Asha Verma', monthlySalary: 25000, openingAdvance: 1500 }));
    db.saveEmployee(makeEmployee({ id: 'e2', name: 'Vikram Singh', status: 'INACTIVE', monthlySalary: 18000 }));

    act(() => {
      root.render(<EmployeesView />);
    });

    expect(container.textContent).toContain('Employees & Payroll');
    expect(container.textContent).toContain('Asha Verma');
    expect(container.textContent).not.toContain('Vikram Singh'); // ACTIVE filter by default
    expect(container.textContent).toContain('Adv: ₹ 1,500.00');
  });

  it('2. add employee saves via db.saveEmployee', () => {
    const saveSpy = vi.spyOn(db, 'saveEmployee');

    act(() => {
      root.render(<EmployeesView />);
    });

    const addBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Add Employee')
    ) as HTMLButtonElement;
    expect(addBtn).toBeDefined();

    act(() => {
      addBtn.click();
    });

    const nameInput = container.querySelector('input[placeholder="e.g., Ramesh Kumar"]') as HTMLInputElement;
    expect(nameInput).not.toBeNull();

    act(() => {
      setNativeInputValue(nameInput, 'Meena Devi');
    });

    const form = container.querySelector('form') as HTMLFormElement;
    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(saveSpy.mock.calls[0][0].name).toBe('Meena Devi');
    expect(db.getEmployees().some((e) => e.name === 'Meena Devi')).toBe(true);
  });

  it('3. opening employee detail shows salary preview', () => {
    db.saveEmployee(makeEmployee({ id: 'e1', name: 'Ramesh Kumar', monthlySalary: 30000 }));

    act(() => {
      root.render(<EmployeesView />);
    });

    const empCard = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Ramesh Kumar')
    ) as HTMLButtonElement;
    expect(empCard).toBeDefined();

    act(() => {
      empCard.click();
    });

    const currentMonth = new Date().toISOString().slice(0, 7);
    expect(container.textContent).toContain(`Salary Preview (${currentMonth})`);
    expect(container.textContent).toContain('Net Payable');
    expect(container.textContent).toContain('₹ 30,000.00');
  });

  it('4. recording advance calls db.recordEmployeeAdvance', () => {
    db.saveEmployee(makeEmployee({ id: 'e1', name: 'Ramesh Kumar' }));
    const advSpy = vi.spyOn(db, 'recordEmployeeAdvance');

    act(() => {
      root.render(<EmployeesView />);
    });

    const empCard = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Ramesh Kumar')
    ) as HTMLButtonElement;
    act(() => {
      empCard.click();
    });

    const recordAdvBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Record Advance')
    ) as HTMLButtonElement;
    act(() => {
      recordAdvBtn.click();
    });

    const amountInput = container.querySelector('input[placeholder="0"][required]') as HTMLInputElement;
    expect(amountInput).not.toBeNull();
    act(() => {
      setNativeInputValue(amountInput, '2000');
    });

    const forms = container.querySelectorAll('form');
    const advForm = forms[forms.length - 1] as HTMLFormElement;
    act(() => {
      advForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(advSpy).toHaveBeenCalledTimes(1);
    expect(advSpy.mock.calls[0][0].employeeId).toBe('e1');
    expect(advSpy.mock.calls[0][0].amount).toBe(2000);
  });

  it('5. paying salary calls db.recordSalaryPayment', () => {
    db.saveEmployee(makeEmployee({ id: 'e1', name: 'Ramesh Kumar', monthlySalary: 30000 }));
    const paySpy = vi.spyOn(db, 'recordSalaryPayment');

    act(() => {
      root.render(<EmployeesView />);
    });

    const empCard = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Ramesh Kumar')
    ) as HTMLButtonElement;
    act(() => {
      empCard.click();
    });

    const paySalaryBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Pay Salary')
    ) as HTMLButtonElement;
    act(() => {
      paySalaryBtn.click();
    });

    const forms = container.querySelectorAll('form');
    const payForm = forms[forms.length - 1] as HTMLFormElement;
    act(() => {
      payForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(paySpy).toHaveBeenCalledTimes(1);
    expect(paySpy.mock.calls[0][0].employeeId).toBe('e1');
    expect(db.getSalaryPayments('e1')).toHaveLength(1);
  });

  it('6. delete blocked error is shown when employee has salary payments', () => {
    db.saveEmployee(makeEmployee({ id: 'e1', name: 'Ramesh Kumar', monthlySalary: 30000 }));
    const currentMonth = new Date().toISOString().slice(0, 7);
    db.recordSalaryPayment({
      employeeId: 'e1',
      month: currentMonth,
      paidDate: new Date().toISOString().split('T')[0],
      paymentMode: 'CASH',
    });

    act(() => {
      root.render(<EmployeesView />);
    });

    const empCard = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Ramesh Kumar')
    ) as HTMLButtonElement;
    act(() => {
      empCard.click();
    });

    const deleteBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'deleteDelete' || b.textContent?.includes('Delete')
    ) as HTMLButtonElement;
    expect(deleteBtn).toBeDefined();
    act(() => {
      deleteBtn.click();
    });

    // Confirm in ConfirmDeleteModal
    const confirmDeleteBtns = Array.from(container.querySelectorAll('button')).filter(
      (b) => b.textContent?.includes('Delete')
    );
    const modalConfirmBtn = confirmDeleteBtns[confirmDeleteBtns.length - 1] as HTMLButtonElement;
    expect(modalConfirmBtn).toBeDefined();
    act(() => {
      modalConfirmBtn.click();
    });

    const alert = container.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert?.textContent).toContain('Cannot delete employee with salary payments');
  });

  it('7. RBAC restricts employees tab to OWNER and ACCOUNTANT, and delete to OWNER', () => {
    expect(rbac.canAccessTab('employees', 'OWNER')).toBe(true);
    expect(rbac.canAccessTab('employees', 'ACCOUNTANT')).toBe(true);
    expect(rbac.canAccessTab('employees', 'CASHIER')).toBe(false);
    expect(rbac.canManageEmployees('OWNER')).toBe(true);
    expect(rbac.canManageEmployees('ACCOUNTANT')).toBe(true);
    expect(rbac.canManageEmployees('CASHIER')).toBe(false);
    expect(rbac.canDeleteEmployee('OWNER')).toBe(true);
    expect(rbac.canDeleteEmployee('ACCOUNTANT')).toBe(false);
    expect(rbac.canDeleteEmployee('CASHIER')).toBe(false);
  });

  it('8. enforces 44dp touch targets, grouped form sections, segmented controls, and inline validation', () => {
    act(() => {
      root.render(<EmployeesView />);
    });

    // Filter chips & KPI grid
    const activeChip = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Active'
    );
    expect(activeChip?.className).toContain('min-h-[44px]');
    const kpiGrid = container.querySelector('.min-\\[420px\\]\\:grid-cols-3');
    expect(kpiGrid).not.toBeNull();

    // Open EmployeeFormSheet
    const addBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Add Employee')
    ) as HTMLButtonElement;
    act(() => {
      addBtn.click();
    });

    const text = container.textContent || '';
    expect(text).toContain('Identity');
    expect(text).toContain('Compensation');
    expect(text).toContain('Opening');
    expect(text).toContain('Status');

    const closeBtn = container.querySelector('button[aria-label="Close employee form"]');
    expect(closeBtn?.className).toContain('h-11');
    expect(closeBtn?.className).toContain('w-11');

    const salaryGroup = container.querySelector('[role="group"][aria-label="Salary Type"]');
    expect(salaryGroup?.textContent).toContain('Monthly');
    expect(salaryGroup?.textContent).toContain('Daily Wage');

    const statusGroup = container.querySelector('[role="group"][aria-label="Employee Status"]');
    expect(statusGroup?.textContent).toContain('Active');
    expect(statusGroup?.textContent).toContain('Inactive');

    const decimalInputs = container.querySelectorAll('input[inputmode="decimal"]');
    expect(decimalInputs.length).toBeGreaterThanOrEqual(3);

    // Inline validation on empty submit
    const form = container.querySelector('form') as HTMLFormElement;
    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('Employee name is required.');
  });

  it('9. Pay Advance button is disabled when zero active employees exist', () => {
    db.saveEmployee(makeEmployee({ id: 'e-inactive', name: 'Inactive Staff', status: 'INACTIVE' }));

    act(() => {
      root.render(<EmployeesView />);
    });

    const payAdvBtn = container.querySelector('button[aria-label="Pay Advance"]') as HTMLButtonElement;
    expect(payAdvBtn).not.toBeNull();
    expect(payAdvBtn.disabled).toBe(true);
    expect(payAdvBtn.title).toBe('Add an employee first');
    expect(payAdvBtn.className).toContain('min-h-[44px]');
    expect(container.textContent).toContain('Add an employee first to pay an advance.');
  });

  it('10. Pay Advance opens EmployeeAdvanceSheet directly when exactly one active employee exists', () => {
    db.saveEmployee(makeEmployee({ id: 'e-only', name: 'Solo Staff', status: 'ACTIVE' }));

    act(() => {
      root.render(<EmployeesView />);
    });

    const payAdvBtn = container.querySelector('button[aria-label="Pay Advance"]') as HTMLButtonElement;
    expect(payAdvBtn.disabled).toBe(false);

    act(() => {
      payAdvBtn.click();
    });

    expect(container.textContent).toContain('Record Salary Advance');
    expect(container.textContent).toContain('Solo Staff');
    expect(container.querySelector('[role="dialog"][aria-label="Select employee for advance"]')).toBeNull();
  });

  it('11. Pay Advance opens picker for multiple active employees and selecting opens EmployeeAdvanceSheet', () => {
    db.saveEmployee(makeEmployee({ id: 'e1', name: 'Asha Verma', designation: 'Cashier', openingAdvance: 500 }));
    db.saveEmployee(makeEmployee({ id: 'e2', name: 'Ramesh Kumar', designation: 'Driver' }));
    db.saveEmployee(makeEmployee({ id: 'e3', name: 'Meena Devi', designation: 'Helper' }));
    db.saveEmployee(makeEmployee({ id: 'e4', name: 'Suresh Patel', designation: 'Sales' }));
    db.saveEmployee(makeEmployee({ id: 'e5', name: 'Kavita Rao', designation: 'Accountant' }));
    db.saveEmployee(makeEmployee({ id: 'e6', name: 'Deepak Joshi', designation: 'Storekeeper' }));

    act(() => {
      root.render(<EmployeesView />);
    });

    const payAdvBtn = container.querySelector('button[aria-label="Pay Advance"]') as HTMLButtonElement;
    act(() => {
      payAdvBtn.click();
    });

    const picker = container.querySelector('[role="dialog"][aria-label="Select employee for advance"]');
    expect(picker).not.toBeNull();
    expect(picker?.textContent).toContain('Asha Verma');
    expect(picker?.textContent).toContain('Adv: ₹ 500.00');
    expect(picker?.querySelector('input[aria-label="Search active employees"]')).not.toBeNull();

    const rameshBtn = Array.from(picker?.querySelectorAll('button') || []).find((b) =>
      b.textContent?.includes('Ramesh Kumar')
    ) as HTMLButtonElement;
    expect(rameshBtn.className).toContain('min-h-[44px]');

    act(() => {
      rameshBtn.click();
    });

    expect(container.querySelector('[role="dialog"][aria-label="Select employee for advance"]')).toBeNull();
    expect(container.textContent).toContain('Record Salary Advance');
    expect(container.textContent).toContain('Ramesh Kumar');
  });
});
