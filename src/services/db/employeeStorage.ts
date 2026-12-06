import {
  AttendanceRecord,
  Employee,
  EmployeeLedgerEntry,
  SalaryPayment,
} from '../../models/employee.ts';
import { Expense } from '../../models/expense.ts';
import {
  calculateEmployeeAdvanceBalance,
  calculateSalary,
  getMonthDateRange,
} from '../../core/employees/salary.ts';
import { auditTrail } from '../auditTrail.ts';
import { STORAGE_KEYS } from './storageEngine.ts';
import { FinancialStorage } from './financialStorage.ts';

function generateUniqueId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

export class EmployeeStorage extends FinancialStorage {
  getEmployees(): Employee[] {
    return this.get<Employee[]>(STORAGE_KEYS.EMPLOYEES, []);
  }

  saveEmployee(employee: Employee): void {
    const now = new Date().toISOString();
    const list = [...this.getEmployees()];
    const idx = list.findIndex((e) => e.id === employee.id);
    const prev = idx >= 0 ? list[idx] : undefined;

    const normalized: Employee = {
      ...employee,
      name: employee.name.trim(),
      phone: employee.phone?.trim() || undefined,
      designation: employee.designation?.trim() || undefined,
      department: employee.department?.trim() || undefined,
      createdAt: prev?.createdAt || employee.createdAt || now,
      updatedAt: now,
    };

    if (idx >= 0) {
      list[idx] = normalized;
    } else {
      list.unshift(normalized);
    }

    this.removeTombstone('employee', normalized.id);
    this.set(STORAGE_KEYS.EMPLOYEES, list);
    this.backgroundPouchPut('employee', normalized);
    this.broadcastChange('employee', 'save', normalized.id, normalized);

    const auditUser = this.getAuditUser();
    auditTrail
      .logEvent({
        userId: auditUser.userId,
        userName: auditUser.userName,
        userRole: auditUser.userRole,
        actionType: prev ? 'EMPLOYEE_UPDATE' : 'EMPLOYEE_CREATE',
        documentId: normalized.id,
        documentType: 'EMPLOYEE',
        previousSnapshot: prev ? JSON.parse(JSON.stringify(prev)) : undefined,
        newSnapshot: JSON.parse(JSON.stringify(normalized)),
        summary: `${prev ? 'Updated' : 'Created'} employee ${normalized.name}`,
      })
      .catch((err) => console.error('Audit log failed for saveEmployee:', err));

    this.notifyListeners();
  }

  deleteEmployee(id: string): void {
    const existingPayments = this.getSalaryPayments(id);
    if (existingPayments.length > 0) {
      throw new Error('Cannot delete employee with salary payments. Mark inactive instead.');
    }

    const prevEmployee = this.getEmployees().find((e) => e.id === id);
    const employees = this.getEmployees().filter((e) => e.id !== id);
    const allAttendance = this.getAttendance();
    const removedAttendance = allAttendance.filter((a) => a.employeeId === id);
    const remainingAttendance = allAttendance.filter((a) => a.employeeId !== id);

    const allLedger = this.get<EmployeeLedgerEntry[]>(STORAGE_KEYS.EMPLOYEE_LEDGER, []);
    const removedLedger = allLedger.filter((l) => l.employeeId === id);
    const remainingLedger = allLedger.filter((l) => l.employeeId !== id);

    this.recordTombstone('employee', id);
    removedAttendance.forEach((a) => this.recordTombstone('employee_attendance', a.id));
    removedLedger.forEach((l) => this.recordTombstone('employee_ledger', l.id));

    this.set(STORAGE_KEYS.EMPLOYEES, employees);
    this.set(STORAGE_KEYS.EMPLOYEE_ATTENDANCE, remainingAttendance);
    this.set(STORAGE_KEYS.EMPLOYEE_LEDGER, remainingLedger);

    this.backgroundPouchDelete('employee', id);
    this.broadcastChange('employee', 'delete', id);

    removedAttendance.forEach((a) => {
      this.backgroundPouchDelete('employee_attendance', a.id);
      this.broadcastChange('employee_attendance', 'delete', a.id);
    });
    removedLedger.forEach((l) => {
      this.backgroundPouchDelete('employee_ledger', l.id);
      this.broadcastChange('employee_ledger', 'delete', l.id);
    });

    const auditUser = this.getAuditUser();
    auditTrail
      .logEvent({
        userId: auditUser.userId,
        userName: auditUser.userName,
        userRole: auditUser.userRole,
        actionType: 'EMPLOYEE_DELETE',
        documentId: id,
        documentType: 'EMPLOYEE',
        previousSnapshot: prevEmployee ? JSON.parse(JSON.stringify(prevEmployee)) : { id },
        newSnapshot: undefined,
        summary: `Deleted employee ${prevEmployee?.name || id}`,
      })
      .catch((err) => console.error('Audit log failed for deleteEmployee:', err));

    this.notifyListeners();
  }

