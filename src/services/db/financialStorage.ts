import { Voucher } from '../../core/accounting/voucherTypes.ts';
import { Expense } from '../../models/expense.ts';
import { BankAccount, CashBankTransaction } from '../../models/bankAccount.ts';
import { LoanAccount, LoanTransaction } from '../../models/loan.ts';
import { pouch } from '../pouchdb.ts';
import { auditTrail } from '../auditTrail.ts';
import { redactAuditSnapshot } from '../../core/utils/auditRedaction.ts';
import { STORAGE_KEYS, DEFAULT_BANK_ACCOUNTS, DEFAULT_CASH_BANK_TXNS, EMPTY_BANK_ACCOUNTS } from './storageEngine.ts';
import { ItemStorage } from './itemStorage.ts';
import { attachPaiseFields } from '../../core/accounting/paisePersistence.ts';
import { todayLocalISODate } from '../../core/utils/localDate.ts';
import { findBankAccountDeleteBlock, EntityReferencedError } from '../../core/accounting/referenceGuards.ts';
import type { Invoice } from '../../models/invoice.ts';
import type { PurchaseBill } from '../../models/purchase.ts';
import type { SalaryPayment } from '../../models/employee.ts';

/**
 * Financial Accounting domain storage.
 * Handles vouchers (Receipt, Payment, Journal), expenses, bank/cash registers,
 * contra transfers, and business loans.
 */
export class FinancialStorage extends ItemStorage {
  // Vouchers
  getVouchers(): Voucher[] {
    return this.get<Voucher[]>(STORAGE_KEYS.VOUCHERS, []);
  }

  saveVoucher(voucher: Voucher): void {
    voucher = attachPaiseFields(voucher, 'voucher');
    const list = [...this.getVouchers()];
    const idx = list.findIndex((v) => v.id === voucher.id);
    const prevVoucher = idx >= 0 ? list[idx] : null;

    if (idx >= 0 && prevVoucher) {
      // Guard: Never allow an existing reversed or cancelled voucher to be overwritten with an active state
      if ((prevVoucher.isReversed || prevVoucher.isCancelled) && !voucher.isReversed && !voucher.isCancelled) {
        console.warn(
          `[saveVoucher] Blocked attempt to overwrite reversed/cancelled voucher #${prevVoucher.voucherNumber} (${prevVoucher.id}) with active voucher.`
        );
        return;
      }
      list[idx] = voucher;
    } else {
      list.unshift(voucher);
    }
    this.removeTombstone('voucher', voucher.id);
    this.set(STORAGE_KEYS.VOUCHERS, list);
    this.backgroundPouchPut('voucher', voucher);
    this.broadcastChange('voucher', 'save', voucher.id, voucher);

    // MCA Audit Trail Hook
    const auditUser = this.getAuditUser();
    const isPaymentOrReceipt = voucher.voucherType === 'PAYMENT' || voucher.voucherType === 'RECEIPT';
    const actionType = isPaymentOrReceipt ? 'PAYMENT_RECORD' : 'VOUCHER_CREATE';
    const documentType = isPaymentOrReceipt ? 'PAYMENT' : 'VOUCHER';
    const typeLabel = voucher.voucherType === 'PAYMENT' ? 'Payment Out' : voucher.voucherType === 'RECEIPT' ? 'Payment Receipt' : 'Voucher';
    const summary = `${typeLabel} #${voucher.voucherNumber} (₹${(voucher.totalAmount || 0).toFixed(2)})${voucher.narration ? ': ' + voucher.narration : ''}`;

    auditTrail
      .logEvent({
        userId: auditUser.userId,
        userName: auditUser.userName,
        userRole: auditUser.userRole,
        actionType,
        documentId: voucher.id,
        documentType,
        previousSnapshot: prevVoucher ? JSON.parse(JSON.stringify(prevVoucher)) : undefined,
        newSnapshot: JSON.parse(JSON.stringify(voucher)),
        summary,
      })
      .catch((err) => console.error('Audit log failed for saveVoucher:', err));

    const partyIdsToRecalc = new Set<string>();
    const allParties = this.getParties();
    const findPartyId = (accountId: string, accountName?: string) => {
      const match = allParties.find(
        (p) => p.id === accountId || (accountName && p.name.trim().toLowerCase() === accountName.trim().toLowerCase())
      );
      return match?.id;
    };
    voucher.entries.forEach((e) => {
      const pid = findPartyId(e.accountId, e.accountName);
      if (pid) partyIdsToRecalc.add(pid);
    });
    if (prevVoucher) {
      prevVoucher.entries.forEach((e) => {
        const pid = findPartyId(e.accountId, e.accountName);
        if (pid) partyIdsToRecalc.add(pid);
      });
    }
    partyIdsToRecalc.forEach((pid) => this.recalculatePartyBalance(pid));

    this.notifyListeners();
  }

