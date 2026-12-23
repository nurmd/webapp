import React from 'react';
import { PaymentMode } from '../../../models/invoice.ts';
import { BankAccount } from '../../../models/bankAccount.ts';
import { formatINR } from '../../../core/utils/formatters.ts';
import { fromPaise, toPaise } from '../../../core/money.ts';
import {
  SplitTenderDraft,
  SplitTenderSummary,
  addTender,
  updateTender,
  removeTender,
  fillRemaining,
  summarizeSplitTender,
} from '../../../core/accounting/splitTenderEngine.ts';
import { PaymentSettlementDock } from '../../Common/Billing/PaymentSettlementDock.tsx';

const VOUCHER_SPLIT_DOCK_MODES: { value: PaymentMode; label: string }[] = [
  { value: 'CASH', label: 'Cash' },
  { value: 'UPI', label: 'UPI / QR' },
  { value: 'NET_BANKING', label: 'Bank Transfer' },
  { value: 'CARD', label: 'Card' },
  { value: 'CHEQUE', label: 'Cheque' },
];

interface VoucherSplitDockSectionProps {
  editSplitDraft: SplitTenderDraft;
  setEditSplitDraft: React.Dispatch<React.SetStateAction<SplitTenderDraft>>;
  editSplitSummary: SplitTenderSummary;
  targetPaise: number;
  editBankAccountId: string;
  availableBankAccounts: BankAccount[];
}

export const VoucherSplitDockSection: React.FC<VoucherSplitDockSectionProps> = ({
  editSplitDraft,
  setEditSplitDraft,
  editSplitSummary,
  targetPaise,
  editBankAccountId,
  availableBankAccounts,
}) => {
  const defaultBank =
    availableBankAccounts.find((a) => a.id === editBankAccountId) || availableBankAccounts[0];

  return (
    <div className="space-y-2">
      <PaymentSettlementDock
        paymentSplits={editSplitDraft.tenders.map((t) => ({
          id: t.id,
          mode: t.mode,
          amount: fromPaise(t.amountPaise),
          amountPaise: t.amountPaise,
          accountId: t.accountId,
          accountName: t.accountName,
          reference: t.reference,
        }))}
        autoPaymentStatus={
          editSplitSummary.remainingPaise === 0 && editSplitSummary.paidPaise > 0
            ? 'PAID'
            : editSplitSummary.paidPaise > 0
            ? 'PARTIAL'
            : 'UNPAID'
        }
        balanceDue={fromPaise(editSplitSummary.remainingPaise)}
        paymentModes={VOUCHER_SPLIT_DOCK_MODES}
        bankAccounts={availableBankAccounts}
        onUpdateSplitMode={(id, mode) => {
          setEditSplitDraft((prev) => {
            const existing = prev.tenders.find((t) => t.id === id);
            if (mode === 'CASH') {
              return updateTender(prev, id, {
                mode,
                accountId: 'ACC_CASH',
                accountName: 'Cash-in-hand',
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
        }}
        onUpdateSplitAmount={(id, val) =>
          setEditSplitDraft((prev) => updateTender(prev, id, { amountPaise: toPaise(val) }))
        }
        onUpdateSplitAccount={(id, accountId, accountName) =>
          setEditSplitDraft((prev) => updateTender(prev, id, { accountId, accountName }))
        }
        onAddSplitMode={() => {
          setEditSplitDraft((prev) => {
            if (prev.tenders.length >= 5) return prev;
            const used = new Set(prev.tenders.map((t) => t.mode));
            const nextMode: PaymentMode = !used.has('UPI')
              ? 'UPI'
              : !used.has('NET_BANKING')
              ? 'NET_BANKING'
              : 'CASH';
            return addTender(prev, {
              mode: nextMode,
              amountPaise: 0,
              accountId: nextMode === 'CASH' ? 'ACC_CASH' : defaultBank?.id,
              accountName: nextMode === 'CASH' ? 'Cash-in-hand' : defaultBank?.accountName,
            });
          });
        }}
        onRemoveSplit={(id) => setEditSplitDraft((prev) => removeTender(prev, id))}
      />
      {editSplitSummary.remainingPaise > 0 && (
        <button
          type="button"
          data-testid="voucher-fill-remaining-btn"
          onClick={() =>
            setEditSplitDraft((prev) => {
              const withTarget = { ...prev, grandTotalPaise: targetPaise };
              const emptyRow = [...withTarget.tenders].reverse().find((t) => t.amountPaise === 0);
              if (emptyRow) {
                return updateTender(withTarget, emptyRow.id, {
                  amountPaise: summarizeSplitTender(withTarget).remainingPaise,
                });
              }
              return fillRemaining(withTarget, 'CASH', {
                accountId: 'ACC_CASH',
                accountName: 'Cash-in-hand',
              });
            })
          }
          className="text-xs font-bold text-secondary hover:underline cursor-pointer"
        >
          + Fill Remaining ({formatINR(fromPaise(editSplitSummary.remainingPaise))})
        </button>
      )}
    </div>
  );
};
