import { db } from '../db.ts';
import type { PaymentSplit } from '../../models/invoice.ts';
import type { CashBankTransaction } from '../../models/bankAccount.ts';

export const ACCOUNT_ATTRIBUTION_MARKER_KEY = 'gst_account_attribution_v2';

export interface AccountAttributionMigrationReport {
  skipped: boolean;
  invoices: number;
  purchases: number;
  vouchers: number;
  transactions: number;
  expenses: number;
}

function fillMissingSplitsAccount(
  splits: PaymentSplit[],
  defaultBank: { id: string; accountName: string } | undefined
): { updated: PaymentSplit[]; changed: boolean } {
  let changed = false;
  const updated = splits.map((s) => {
    if (s.mode === 'CREDIT' || s.mode === 'CREDIT_NOTE') {
      return s;
    }
    if (s.accountId && s.accountId.trim() !== '') {
      return s;
    }
    if (s.mode === 'CASH') {
      changed = true;
      return {
        ...s,
        accountId: 'ACC_CASH',
        accountName: s.accountName || 'Cash-in-hand',
      };
    }
    if (defaultBank) {
      changed = true;
      return {
        ...s,
        accountId: defaultBank.id,
        accountName: s.accountName || defaultBank.accountName,
      };
    }
    return s;
  });
  return { updated, changed };
}

/**
 * One-time idempotent backfill that freezes historical account attribution:
 * - Fills missing `accountId` on invoice/purchase `paymentSplits` (and legacy non-split `bankAccountId`)
 * - Replaces generic `ACC_BANK` / `ACC_BANK_DEFAULT` on voucher entries with the default bank at migration time
 * - Fills missing `fromAccountId` / `toAccountId` on cash/bank transactions
 * - Never overwrites an existing non-empty accountId
 * - Records `gst_account_attribution_v1` timestamp in settings
 */