  deleteVoucher(id: string): void {
    const prevVoucher = this.getVouchers().find((v) => v.id === id);
    const list = this.getVouchers().filter((v) => v.id !== id);
    this.recordTombstone('voucher', id);
    this.set(STORAGE_KEYS.VOUCHERS, list);
    this.backgroundPouchDelete('voucher', id);
    this.broadcastChange('voucher', 'delete', id);

    // MCA Audit Trail Hook
    const auditUser = this.getAuditUser();
    const isPaymentOrReceipt = prevVoucher?.voucherType === 'PAYMENT' || prevVoucher?.voucherType === 'RECEIPT';
    const actionType = 'VOUCHER_DELETE';
    const documentType = isPaymentOrReceipt ? 'PAYMENT' : 'VOUCHER';
    const summary = `Deleted voucher #${prevVoucher?.voucherNumber || id} (${prevVoucher?.voucherType || 'VOUCHER'})`;

    auditTrail
      .logEvent({
        userId: auditUser.userId,
        userName: auditUser.userName,
        userRole: auditUser.userRole,
        actionType,
        documentId: id,
        documentType,
        previousSnapshot: prevVoucher ? JSON.parse(JSON.stringify(prevVoucher)) : { id },
        newSnapshot: undefined,
        summary,
      })
      .catch((err) => console.error('Audit log failed for deleteVoucher:', err));

    if (prevVoucher) {
      const partyIdsToRecalc = new Set<string>();
      const allParties = this.getParties();
      prevVoucher.entries.forEach((e) => {
        const p = allParties.find(
          (pty) => pty.id === e.accountId || (e.accountName && pty.name.trim().toLowerCase() === e.accountName.trim().toLowerCase())
        );
        if (p) partyIdsToRecalc.add(p.id);
      });
      partyIdsToRecalc.forEach((pid) => this.recalculatePartyBalance(pid));
    }

    this.notifyListeners();
  }

  // Expenses
  getExpenses(): Expense[] {
    return this.get<Expense[]>(STORAGE_KEYS.EXPENSES, []);
  }

  saveExpense(expense: Expense): void {
    expense = attachPaiseFields(expense, 'expense');
    const list = [...this.getExpenses()];
    const idx = list.findIndex((e) => e.id === expense.id);
    const prev = idx >= 0 ? JSON.parse(JSON.stringify(list[idx])) : undefined;
    if (idx >= 0) {
      list[idx] = expense;
    } else {
      list.unshift(expense);
    }
    this.removeTombstone('expense', expense.id);
    this.set(STORAGE_KEYS.EXPENSES, list);
    this.backgroundPouchPut('expense', expense);
    this.broadcastChange('expense', 'save', expense.id, expense);

    const auditUser = this.getAuditUser();
    auditTrail
      .logEvent({
        userId: auditUser.userId,
        userName: auditUser.userName,
        userRole: auditUser.userRole,
        actionType: prev ? 'EXPENSE_UPDATE' : 'EXPENSE_CREATE',
        documentId: expense.id,
        documentType: 'EXPENSE',
        previousSnapshot: redactAuditSnapshot(prev),
        newSnapshot: redactAuditSnapshot(JSON.parse(JSON.stringify(expense))),
        summary: `${prev ? 'Updated' : 'Recorded'} expense "${expense.title}" ₹${Number(expense.amount || 0).toLocaleString('en-IN')}`,
      })
      .catch((err) => console.error('Audit log failed for saveExpense:', err));

    this.notifyListeners();
  }

