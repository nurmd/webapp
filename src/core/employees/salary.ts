import {
  AttendanceRecord,
  Employee,
  EmployeeLedgerEntry,
} from '../../models/employee.ts';

export interface SalaryCalculationInput {
  employee: Employee;
  month: string; // YYYY-MM
  attendance: AttendanceRecord[];
  advanceOutstanding: number;
  otherDeductions?: number;
  advanceDeduction?: number; // optional user override
}

export interface SalaryCalculation {
  month: string;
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
  advanceOutstanding: number;
  advanceDeducted: number;
  otherDeductions: number;
  netPayable: number;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

export function getMonthDateRange(month: string): { start: string; end: string } {
  const [yearStr, monthStr] = month.split('-');
  const year = Number(yearStr);
  const monthNum = Number(monthStr);
  if (!Number.isFinite(year) || !Number.isFinite(monthNum) || monthNum < 1 || monthNum > 12) {
    return { start: `${month}-01`, end: `${month}-28` };
  }
  const lastDay = new Date(year, monthNum, 0).getDate();
  const mm = String(monthNum).padStart(2, '0');
  const dd = String(lastDay).padStart(2, '0');
  return {
    start: `${year}-${mm}-01`,
    end: `${year}-${mm}-${dd}`,
  };
}

export function calculateSalary(input: SalaryCalculationInput): SalaryCalculation {
  const { employee, month, attendance, advanceOutstanding } = input;
  const monthPrefix = `${month}-`;

  let presentDays = 0;
  let halfDays = 0;
  let absentDays = 0;
  let leaveDays = 0;
  let holidayDays = 0;
  let overtimeHours = 0;

  for (const record of attendance) {
    if (record.employeeId !== employee.id) continue;
    if (!record.date.startsWith(monthPrefix)) continue;

    switch (record.status) {
      case 'PRESENT':
        presentDays += 1;
        break;
      case 'HALF_DAY':
        halfDays += 1;
        break;
      case 'ABSENT':
        absentDays += 1;
        break;
      case 'LEAVE':
        leaveDays += 1;
        break;
      case 'HOLIDAY':
        holidayDays += 1;
        break;
    }
    overtimeHours += Number(record.overtimeHours || 0);
  }

  const monthlySalary = Number(employee.monthlySalary || 0);
  const dailyWage = Number(employee.dailyWage || 0);
  const overtimeRatePerHour = Number(employee.overtimeRatePerHour || 0);

  let rawGross = 0;
  if (employee.salaryType === 'MONTHLY') {
    const unpaidAbsence = absentDays + halfDays * 0.5;
    rawGross = Math.max(0, monthlySalary - (monthlySalary / 30) * unpaidAbsence);
  } else {
    const paidDays = presentDays + halfDays * 0.5 + leaveDays + holidayDays;
    rawGross = Math.max(0, dailyWage * paidDays);
  }

  const grossSalary = round2(rawGross);
  const overtimeAmount = round2(Math.max(0, overtimeHours * overtimeRatePerHour));
  const totalEarnings = grossSalary + overtimeAmount;

  const safeAdvanceOutstanding = Math.max(0, Number(advanceOutstanding || 0));
  const desiredAdvance =
    input.advanceDeduction !== undefined
      ? Number(input.advanceDeduction)
      : Math.min(safeAdvanceOutstanding, totalEarnings);
  const advanceDeducted = round2(
    Math.min(Math.max(0, desiredAdvance), Math.max(0, totalEarnings))
  );

  const otherDeductions = round2(Math.max(0, Number(input.otherDeductions ?? 0)));
  const netPayable = round2(
    Math.max(0, totalEarnings - advanceDeducted - otherDeductions)
  );

  return {
    month,
    presentDays,
    halfDays,
    absentDays,
    leaveDays,
    holidayDays,
    overtimeHours: round2(overtimeHours),
    monthlySalary,
    dailyWage,
    grossSalary,
    overtimeAmount,
    advanceOutstanding: safeAdvanceOutstanding,
    advanceDeducted,
    otherDeductions,
    netPayable,
  };
}

export function calculateEmployeeAdvanceBalance(
  employee: Employee,
  ledger: EmployeeLedgerEntry[]
): number {
  let ledgerSum = 0;
  for (const entry of ledger) {
    if (entry.employeeId !== employee.id) continue;
    if (entry.type === 'ADVANCE' || entry.type === 'ADJUSTMENT') {
      ledgerSum += Number(entry.amount || 0);
    } else if (entry.type === 'SALARY_PAYMENT' && entry.amount < 0) {
      ledgerSum += Number(entry.amount);
    }
  }
  return round2(Math.max(0, Number(employee.openingAdvance || 0) + ledgerSum));
}
