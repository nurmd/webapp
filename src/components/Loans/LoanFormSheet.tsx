import React, { useState, useEffect } from 'react';
import { LoanAccount, LoanStatus, LoanType } from '../../models/loan.ts';
import { db } from '../../services/db.ts';
import { useParties } from '../../core/store/useDataStore.ts';
import { notifyDocumentSaved } from '../../services/saveConfirmation.ts';
import { useBackNavigation } from '../../core/utils/backNavigation.ts';
import { todayLocalISODate } from '../../core/utils/localDate.ts';

export const LOAN_TYPE_LABELS: Record<LoanType, string> = {
  TERM_LOAN: 'Term Loan',
  WORKING_CAPITAL: 'Working Capital / CC / OD',
  VEHICLE_LOAN: 'Vehicle Loan',
  EQUIPMENT_LOAN: 'Equipment Loan',
  PERSONAL_LOAN: 'Personal Loan',
  DIRECTOR_LOAN: 'Director / Promoter Loan',
  OTHER_BORROWING: 'Other Borrowing',
  ADVANCE_GIVEN: 'Advance Given',
  ADVANCE_TAKEN: 'Advance Taken',
};

export interface LoanFormSheetProps {
  isOpen: boolean;
  loan?: LoanAccount | null;
  onClose: () => void;
  onSaved?: (loan: LoanAccount) => void;
}

