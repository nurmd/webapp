import type { Party } from '../../models/party.ts';
import type { BankAccount, CashBankTransaction } from '../../models/bankAccount.ts';
import type { Invoice } from '../../models/invoice.ts';
import type { PurchaseBill } from '../../models/purchase.ts';
import type { Expense } from '../../models/expense.ts';
import type { Voucher } from './voucherTypes.ts';
import type { LoanAccount, LoanTransaction } from '../../models/loan.ts';
import type { SalaryPayment } from '../../models/employee.ts';

export interface DeleteBlock {
  entity: 'party' | 'bank_account';
  name: string;
  total: number;
  reasons: { label: string; count: number }[];
}

export function describeDeleteBlock(block: DeleteBlock): string {
  const kind = block.entity === 'party' ? 'party' : 'bank account';
  const parts = block.reasons.map((r) => `${r.count} ${r.label}`).join(', ');
  return `Cannot delete ${kind} "${block.name}" because it is referenced by ${block.total} record${block.total === 1 ? '' : 's'}: ${parts}.`;
}

export class EntityReferencedError extends Error {
  readonly entity: 'party' | 'bank_account';
  readonly entityId: string;
  readonly block: DeleteBlock;

  constructor(entity: 'party' | 'bank_account', entityId: string, block: DeleteBlock) {
    super(describeDeleteBlock(block));
    this.name = 'EntityReferencedError';
    this.entity = entity;
    this.entityId = entityId;
    this.block = block;
  }
}

export interface PartyReferenceCollections {
  invoices?: Invoice[];
  purchases?: PurchaseBill[];
  vouchers?: Voucher[];
  loans?: LoanAccount[];
  cashBankTxns?: CashBankTransaction[];
}

export function findPartyDeleteBlock(
  party: Pick<Party, 'id' | 'name'>,
  collections: PartyReferenceCollections
): DeleteBlock | null {
  const id = party.id;
  const reasons: { label: string; count: number }[] = [];

  const invoiceCount = (collections.invoices || []).filter((inv) => inv.partyId === id).length;
  if (invoiceCount > 0) reasons.push({ label: 'invoices', count: invoiceCount });

  const purchaseCount = (collections.purchases || []).filter((p) => p.supplierId === id).length;
  if (purchaseCount > 0) reasons.push({ label: 'purchases', count: purchaseCount });

  const voucherCount = (collections.vouchers || []).filter(
    (v) => v.partyId === id || v.entries?.some((e) => e.accountId === id)
  ).length;
  if (voucherCount > 0) reasons.push({ label: 'vouchers', count: voucherCount });

  const loanCount = (collections.loans || []).filter((l) => l.partyId === id).length;
  if (loanCount > 0) reasons.push({ label: 'loans', count: loanCount });

  const cashBankCount = (collections.cashBankTxns || []).filter((t) => {
    const raw = t as CashBankTransaction & { partyId?: string; entries?: Array<{ partyId?: string }> };
    return raw.partyId === id || raw.entries?.some((e) => e.partyId === id);
  }).length;
  if (cashBankCount > 0) reasons.push({ label: 'cash/bank transactions', count: cashBankCount });

  const total = reasons.reduce((sum, r) => sum + r.count, 0);
  if (total === 0) return null;

  return {
    entity: 'party',
    name: party.name || id,
    total,
    reasons,
  };
}

export interface BankAccountReferenceCollections {
  cashBankTxns?: CashBankTransaction[];
  expenses?: Expense[];
  purchases?: PurchaseBill[];
  invoices?: Invoice[];
  vouchers?: Voucher[];
  loans?: LoanAccount[];
  loanTransactions?: LoanTransaction[];
  salaryPayments?: SalaryPayment[];
}

export function findBankAccountDeleteBlock(
  account: Pick<BankAccount, 'id' | 'accountName'>,
  collections: BankAccountReferenceCollections
): DeleteBlock | null {
  const id = account.id;
  const reasons: { label: string; count: number }[] = [];

  const cashBankCount = (collections.cashBankTxns || []).filter((t) => {
    const raw = t as CashBankTransaction & {
      entries?: Array<{ accountId?: string; fromAccountId?: string; toAccountId?: string }>;
    };
    return (
      raw.fromAccountId === id ||
      raw.toAccountId === id ||
      raw.entries?.some((e) => e.accountId === id || e.fromAccountId === id || e.toAccountId === id)
    );
  }).length;
  if (cashBankCount > 0) reasons.push({ label: 'cash/bank transactions', count: cashBankCount });

  const expenseCount = (collections.expenses || []).filter(
    (e) => e.bankAccountId === id || e.cashAccountId === id
  ).length;
  if (expenseCount > 0) reasons.push({ label: 'expenses', count: expenseCount });

  const purchaseCount = (collections.purchases || []).filter(
    (p) =>
      p.bankAccountId === id ||
      p.cashAccountId === id ||
      p.paymentSplits?.some((s) => s.accountId === id)
  ).length;
  if (purchaseCount > 0) reasons.push({ label: 'purchases', count: purchaseCount });

  const invoiceCount = (collections.invoices || []).filter(
    (inv) =>
      inv.bankAccountId === id ||
      inv.cashAccountId === id ||
      inv.paymentSplits?.some((s) => s.accountId === id)
  ).length;
  if (invoiceCount > 0) reasons.push({ label: 'invoices', count: invoiceCount });

  const voucherCount = (collections.vouchers || []).filter(
    (v) => v.entries?.some((e) => e.accountId === id)
  ).length;
  if (voucherCount > 0) reasons.push({ label: 'vouchers', count: voucherCount });

  const loanTxnCount = (collections.loanTransactions || []).filter(
    (lt) => lt.bankAccountId === id
  ).length;
  if (loanTxnCount > 0) reasons.push({ label: 'loan transactions', count: loanTxnCount });

  const loanCount = (collections.loans || []).filter(
    (l) => (l as LoanAccount & { bankAccountId?: string }).bankAccountId === id
  ).length;
  if (loanCount > 0) reasons.push({ label: 'loans', count: loanCount });

  const salaryCount = (collections.salaryPayments || []).filter(
    (sp) => sp.bankAccountId === id || sp.cashAccountId === id
  ).length;
  if (salaryCount > 0) reasons.push({ label: 'salary payments', count: salaryCount });

  const total = reasons.reduce((sum, r) => sum + r.count, 0);
  if (total === 0) return null;

  return {
    entity: 'bank_account',
    name: account.accountName || id,
    total,
    reasons,
  };
}
