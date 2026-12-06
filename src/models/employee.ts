export type EmployeeSalaryType = 'MONTHLY' | 'DAILY';
export type EmployeeStatus = 'ACTIVE' | 'INACTIVE';
export type AttendanceStatus = 'PRESENT' | 'ABSENT' | 'HALF_DAY' | 'LEAVE' | 'HOLIDAY';
export type EmployeeLedgerEntryType = 'OPENING_ADVANCE' | 'ADVANCE' | 'SALARY_PAYMENT' | 'ADJUSTMENT';

export interface Employee {
  id: string;
  name: string;
  phone?: string;
  email?: string;
  designation?: string;
  department?: string;
  joinDate: string; // YYYY-MM-DD
  salaryType: EmployeeSalaryType;
  monthlySalary: number; // used when salaryType === 'MONTHLY'
  dailyWage: number; // used when salaryType === 'DAILY'
  overtimeRatePerHour: number;
  openingAdvance: number; // positive = employee already owes the business
  notes?: string;
  status: EmployeeStatus;
  createdAt: string;
  updatedAt: string;
}

export interface AttendanceRecord {
  id: string; // `${employeeId}_${date}`
  employeeId: string;
  date: string; // YYYY-MM-DD
  status: AttendanceStatus;
  overtimeHours: number;
  note?: string;
  createdAt: string;
  updatedAt: string;
}

export interface EmployeeLedgerEntry {
  id: string;
  employeeId: string;
  date: string; // YYYY-MM-DD
  type: EmployeeLedgerEntryType;
  amount: number; // signed: + = employee owes business (advance), - = reduces advance
  description: string;
  expenseId?: string;
  salaryPaymentId?: string;
  createdAt: string;
}

export interface SalaryPayment {
  id: string;
  employeeId: string;
  employeeName: string;
  month: string; // YYYY-MM
  periodStart: string;
  periodEnd: string;
  presentDays: number;
  halfDays: number;
  absentDays: number;
  leaveDays: number;
  holidayDays: number;
  overtimeHours: number;
  monthlySalary: number;
  dailyWage: number;
  grossSalary: number;
  overtimeAmount: number;
  advanceDeducted: number;
  otherDeductions: number;
  netPayable: number;
  paidDate: string; // YYYY-MM-DD
  paymentMode: 'CASH' | 'UPI' | 'BANK_TRANSFER' | 'CREDIT_CARD';
  cashAccountId?: string;
  bankAccountId?: string;
  expenseId?: string;
  notes?: string;
  createdAt: string;
}
