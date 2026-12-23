import React, { useState, useMemo, useEffect } from 'react';
import { PaymentMode, PaymentSplit } from '../../models/invoice.ts';
import { formatINR } from '../../core/utils/formatters.ts';
import { useBackNavigation } from '../../core/utils/backNavigation.ts';
import { useBankAccounts } from '../../core/store/useDataStore.ts';
import { fromPaise, toPaise } from '../../core/money.ts';
import {
  SplitTenderDraft,
  createSplitTenderDraft,
  addTender,
  updateTender,
  removeTender,
  fillRemaining,
  normalizeSplitTender,
  summarizeSplitTender,
} from '../../core/accounting/splitTenderEngine.ts';
import { PaymentSettlementDock } from '../Common/Billing/PaymentSettlementDock.tsx';

export interface SplitPaymentModalProps {
  isOpen: boolean;
  grandTotal: number;
  hasCustomerSelected: boolean;
  onConfirmSplit: (draft: SplitTenderDraft) => void;
  onClose: () => void;
}

const MODAL_PAYMENT_MODES: { value: PaymentMode; label: string }[] = [
  { value: 'CASH', label: 'Cash' },
  { value: 'UPI', label: 'UPI / QR' },
  { value: 'NET_BANKING', label: 'Bank Transfer' },
  { value: 'CARD', label: 'Card' },
  { value: 'CHEQUE', label: 'Cheque' },
  { value: 'CREDIT', label: 'Credit (Udhaar)' },
];

