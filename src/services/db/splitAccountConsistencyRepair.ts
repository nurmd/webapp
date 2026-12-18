import { db } from '../db.ts';
import type { PaymentMode, PaymentSplit } from '../../models/invoice.ts';
import type { BankAccount } from '../../models/bankAccount.ts';
import type { Voucher } from '../../core/accounting/voucherTypes.ts';
import { isBankTenderMode } from '../../core/accounting/paymentSplitUtils.ts';

export const SPLIT_ACCOUNT_CONSISTENCY_MARKER_KEY = 'gst_split_account_consistency_v1';

export interface SplitAccountConsistencyRepairReport {
  skipped: boolean;
  invoices: number;
  purchases: number;
  vouchers: number;
}

function isBankAccountId(
  accountId: string | undefined,
  bankMap: Map<string, BankAccount>
): boolean {
  if (!accountId || accountId === 'ACC_CASH') return false;
  return (
    bankMap.has(accountId) ||
    accountId.startsWith('ACC_BANK') ||
    accountId === 'ACC_BANK_DEFAULT'
  );
}

function findLinkedVouchers(
  docId: string,
  docNumber: string | undefined,
  vouchers: Voucher[]
): Voucher[] {
  return vouchers.filter((v) => {
    if (v.isCancelled || v.isReversed) return false;
    if (v.sourceDocumentId === docId) return true;
    if (v.paymentAllocations?.some((a) => a.documentId === docId)) return true;
    if (docNumber && v.referenceNo === docNumber) return true;
    return false;
  });
}

function extractBankModeFromNarration(text: string | undefined): PaymentMode | null {
  if (!text) return null;
  const match = text.match(/\b(?:via|mode[:\s])\s*(NET_BANKING|CHEQUE|CARD|UPI|BANK)\b/i)
    || text.match(/\((NET_BANKING|CHEQUE|CARD|UPI|BANK)\)/i);
  if (!match) return null;
  return match[1].toUpperCase() as PaymentMode;
}

function getLinkedVoucherBankMode(
  linkedVouchers: Voucher[],
  targetAccountId: string
): PaymentMode | null {
  for (const v of linkedVouchers) {
    for (const e of v.entries || []) {
      if (e.accountId === targetAccountId) {
        const fromEntry = extractBankModeFromNarration(e.narration);
        if (fromEntry) return fromEntry;
      }
    }
    const fromVoucher = extractBankModeFromNarration(v.narration);
    if (fromVoucher) return fromVoucher;
  }
  return null;
}

function hasLinkedVoucherCashEntry(linkedVouchers: Voucher[]): boolean {
  return linkedVouchers.some((v) =>
    (v.entries || []).some(
      (e) =>
        e.accountId === 'ACC_CASH' &&
        (Math.abs(Number(e.debit) || 0) > 0 || Math.abs(Number(e.credit) || 0) > 0)
    )
  );
}

function repairSplitsForDocument(
  splits: PaymentSplit[],
  linkedVouchers: Voucher[],
  bankMap: Map<string, BankAccount>,
  defaultBank: BankAccount | undefined
): { updated: PaymentSplit[]; changed: boolean; resolvedModesByAccount: Map<string, string> } {
  let changed = false;
  const resolvedModesByAccount = new Map<string, string>();

  const updated = splits.map((s) => {
    const modeUpper = (s.mode || '').toUpperCase().trim();
    const amount = Number(s.amount) || 0;
    if (amount <= 0 || modeUpper === 'CREDIT' || modeUpper === 'CREDIT_NOTE') {
      return s;
    }

    if (modeUpper === 'CASH' && isBankAccountId(s.accountId, bankMap)) {
      const targetAccountId = s.accountId!;
      const repairedMode = getLinkedVoucherBankMode(linkedVouchers, targetAccountId) || 'BANK';
      const bankAccount = bankMap.get(targetAccountId);
      resolvedModesByAccount.set(targetAccountId, repairedMode);
      changed = true;
      return {
        ...s,
        mode: repairedMode,
        accountId: targetAccountId,
        accountName: s.accountName || bankAccount?.accountName || 'Bank Account',
      };
    }

    if (isBankTenderMode(modeUpper) && s.accountId === 'ACC_CASH') {
      changed = true;
      if (hasLinkedVoucherCashEntry(linkedVouchers)) {
        resolvedModesByAccount.set('ACC_CASH', 'CASH');
        return {
          ...s,
          mode: 'CASH' as PaymentMode,
          accountId: 'ACC_CASH',
          accountName: 'Cash-in-hand',
        };
      }
      const fallbackId = defaultBank ? defaultBank.id : 'ACC_BANK';
      const fallbackName = defaultBank ? defaultBank.accountName : 'Bank Account';
      resolvedModesByAccount.set(fallbackId, modeUpper);
      return {
        ...s,
        accountId: fallbackId,
        accountName: fallbackName,
      };
    }

    return s;
  });

  return { updated, changed, resolvedModesByAccount };
}

