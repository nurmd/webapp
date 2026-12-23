import { useState, useEffect, useMemo, useCallback } from 'react';
import { Party } from '../../../models/party.ts';
import { BankAccount } from '../../../models/bankAccount.ts';
import { PassbookEntry } from '../usePartyPassbook.ts';
import { useBankAccounts } from '../../../core/store/useDataStore.ts';
import { getPartyTotalBalanceDue } from '../../../core/utils/upiAndShare.ts';
import { isBankAccountId } from '../../../core/accounting/paymentSplitUtils.ts';
import { toPaise } from '../../../core/money.ts';
import {
  SplitTenderDraft,
  createSplitTenderDraft,
  TenderLineInput,
} from '../../../core/accounting/splitTenderEngine.ts';

export interface UseVoucherEditorFormOptions {
  editingLedgerEntry: PassbookEntry | null;
  party: Party;
  initialEditing?: boolean;
  onReset?: () => void;
  bankAccounts?: BankAccount[];
}

export function useVoucherEditorForm({
  editingLedgerEntry,
  party,
  initialEditing,
  onReset,
  bankAccounts,
}: UseVoucherEditorFormOptions) {
  const storeBankAccounts = useBankAccounts();

  const isPayment = Boolean(
    editingLedgerEntry &&
      !editingLedgerEntry.isOpening &&
      (editingLedgerEntry.type === 'PAYMENT_IN' ||
        editingLedgerEntry.type === 'PAYMENT_OUT' ||
        editingLedgerEntry.rawVoucher ||
        editingLedgerEntry.id.startsWith('pay-inv-') ||
        editingLedgerEntry.id.startsWith('pay-pur-') ||
        editingLedgerEntry.id.startsWith('pay-'))
  );

  const [isEditing, setIsEditing] = useState<boolean>(() => {
    if (typeof initialEditing === 'boolean') return initialEditing;
    return !isPayment;
  });

  const [editDate, setEditDate] = useState('');
  const [editAmount, setEditAmount] = useState('');
  const [editMode, setEditMode] = useState('UPI');
  const [editSplitDraft, setEditSplitDraft] = useState<SplitTenderDraft>(() =>
    createSplitTenderDraft(0, [])
  );
  const [editDiscount, setEditDiscount] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editType, setEditType] = useState<'IN' | 'OUT'>(() =>
    editingLedgerEntry?.type === 'PAYMENT_OUT' ||
    editingLedgerEntry?.rawVoucher?.voucherType === 'PAYMENT'
      ? 'OUT'
      : 'IN'
  );
  const [editOpeningType, setEditOpeningType] = useState<'RECEIVABLE' | 'PAYABLE'>('RECEIVABLE');

  const allBankAccounts = bankAccounts || storeBankAccounts;

  const availableBankAccounts = useMemo(() => {
    const all = allBankAccounts || [];
    const banks = all.filter((a) => a.accountType === 'BANK');
    if (banks.length > 0) return banks;
    return [
      {
        id: 'ACC_BANK',
        accountName: 'Primary Bank Account',
        accountType: 'BANK' as const,
        openingBalance: 0,
        createdAt: '',
        updatedAt: '',
      },
    ];
  }, [allBankAccounts]);

  const [editBankAccountId, setEditBankAccountId] = useState<string>(() => {
    const banks = (bankAccounts || storeBankAccounts).filter((a) => a.accountType === 'BANK');
    const def = banks.find((a) => a.isDefault) || banks[0];
    return def?.id || 'ACC_BANK';
  });

  const selectedBankName = useMemo(() => {
    const found = availableBankAccounts.find((a) => a.id === editBankAccountId);
    return found?.accountName || 'Bank Account';
  }, [availableBankAccounts, editBankAccountId]);

  const resolveBankNameById = useCallback(
    (accountId?: string, fallbackName?: string): string => {
      if (!accountId || accountId === 'ACC_BANK' || accountId === 'ACC_BANK_DEFAULT') {
        const direct = accountId ? availableBankAccounts.find((a) => a.id === accountId) : undefined;
        return direct?.accountName || 'Legacy Bank (unassigned)';
      }
      if (accountId === 'ACC_BANK_LEGACY') return 'Legacy Bank (unassigned)';
      const found = availableBankAccounts.find((a) => a.id === accountId);
      return found?.accountName || fallbackName || 'Unassigned';
    },
    [availableBankAccounts]
  );

  const previewBankName = useMemo(() => {
    if (!editingLedgerEntry) return selectedBankName;
    if (editingLedgerEntry.rawVoucher) {
      const v = editingLedgerEntry.rawVoucher;
      const bankEntry = v.entries.find(
        (e) =>
          e.accountId !== 'ACC_CASH' &&
          e.accountId !== party.id &&
          e.accountId !== 'ACC_EXPENSE_DISCOUNT' &&
          e.accountId !== 'ACC_INCOME_DISCOUNT'
      );
      return resolveBankNameById(bankEntry?.accountId, bankEntry?.accountName);
    }
    if (editingLedgerEntry.rawInvoice) {
      const inv = editingLedgerEntry.rawInvoice;
      const bankSplit = inv.paymentSplits?.find((s) => s.mode !== 'CASH' && s.mode !== 'CREDIT' && s.mode !== 'CREDIT_NOTE');
      return resolveBankNameById(bankSplit?.accountId || inv.bankAccountId, bankSplit?.accountName || inv.bankAccountName);
    }
    if (editingLedgerEntry.rawPurchase) {
      const pur = editingLedgerEntry.rawPurchase;
      const bankSplit = pur.paymentSplits?.find((s) => s.mode !== 'CASH' && s.mode !== 'CREDIT' && s.mode !== 'CREDIT_NOTE');
      return resolveBankNameById(bankSplit?.accountId || pur.bankAccountId, bankSplit?.accountName || pur.bankAccountName);
    }
    return selectedBankName;
  }, [editingLedgerEntry, party.id, resolveBankNameById, selectedBankName]);

  const partyTotalDue = useMemo(() => {
    return party ? getPartyTotalBalanceDue(party) : null;
  }, [party]);

  const populateForm = useCallback(() => {
    if (!editingLedgerEntry) return;

    setEditDate(editingLedgerEntry.date);
    const amtVal = editingLedgerEntry.credit > 0 ? editingLedgerEntry.credit : editingLedgerEntry.debit;
    setEditAmount(amtVal.toString());
    setEditMode(editingLedgerEntry.paymentMode || 'UPI');
    setEditNotes(editingLedgerEntry.description || '');
    setEditType(editingLedgerEntry.type === 'PAYMENT_IN' ? 'IN' : 'OUT');

    if (editingLedgerEntry.rawVoucher) {
      const v = editingLedgerEntry.rawVoucher;
      const discEntry = v.entries.find((e) => e.accountId === 'ACC_EXPENSE_DISCOUNT' || e.accountId === 'ACC_INCOME_DISCOUNT');
      const discVal = discEntry ? (discEntry.debit || discEntry.credit || 0) : 0;
      setEditDiscount(discVal > 0 ? discVal.toString() : '');

      const cashEntry = v.entries.find((e) => e.accountId === 'ACC_CASH');
      const bankEntries = v.entries.filter(
        (e) =>
          e.accountId !== 'ACC_CASH' &&
          e.accountId !== party.id &&
          e.accountId !== 'ACC_EXPENSE_DISCOUNT' &&
          e.accountId !== 'ACC_INCOME_DISCOUNT' &&
          isBankAccountId(e.accountId, availableBankAccounts)
      );
      if (bankEntries.length > 0 && bankEntries[0].accountId) {
        setEditBankAccountId(bankEntries[0].accountId);
      }
      const cashVal = cashEntry ? (cashEntry.debit || cashEntry.credit || 0) : 0;
      const bankVal = bankEntries.reduce((sum, e) => sum + (e.debit || e.credit || 0), 0);
      const paymentVal = cashVal + bankVal;
      if (paymentVal > 0) {
        setEditAmount(paymentVal.toString());
      }
      if (cashVal > 0 && bankVal > 0) {
        setEditMode('SPLIT');
        const tenders: TenderLineInput[] = [
          {
            mode: 'CASH',
            amountPaise: toPaise(cashVal),
            accountId: 'ACC_CASH',
            accountName: 'Cash-in-hand',
          },
          ...bankEntries
            .filter((e) => (e.debit || e.credit || 0) > 0)
            .map((e, idx) => ({
              mode: (idx === 0 ? 'UPI' : 'NET_BANKING') as 'UPI' | 'NET_BANKING',
              amountPaise: toPaise(e.debit || e.credit || 0),
              accountId: e.accountId,
              accountName: resolveBankNameById(e.accountId, e.accountName),
            })),
        ];
        setEditSplitDraft(createSplitTenderDraft(toPaise(cashVal + bankVal), tenders));
      } else {
        setEditSplitDraft(
          createSplitTenderDraft(toPaise(paymentVal > 0 ? paymentVal : amtVal), [])
        );
      }
    } else if (editingLedgerEntry.rawInvoice?.paymentSplits && editingLedgerEntry.rawInvoice.paymentSplits.length > 1) {
      setEditMode('SPLIT');
      const tenders: TenderLineInput[] = editingLedgerEntry.rawInvoice.paymentSplits
        .filter((s) => s.mode !== 'CREDIT' && s.mode !== 'CREDIT_NOTE' && (Number(s.amount) || 0) > 0)
        .map((s) => ({
          id: s.id,
          mode: s.mode === 'BANK' ? 'NET_BANKING' : s.mode,
          amountPaise: s.amountPaise ?? toPaise(Number(s.amount) || 0),
          accountId: s.accountId,
          accountName: s.accountName,
          reference: s.reference ?? s.referenceNo,
        }));
      setEditSplitDraft(createSplitTenderDraft(toPaise(amtVal), tenders));
    } else if (editingLedgerEntry.rawPurchase?.paymentSplits && editingLedgerEntry.rawPurchase.paymentSplits.length > 1) {
      setEditMode('SPLIT');
      const tenders: TenderLineInput[] = editingLedgerEntry.rawPurchase.paymentSplits
        .filter((s) => s.mode !== 'CREDIT' && s.mode !== 'CREDIT_NOTE' && (Number(s.amount) || 0) > 0)
        .map((s) => ({
          id: s.id,
          mode: s.mode === 'BANK' ? 'NET_BANKING' : s.mode,
          amountPaise: s.amountPaise ?? toPaise(Number(s.amount) || 0),
          accountId: s.accountId,
          accountName: s.accountName,
          reference: s.reference ?? s.referenceNo,
        }));
      setEditSplitDraft(createSplitTenderDraft(toPaise(amtVal), tenders));
    } else {
      setEditSplitDraft(createSplitTenderDraft(toPaise(amtVal), []));
    }

    if (editingLedgerEntry.isOpening) {
      const isRec = party.openingBalanceType
        ? party.openingBalanceType === 'TO_RECEIVE'
        : editingLedgerEntry.debit > 0;
      setEditOpeningType(isRec ? 'RECEIVABLE' : 'PAYABLE');
    } else {
      setEditOpeningType(editingLedgerEntry.debit > 0 ? 'RECEIVABLE' : 'PAYABLE');
    }

    onReset?.();
  }, [editingLedgerEntry, party, availableBankAccounts, onReset]);

  useEffect(() => {
    populateForm();
  }, [populateForm]);

  useEffect(() => {
    if (typeof initialEditing === 'boolean') {
      setIsEditing(initialEditing);
    } else {
      setIsEditing(!isPayment);
    }
  }, [editingLedgerEntry?.id, initialEditing, isPayment]);

  const totalSettled = useMemo(() => {
    const numPayAmount = parseFloat(editAmount) || 0;
    const numDiscount = parseFloat(editDiscount) || 0;
    return Number((numPayAmount + numDiscount).toFixed(2));
  }, [editAmount, editDiscount]);

  const isReceipt = Boolean(
    editingLedgerEntry &&
      (editingLedgerEntry.type === 'PAYMENT_IN' ||
        editType === 'IN' ||
        (editingLedgerEntry.credit > 0 && editingLedgerEntry.debit === 0))
  );

  const currentAmount =
    parseFloat(editAmount) ||
    (editingLedgerEntry ? (editingLedgerEntry.credit > 0 ? editingLedgerEntry.credit : editingLedgerEntry.debit) : 0) ||
    0;

  const currentDiscount = parseFloat(editDiscount) || 0;

  return {
    isPayment,
    isEditing,
    setIsEditing,
    editDate,
    setEditDate,
    editAmount,
    setEditAmount,
    editMode,
    setEditMode,
    editSplitDraft,
    setEditSplitDraft,
    editDiscount,
    setEditDiscount,
    editNotes,
    setEditNotes,
    editType,
    setEditType,
    editOpeningType,
    setEditOpeningType,
    availableBankAccounts,
    editBankAccountId,
    setEditBankAccountId,
    selectedBankName,
    previewBankName,
    partyTotalDue,
    populateForm,
    totalSettled,
    isReceipt,
    currentAmount,
    currentDiscount,
  };
}