export const LoanFormSheet: React.FC<LoanFormSheetProps> = ({
  isOpen,
  loan,
  onClose,
  onSaved,
}) => {
  const parties = useParties();
  const isEditing = Boolean(loan);
  const todayStr = todayLocalISODate();

  const [lenderName, setLenderName] = useState('');
  const [loanType, setLoanType] = useState<LoanType>('TERM_LOAN');
  const [accountNumber, setAccountNumber] = useState('');
  const [partyId, setPartyId] = useState('');
  const [sanctionAmount, setSanctionAmount] = useState('');
  const [disbursedDate, setDisbursedDate] = useState(todayStr);
  const [interestRateAnnual, setInterestRateAnnual] = useState('');
  const [tenorMonths, setTenorMonths] = useState('12');
  const [emiAmount, setEmiAmount] = useState('');
  const [currentPrincipalOutstanding, setCurrentPrincipalOutstanding] = useState('');
  const [collateralDetails, setCollateralDetails] = useState('');
  const [status, setStatus] = useState<LoanStatus>('ACTIVE');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    if (loan) {
      setLenderName(loan.lenderName || '');
      setLoanType(loan.loanType || 'TERM_LOAN');
      setAccountNumber(loan.accountNumber || '');
      setPartyId(loan.partyId || '');
      setSanctionAmount(loan.sanctionAmount ? String(loan.sanctionAmount) : '');
      setDisbursedDate(loan.disbursedDate || todayStr);
      setInterestRateAnnual(
        loan.interestRateAnnual ? String(loan.interestRateAnnual) : ''
      );
      setTenorMonths(loan.tenorMonths ? String(loan.tenorMonths) : '12');
      setEmiAmount(loan.emiAmount ? String(loan.emiAmount) : '');
      setCurrentPrincipalOutstanding(
        loan.currentPrincipalOutstanding !== undefined
          ? String(loan.currentPrincipalOutstanding)
          : ''
      );
      setCollateralDetails(loan.collateralDetails || '');
      setStatus(loan.status || 'ACTIVE');
      setNotes(loan.notes || '');
    } else {
      setLenderName('');
      setLoanType('TERM_LOAN');
      setAccountNumber('');
      setPartyId('');
      setSanctionAmount('');
      setDisbursedDate(todayStr);
      setInterestRateAnnual('');
      setTenorMonths('12');
      setEmiAmount('');
      setCurrentPrincipalOutstanding('');
      setCollateralDetails('');
      setStatus('ACTIVE');
      setNotes('');
    }
  }, [isOpen, loan, todayStr]);

  useBackNavigation(() => {
    onClose();
    return true;
  }, isOpen, 30);

  if (!isOpen) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedLender = lenderName.trim();
    if (!trimmedLender) {
      setError('Lender / Party name is required.');
      return;
    }

    const sanction = Math.max(0, Number(sanctionAmount || 0));
    const outstanding =
      currentPrincipalOutstanding.trim() !== ''
        ? Math.max(0, Number(currentPrincipalOutstanding) || 0)
        : sanction;

    const selectedParty = partyId ? parties.find((p) => p.id === partyId) : undefined;
    const now = new Date().toISOString();

    const record: LoanAccount = {
      id: loan?.id || `loan_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      lenderName: trimmedLender,
      accountNumber: accountNumber.trim() || undefined,
      loanType,
      partyId: selectedParty?.id || (partyId || undefined),
      partyName: selectedParty?.name || loan?.partyName,
      sanctionAmount: sanction,
      disbursedDate: disbursedDate || todayStr,
      interestRateAnnual: Math.max(0, Number(interestRateAnnual || 0)),
      tenorMonths: Math.max(0, Number(tenorMonths || 0)),
      emiAmount: emiAmount.trim() !== '' ? Math.max(0, Number(emiAmount) || 0) : undefined,
      currentPrincipalOutstanding: outstanding,
      collateralDetails: collateralDetails.trim() || undefined,
      notes: notes.trim() || undefined,
      status,
      createdAt: loan?.createdAt || now,
      updatedAt: now,
    };

    db.saveLoan(record);
    notifyDocumentSaved({
      kind: 'Loan / Advance',
      number: record.lenderName,
      amount: record.sanctionAmount,
    });
    onSaved?.(record);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 animate-fade-in"
      onClick={onClose}
    >
      <div
        className="bg-surface-container-lowest text-on-surface w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl border border-outline-variant/30 shadow-2xl max-h-[92dvh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3.5 border-b border-outline-variant/20 flex items-center justify-between flex-shrink-0">
          <div className="flex items-center gap-2.5">
            <span className="material-symbols-outlined text-primary text-[22px]">
              account_balance_wallet
            </span>
            <h2 className="font-bold text-base">
              {isEditing ? 'Edit Loan / Advance' : 'Add Loan / Advance'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close loan form"
            className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-surface-container-high text-on-surface-variant cursor-pointer"
          >
            <span className="material-symbols-outlined text-[20px]">close</span>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-4 overflow-y-auto space-y-3.5 flex-1">
          {error && (
            <div className="p-2.5 rounded-xl bg-error-container/40 text-error text-xs font-semibold">
              {error}
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-on-surface-variant mb-1">
              Lender / Counterparty Name *
            </label>
            <input
              type="text"
              required
              value={lenderName}
              onChange={(e) => setLenderName(e.target.value)}
              placeholder="e.g., HDFC Bank Term Loan"
              className="w-full px-3 py-2 rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                Type
              </label>
              <select
                value={loanType}
                onChange={(e) => setLoanType(e.target.value as LoanType)}
                className="w-full px-3 py-2 rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
              >
                {(Object.keys(LOAN_TYPE_LABELS) as LoanType[]).map((t) => (
                  <option key={t} value={t}>
                    {LOAN_TYPE_LABELS[t]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                Status
              </label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value as LoanStatus)}
                className="w-full px-3 py-2 rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
              >
                <option value="ACTIVE">Active</option>
                <option value="OVERDUE">Overdue</option>
                <option value="CLOSED">Closed</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                Account / Ref No
              </label>
              <input
                type="text"
                value={accountNumber}
                onChange={(e) => setAccountNumber(e.target.value)}
                placeholder="Optional"
                className="w-full px-3 py-2 rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                Linked Party (Optional)
              </label>
              <select
                value={partyId}
                onChange={(e) => setPartyId(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
              >
                <option value="">None</option>
                {parties.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                Sanction / Principal Amount (₹) *
              </label>
              <input
                type="number"
                min="0"
                step="any"
                required
                value={sanctionAmount}
                onChange={(e) => setSanctionAmount(e.target.value)}
                placeholder="0"
                className="w-full px-3 py-2 rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                Current Outstanding (₹)
              </label>
              <input
                type="number"
                min="0"
                step="any"
                value={currentPrincipalOutstanding}
                onChange={(e) => setCurrentPrincipalOutstanding(e.target.value)}
                placeholder={sanctionAmount || '0'}
                className="w-full px-3 py-2 rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2.5">
            <div>
              <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                Disbursed Date
              </label>
              <input
                type="date"
                value={disbursedDate}
                onChange={(e) => setDisbursedDate(e.target.value)}
                className="w-full px-2.5 py-2 rounded-xl border border-outline-variant/40 bg-surface text-xs focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                Interest (% p.a.)
              </label>
              <input
                type="number"
                min="0"
                step="any"
                value={interestRateAnnual}
                onChange={(e) => setInterestRateAnnual(e.target.value)}
                placeholder="0"
                className="w-full px-2.5 py-2 rounded-xl border border-outline-variant/40 bg-surface text-xs focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                Tenor (Months)
              </label>
              <input
                type="number"
                min="0"
                value={tenorMonths}
                onChange={(e) => setTenorMonths(e.target.value)}
                placeholder="12"
                className="w-full px-2.5 py-2 rounded-xl border border-outline-variant/40 bg-surface text-xs focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                EMI Amount (₹)
              </label>
              <input
                type="number"
                min="0"
                step="any"
                value={emiAmount}
                onChange={(e) => setEmiAmount(e.target.value)}
                placeholder="Optional"
                className="w-full px-3 py-2 rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                Collateral Details
              </label>
              <input
                type="text"
                value={collateralDetails}
                onChange={(e) => setCollateralDetails(e.target.value)}
                placeholder="Optional"
                className="w-full px-3 py-2 rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-on-surface-variant mb-1">
              Notes
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Optional notes"
              className="w-full px-3 py-2 rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
          </div>

          <div className="pt-2 flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-outline-variant/40 text-sm font-semibold text-on-surface-variant hover:bg-surface-container cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-2 rounded-xl bg-primary text-on-primary text-sm font-bold hover:opacity-95 cursor-pointer"
            >
              {isEditing ? 'Update Loan' : 'Save Loan'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