  deleteExpense(id: string): void {
    const prev = this.getExpenses().find((e) => e.id === id);
    const prevCopy = prev ? JSON.parse(JSON.stringify(prev)) : undefined;
    const list = this.getExpenses().filter((e) => e.id !== id);
    this.recordTombstone('expense', id);
    this.set(STORAGE_KEYS.EXPENSES, list);
    this.backgroundPouchDelete('expense', id);
    this.broadcastChange('expense', 'delete', id);

    const auditUser = this.getAuditUser();
    auditTrail
      .logEvent({
        userId: auditUser.userId,
        userName: auditUser.userName,
        userRole: auditUser.userRole,
        actionType: 'EXPENSE_DELETE',
        documentId: id,
        documentType: 'EXPENSE',
        previousSnapshot: prevCopy ? redactAuditSnapshot(prevCopy) : { id },
        newSnapshot: undefined,
        summary: `Deleted expense "${prev?.title || id}"`,
      })
      .catch((err) => console.error('Audit log failed for deleteExpense:', err));

    this.notifyListeners();
  }

  // Bank Accounts
  getBankAccounts(): BankAccount[] {
    const list = this.get<BankAccount[]>(STORAGE_KEYS.BANK_ACCOUNTS, EMPTY_BANK_ACCOUNTS);
    if (list && list.length > 0) return list;
    return this.shouldSeedDefaultBankAccounts() ? DEFAULT_BANK_ACCOUNTS : EMPTY_BANK_ACCOUNTS;
  }

  saveBankAccount(account: BankAccount): void {
    account = attachPaiseFields(account, 'bankAccount');
    const now = new Date().toISOString();
    const list = [...this.getBankAccounts()];
    const idx = list.findIndex((b) => b.id === account.id);
    const prev = idx >= 0 ? list[idx] : undefined;
    const prevCopy = prev ? JSON.parse(JSON.stringify(prev)) : undefined;

    const normalized: BankAccount = {
      ...account,
      accountName: account.accountName?.trim() || prev?.accountName || '',
      bankName: account.bankName?.trim() || undefined,
      accountNumber: account.accountNumber?.trim() || undefined,
      ifscCode: account.ifscCode?.trim().toUpperCase() || undefined,
      branchName: account.branchName?.trim() || undefined,
      upiId: account.upiId?.trim() || undefined,
      openingBalanceDate: account.openingBalanceDate || prev?.openingBalanceDate || todayLocalISODate(),
      createdAt: prev?.createdAt || account.createdAt || now,
      updatedAt: now,
    };

    // Only one primary/default bank account may exist at a time.
    const baseList = idx >= 0 ? list : [...list, normalized];
    const nextList = baseList.map((b) =>
      b.id === normalized.id ? normalized : normalized.isDefault ? { ...b, isDefault: false } : b
    );

    this.removeTombstone('bank_account', normalized.id);
    this.set(STORAGE_KEYS.BANK_ACCOUNTS, nextList);
    this.backgroundPouchPut('bank_account', normalized);
    this.broadcastChange('bank_account', 'save', normalized.id, normalized);

    const auditUser = this.getAuditUser();
    auditTrail
      .logEvent({
        userId: auditUser.userId,
        userName: auditUser.userName,
        userRole: auditUser.userRole,
        actionType: prevCopy ? 'BANK_ACCOUNT_UPDATE' : 'BANK_ACCOUNT_CREATE',
        documentId: normalized.id,
        documentType: 'BANK_ACCOUNT',
        previousSnapshot: redactAuditSnapshot(prevCopy),
        newSnapshot: redactAuditSnapshot(JSON.parse(JSON.stringify(normalized))),
        summary: `${prevCopy ? 'Updated' : 'Created'} bank account "${normalized.accountName || normalized.id}"`,
      })
      .catch((err) => console.error('Audit log failed for saveBankAccount:', err));

    this.notifyListeners();
  }

