import React, { useState, useMemo } from 'react';
import { LoanAccount } from '../../models/loan.ts';
import { db } from '../../services/db.ts';
import { rbac } from '../../services/rbac.ts';
import { useLoans, useLoanTransactions } from '../../core/store/useDataStore.ts';
import { formatDate, formatINR } from '../../core/utils/formatters.ts';
import { useBackNavigation } from '../../core/utils/backNavigation.ts';
import { ConfirmDeleteModal } from '../Common/ConfirmDeleteModal.tsx';
import { LOAN_TYPE_LABELS } from './LoanFormSheet.tsx';
import { LoanTxnSheet } from './LoanTxnSheet.tsx';

export interface LoanDetailSheetProps {
  isOpen: boolean;
  loan: LoanAccount;
  onClose: () => void;
  onEdit: (loan: LoanAccount) => void;
}

export const LoanDetailSheet: React.FC<LoanDetailSheetProps> = ({
  isOpen,
  loan: propLoan,
  onClose,
  onEdit,
}) => {
  const loans = useLoans();
  const allTxns = useLoanTransactions();

  const loan = useMemo(
    () => loans.find((l) => l.id === propLoan.id) || propLoan,
    [loans, propLoan]
  );

  const loanTxns = useMemo(
    () => allTxns.filter((t) => t.loanId === loan.id),
    [allTxns, loan.id]
  );

  const [isTxnOpen, setIsTxnOpen] = useState(false);
  const [isDeleteLoanOpen, setIsDeleteLoanOpen] = useState(false);
  const [deletingTxnId, setDeletingTxnId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const canManage = rbac.canManageLoans();

  useBackNavigation(() => {
    if (deletingTxnId !== null) {
      setDeletingTxnId(null);
      return true;
    }
    if (isDeleteLoanOpen) {
      setIsDeleteLoanOpen(false);
      return true;
    }
    if (isTxnOpen) {
      setIsTxnOpen(false);
      return true;
    }
    onClose();
    return true;
  }, isOpen && !isTxnOpen && !isDeleteLoanOpen && deletingTxnId === null, 25);

  if (!isOpen) return null;

  const totalPrincipalRepaid = loanTxns
    .filter((t) => t.type === 'EMI_PAYMENT' || t.type === 'PREPAYMENT')
    .reduce((sum, t) => sum + (t.principalPaid || 0), 0);

  const totalInterestPaid = loanTxns.reduce((sum, t) => sum + (t.interestPaid || 0), 0);

  const handleConfirmDeleteLoan = () => {
    try {
      setErrorMsg(null);
      db.deleteLoan(loan.id);
      setIsDeleteLoanOpen(false);
      onClose();
    } catch (err: any) {
      setIsDeleteLoanOpen(false);
      setErrorMsg(err?.message || 'Cannot delete loan.');
    }
  };

  const handleConfirmDeleteTxn = () => {
    if (!deletingTxnId) return;
    db.deleteLoanTransaction(deletingTxnId);
    setDeletingTxnId(null);
  };

  return (
    <>
      <div
        className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 animate-fade-in"
        onClick={onClose}
      >
        <div
          className="bg-surface-container-lowest text-on-surface w-full sm:max-w-2xl rounded-t-2xl sm:rounded-2xl border border-outline-variant/30 shadow-2xl max-h-[92dvh] flex flex-col overflow-hidden"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Header */}
          <div className="px-4 py-3.5 border-b border-outline-variant/20 flex items-center justify-between flex-shrink-0">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="font-bold text-base truncate">{loan.lenderName}</h2>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                    loan.status === 'ACTIVE'
                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                      : loan.status === 'OVERDUE'
                      ? 'bg-rose-500/15 text-rose-700 dark:text-rose-400'
                      : 'bg-slate-500/15 text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {loan.status}
                </span>
              </div>
              <p className="text-xs text-on-surface-variant truncate">
                {LOAN_TYPE_LABELS[loan.loanType]}
                {loan.accountNumber ? ` • A/C ${loan.accountNumber}` : ''}
                {loan.partyName ? ` • ${loan.partyName}` : ''}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close loan details"
              className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-surface-container-high text-on-surface-variant cursor-pointer"
            >
              <span className="material-symbols-outlined text-[20px]">close</span>
            </button>
          </div>

          {/* Body */}
          <div className="p-4 overflow-y-auto space-y-4 flex-1">
            {errorMsg && (
              <div
                role="alert"
                className="p-3 rounded-xl bg-error-container/40 border border-error/30 text-error text-xs font-semibold flex items-center gap-2"
              >
                <span className="material-symbols-outlined text-[18px]">error</span>
                <span>{errorMsg}</span>
              </div>
            )}

            {/* Summary Metrics */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="p-3 rounded-xl bg-surface-container border border-outline-variant/20">
                <div className="text-[11px] text-on-surface-variant">Sanctioned</div>
                <div className="text-sm font-bold font-mono mt-0.5">
                  {formatINR(loan.sanctionAmount)}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-surface-container border border-outline-variant/20">
                <div className="text-[11px] text-on-surface-variant">Outstanding</div>
                <div className="text-sm font-bold font-mono text-amber-600 mt-0.5">
                  {formatINR(loan.currentPrincipalOutstanding)}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-surface-container border border-outline-variant/20">
                <div className="text-[11px] text-on-surface-variant">Principal Repaid</div>
                <div className="text-sm font-bold font-mono text-emerald-600 mt-0.5">
                  {formatINR(totalPrincipalRepaid)}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-surface-container border border-outline-variant/20">
                <div className="text-[11px] text-on-surface-variant">Interest Paid</div>
                <div className="text-sm font-bold font-mono mt-0.5">
                  {formatINR(totalInterestPaid)}
                </div>
              </div>
            </div>

            <div className="text-xs text-on-surface-variant flex flex-wrap gap-x-4 gap-y-1">
              <span>Disbursed: {formatDate(loan.disbursedDate)}</span>
              <span>Rate: {loan.interestRateAnnual}% p.a.</span>
              <span>Tenor: {loan.tenorMonths} mo</span>
              {loan.emiAmount ? <span>EMI: {formatINR(loan.emiAmount)}</span> : null}
            </div>

            {/* Actions */}
            {canManage && (
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setIsTxnOpen(true)}
                  className="px-3.5 py-2 rounded-xl bg-primary text-on-primary text-xs font-bold hover:opacity-95 cursor-pointer flex items-center gap-1.5"
                >
                  <span className="material-symbols-outlined text-[16px]">add_card</span>
                  Record Transaction
                </button>
                <button
                  type="button"
                  onClick={() => onEdit(loan)}
                  className="px-3 py-2 rounded-xl border border-outline-variant/40 text-xs font-semibold hover:bg-surface-container cursor-pointer flex items-center gap-1.5"
                >
                  <span className="material-symbols-outlined text-[16px]">edit</span>
                  Edit
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setErrorMsg(null);
                    setIsDeleteLoanOpen(true);
                  }}
                  className="px-3 py-2 rounded-xl bg-error-container/30 text-error text-xs font-bold hover:bg-error-container/50 cursor-pointer flex items-center gap-1"
                >
                  <span className="material-symbols-outlined text-[16px]">delete</span>
                  Delete
                </button>
              </div>
            )}

            {/* Repayment Ledger */}
            <div className="space-y-2">
              <h3 className="font-bold text-sm">Repayment Ledger ({loanTxns.length})</h3>
              {loanTxns.length === 0 ? (
                <p className="text-xs text-on-surface-variant">
                  No transactions recorded yet.
                </p>
              ) : (
                <div className="space-y-1.5">
                  {loanTxns.map((txn) => (
                    <div
                      key={txn.id}
                      className="p-3 rounded-xl bg-surface-container border border-outline-variant/20 flex items-center justify-between gap-3 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-bold flex items-center gap-2">
                          <span>{txn.type.replace('_', ' ')}</span>
                          <span className="text-[10px] font-normal text-on-surface-variant">
                            {formatDate(txn.date)} • {txn.paymentMode}
                          </span>
                        </div>
                        <div className="text-[11px] text-on-surface-variant">
                          Principal {formatINR(txn.principalPaid)} • Interest{' '}
                          {formatINR(txn.interestPaid)}
                          {txn.chargesPaid ? ` • Charges ${formatINR(txn.chargesPaid)}` : ''}
                        </div>
                        {txn.referenceNo && (
                          <div className="text-[10px] text-on-surface-variant">
                            Ref: {txn.referenceNo}
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <div className="font-mono font-bold text-sm">
                          {formatINR(txn.totalAmount)}
                        </div>
                        {canManage && (
                          <button
                            type="button"
                            onClick={() => setDeletingTxnId(txn.id)}
                            aria-label={`Delete transaction ${txn.id}`}
                            className="w-7 h-7 rounded-lg flex items-center justify-center text-rose-600 hover:bg-rose-500/15 cursor-pointer"
                          >
                            <span className="material-symbols-outlined text-[16px]">delete</span>
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      <LoanTxnSheet
        isOpen={isTxnOpen}
        loan={loan}
        onClose={() => setIsTxnOpen(false)}
      />

      <ConfirmDeleteModal
        isOpen={isDeleteLoanOpen}
        title="Delete Loan?"
        description="Loans with recorded transactions cannot be deleted until their transactions are removed."
        recordName={loan.lenderName}
        onConfirm={handleConfirmDeleteLoan}
        onClose={() => setIsDeleteLoanOpen(false)}
      />

      <ConfirmDeleteModal
        isOpen={deletingTxnId !== null}
        title="Delete Transaction?"
        description="This will remove the transaction and recalculate the loan's outstanding principal."
        onConfirm={handleConfirmDeleteTxn}
        onClose={() => setDeletingTxnId(null)}
      />
    </>
  );
};