export function runAccountAttributionMigration(): AccountAttributionMigrationReport {
  const hasMarker =
    typeof localStorage !== 'undefined' &&
    Boolean(localStorage.getItem(ACCOUNT_ATTRIBUTION_MARKER_KEY));
  if (hasMarker) {
    return { skipped: true, invoices: 0, purchases: 0, vouchers: 0, transactions: 0, expenses: 0 };
  }

  const bankAccounts = db.getBankAccounts().filter((a) => a && a.accountType === 'BANK');
  const defaultBank = bankAccounts.find((a) => a.isDefault) || bankAccounts[0];

  let invoicesUpdated = 0;
  let purchasesUpdated = 0;
  let vouchersUpdated = 0;
  let transactionsUpdated = 0;
  let expensesUpdated = 0;

  // 1. Invoices
  for (const inv of db.getInvoices()) {
    if (inv.paymentSplits && inv.paymentSplits.length > 0) {
      const { updated, changed } = fillMissingSplitsAccount(inv.paymentSplits, defaultBank);
      if (changed) {
        db.saveInvoice(
          { ...inv, paymentSplits: updated },
          { skipSettlementDerivation: true, skipParentReconciliation: true }
        );
        invoicesUpdated++;
      }
    } else if (
      (inv.paidAmount || 0) > 0 &&
      inv.paymentMode !== 'CASH' &&
      inv.paymentMode !== 'CREDIT' &&
      !inv.bankAccountId &&
      defaultBank
    ) {
      db.saveInvoice(
        {
          ...inv,
          bankAccountId: defaultBank.id,
          bankAccountName: inv.bankAccountName || defaultBank.accountName,
        },
        { skipSettlementDerivation: true, skipParentReconciliation: true }
      );
      invoicesUpdated++;
    }
  }

  // 2. Purchases
  for (const pur of db.getPurchases()) {
    if (pur.paymentSplits && pur.paymentSplits.length > 0) {
      const { updated, changed } = fillMissingSplitsAccount(pur.paymentSplits, defaultBank);
      if (changed) {
        db.savePurchase(
          { ...pur, paymentSplits: updated },
          { skipSettlementDerivation: true }
        );
        purchasesUpdated++;
      }
    } else if (
      (pur.paidAmount || 0) > 0 &&
      pur.paymentMode !== 'CASH' &&
      pur.paymentMode !== 'CREDIT' &&
      !pur.bankAccountId &&
      defaultBank
    ) {
      db.savePurchase(
        {
          ...pur,
          bankAccountId: defaultBank.id,
          bankAccountName: pur.bankAccountName || defaultBank.accountName,
        },
        { skipSettlementDerivation: true }
      );
      purchasesUpdated++;
    }
  }

  // 3. Vouchers (replace generic ACC_BANK / ACC_BANK_DEFAULT only)
  if (defaultBank) {
    for (const v of db.getVouchers()) {
      let changed = false;
      const updatedEntries = (v.entries || []).map((e) => {
        if (e.accountId === 'ACC_BANK' || e.accountId === 'ACC_BANK_DEFAULT') {
          changed = true;
          return {
            ...e,
            accountId: defaultBank.id,
            accountName:
              e.accountName && e.accountName !== 'Bank Account'
                ? e.accountName
                : defaultBank.accountName,
          };
        }
        return e;
      });
      if (changed) {
        db.saveVoucher({ ...v, entries: updatedEntries });
        vouchersUpdated++;
      }
    }
  }

  // 4. Cash & Bank Transactions
  for (const txn of db.getCashBankTransactions()) {
    let fromId = txn.fromAccountId;
    let toId = txn.toAccountId;
    let changed = false;

    if (txn.type === 'DEPOSIT') {
      if (!fromId) {
        fromId = 'ACC_CASH';
        changed = true;
      }
      if (!toId && defaultBank) {
        toId = defaultBank.id;
        changed = true;
      }
    } else if (txn.type === 'WITHDRAWAL') {
      if (!fromId && defaultBank) {
        fromId = defaultBank.id;
        changed = true;
      }
      if (!toId) {
        toId = 'ACC_CASH';
        changed = true;
      }
    } else if (txn.type === 'TRANSFER') {
      if (!fromId && defaultBank) {
        fromId = defaultBank.id;
        changed = true;
      }
      if (!toId && defaultBank) {
        toId = defaultBank.id;
        changed = true;
      }
    } else if (txn.type === 'ADD_MONEY') {
      if (!toId) {
        toId = 'ACC_CASH';
        changed = true;
      }
    } else if (txn.type === 'REDUCE_MONEY') {
      if (!fromId) {
        fromId = 'ACC_CASH';
        changed = true;
      }
    }

    if (changed) {
      const updatedTxn: CashBankTransaction = {
        ...txn,
        ...(fromId ? { fromAccountId: fromId } : {}),
        ...(toId ? { toAccountId: toId } : {}),
      };
      db.saveCashBankTransaction(updatedTxn);
      transactionsUpdated++;
    }
  }

  // 5. Expenses
  for (const exp of db.getExpenses()) {
    if (exp.paymentMode === 'CASH') {
      if (!exp.cashAccountId || exp.cashAccountId.trim() === '') {
        db.saveExpense({
          ...exp,
          cashAccountId: 'ACC_CASH',
          cashAccountName: exp.cashAccountName || 'Cash-in-hand',
        });
        expensesUpdated++;
      }
    } else if ((!exp.bankAccountId || exp.bankAccountId.trim() === '') && defaultBank) {
      db.saveExpense({
        ...exp,
        bankAccountId: defaultBank.id,
        bankAccountName: exp.bankAccountName || defaultBank.accountName,
      });
      expensesUpdated++;
    }
  }

  const report: AccountAttributionMigrationReport = {
    skipped: false,
    invoices: invoicesUpdated,
    purchases: purchasesUpdated,
    vouchers: vouchersUpdated,
    transactions: transactionsUpdated,
    expenses: expensesUpdated,
  };

  console.info('[AccountAttributionMigration]', report);

  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(ACCOUNT_ATTRIBUTION_MARKER_KEY, new Date().toISOString());
  }

  return report;
}

export interface PrimaryBankSelfHealResult {
  updated: boolean;
  accountId?: string;
}

/**
 * Startup self-heal for the primary bank account:
 * If at least one BANK account exists and none has `isDefault: true`,
 * persists the first BANK account with `isDefault: true` via `db.saveBankAccount`.
 * Never runs while the attribution migration is still pending.
 */
export function ensurePrimaryBankDefault(): PrimaryBankSelfHealResult {
  const migrationDone =
    typeof localStorage === 'undefined' ||
    Boolean(localStorage.getItem(ACCOUNT_ATTRIBUTION_MARKER_KEY));
  if (!migrationDone) {
    return { updated: false };
  }

  const bankAccounts = db.getBankAccounts().filter((a) => a && a.accountType === 'BANK');
  if (bankAccounts.length === 0) {
    return { updated: false };
  }

  if (bankAccounts.some((a) => a.isDefault === true)) {
    return { updated: false };
  }

  const firstBank = bankAccounts[0];
  db.saveBankAccount({
    ...firstBank,
    isDefault: true,
    updatedAt: new Date().toISOString(),
  });

  return { updated: true, accountId: firstBank.id };
}
