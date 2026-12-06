import React, { useState, useMemo } from 'react';
import { LoanAccount, LoanStatus } from '../../models/loan.ts';
import { useLoans, useLoanTransactions } from '../../core/store/useDataStore.ts';
import { formatINR } from '../../core/utils/formatters.ts';
import { LoanFormSheet, LOAN_TYPE_LABELS } from './LoanFormSheet.tsx';
import { LoanDetailSheet } from './LoanDetailSheet.tsx';

type StatusFilter = 'ALL' | LoanStatus;
type CategoryFilter = 'ALL' | 'BORROWINGS' | 'ADVANCE_GIVEN' | 'ADVANCE_TAKEN';

export const LoansView: React.FC = React.memo(() => {
  const loans = useLoans();
  const transactions = useLoanTransactions();

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [typeFilter, setTypeFilter] = useState<CategoryFilter>('ALL');
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingLoan, setEditingLoan] = useState<LoanAccount | null>(null);
  const [selectedLoan, setSelectedLoan] = useState<LoanAccount | null>(null);

  const activeCount = useMemo(
    () => loans.filter((l) => l.status !== 'CLOSED').length,
    [loans]
  );

  const totalOutstanding = useMemo(
    () =>
      loans
        .filter((l) => l.status !== 'CLOSED')
        .reduce((sum, l) => sum + (l.currentPrincipalOutstanding || 0), 0),
    [loans]
  );

  const totalPrincipalRepaid = useMemo(
    () =>
      transactions
        .filter((t) => t.type === 'EMI_PAYMENT' || t.type === 'PREPAYMENT')
        .reduce((sum, t) => sum + (t.principalPaid || 0), 0),
    [transactions]
  );

  const totalInterestPaid = useMemo(
    () => transactions.reduce((sum, t) => sum + (t.interestPaid || 0), 0),
    [transactions]
  );

  const filteredLoans = useMemo(() => {
    const tokens = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return loans.filter((l) => {
      if (statusFilter !== 'ALL' && l.status !== statusFilter) return false;
      if (typeFilter === 'ADVANCE_GIVEN' && l.loanType !== 'ADVANCE_GIVEN') return false;
      if (typeFilter === 'ADVANCE_TAKEN' && l.loanType !== 'ADVANCE_TAKEN') return false;
      if (
        typeFilter === 'BORROWINGS' &&
        (l.loanType === 'ADVANCE_GIVEN' || l.loanType === 'ADVANCE_TAKEN')
      ) {
        return false;
      }
      if (tokens.length === 0) return true;
      const haystack = [
        l.lenderName,
        l.accountNumber || '',
        l.partyName || '',
        LOAN_TYPE_LABELS[l.loanType] || l.loanType,
      ]
        .join(' ')
        .toLowerCase();
      return tokens.every((tok) => haystack.includes(tok));
    });
  }, [loans, statusFilter, typeFilter, search]);

  return (
    <div className="p-2 sm:p-4 max-w-6xl mx-auto space-y-3 pb-28 sm:pb-8">
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div>
          <h1 className="text-lg sm:text-xl font-extrabold tracking-tight text-on-surface">
            Loans &amp; Advances
          </h1>
          <p className="text-xs text-on-surface-variant">
            Track borrowings, EMIs, interest &amp; advances given or taken
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setEditingLoan(null);
            setIsFormOpen(true);
          }}
          className="px-3.5 py-2 rounded-xl bg-primary text-on-primary text-xs sm:text-sm font-bold shadow-xs hover:opacity-95 cursor-pointer flex items-center gap-1.5"
        >
          <span className="material-symbols-outlined text-[18px]">add</span>
          Add Loan
        </button>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
        <div className="p-3.5 rounded-2xl bg-surface-container-lowest border border-outline-variant/25 shadow-2xs">
          <div className="text-[11px] font-semibold text-on-surface-variant uppercase tracking-wider">
            Active Accounts
          </div>
          <div className="text-xl font-black font-mono mt-1 text-on-surface">
            {activeCount}
          </div>
        </div>
        <div className="p-3.5 rounded-2xl bg-surface-container-lowest border border-outline-variant/25 shadow-2xs">
          <div className="text-[11px] font-semibold text-on-surface-variant uppercase tracking-wider">
            Total Outstanding
          </div>
          <div className="text-xl font-black font-mono mt-1 text-amber-600">
            {formatINR(totalOutstanding)}
          </div>
        </div>
        <div className="p-3.5 rounded-2xl bg-surface-container-lowest border border-outline-variant/25 shadow-2xs">
          <div className="text-[11px] font-semibold text-on-surface-variant uppercase tracking-wider">
            Principal Repaid
          </div>
          <div className="text-xl font-black font-mono mt-1 text-emerald-600">
            {formatINR(totalPrincipalRepaid)}
          </div>
        </div>
        <div className="p-3.5 rounded-2xl bg-surface-container-lowest border border-outline-variant/25 shadow-2xs">
          <div className="text-[11px] font-semibold text-on-surface-variant uppercase tracking-wider">
            Interest Paid
          </div>
          <div className="text-xl font-black font-mono mt-1 text-on-surface">
            {formatINR(totalInterestPaid)}
          </div>
        </div>
      </div>

      {/* Sticky Search & Filters */}
      <div className="sticky top-0 z-20 bg-surface/95 backdrop-blur-sm py-2 space-y-2">
        <div className="relative">
          <span className="material-symbols-outlined text-[18px] text-on-surface-variant absolute left-3 top-1/2 -translate-y-1/2">
            search
          </span>
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by lender, account no, party..."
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

        <div className="flex flex-wrap items-center gap-1.5">
          {(['ALL', 'ACTIVE', 'OVERDUE', 'CLOSED'] as StatusFilter[]).map((st) => (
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
              {st === 'ALL' ? 'All Status' : st.charAt(0) + st.slice(1).toLowerCase()}
            </button>
          ))}

          <span className="mx-1 text-outline-variant">|</span>

          {(
            [
              { id: 'ALL', label: 'All Types' },
              { id: 'BORROWINGS', label: 'Borrowings' },
              { id: 'ADVANCE_GIVEN', label: 'Advances Given' },
              { id: 'ADVANCE_TAKEN', label: 'Advances Taken' },
            ] as Array<{ id: CategoryFilter; label: string }>
          ).map((tf) => (
            <button
              key={tf.id}
              type="button"
              onClick={() => setTypeFilter(tf.id)}
              className={`px-3 py-1 rounded-full text-xs font-bold cursor-pointer transition-colors ${
                typeFilter === tf.id
                  ? 'bg-secondary text-on-secondary'
                  : 'bg-surface-container text-on-surface-variant hover:bg-surface-container-high'
              }`}
            >
              {tf.label}
            </button>
          ))}
        </div>
      </div>

      {/* Loan Cards */}
      {filteredLoans.length === 0 ? (
        <div className="p-8 rounded-2xl bg-surface-container-lowest border border-outline-variant/25 text-center space-y-2">
          <span className="material-symbols-outlined text-[36px] text-on-surface-variant/60">
            account_balance_wallet
          </span>
          <div className="font-bold text-sm text-on-surface">No loans or advances found</div>
          <p className="text-xs text-on-surface-variant">
            {loans.length === 0
              ? 'Add a loan or advance to track principal, EMIs, and interest.'
              : 'Try adjusting your search or filter selection.'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          {filteredLoans.map((loan) => (
            <button
              key={loan.id}
              type="button"
              onClick={() => setSelectedLoan(loan)}
              className="w-full text-left p-3.5 rounded-2xl bg-surface-container-lowest border border-outline-variant/25 hover:border-primary/40 shadow-2xs transition-all cursor-pointer flex items-center justify-between gap-3"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-2">
                  <span className="font-bold text-sm text-on-surface truncate">
                    {loan.lenderName}
                  </span>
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
                <div className="text-xs text-on-surface-variant truncate">
                  {LOAN_TYPE_LABELS[loan.loanType]}
                  {loan.interestRateAnnual ? ` • ${loan.interestRateAnnual}% p.a.` : ''}
                  {loan.emiAmount ? ` • EMI ${formatINR(loan.emiAmount)}` : ''}
                </div>
              </div>

              <div className="text-right shrink-0">
                <div className="font-mono font-bold text-sm text-amber-600">
                  {formatINR(loan.currentPrincipalOutstanding)}
                </div>
                <div className="text-[10px] text-on-surface-variant font-semibold uppercase">
                  Outstanding
                </div>
              </div>
            </button>
          ))}
        </div>
      )}

      <LoanFormSheet
        isOpen={isFormOpen}
        loan={editingLoan}
        onClose={() => {
          setIsFormOpen(false);
          setEditingLoan(null);
        }}
      />

      {selectedLoan && (
        <LoanDetailSheet
          isOpen={Boolean(selectedLoan)}
          loan={selectedLoan}
          onClose={() => setSelectedLoan(null)}
          onEdit={(l) => {
            setSelectedLoan(null);
            setEditingLoan(l);
            setIsFormOpen(true);
          }}
        />
      )}
    </div>
  );
});