  getAttendance(): AttendanceRecord[] {
    return this.get<AttendanceRecord[]>(STORAGE_KEYS.EMPLOYEE_ATTENDANCE, []);
  }

  saveAttendance(record: AttendanceRecord): void {
    const now = new Date().toISOString();
    const recordId = `${record.employeeId}_${record.date}`;
    const list = [...this.getAttendance()];
    const idx = list.findIndex((a) => a.id === recordId);
    const prev = idx >= 0 ? list[idx] : undefined;

    const normalized: AttendanceRecord = {
      ...record,
      id: recordId,
      createdAt: prev?.createdAt || record.createdAt || now,
      updatedAt: now,
    };

    if (idx >= 0) {
      list[idx] = normalized;
    } else {
      list.unshift(normalized);
    }

    this.removeTombstone('employee_attendance', normalized.id);
    this.set(STORAGE_KEYS.EMPLOYEE_ATTENDANCE, list);
    this.backgroundPouchPut('employee_attendance', normalized);
    this.broadcastChange('employee_attendance', 'save', normalized.id, normalized);

    const auditUser = this.getAuditUser();
    auditTrail
      .logEvent({
        userId: auditUser.userId,
        userName: auditUser.userName,
        userRole: auditUser.userRole,
        actionType: 'ATTENDANCE_MARK',
        documentId: normalized.id,
        documentType: 'ATTENDANCE',
        previousSnapshot: prev ? JSON.parse(JSON.stringify(prev)) : undefined,
        newSnapshot: JSON.parse(JSON.stringify(normalized)),
        summary: `Marked attendance ${normalized.status} for ${normalized.employeeId} on ${normalized.date}`,
      })
      .catch((err) => console.error('Audit log failed for saveAttendance:', err));

    this.notifyListeners();
  }

  saveAttendanceBatch(records: AttendanceRecord[]): void {
    if (records.length === 0) return;

    const now = new Date().toISOString();
    const list = [...this.getAttendance()];
    const savedPairs: Array<{ prev?: AttendanceRecord; next: AttendanceRecord }> = [];

    for (const record of records) {
      const recordId = `${record.employeeId}_${record.date}`;
      const idx = list.findIndex((a) => a.id === recordId);
      const prev = idx >= 0 ? list[idx] : undefined;
      const normalized: AttendanceRecord = {
        ...record,
        id: recordId,
        createdAt: prev?.createdAt || record.createdAt || now,
        updatedAt: now,
      };
      if (idx >= 0) {
        list[idx] = normalized;
      } else {
        list.unshift(normalized);
      }
      this.removeTombstone('employee_attendance', normalized.id);
      savedPairs.push({ prev, next: normalized });
    }

    this.set(STORAGE_KEYS.EMPLOYEE_ATTENDANCE, list);

    const auditUser = this.getAuditUser();
    for (const { prev, next } of savedPairs) {
      this.backgroundPouchPut('employee_attendance', next);
      this.broadcastChange('employee_attendance', 'save', next.id, next);
      auditTrail
        .logEvent({
          userId: auditUser.userId,
          userName: auditUser.userName,
          userRole: auditUser.userRole,
          actionType: 'ATTENDANCE_MARK',
          documentId: next.id,
          documentType: 'ATTENDANCE',
          previousSnapshot: prev ? JSON.parse(JSON.stringify(prev)) : undefined,
          newSnapshot: JSON.parse(JSON.stringify(next)),
          summary: `Marked attendance ${next.status} for ${next.employeeId} on ${next.date}`,
        })
        .catch((err) => console.error('Audit log failed for saveAttendanceBatch:', err));
    }

    this.notifyListeners();
  }

  deleteAttendance(id: string): void {
    const list = this.getAttendance().filter((a) => a.id !== id);
    this.recordTombstone('employee_attendance', id);
    this.set(STORAGE_KEYS.EMPLOYEE_ATTENDANCE, list);
    this.backgroundPouchDelete('employee_attendance', id);
    this.broadcastChange('employee_attendance', 'delete', id);
    this.notifyListeners();
  }

  getEmployeeLedger(employeeId?: string): EmployeeLedgerEntry[] {
    const list = this.get<EmployeeLedgerEntry[]>(STORAGE_KEYS.EMPLOYEE_LEDGER, []);
    if (!employeeId) return list;
    return list.filter((e) => e.employeeId === employeeId);
  }

