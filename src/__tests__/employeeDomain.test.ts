// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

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
import {
  calculateSalary,
  calculateEmployeeAdvanceBalance,
  getMonthDateRange,
} from '../core/employees/salary.ts';
import {
  AttendanceRecord,
  Employee,
  EmployeeLedgerEntry,
} from '../models/employee.ts';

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

function makeEmployee(overrides: Partial<Employee> = {}): Employee {
  return {
    id: 'emp_1',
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

function makeAttendance(
  employeeId: string,
  date: string,
  status: AttendanceRecord['status'],
  overtimeHours = 0
): AttendanceRecord {
  return {
    id: `${employeeId}_${date}`,
    employeeId,
    date,
    status,
    overtimeHours,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
  };
}

describe('Employees Domain Phase 1 (employeeDomain.test.ts)', () => {
  beforeEach(() => {
    localStorage.clear();
    db.clearMemoryCache();
    vi.clearAllMocks();
  });

  afterEach(() => {
    localStorage.clear();
    db.clearMemoryCache();
  });

  it('1. calculates monthly salary with present/absent/half-day/leave/holiday and overtime', () => {
    const emp = makeEmployee({ monthlySalary: 30000, overtimeRatePerHour: 200 });
    const attendance: AttendanceRecord[] = [
      makeAttendance('emp_1', '2026-10-01', 'PRESENT', 2),
      makeAttendance('emp_1', '2026-10-02', 'ABSENT', 0),
      makeAttendance('emp_1', '2026-10-03', 'HALF_DAY', 1),
      makeAttendance('emp_1', '2026-10-04', 'LEAVE', 0),
      makeAttendance('emp_1', '2026-10-05', 'HOLIDAY', 0),
      // Different month should be ignored
      makeAttendance('emp_1', '2026-09-30', 'ABSENT', 5),
      // Different employee should be ignored
      makeAttendance('emp_2', '2026-10-06', 'ABSENT', 4),
    ];

    const calc = calculateSalary({
      employee: emp,
      month: '2026-10',
      attendance,
      advanceOutstanding: 0,
    });

    // unpaidAbsence = 1 absent + 0.5 half-day = 1.5 days => deduction = 1500
    expect(calc.presentDays).toBe(1);
    expect(calc.absentDays).toBe(1);
    expect(calc.halfDays).toBe(1);
    expect(calc.leaveDays).toBe(1);
    expect(calc.holidayDays).toBe(1);
    expect(calc.overtimeHours).toBe(3);
    expect(calc.grossSalary).toBe(28500);
    expect(calc.overtimeAmount).toBe(600);
    expect(calc.netPayable).toBe(29100);
    expect(getMonthDateRange('2026-02')).toEqual({ start: '2026-02-01', end: '2026-02-28' });
  });

  it('2. calculates daily wage salary accurately', () => {
    const emp = makeEmployee({
      salaryType: 'DAILY',
      monthlySalary: 0,
      dailyWage: 800,
      overtimeRatePerHour: 150,
    });
    const attendance: AttendanceRecord[] = [
      makeAttendance('emp_1', '2026-10-01', 'PRESENT', 2),
      makeAttendance('emp_1', '2026-10-02', 'HALF_DAY', 0),
      makeAttendance('emp_1', '2026-10-03', 'LEAVE', 0),
      makeAttendance('emp_1', '2026-10-04', 'HOLIDAY', 0),
      makeAttendance('emp_1', '2026-10-05', 'ABSENT', 0),
    ];

    const calc = calculateSalary({
      employee: emp,
      month: '2026-10',
      attendance,
      advanceOutstanding: 0,
    });

    // paidDays = 1 + 0.5 + 1 + 1 = 3.5 * 800 = 2800; overtime = 300
    expect(calc.grossSalary).toBe(2800);
    expect(calc.overtimeAmount).toBe(300);
    expect(calc.netPayable).toBe(3100);
  });

  it('3. caps advance deduction at gross + overtime', () => {
    const emp = makeEmployee({
      salaryType: 'DAILY',
      dailyWage: 1000,
      overtimeRatePerHour: 100,
    });
    const attendance = [makeAttendance('emp_1', '2026-10-01', 'PRESENT', 2)]; // earnings = 1200

    const calc = calculateSalary({
      employee: emp,
      month: '2026-10',
      attendance,
      advanceOutstanding: 5000,
    });

    expect(calc.advanceDeducted).toBe(1200);
    expect(calc.netPayable).toBe(0);

    const calcOverride = calculateSalary({
      employee: emp,
      month: '2026-10',
      attendance,
      advanceOutstanding: 5000,
      advanceDeduction: 3000,
    });
    expect(calcOverride.advanceDeducted).toBe(1200);
    expect(calcOverride.netPayable).toBe(0);
  });

  it('4. calculateEmployeeAdvanceBalance sums openingAdvance, ADVANCE/ADJUSTMENT, and negative SALARY_PAYMENT, ignoring OPENING_ADVANCE', () => {
    const emp = makeEmployee({ openingAdvance: 2000 });
    const ledger: EmployeeLedgerEntry[] = [
      {
        id: 'l_open',
        employeeId: 'emp_1',
        date: '2026-01-01',
        type: 'OPENING_ADVANCE',
        amount: 2000, // must be ignored to avoid double counting
        description: 'Opening',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'l_adv',
        employeeId: 'emp_1',
        date: '2026-10-05',
        type: 'ADVANCE',
        amount: 1500,
        description: 'Advance',
        createdAt: '2026-10-05T00:00:00.000Z',
      },
      {
        id: 'l_adj',
        employeeId: 'emp_1',
        date: '2026-10-06',
        type: 'ADJUSTMENT',
        amount: -300,
        description: 'Adjustment',
        createdAt: '2026-10-06T00:00:00.000Z',
      },
      {
        id: 'l_sal',
        employeeId: 'emp_1',
        date: '2026-10-31',
        type: 'SALARY_PAYMENT',
        amount: -1000,
        description: 'Deducted',
        createdAt: '2026-10-31T00:00:00.000Z',
      },
    ];

    expect(calculateEmployeeAdvanceBalance(emp, ledger)).toBe(2200);
  });

  it('5. saveEmployee + getEmployees + update preserves createdAt and trims fields', () => {
    const emp = makeEmployee({
      name: '  Suresh Patil  ',
      phone: ' 9988776655 ',
      designation: ' Technician ',
      department: ' Service ',
      createdAt: '2026-05-01T10:00:00.000Z',
    });
    db.saveEmployee(emp);

    const list1 = db.getEmployees();
    expect(list1).toHaveLength(1);
    expect(list1[0].name).toBe('Suresh Patil');
    expect(list1[0].phone).toBe('9988776655');
    expect(list1[0].createdAt).toBe('2026-05-01T10:00:00.000Z');

    db.saveEmployee({
      ...list1[0],
      monthlySalary: 35000,
      createdAt: '2099-01-01T00:00:00.000Z', // should preserve original createdAt
    });

    const list2 = db.getEmployees();
    expect(list2).toHaveLength(1);
    expect(list2[0].monthlySalary).toBe(35000);
    expect(list2[0].createdAt).toBe('2026-05-01T10:00:00.000Z');
  });

  it('6. saveAttendanceBatch + getAttendance stores and updates records by ${employeeId}_${date}', () => {
    db.saveEmployee(makeEmployee());
    db.saveAttendanceBatch([
      makeAttendance('emp_1', '2026-10-01', 'PRESENT', 1),
      makeAttendance('emp_1', '2026-10-02', 'HALF_DAY', 0),
    ]);

    expect(db.getAttendance()).toHaveLength(2);

    db.saveAttendanceBatch([
      makeAttendance('emp_1', '2026-10-02', 'PRESENT', 3),
    ]);

    const updated = db.getAttendance().find((a) => a.id === 'emp_1_2026-10-02');
    expect(db.getAttendance()).toHaveLength(2);
    expect(updated?.status).toBe('PRESENT');
    expect(updated?.overtimeHours).toBe(3);
  });

  it('7. recordEmployeeAdvance creates an Expense in getExpenses() and a ledger entry', () => {
    db.saveEmployee(makeEmployee({ openingAdvance: 500 }));
    const { ledgerEntry, expense } = db.recordEmployeeAdvance({
      employeeId: 'emp_1',
      amount: 2500,
      date: '2026-10-10',
      paymentMode: 'CASH',
      notes: 'Festival advance',
    });

    expect(expense.category).toBe('Salaries & Wages');
    expect(expense.title).toBe('Salary Advance - Ramesh Kumar');
    expect(expense.amount).toBe(2500);
    expect(db.getExpenses().some((e) => e.id === expense.id)).toBe(true);
    expect(ledgerEntry.type).toBe('ADVANCE');
    expect(ledgerEntry.amount).toBe(2500);
    expect(ledgerEntry.expenseId).toBe(expense.id);
    expect(db.getEmployeeAdvanceBalance('emp_1')).toBe(3000);
  });

  it('8. recordSalaryPayment creates a SalaryPayment, reduces advance balance, and creates a net-pay Expense', () => {
    db.saveEmployee(makeEmployee({ monthlySalary: 30000, openingAdvance: 4000 }));
    db.saveAttendanceBatch([
      makeAttendance('emp_1', '2026-10-01', 'PRESENT', 2), // +400 overtime
    ]);

    const result = db.recordSalaryPayment({
      employeeId: 'emp_1',
      month: '2026-10',
      paidDate: '2026-10-31',
      paymentMode: 'BANK_TRANSFER',
    });

    expect(result.salaryPayment.grossSalary).toBe(30000);
    expect(result.salaryPayment.overtimeAmount).toBe(400);
    expect(result.salaryPayment.advanceDeducted).toBe(4000);
    expect(result.salaryPayment.netPayable).toBe(26400);
    expect(result.ledgerEntry?.amount).toBe(-4000);
    expect(result.expense?.amount).toBe(26400);
    expect(result.expense?.category).toBe('Salaries & Wages');
    expect(db.getEmployeeAdvanceBalance('emp_1')).toBe(0);
    expect(db.getSalaryPayments('emp_1', '2026-10')).toHaveLength(1);
    expect(db.getExpenses().some((e) => e.id === result.expense?.id)).toBe(true);
  });

  it('9. deleteEmployee throws when salary payments exist, succeeds otherwise', () => {
    db.saveEmployee(makeEmployee({ id: 'emp_del_ok' }));
    db.saveAttendance(makeAttendance('emp_del_ok', '2026-10-01', 'PRESENT'));
    db.recordEmployeeAdvance({
      employeeId: 'emp_del_ok',
      amount: 500,
      date: '2026-10-02',
      paymentMode: 'CASH',
    });

    db.deleteEmployee('emp_del_ok');
    expect(db.getEmployees().some((e) => e.id === 'emp_del_ok')).toBe(false);
    expect(db.getAttendance().some((a) => a.employeeId === 'emp_del_ok')).toBe(false);
    expect(db.getEmployeeLedger('emp_del_ok')).toHaveLength(0);

    db.saveEmployee(makeEmployee({ id: 'emp_paid' }));
    db.recordSalaryPayment({
      employeeId: 'emp_paid',
      month: '2026-10',
      paidDate: '2026-10-31',
      paymentMode: 'CASH',
    });

    expect(() => db.deleteEmployee('emp_paid')).toThrow(
      'Cannot delete employee with salary payments. Mark inactive instead.'
    );
  });

  it('10. backup/restore round-trip preserves employees, attendance, ledger, and salary payments', async () => {
    db.saveEmployee(makeEmployee({ id: 'emp_bk', monthlySalary: 24000, openingAdvance: 1000 }));
    db.saveAttendance(makeAttendance('emp_bk', '2026-10-01', 'PRESENT', 1));
    db.recordEmployeeAdvance({
      employeeId: 'emp_bk',
      amount: 1000,
      date: '2026-10-05',
      paymentMode: 'CASH',
    });
    db.recordSalaryPayment({
      employeeId: 'emp_bk',
      month: '2026-10',
      paidDate: '2026-10-31',
      paymentMode: 'UPI',
    });

    const bundle = db.createDatabaseBackup();
    expect(bundle.counts.employees).toBe(1);
    expect(bundle.counts.employeeAttendance).toBe(1);
    expect(bundle.counts.employeeLedger).toBe(2);
    expect(bundle.counts.salaryPayments).toBe(1);

    // Wipe state and restore
    localStorage.clear();
    db.clearMemoryCache();
    expect(db.getEmployees()).toHaveLength(0);

    const res = await db.restoreDatabaseBackup(bundle, 'REPLACE');
    expect(res.success).toBe(true);
    expect(res.restoredCounts.employees).toBe(1);
    expect(res.restoredCounts.employeeAttendance).toBe(1);
    expect(res.restoredCounts.employeeLedger).toBe(2);
    expect(res.restoredCounts.salaryPayments).toBe(1);

    expect(db.getEmployees()).toHaveLength(1);
    expect(db.getAttendance()).toHaveLength(1);
    expect(db.getEmployeeLedger('emp_bk')).toHaveLength(2);
    expect(db.getSalaryPayments('emp_bk')).toHaveLength(1);
  });
});