  deleteBankAccount(id: string): void {
    if (id === 'ACC_CASH') return; // Cannot delete cash register
    const existing = this.getBankAccounts().find((b) => b.id === id);
    const block = findBankAccountDeleteBlock(existing || { id, accountName: id }, {
      cashBankTxns: this.getCashBankTransactions(),
      expenses: this.getExpenses(),
      purchases: this.get<PurchaseBill[]>(STORAGE_KEYS.PURCHASES, []),
      invoices: this.get<Invoice[]>(STORAGE_KEYS.INVOICES, []),
      vouchers: this.getVouchers(),
      loans: this.getLoans(),
      loanTransactions: this.getLoanTransactions(),
      salaryPayments: this.get<SalaryPayment[]>(STORAGE_KEYS.SALARY_PAYMENTS, []),
    });
    if (block) {
      throw new EntityReferencedError('bank_account', id, block);
    }
    const existingCopy = existing ? JSON.parse(JSON.stringify(existing)) : undefined;
    const list = this.getBankAccounts().filter((b) => b.id !== id);
    this.recordTombstone('bank_account', id);
    this.set(STORAGE_KEYS.BANK_ACCOUNTS, list);
    this.backgroundPouchDelete('bank_account', id);
    this.broadcastChange('bank_account', 'delete', id);

    const auditUser = this.getAuditUser();
    auditTrail
      .logEvent({
        userId: auditUser.userId,
        userName: auditUser.userName,
        userRole: auditUser.userRole,
        actionType: 'BANK_ACCOUNT_DELETE',
        documentId: id,
        documentType: 'BANK_ACCOUNT',
        previousSnapshot: existingCopy ? redactAuditSnapshot(existingCopy) : { id },
        newSnapshot: undefined,
        summary: `Deleted bank account "${existing?.accountName || id}"`,
      })
      .catch((err) => console.error('Audit log failed for deleteBankAccount:', err));

    this.notifyListeners();
  }

  // Cash & Bank Transactions (Contra & Direct Transfers)
  getCashBankTransactions(): CashBankTransaction[] {
    return this.get<CashBankTransaction[]>(STORAGE_KEYS.CASH_BANK_TXNS, DEFAULT_CASH_BANK_TXNS);
  }

  saveCashBankTransaction(txn: CashBankTransaction): void {
    txn = attachPaiseFields(txn, 'cashBankTxn');
    const list = [...this.getCashBankTransactions()];
    const idx = list.findIndex((t) => t.id === txn.id);
    const prev = idx >= 0 ? JSON.parse(JSON.stringify(list[idx])) : undefined;
    if (idx >= 0) {
      list[idx] = txn;
    } else {
      list.unshift(txn);
    }
    this.removeTombstone('cash_bank_txn', txn.id);
    this.set(STORAGE_KEYS.CASH_BANK_TXNS, list);
    this.backgroundPouchPut('cash_bank_txn', txn);
    this.broadcastChange('cash_bank_txn', 'save', txn.id, txn);

    const auditUser = this.getAuditUser();
    auditTrail
      .logEvent({
        userId: auditUser.userId,
        userName: auditUser.userName,
        userRole: auditUser.userRole,
        actionType: prev ? 'CASH_BANK_TXN_UPDATE' : 'CASH_BANK_TXN_CREATE',
        documentId: txn.id,
        documentType: 'CASH_BANK_TXN',
        previousSnapshot: redactAuditSnapshot(prev),
        newSnapshot: redactAuditSnapshot(JSON.parse(JSON.stringify(txn))),
        summary: `${prev ? 'Updated' : 'Recorded'} ${(txn.type || 'transaction').toLowerCase()} ₹${Number(txn.amount || 0).toLocaleString('en-IN')}`,
      })
      .catch((err) => console.error('Audit log failed for saveCashBankTransaction:', err));

    this.notifyListeners();
  }

