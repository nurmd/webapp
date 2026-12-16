import React, { useState, useEffect, useMemo } from 'react';
import { LoanAccount, LoanTransaction, LoanTxnType } from '../../models/loan.ts';
import { db } from '../../services/db.ts';
import { useBankAccounts } from '../../core/store/useDataStore.ts';
import { formatINR } from '../../core/utils/formatters.ts';
import { notifyDocumentSaved } from '../../services/saveConfirmation.ts';
import { todayLocalISODate } from '../../core/utils/localDate.ts';
import { useBackNavigation } from '../../core/utils/backNavigation.ts';

export interface LoanTxnSheetProps {
  isOpen: boolean;
  loan: LoanAccount;
  onClose: () => void;
  onSaved?: () => void;
}

export const LoanTxnSheet: React.FC<LoanTxnSheetProps> = ({
  isOpen,
  loan,
  onClose,
  onSaved,
}) => {
  const bankAccounts = useBankAccounts();
  const todayStr = todayLocalISODate();

  const [type, setType] = useState<LoanTxnType>('EMI_PAYMENT');
  const [date, setDate] = useState(todayStr);
  const [principalPaid, setPrincipalPaid] = useState('');
  const [interestPaid, setInterestPaid] = useState('');
  const [chargesPaid, setChargesPaid] = useState('');
  const [paymentMode, setPaymentMode] = useState('BANK_TRANSFER');
  const [bankAccountId, setBankAccountId] = useState('');
  const [referenceNo, setReferenceNo] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);

  const accountOptions = useMemo(() => {
    return bankAccounts.length > 0 ? bankAccounts : db.getBankAccounts();
  }, [bankAccounts]);

  const totalAmount = useMemo(() => {
    const p = Math.max(0, Number(principalPaid || 0));
    const i = Math.max(0, Number(interestPaid || 0));
    const c = Math.max(0, Number(chargesPaid || 0));
    return Math.round((p + i + c) * 100) / 100;
  }, [principalPaid, interestPaid, chargesPaid]);

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    setType('EMI_PAYMENT');
    setDate(todayStr);
    setPrincipalPaid('');
    setInterestPaid('');
    setChargesPaid('');
    setPaymentMode('BANK_TRANSFER');
    const defaultBank =
      accountOptions.find((a) => a.accountType === 'BANK' && a.isDefault) ||
      accountOptions.find((a) => a.accountType === 'BANK');
    setBankAccountId(defaultBank?.id || '');
    setReferenceNo('');
    setNotes('');
  }, [isOpen, todayStr, accountOptions]);

  useBackNavigation(() => {
    onClose();
    return true;
  }, isOpen, 40);

  if (!isOpen) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (totalAmount <= 0) {
      setError('Enter a principal, interest, or charges amount greater than 0.');
      return;
    }

    const p = Math.max(0, Number(principalPaid || 0));
    const i = Math.max(0, Number(interestPaid || 0));
    const c = Math.max(0, Number(chargesPaid || 0));

    let projectedRemaining = loan.currentPrincipalOutstanding;
    if (type === 'DISBURSEMENT') {
      projectedRemaining = Math.max(0, projectedRemaining + p);
    } else if (type === 'EMI_PAYMENT' || type === 'PREPAYMENT') {
      projectedRemaining = Math.max(0, projectedRemaining - p);
    }

    const txn: LoanTransaction = {
      id: `ltxn_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      loanId: loan.id,
      date: date || todayStr,
      type,
      principalPaid: p,
      interestPaid: i,
      chargesPaid: c > 0 ? c : undefined,
      totalAmount,
      paymentMode,
      bankAccountId: bankAccountId || undefined,
      referenceNo: referenceNo.trim() || undefined,
      notes: notes.trim() || undefined,
      remainingPrincipal: Math.round(projectedRemaining * 100) / 100,
      createdAt: new Date().toISOString(),
    };

    db.saveLoanTransaction(txn);
    notifyDocumentSaved({
      kind: 'Loan Transaction',
      number: loan.lenderName,
      amount: totalAmount,
    });
    onSaved?.();
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 animate-fade-in"
      onClick={onClose}
    >
      <div
        className="bg-surface-container-lowest text-on-surface w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl border border-outline-variant/30 shadow-2xl max-h-[92dvh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3.5 border-b border-outline-variant/20 flex items-center justify-between flex-shrink-0">
          <div>
            <h3 className="font-bold text-base">Record Loan Transaction</h3>
            <p className="text-xs text-on-surface-variant">{loan.lenderName}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close transaction form"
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

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                Transaction Type
              </label>
              <select
                value={type}
                onChange={(e) => setType(e.target.value as LoanTxnType)}
                className="w-full px-3 py-2 rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
              >
                <option value="EMI_PAYMENT">EMI Payment</option>
                <option value="PREPAYMENT">Prepayment</option>
                <option value="DISBURSEMENT">Disbursement</option>
                <option value="CHARGES">Charges / Fees</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                Date
              </label>
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2.5">
            <div>
              <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                Principal (₹)
              </label>
              <input
                type="number"
                min="0"
                step="any"
                value={principalPaid}
                onChange={(e) => setPrincipalPaid(e.target.value)}
                placeholder="0"
                className="w-full px-2.5 py-2 rounded-xl border border-outline-variant/40 bg-surface text-xs focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                Interest (₹)
              </label>
              <input
                type="number"
                min="0"
                step="any"
                value={interestPaid}
                onChange={(e) => setInterestPaid(e.target.value)}
                placeholder="0"
                className="w-full px-2.5 py-2 rounded-xl border border-outline-variant/40 bg-surface text-xs focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                Charges (₹)
              </label>
              <input
                type="number"
                min="0"
                step="any"
                value={chargesPaid}
                onChange={(e) => setChargesPaid(e.target.value)}
                placeholder="0"
                className="w-full px-2.5 py-2 rounded-xl border border-outline-variant/40 bg-surface text-xs focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
          </div>

          <div className="p-3 rounded-xl bg-surface-container border border-outline-variant/20 flex items-center justify-between text-sm font-bold">
            <span>Total Amount</span>
            <span className="font-mono text-primary">{formatINR(totalAmount)}</span>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                Payment Mode
              </label>
              <select
                value={paymentMode}
                onChange={(e) => setPaymentMode(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
              >
                <option value="BANK_TRANSFER">Bank Transfer</option>
                <option value="UPI">UPI</option>
                <option value="CASH">Cash</option>
                <option value="ECS">ECS / Auto-Debit</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                Bank Account
              </label>
              <select
                value={bankAccountId}
                onChange={(e) => setBankAccountId(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
              >
                <option value="">None</option>
                {accountOptions.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.accountName}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                Reference No
              </label>
              <input
                type="text"
                value={referenceNo}
                onChange={(e) => setReferenceNo(e.target.value)}
                placeholder="UTR / Ref"
                className="w-full px-3 py-2 rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-on-surface-variant mb-1">
                Notes
              </label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Optional remarks"
                className="w-full px-3 py-2 rounded-xl border border-outline-variant/40 bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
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
              Save Transaction
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