  saveEmployeeLedgerEntry(entry: EmployeeLedgerEntry): void {
    const now = new Date().toISOString();
    const list = [...this.get<EmployeeLedgerEntry[]>(STORAGE_KEYS.EMPLOYEE_LEDGER, [])];
    const idx = list.findIndex((e) => e.id === entry.id);
    const prev = idx >= 0 ? list[idx] : undefined;

    const normalized: EmployeeLedgerEntry = {
      ...entry,
      createdAt: prev?.createdAt || entry.createdAt || now,
    };

    if (idx >= 0) {
      list[idx] = normalized;
    } else {
      list.unshift(normalized);
    }

    list.sort((a, b) => {
      const dateCmp = b.date.localeCompare(a.date);
      if (dateCmp !== 0) return dateCmp;
      return b.createdAt.localeCompare(a.createdAt);
    });

    this.removeTombstone('employee_ledger', normalized.id);
    this.set(STORAGE_KEYS.EMPLOYEE_LEDGER, list);
    this.backgroundPouchPut('employee_ledger', normalized);
    this.broadcastChange('employee_ledger', 'save', normalized.id, normalized);

    if (normalized.type === 'ADVANCE' || normalized.type === 'ADJUSTMENT') {
      const auditUser = this.getAuditUser();
      auditTrail
        .logEvent({
          userId: auditUser.userId,
          userName: auditUser.userName,
          userRole: auditUser.userRole,
          actionType: 'EMPLOYEE_ADVANCE_RECORD',
          documentId: normalized.id,
          documentType: 'EMPLOYEE',
          previousSnapshot: prev ? JSON.parse(JSON.stringify(prev)) : undefined,
          newSnapshot: JSON.parse(JSON.stringify(normalized)),
          summary: `${normalized.type} ₹${normalized.amount} for employee ${normalized.employeeId}`,
        })
        .catch((err) => console.error('Audit log failed for saveEmployeeLedgerEntry:', err));
    }

    this.notifyListeners();
  }

  getSalaryPayments(employeeId?: string, month?: string): SalaryPayment[] {
    const list = this.get<SalaryPayment[]>(STORAGE_KEYS.SALARY_PAYMENTS, []);
    if (!employeeId && !month) return list;
    return list.filter((p) => {
      if (employeeId && p.employeeId !== employeeId) return false;
      if (month && p.month !== month) return false;
      return true;
    });
  }

  getEmployeeAdvanceBalance(employeeId: string): number {
    const employee = this.getEmployees().find((e) => e.id === employeeId);
    if (!employee) return 0;
    return calculateEmployeeAdvanceBalance(employee, this.getEmployeeLedger(employee.id));
  }

  recordEmployeeAdvance(input: {
    employeeId: string;
    amount: number;
    date: string;
    paymentMode: 'CASH' | 'UPI' | 'BANK_TRANSFER' | 'CREDIT_CARD';
    cashAccountId?: string;
    bankAccountId?: string;
    notes?: string;
  }): { ledgerEntry: EmployeeLedgerEntry; expense: Expense } {
    const employee = this.getEmployees().find((e) => e.id === input.employeeId);
    if (!employee || employee.status !== 'ACTIVE') {
      throw new Error('Active employee not found.');
    }

    const now = new Date().toISOString();
    const expense: Expense = {
      id: generateUniqueId('exp'),
      category: 'Salaries & Wages',
      title: 'Salary Advance - ' + employee.name,
      amount: input.amount,
      taxableAmount: input.amount,
      gstRate: 0,
      taxAmount: 0,
      cgstAmount: 0,
      sgstAmount: 0,
      igstAmount: 0,
      date: input.date,
      paymentMode: input.paymentMode,
      cashAccountId: input.cashAccountId,
      bankAccountId: input.bankAccountId,
      voucherNumber: 'ADV-' + Date.now(),
      notes: input.notes || 'Salary advance',
      itcEligible: false,
      createdAt: now,
    };

    this.saveExpense(expense);

    const ledgerEntry: EmployeeLedgerEntry = {
      id: generateUniqueId('empled'),
      employeeId: employee.id,
      date: input.date,
      type: 'ADVANCE',
      amount: Math.abs(input.amount),
      description: 'Salary advance',
      expenseId: expense.id,
      createdAt: now,
    };

    this.saveEmployeeLedgerEntry(ledgerEntry);
    return { ledgerEntry, expense };
  }