  deleteCashBankTransaction(id: string): void {
    const prev = this.getCashBankTransactions().find((t) => t.id === id);
    const prevCopy = prev ? JSON.parse(JSON.stringify(prev)) : undefined;
    const list = this.getCashBankTransactions().filter((t) => t.id !== id);
    this.recordTombstone('cash_bank_txn', id);
    this.set(STORAGE_KEYS.CASH_BANK_TXNS, list);
    this.backgroundPouchDelete('cash_bank_txn', id);
    this.broadcastChange('cash_bank_txn', 'delete', id);

    const auditUser = this.getAuditUser();
    auditTrail
      .logEvent({
        userId: auditUser.userId,
        userName: auditUser.userName,
        userRole: auditUser.userRole,
        actionType: 'CASH_BANK_TXN_DELETE',
        documentId: id,
        documentType: 'CASH_BANK_TXN',
        previousSnapshot: prevCopy ? redactAuditSnapshot(prevCopy) : { id },
        newSnapshot: undefined,
        summary: `Deleted cash/bank transaction "${prev?.txnNumber || id}"`,
      })
      .catch((err) => console.error('Audit log failed for deleteCashBankTransaction:', err));

    this.notifyListeners();
  }

  // Loans & Borrowings
  getLoans(): LoanAccount[] {
    return this.get<LoanAccount[]>(STORAGE_KEYS.LOANS, []) || [];
  }

  saveLoan(loan: LoanAccount): void {
    const now = new Date().toISOString();
    const list = [...this.getLoans()];
    const idx = list.findIndex((l) => l.id === loan.id);
    const prev = idx >= 0 ? list[idx] : undefined;

    let normalized: LoanAccount = {
      ...loan,
      lenderName: loan.lenderName.trim(),
      accountNumber: loan.accountNumber?.trim() || undefined,
      createdAt: prev?.createdAt || loan.createdAt || now,
      updatedAt: now,
    };
    normalized = attachPaiseFields(normalized, 'loan');

    if (idx >= 0) {
      list[idx] = normalized;
    } else {
      list.unshift(normalized);
    }

    this.removeTombstone('loan', normalized.id);
    this.set(STORAGE_KEYS.LOANS, list);
    this.backgroundPouchPut('loan', normalized);
    this.broadcastChange('loan', 'save', normalized.id, normalized);

    const auditUser = this.getAuditUser();
    auditTrail
      .logEvent({
        userId: auditUser.userId,
        userName: auditUser.userName,
        userRole: auditUser.userRole,
        actionType: prev ? 'LOAN_UPDATE' : 'LOAN_CREATE',
        documentId: normalized.id,
        documentType: 'LOAN',
        previousSnapshot: prev ? JSON.parse(JSON.stringify(prev)) : undefined,
        newSnapshot: JSON.parse(JSON.stringify(normalized)),
        summary: `${prev ? 'Updated' : 'Created'} loan/advance ${normalized.lenderName}`,
      })
      .catch((err) => console.error('Audit log failed for saveLoan:', err));

    this.notifyListeners();
  }

  deleteLoan(id: string): void {
    const existingTxns = this.getLoanTransactions(id);
    if (existingTxns.length > 0) {
      throw new Error('Cannot delete loan with recorded transactions. Delete transactions first or mark closed.');
    }

    const prevLoan = this.getLoans().find((l) => l.id === id);
    const list = this.getLoans().filter((l) => l.id !== id);
    this.recordTombstone('loan', id);
    this.set(STORAGE_KEYS.LOANS, list);
    this.backgroundPouchDelete('loan', id);
    this.broadcastChange('loan', 'delete', id);

    const auditUser = this.getAuditUser();
    auditTrail
      .logEvent({
        userId: auditUser.userId,
        userName: auditUser.userName,
        userRole: auditUser.userRole,
        actionType: 'LOAN_DELETE',
        documentId: id,
        documentType: 'LOAN',
        previousSnapshot: prevLoan ? JSON.parse(JSON.stringify(prevLoan)) : { id },
        newSnapshot: undefined,
        summary: `Deleted loan/advance ${prevLoan?.lenderName || id}`,
      })
      .catch((err) => console.error('Audit log failed for deleteLoan:', err));

    this.notifyListeners();
  }

  getLoanTransactions(loanId?: string): LoanTransaction[] {
    const list = this.get<LoanTransaction[]>(STORAGE_KEYS.LOAN_TXNS, []) || [];
    if (loanId) {
      return list.filter((t) => t.loanId === loanId);
    }
    return list;
  }