function derivePaymentModeFromRepairedSplits(
  currentMode: PaymentMode,
  splits: PaymentSplit[],
  balanceAmount: number
): PaymentMode {
  const activeNonCredit = splits.filter(
    (s) =>
      (s.mode || '').toUpperCase() !== 'CREDIT' &&
      (s.mode || '').toUpperCase() !== 'CREDIT_NOTE' &&
      (Number(s.amount) || 0) > 0
  );
  if (activeNonCredit.length === 1 && balanceAmount <= 0.01) {
    return activeNonCredit[0].mode;
  }
  return currentMode;
}

function repairVoucherEntryNarration(
  voucher: Voucher,
  bankMap: Map<string, BankAccount>,
  resolvedModesByAccount: Map<string, string>
): { updated: Voucher; changed: boolean } {
  let changed = false;
  const entryModes: string[] = [];

  const updatedEntries = (voucher.entries || []).map((entry) => {
    const isCash = entry.accountId === 'ACC_CASH';
    const isBank = isBankAccountId(entry.accountId, bankMap);
    if (!isCash && !isBank) return entry;

    const narration = entry.narration || '';
    if (isCash) {
      entryModes.push('CASH');
      const bankModeMatch = narration.match(/\bvia\s+(NET_BANKING|CHEQUE|CARD|UPI|BANK)\b/i);
      if (bankModeMatch) {
        changed = true;
        return {
          ...entry,
          narration: narration.replace(
            /\bvia\s+(NET_BANKING|CHEQUE|CARD|UPI|BANK)\b/i,
            'via CASH'
          ),
        };
      }
      return entry;
    }

    const targetMode = resolvedModesByAccount.get(entry.accountId) || 'BANK';
    entryModes.push(targetMode);
    if (/\bvia\s+CASH\b/i.test(narration)) {
      changed = true;
      return {
        ...entry,
        narration: narration.replace(/\bvia\s+CASH\b/i, `via ${targetMode}`),
      };
    }
    return entry;
  });

  let updatedVoucherNarration = voucher.narration;
  if (updatedVoucherNarration && entryModes.length > 0) {
    const allCash = entryModes.every((m) => m === 'CASH');
    const allBank = entryModes.every((m) => m !== 'CASH');
    if (allCash && /\bvia\s+(NET_BANKING|CHEQUE|CARD|UPI|BANK)\b/i.test(updatedVoucherNarration)) {
      updatedVoucherNarration = updatedVoucherNarration.replace(
        /\bvia\s+(NET_BANKING|CHEQUE|CARD|UPI|BANK)\b/i,
        'via CASH'
      );
      changed = true;
    } else if (allBank && /\bvia\s+CASH\b/i.test(updatedVoucherNarration)) {
      const targetMode = entryModes.length === 1 ? entryModes[0] : 'SPLIT';
      updatedVoucherNarration = updatedVoucherNarration.replace(
        /\bvia\s+CASH\b/i,
        `via ${targetMode}`
      );
      changed = true;
    }
  }

  if (!changed) {
    return { updated: voucher, changed: false };
  }

  return {
    updated: {
      ...voucher,
      entries: updatedEntries,
      narration: updatedVoucherNarration,
    },
    changed: true,
  };
}