  recordSalaryPayment(input: {
    employeeId: string;
    month: string;
    paidDate: string;
    paymentMode: 'CASH' | 'UPI' | 'BANK_TRANSFER' | 'CREDIT_CARD';
    cashAccountId?: string;
    bankAccountId?: string;
    advanceDeduction?: number;
    otherDeductions?: number;
    notes?: string;
  }): { salaryPayment: SalaryPayment; ledgerEntry?: EmployeeLedgerEntry; expense?: Expense } {
    const employee = this.getEmployees().find((e) => e.id === input.employeeId);
    if (!employee) {
      throw new Error('Employee not found.');
    }

    const attendance = this.getAttendance().filter(
      (a) => a.employeeId === employee.id && a.date.startsWith(`${input.month}-`)
    );
    const advanceOutstanding = this.getEmployeeAdvanceBalance(employee.id);
    const calc = calculateSalary({
      employee,
      month: input.month,
      attendance,
      advanceOutstanding,
      advanceDeduction: input.advanceDeduction,
      otherDeductions: input.otherDeductions,
    });

    const { start: periodStart, end: periodEnd } = getMonthDateRange(input.month);
    const now = new Date().toISOString();
    const salaryPaymentId = generateUniqueId('sal');

    let expense: Expense | undefined;
    if (calc.netPayable > 0) {
      expense = {
        id: generateUniqueId('exp'),
        category: 'Salaries & Wages',
        title: `Salary - ${employee.name} (${input.month})`,
        amount: calc.netPayable,
        taxableAmount: calc.netPayable,
        gstRate: 0,
        taxAmount: 0,
        cgstAmount: 0,
        sgstAmount: 0,
        igstAmount: 0,
        date: input.paidDate,
        paymentMode: input.paymentMode,
        cashAccountId: input.cashAccountId,
        bankAccountId: input.bankAccountId,
        voucherNumber: 'SAL-' + Date.now(),
        notes: input.notes || `Salary payment for ${input.month}`,
        itcEligible: false,
        createdAt: now,
      };
      this.saveExpense(expense);
    }

    const salaryPayment: SalaryPayment = {
      id: salaryPaymentId,
      employeeId: employee.id,
      employeeName: employee.name,
      month: input.month,
      periodStart,
      periodEnd,
      presentDays: calc.presentDays,
      halfDays: calc.halfDays,
      absentDays: calc.absentDays,
      leaveDays: calc.leaveDays,
      holidayDays: calc.holidayDays,
      overtimeHours: calc.overtimeHours,
      monthlySalary: calc.monthlySalary,
      dailyWage: calc.dailyWage,
      grossSalary: calc.grossSalary,
      overtimeAmount: calc.overtimeAmount,
      advanceDeducted: calc.advanceDeducted,
      otherDeductions: calc.otherDeductions,
      netPayable: calc.netPayable,
      paidDate: input.paidDate,
      paymentMode: input.paymentMode,
      cashAccountId: input.cashAccountId,
      bankAccountId: input.bankAccountId,
      expenseId: expense?.id,
      notes: input.notes,
      createdAt: now,
    };

    const payments = [...this.get<SalaryPayment[]>(STORAGE_KEYS.SALARY_PAYMENTS, [])];
    payments.unshift(salaryPayment);
    payments.sort((a, b) => {
      const dateCmp = b.paidDate.localeCompare(a.paidDate);
      if (dateCmp !== 0) return dateCmp;
      return b.createdAt.localeCompare(a.createdAt);
    });
    this.removeTombstone('salary_payment', salaryPayment.id);
    this.set(STORAGE_KEYS.SALARY_PAYMENTS, payments);
    this.backgroundPouchPut('salary_payment', salaryPayment);
    this.broadcastChange('salary_payment', 'save', salaryPayment.id, salaryPayment);

    let ledgerEntry: EmployeeLedgerEntry | undefined;
    if (calc.advanceDeducted > 0) {
      ledgerEntry = {
        id: generateUniqueId('empled'),
        employeeId: employee.id,
        date: input.paidDate,
        type: 'SALARY_PAYMENT',
        amount: -calc.advanceDeducted,
        description: `Salary advance deducted for ${input.month}`,
        salaryPaymentId: salaryPayment.id,
        createdAt: now,
      };
      this.saveEmployeeLedgerEntry(ledgerEntry);
    }

    const auditUser = this.getAuditUser();
    auditTrail
      .logEvent({
        userId: auditUser.userId,
        userName: auditUser.userName,
        userRole: auditUser.userRole,
        actionType: 'SALARY_PAYMENT_RECORD',
        documentId: salaryPayment.id,
        documentType: 'SALARY_PAYMENT',
        previousSnapshot: undefined,
        newSnapshot: JSON.parse(JSON.stringify(salaryPayment)),
        summary: `Recorded salary ₹${salaryPayment.netPayable} for ${employee.name} (${input.month})`,
      })
      .catch((err) => console.error('Audit log failed for recordSalaryPayment:', err));

    this.notifyListeners();
    return { salaryPayment, ledgerEntry, expense };
  }
}