  private recalculateLoanOutstanding(loanId: string): void {
    const loans = [...this.getLoans()];
    const loanIdx = loans.findIndex((l) => l.id === loanId);
    if (loanIdx < 0) return;

    const loan = loans[loanIdx];
    const txns = this.getLoanTransactions(loanId);

    let outstanding = Number(loan.sanctionAmount || 0);
    for (const txn of txns) {
      if (txn.type === 'DISBURSEMENT') {
        outstanding += Number(txn.principalPaid || 0);
      } else if (txn.type === 'EMI_PAYMENT' || txn.type === 'PREPAYMENT') {
        outstanding -= Number(txn.principalPaid || 0);
      }
    }

    const clamped = Math.max(0, Math.round(outstanding * 100) / 100);
    const updatedLoan = attachPaiseFields(
      {
        ...loan,
        currentPrincipalOutstanding: clamped,
        updatedAt: new Date().toISOString(),
      },
      'loan'
    );

    loans[loanIdx] = updatedLoan;
    this.set(STORAGE_KEYS.LOANS, loans);
    this.backgroundPouchPut('loan', updatedLoan);
    this.broadcastChange('loan', 'save', updatedLoan.id, updatedLoan);
  }

  saveLoanTransaction(txn: LoanTransaction): void {
    const now = new Date().toISOString();
    const list = [...this.getLoanTransactions()];
    const idx = list.findIndex((t) => t.id === txn.id);
    const prev = idx >= 0 ? list[idx] : undefined;

    let normalized: LoanTransaction = {
      ...txn,
      createdAt: prev?.createdAt || txn.createdAt || now,
    };
    normalized = attachPaiseFields(normalized, 'loanTxn');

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

    this.removeTombstone('loan_txn', normalized.id);
    this.set(STORAGE_KEYS.LOAN_TXNS, list);
    this.backgroundPouchPut('loan_txn', normalized);
    this.broadcastChange('loan_txn', 'save', normalized.id, normalized);

    this.recalculateLoanOutstanding(normalized.loanId);

    const auditUser = this.getAuditUser();
    auditTrail
      .logEvent({
        userId: auditUser.userId,
        userName: auditUser.userName,
        userRole: auditUser.userRole,
        actionType: prev ? 'LOAN_TXN_UPDATE' : 'LOAN_TXN_CREATE',
        documentId: normalized.id,
        documentType: 'LOAN_TXN',
        previousSnapshot: prev ? JSON.parse(JSON.stringify(prev)) : undefined,
        newSnapshot: JSON.parse(JSON.stringify(normalized)),
        summary: `${prev ? 'Updated' : 'Recorded'} ${normalized.type} ₹${normalized.totalAmount} for loan ${normalized.loanId}`,
      })
      .catch((err) => console.error('Audit log failed for saveLoanTransaction:', err));

    this.notifyListeners();
  }

  deleteLoanTransaction(id: string): void {
    const prevTxn = this.getLoanTransactions().find((t) => t.id === id);
    const list = this.getLoanTransactions().filter((t) => t.id !== id);
    this.recordTombstone('loan_txn', id);
    this.set(STORAGE_KEYS.LOAN_TXNS, list);
    this.backgroundPouchDelete('loan_txn', id);
    this.broadcastChange('loan_txn', 'delete', id);

    if (prevTxn) {
      this.recalculateLoanOutstanding(prevTxn.loanId);
    }

    const auditUser = this.getAuditUser();
    auditTrail
      .logEvent({
        userId: auditUser.userId,
        userName: auditUser.userName,
        userRole: auditUser.userRole,
        actionType: 'LOAN_TXN_DELETE',
        documentId: id,
        documentType: 'LOAN_TXN',
        previousSnapshot: prevTxn ? JSON.parse(JSON.stringify(prevTxn)) : { id },
        newSnapshot: undefined,
        summary: `Deleted loan transaction ${id}`,
      })
      .catch((err) => console.error('Audit log failed for deleteLoanTransaction:', err));

    this.notifyListeners();
  }
}