/**
 * One-time idempotent repair that aligns payment split modes and accounts:
 * - CASH mode with a BANK account -> sets mode to linked voucher's bank mode (or BANK), keeps account.
 * - Bank mode with ACC_CASH -> sets CASH/ACC_CASH if linked voucher has cash entries, else points account to default bank.
 * - Fixes affected vouchers' entry narration only (never amounts or accounts).
 */
export function runSplitAccountConsistencyRepair(): SplitAccountConsistencyRepairReport {
  const hasMarker =
    typeof localStorage !== 'undefined' &&
    Boolean(localStorage.getItem(SPLIT_ACCOUNT_CONSISTENCY_MARKER_KEY));
  if (hasMarker) {
    return { skipped: true, invoices: 0, purchases: 0, vouchers: 0 };
  }

  const bankAccounts = db.getBankAccounts().filter((a) => a && a.accountType === 'BANK');
  const bankMap = new Map(bankAccounts.map((a) => [a.id, a]));
  const defaultBank = bankAccounts.find((a) => a.isDefault) || bankAccounts[0];
  const allVouchers = db.getVouchers();

  let invoicesRepaired = 0;
  let purchasesRepaired = 0;
  let vouchersRepaired = 0;
  const voucherRepairHints = new Map<string, Map<string, string>>();

  for (const inv of db.getInvoices()) {
    if (!inv.paymentSplits || inv.paymentSplits.length === 0) continue;
    const linkedVouchers = findLinkedVouchers(inv.id, inv.invoiceNumber, allVouchers);
    const { updated, changed, resolvedModesByAccount } = repairSplitsForDocument(
      inv.paymentSplits,
      linkedVouchers,
      bankMap,
      defaultBank
    );
    if (changed) {
      const nextPaymentMode = derivePaymentModeFromRepairedSplits(
        inv.paymentMode,
        updated,
        inv.balanceAmount || 0
      );
      db.saveInvoice(
        { ...inv, paymentSplits: updated, paymentMode: nextPaymentMode },
        { skipSettlementDerivation: true, skipParentReconciliation: true }
      );
      invoicesRepaired++;
      for (const v of linkedVouchers) {
        voucherRepairHints.set(v.id, resolvedModesByAccount);
      }
    }
  }

  for (const pur of db.getPurchases()) {
    if (!pur.paymentSplits || pur.paymentSplits.length === 0) continue;
    const linkedVouchers = findLinkedVouchers(pur.id, pur.billNumber, allVouchers);
    const { updated, changed, resolvedModesByAccount } = repairSplitsForDocument(
      pur.paymentSplits,
      linkedVouchers,
      bankMap,
      defaultBank
    );
    if (changed) {
      const nextPaymentMode = derivePaymentModeFromRepairedSplits(
        pur.paymentMode,
        updated,
        pur.balanceAmount || 0
      );
      db.savePurchase(
        { ...pur, paymentSplits: updated, paymentMode: nextPaymentMode },
        { skipSettlementDerivation: true }
      );
      purchasesRepaired++;
      for (const v of linkedVouchers) {
        voucherRepairHints.set(v.id, resolvedModesByAccount);
      }
    }
  }

  for (const v of allVouchers) {
    if (v.isCancelled || v.isReversed) continue;
    const hints = voucherRepairHints.get(v.id) || new Map<string, string>();
    const { updated, changed } = repairVoucherEntryNarration(v, bankMap, hints);
    if (changed) {
      db.savePaymentVoucher(updated, { skipDocumentUpdate: true });
      vouchersRepaired++;
    }
  }

  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(SPLIT_ACCOUNT_CONSISTENCY_MARKER_KEY, new Date().toISOString());
  }

  return {
    skipped: false,
    invoices: invoicesRepaired,
    purchases: purchasesRepaired,
    vouchers: vouchersRepaired,
  };
}