export const SplitPaymentModal: React.FC<SplitPaymentModalProps> = ({
  isOpen,
  grandTotal,
  hasCustomerSelected,
  onConfirmSplit,
  onClose,
}) => {
  useBackNavigation(() => {
    onClose();
    return true;
  }, isOpen, 20);

  const allBankAccounts = useBankAccounts();
  const bankAccounts = useMemo(
    () => allBankAccounts.filter((b) => b.accountType === 'BANK'),
    [allBankAccounts]
  );
  const defaultBank = bankAccounts.find((b) => b.isDefault) || bankAccounts[0];

  const [draft, setDraft] = useState<SplitTenderDraft>(() =>
    createSplitTenderDraft(toPaise(grandTotal), [
      { mode: 'CASH', amountPaise: 0, accountId: 'ACC_CASH', accountName: 'Cash-in-hand' },
    ])
  );

  useEffect(() => {
    if (isOpen) {
      setDraft(
        createSplitTenderDraft(toPaise(grandTotal), [
          { mode: 'CASH', amountPaise: 0, accountId: 'ACC_CASH', accountName: 'Cash-in-hand' },
        ])
      );
    }
  }, [isOpen, grandTotal]);

  if (!isOpen) return null;

  const hasCreditLine = draft.tenders.some((t) => t.mode === 'CREDIT');
  const effectiveDraft = hasCreditLine ? normalizeSplitTender(draft) : draft;
  const summary = summarizeSplitTender(effectiveDraft);

  const unallocatedPaise = Math.max(
    0,
    summary.totalPaise - summary.paidPaise - summary.creditPaise
  );
  const unallocated = fromPaise(unallocatedPaise);
  const remaining = fromPaise(summary.remainingPaise);
  const overpaid = fromPaise(summary.overpaidPaise);
  const isValid = summary.isBalanced;
  const autoPaymentStatus =
    summary.remainingPaise === 0 && summary.overpaidPaise === 0
      ? 'PAID'
      : summary.paidPaise > 0
      ? 'PARTIAL'
      : 'UNPAID';

  const dockSplits: PaymentSplit[] = draft.tenders.map((t) => ({
    id: t.id,
    mode: t.mode,
    amount: fromPaise(t.amountPaise),
    amountPaise: t.amountPaise,
    accountId: t.accountId,
    accountName: t.accountName,
    reference: t.reference,
  }));

  const availableModes = hasCustomerSelected
    ? MODAL_PAYMENT_MODES
    : MODAL_PAYMENT_MODES.filter((m) => m.value !== 'CREDIT');

  const handleUpdateMode = (id: string, mode: PaymentMode) => {
    if (!hasCustomerSelected && mode === 'CREDIT') return;
    setDraft((prev) => {
      const existing = prev.tenders.find((t) => t.id === id);
      if (mode === 'CASH') {
        return updateTender(prev, id, {
          mode,
          accountId: 'ACC_CASH',
          accountName: 'Cash-in-hand',
        });
      }
      if (mode === 'CREDIT') {
        return updateTender(prev, id, {
          mode,
          accountId: undefined,
          accountName: undefined,
        });
      }
      const needsBank = !existing?.accountId || existing.accountId === 'ACC_CASH';
      return updateTender(prev, id, {
        mode,
        ...(needsBank && defaultBank
          ? { accountId: defaultBank.id, accountName: defaultBank.accountName }
          : {}),
      });
    });
  };

  const handleUpdateAmount = (id: string, amount: number) => {
    setDraft((prev) => updateTender(prev, id, { amountPaise: toPaise(amount) }));
  };

  const handleUpdateAccount = (id: string, accountId: string, accountName: string) => {
    setDraft((prev) => updateTender(prev, id, { accountId, accountName }));
  };

  const handleAddSplitMode = () => {
    setDraft((prev) => {
      if (prev.tenders.length >= 5) return prev;
      const usedModes = new Set(prev.tenders.map((t) => t.mode));
      const nextMode: PaymentMode = !usedModes.has('UPI')
        ? 'UPI'
        : !usedModes.has('CARD')
        ? 'CARD'
        : 'CASH';
      if (nextMode === 'CASH') {
        return addTender(prev, {
          mode: 'CASH',
          amountPaise: 0,
          accountId: 'ACC_CASH',
          accountName: 'Cash-in-hand',
        });
      }
      return addTender(prev, {
        mode: nextMode,
        amountPaise: 0,
        accountId: defaultBank?.id,
        accountName: defaultBank?.accountName,
      });
    });
  };

  const handleRemoveSplit = (id: string) => {
    setDraft((prev) => removeTender(prev, id));
  };

  const handleFillRemaining = () => {
    if (summary.remainingPaise <= 0) return;
    setDraft((prev) => {
      const emptyNonCredit = [...prev.tenders]
        .reverse()
        .find((t) => t.mode !== 'CREDIT' && t.amountPaise === 0);
      if (emptyNonCredit) {
        return updateTender(prev, emptyNonCredit.id, {
          amountPaise: summary.remainingPaise,
        });
      }
      return fillRemaining(prev, 'CASH', {
        accountId: 'ACC_CASH',
        accountName: 'Cash-in-hand',
      });
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!isValid) return;
    onConfirmSplit(normalizeSplitTender(draft));
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 animate-fade-in">
      <div className="bg-surface-container-lowest text-on-surface rounded-2xl border border-outline-variant/30 w-full max-w-md shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="p-4 border-b border-outline-variant/20 flex items-center justify-between bg-surface-container-low/50">
          <div className="flex items-center gap-2">
            <span className="material-symbols-outlined text-secondary text-[22px]">call_split</span>
            <div>
              <h3 className="font-headline-sm text-base font-bold text-on-surface">
                Split / Multi-Payment
              </h3>
              <p className="text-[11px] text-outline">Divide bill across multiple tender modes</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-full bg-surface-container hover:bg-surface-container-high flex items-center justify-center text-outline cursor-pointer"
            title="Close"
            aria-label="Close split payment modal"
          >
            <span className="material-symbols-outlined text-[18px]">close</span>
          </button>
        </div>

        {/* Bill Total & Allocation Status */}
        <div className="p-4 bg-surface-container-low/40 border-b border-outline-variant/20 flex items-center justify-between">
          <div>
            <span className="text-xs text-outline block">Grand Total</span>
            <span className="text-base font-black text-on-surface font-tabular-data">
              {formatINR(grandTotal)}
            </span>
          </div>

          <div className="text-right">
            <span className="text-xs text-outline block">
              {overpaid > 0 ? 'Overpaid' : 'Remaining to Balance'}
            </span>
            <span
              className={`text-base font-black font-tabular-data ${
                isValid
                  ? 'text-secondary'
                  : overpaid > 0
                  ? 'text-error'
                  : 'text-amber-600'
              }`}
            >
              {isValid
                ? '✓ Balanced'
                : overpaid > 0
                ? formatINR(overpaid)
                : formatINR(unallocated)}
            </span>
          </div>
        </div>

        {/* Unified Dock Body */}
        <form onSubmit={handleSubmit} className="p-4 space-y-3.5">
          <PaymentSettlementDock
            paymentSplits={dockSplits}
            autoPaymentStatus={autoPaymentStatus}
            balanceDue={remaining}
            onUpdateSplitMode={handleUpdateMode}
            onUpdateSplitAmount={handleUpdateAmount}
            onUpdateSplitAccount={handleUpdateAccount}
            onAddSplitMode={handleAddSplitMode}
            onRemoveSplit={handleRemoveSplit}
            paymentModes={availableModes}
            bankAccounts={bankAccounts}
          />

          {!hasCustomerSelected && (
            <p className="text-[11px] text-outline">
              * Credit / Udhaar requires selecting a registered Customer account.
            </p>
          )}

          <div className="flex items-center justify-between gap-2 pt-3 border-t border-outline-variant/20">
            <button
              type="button"
              data-testid="fill-remaining-btn"
              onClick={handleFillRemaining}
              disabled={summary.remainingPaise <= 0}
              className="px-3 py-2 rounded-xl text-xs font-semibold bg-surface-container-low hover:bg-surface-container text-secondary border border-outline-variant/30 disabled:opacity-40 disabled:pointer-events-none cursor-pointer"
            >
              Fill Remaining
            </button>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-xl text-xs font-semibold text-outline hover:bg-surface-container cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!isValid}
                className="px-5 py-2 rounded-xl text-xs font-bold bg-secondary text-on-secondary shadow-md hover:bg-secondary/90 active:scale-95 transition-all disabled:opacity-50 disabled:pointer-events-none cursor-pointer"
              >
                Confirm Split Payment
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
