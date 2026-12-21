import type { Voucher, JournalEntryLine } from './voucherTypes.ts';
import { toPaise, fromPaise, absPaise } from '../money.ts';
import { readPaiseOr } from './paisePersistence.ts';
import { todayLocalISODate } from '../utils/localDate.ts';
import { isBankTenderMode } from './paymentSplitUtils.ts';

/**
 * Validates that debit and credit amounts in a voucher match exactly.
 */
export function validateVoucherBalance(entries: JournalEntryLine[]): { isBalanced: boolean; diff: number } {
  const debitPaise = entries.reduce((sum, e) => sum + readPaiseOr(e, 'debit', 0), 0);
  const creditPaise = entries.reduce((sum, e) => sum + readPaiseOr(e, 'credit', 0), 0);
  const diff = fromPaise(absPaise(debitPaise - creditPaise));
  return {
    isBalanced: diff === 0,
    diff,
  };
}

export interface PaymentSplitTender {
  id?: string;
  mode: 'CASH' | 'BANK' | 'UPI' | 'CARD' | 'CHEQUE' | 'NET_BANKING' | string;
  amount: number;
  reference?: string;
  referenceNo?: string;
  accountId?: string;
  accountName?: string;
}
export type VoucherPaymentSplit = PaymentSplitTender;

/**
 * Resolves accountId and accountName for split tender modes:
 * - CASH -> ACC_CASH, 'Cash-in-hand'
 * - UPI -> ACC_BANK, 'Bank Account (UPI)'
 * - CARD -> ACC_BANK, 'Bank Account (Card)'
 * - CHEQUE -> ACC_BANK, 'Bank Account (Cheque)'
 * - BANK / NET_BANKING -> ACC_BANK, 'Bank Account'
 * Respects split.accountId and split.accountName if custom accounts are provided.
 */
export function resolveAccountForSplit(
  split: {
    mode: string;
    accountId?: string;
    accountName?: string;
  },
  defaultBankAccountId?: string,
  defaultBankAccountName?: string
): { accountId: string; accountName: string } {
  const modeUpper = (split.mode || '').toUpperCase().trim();
  if (modeUpper === 'CASH') {
    return {
      accountId: 'ACC_CASH',
      accountName: 'Cash-in-hand',
    };
  }

  const isBankMode = isBankTenderMode(modeUpper);
  const candidateAccountId =
    isBankMode && split.accountId === 'ACC_CASH' ? undefined : split.accountId;

  // 1. If a compatible split.accountId is provided, resolve it
  if (candidateAccountId) {
    let resolvedName =
      isBankMode && split.accountName === 'Cash-in-hand' ? undefined : split.accountName;
    if (!resolvedName) {
      if (candidateAccountId === 'ACC_CASH') {
        resolvedName = 'Cash-in-hand';
      } else if (defaultBankAccountId && candidateAccountId === defaultBankAccountId && defaultBankAccountName) {
        resolvedName = defaultBankAccountName;
      } else {
        if (modeUpper === 'UPI') resolvedName = 'Bank Account (UPI)';
        else if (modeUpper === 'CARD') resolvedName = 'Bank Account (Card)';
        else if (modeUpper === 'CHEQUE') resolvedName = 'Bank Account (Cheque)';
        else resolvedName = 'Bank Account';
      }
    }
    return { accountId: candidateAccountId, accountName: resolvedName };
  }

  const fallbackId =
    defaultBankAccountId && defaultBankAccountId !== 'ACC_CASH'
      ? defaultBankAccountId
      : 'ACC_BANK';
  let defaultName: string;
  if (defaultBankAccountName && defaultBankAccountName !== 'Cash-in-hand') {
    defaultName = defaultBankAccountName;
  } else if (modeUpper === 'UPI') {
    defaultName = 'Bank Account (UPI)';
  } else if (modeUpper === 'CARD') {
    defaultName = 'Bank Account (Card)';
  } else if (modeUpper === 'CHEQUE') {
    defaultName = 'Bank Account (Cheque)';
  } else {
    defaultName = 'Bank Account';
  }

  return {
    accountId: fallbackId,
    accountName:
      (split.accountName && split.accountName !== 'Cash-in-hand' ? split.accountName : undefined) ||
      defaultName,
  };
}

/**
 * Generates automated Double-Entry Journal Voucher for a GST Sales Invoice.
 * Supports:
 * - Section 170 CGST Act round-off balancing via ACC_ROUND_OFF
 * - Multi-tender split payment debits (Cash, Bank/UPI, Customer Credit)
 */
export function createSalesInvoiceVoucher(params: {
  id?: string;
  invoiceId?: string;
  invoiceNumber: string;
  date: string;
  customerName: string;
  customerId: string;
  taxableAmount: number;
  cgstAmount?: number;
  sgstAmount?: number;
  igstAmount?: number;
  cessAmount?: number;
  grandTotal: number;
  isCashSale?: boolean;
  bankAccountId?: string;
  bankAccountName?: string;
  roundOff?: number;
  paymentSplits?: VoucherPaymentSplit[];
}): Voucher {
  const entries: JournalEntryLine[] = [];
  const cgstPaise = toPaise(params.cgstAmount || 0);
  const sgstPaise = toPaise(params.sgstAmount || 0);
  const igstPaise = toPaise(params.igstAmount || 0);
  const cessPaise = toPaise(params.cessAmount || 0);
  const totalTaxPaise = cgstPaise + sgstPaise + igstPaise + cessPaise;
  const taxableAmountPaise = toPaise(params.taxableAmount);
  const netAmountPaise = taxableAmountPaise + totalTaxPaise;
  const grandTotalPaise = toPaise(params.grandTotal);

  // Determine round-off delta
  const roundOffPaise =
    params.roundOff !== undefined
      ? toPaise(params.roundOff)
      : grandTotalPaise - netAmountPaise;

  // 1. Debits: Cash, Bank, or Customer Accounts (Split Tenders or Single Account)
  const activeSplits = (params.paymentSplits || []).filter((s) => Number(s.amount) > 0);

  if (activeSplits.length > 0) {
    let totalSplitDebitPaise = 0;

    activeSplits.forEach((split) => {
      const splitAmountPaise = toPaise(Number(split.amount));
      totalSplitDebitPaise += splitAmountPaise;

      if (split.mode === 'CREDIT') {
        entries.push({
          accountId: params.customerId,
          accountName: params.customerName,
          debit: fromPaise(splitAmountPaise),
          credit: 0,
          narration: `Sales Bill #${params.invoiceNumber} (On Credit)`,
        });
      } else {
        const { accountId, accountName } = resolveAccountForSplit(split, params.bankAccountId, params.bankAccountName);
        entries.push({
          accountId,
          accountName,
          debit: fromPaise(splitAmountPaise),
          credit: 0,
          narration: `Sales Bill #${params.invoiceNumber} (${split.mode})`,
        });
      }
    });

    // Allocate unassigned remainder to customer receivable if no explicit credit split exists
    const hasCreditSplit = activeSplits.some((s) => s.mode === 'CREDIT');
    const remainingBalancePaise = grandTotalPaise - totalSplitDebitPaise;
    if (remainingBalancePaise > 0 && !hasCreditSplit) {
      entries.push({
        accountId: params.customerId,
        accountName: params.customerName,
        debit: fromPaise(remainingBalancePaise),
        credit: 0,
        narration: `Sales Bill #${params.invoiceNumber} (Balance Due)`,
      });
    }
  } else {
    // Single debit: Cash or Customer Account
    entries.push({
      accountId: params.isCashSale ? 'ACC_CASH' : params.customerId,
      accountName: params.isCashSale ? 'Cash-in-hand' : params.customerName,
      debit: fromPaise(grandTotalPaise),
      credit: 0,
      narration: `Sales Bill #${params.invoiceNumber}`,
    });
  }

  // 2. Round-off Debit (when roundOff < 0: discount/expense on sales)
  if (roundOffPaise < 0) {
    entries.push({
      accountId: 'ACC_ROUND_OFF',
      accountName: 'Round Off Account',
      debit: fromPaise(absPaise(roundOffPaise)),
      credit: 0,
      narration: `Round off adjustment for #${params.invoiceNumber}`,
    });
  }

  // 3. Credits: Sales Account (Taxable Value)
  entries.push({
    accountId: 'ACC_SALES',
    accountName: 'GST Sales Account',
    debit: 0,
    credit: fromPaise(taxableAmountPaise),
    narration: `Sales Revenue against #${params.invoiceNumber}`,
  });

  // 4. Credits: Output Taxes
  if (cgstPaise > 0) {
    entries.push({
      accountId: 'ACC_OUTPUT_CGST',
      accountName: 'Output CGST Account',
      debit: 0,
      credit: fromPaise(cgstPaise),
    });
  }

  if (sgstPaise > 0) {
    entries.push({
      accountId: 'ACC_OUTPUT_SGST',
      accountName: 'Output SGST Account',
      debit: 0,
      credit: fromPaise(sgstPaise),
    });
  }

  if (igstPaise > 0) {
    entries.push({
      accountId: 'ACC_OUTPUT_IGST',
      accountName: 'Output IGST Account',
      debit: 0,
      credit: fromPaise(igstPaise),
    });
  }

  if (cessPaise > 0) {
    entries.push({
      accountId: 'ACC_OUTPUT_CESS',
      accountName: 'Output GST Cess Account',
      debit: 0,
      credit: fromPaise(cessPaise),
    });
  }

  // 5. Round-off Credit (when roundOff > 0: income on sales)
  if (roundOffPaise > 0) {
    entries.push({
      accountId: 'ACC_ROUND_OFF',
      accountName: 'Round Off Account',
      debit: 0,
      credit: fromPaise(roundOffPaise),
      narration: `Round off adjustment for #${params.invoiceNumber}`,
    });
  }

  return {
    id: params.id || `VCH-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
    voucherNumber: `VCH-SAL-${params.invoiceNumber}`,
    voucherType: 'SALES',
    date: params.date,
    referenceNo: params.invoiceNumber,
    entries,
    narration: `Being goods/services sold vide invoice #${params.invoiceNumber}`,
    totalAmount: fromPaise(grandTotalPaise),
    createdAt: new Date().toISOString(),
  };
}

/**
 * Generates automated Double-Entry Journal Voucher for a GST Inward Purchase Bill (ITC).
 * Supports:
 * - Section 170 CGST Act round-off balancing via ACC_ROUND_OFF
 * - Multi-tender split payment credits (Cash, Bank/UPI, Supplier Credit)
 */
export function createPurchaseInvoiceVoucher(params: {
  id?: string;
  billId?: string;
  billNumber: string;
  date: string;
  supplierName: string;
  supplierId: string;
  taxableAmount: number;
  cgstAmount?: number;
  sgstAmount?: number;
  igstAmount?: number;
  cessAmount?: number;
  grandTotal: number;
  isCashPurchase?: boolean;
  bankAccountId?: string;
  bankAccountName?: string;
  roundOff?: number;
  paymentSplits?: VoucherPaymentSplit[];
}): Voucher {
  const entries: JournalEntryLine[] = [];
  const cgstPaise = toPaise(params.cgstAmount || 0);
  const sgstPaise = toPaise(params.sgstAmount || 0);
  const igstPaise = toPaise(params.igstAmount || 0);
  const cessPaise = toPaise(params.cessAmount || 0);
  const totalTaxPaise = cgstPaise + sgstPaise + igstPaise + cessPaise;
  const taxableAmountPaise = toPaise(params.taxableAmount);
  const netAmountPaise = taxableAmountPaise + totalTaxPaise;
  const grandTotalPaise = toPaise(params.grandTotal);

  // Determine round-off delta
  const roundOffPaise =
    params.roundOff !== undefined
      ? toPaise(params.roundOff)
      : grandTotalPaise - netAmountPaise;

  // 1. Debits: Purchase Account (Taxable Value)
  entries.push({
    accountId: 'ACC_PURCHASE',
    accountName: 'GST Purchase Account',
    debit: fromPaise(taxableAmountPaise),
    credit: 0,
    narration: `Purchases against bill #${params.billNumber}`,
  });

  // 2. Debits: Input Taxes (ITC Asset Claims)
  if (cgstPaise > 0) {
    entries.push({
      accountId: 'ACC_INPUT_CGST',
      accountName: 'Input CGST (ITC) Account',
      debit: fromPaise(cgstPaise),
      credit: 0,
    });
  }

  if (sgstPaise > 0) {
    entries.push({
      accountId: 'ACC_INPUT_SGST',
      accountName: 'Input SGST (ITC) Account',
      debit: fromPaise(sgstPaise),
      credit: 0,
    });
  }

  if (igstPaise > 0) {
    entries.push({
      accountId: 'ACC_INPUT_IGST',
      accountName: 'Input IGST (ITC) Account',
      debit: fromPaise(igstPaise),
      credit: 0,
    });
  }

  if (cessPaise > 0) {
    entries.push({
      accountId: 'ACC_INPUT_CESS',
      accountName: 'Input GST Cess (ITC) Account',
      debit: fromPaise(cessPaise),
      credit: 0,
    });
  }

  // 3. Round-off Debit (when roundOff > 0: expense on purchase)
  if (roundOffPaise > 0) {
    entries.push({
      accountId: 'ACC_ROUND_OFF',
      accountName: 'Round Off Account',
      debit: fromPaise(roundOffPaise),
      credit: 0,
      narration: `Round off expense for bill #${params.billNumber}`,
    });
  }

  // 4. Credits: Cash, Bank, or Supplier Accounts (Split Tenders or Single Account)
  const activeSplits = (params.paymentSplits || []).filter((s) => Number(s.amount) > 0);

  if (activeSplits.length > 0) {
    let totalSplitCreditPaise = 0;

    activeSplits.forEach((split) => {
      const splitAmountPaise = toPaise(Number(split.amount));
      totalSplitCreditPaise += splitAmountPaise;

      if (split.mode === 'CREDIT') {
        entries.push({
          accountId: params.supplierId,
          accountName: params.supplierName,
          debit: 0,
          credit: fromPaise(splitAmountPaise),
          narration: `Payable for bill #${params.billNumber} (On Credit)`,
        });
      } else {
        const { accountId, accountName } = resolveAccountForSplit(split, params.bankAccountId, params.bankAccountName);
        entries.push({
          accountId,
          accountName,
          debit: 0,
          credit: fromPaise(splitAmountPaise),
          narration: `Paid bill #${params.billNumber} (${split.mode})`,
        });
      }
    });

    // Allocate unassigned remainder to supplier liability if no explicit credit split exists
    const hasCreditSplit = activeSplits.some((s) => s.mode === 'CREDIT');
    const remainingBalancePaise = grandTotalPaise - totalSplitCreditPaise;
    if (remainingBalancePaise > 0 && !hasCreditSplit) {
      entries.push({
        accountId: params.supplierId,
        accountName: params.supplierName,
        debit: 0,
        credit: fromPaise(remainingBalancePaise),
        narration: `Payable for bill #${params.billNumber} (Balance Due)`,
      });
    }
  } else {
    // Single credit: Cash or Supplier Account
    entries.push({
      accountId: params.isCashPurchase ? 'ACC_CASH' : params.supplierId,
      accountName: params.isCashPurchase ? 'Cash-in-hand' : params.supplierName,
      debit: 0,
      credit: fromPaise(grandTotalPaise),
      narration: `Payable for bill #${params.billNumber}`,
    });
  }

  // 5. Round-off Credit (when roundOff < 0: discount/income on purchase)
  if (roundOffPaise < 0) {
    entries.push({
      accountId: 'ACC_ROUND_OFF',
      accountName: 'Round Off Account',
      debit: 0,
      credit: fromPaise(absPaise(roundOffPaise)),
      narration: `Round off income/discount for bill #${params.billNumber}`,
    });
  }

  return {
    id: params.id || `VCH-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
    voucherNumber: `VCH-PUR-${params.billNumber}`,
    voucherType: 'PURCHASE',
    date: params.date,
    referenceNo: params.billNumber,
    entries,
    narration: `Being goods/services purchased vide bill #${params.billNumber}`,
    totalAmount: fromPaise(grandTotalPaise),
    createdAt: new Date().toISOString(),
  };
}

/**
 * Returns an ISO timestamp exactly 1 second (1000ms) after the given document createdAt,
 * so upfront payment vouchers naturally sort newer than their parent document in passbooks.
 * Falls back to `Date.now() + 1000` when the base timestamp is missing or invalid.
 */
export function getLinkedPaymentCreatedAt(documentCreatedAt?: string): string {
  const baseMs = documentCreatedAt ? new Date(documentCreatedAt).getTime() : NaN;
  const resolvedBaseMs = Number.isFinite(baseMs) ? baseMs : Date.now();
  return new Date(resolvedBaseMs + 1000).toISOString();
}

/**
 * Generates automated Double-Entry Journal Voucher for Payment Received (Receipt Voucher / Payment In).
 * Debit: Cash/Bank Account
 * Credit: Customer Ledger Account
 */
export function createPaymentReceiptVoucher(params: {
  voucherId?: string;
  receiptNumber?: string;
  voucherNumber?: string;
  date: string;
  customerName: string;
  customerId: string;
  amount?: number;
  discount?: number;
  paymentMode?: string;
  bankAccountId?: string;
  bankAccountName?: string;
  mode?: string;
  referenceNo?: string;
  narration?: string;
  paymentSplits?: PaymentSplitTender[];
}): Voucher {
  const receiptNum = params.receiptNumber || params.voucherNumber || `RCPT-${Date.now().toString().slice(-6)}`;
  const activeSplits = (params.paymentSplits || []).filter((s) => (s.mode || '').toUpperCase() !== 'CREDIT' && Number(s.amount) > 0);
  const entries: JournalEntryLine[] = [];
  const discountPaise = toPaise(params.discount || 0);
  const discount = fromPaise(discountPaise);

  let totalCashBankPaise = 0;

  if (activeSplits.length > 0) {
    activeSplits.forEach((split) => {
      const splitAmtPaise = toPaise(Number(split.amount));
      totalCashBankPaise += splitAmtPaise;
      const { accountId, accountName } = resolveAccountForSplit(split, params.bankAccountId, params.bankAccountName);
      const splitRef = split.reference || split.referenceNo;
      const refSuffix = splitRef ? ` (Ref: ${splitRef})` : '';

      entries.push({
        accountId,
        accountName,
        debit: fromPaise(splitAmtPaise),
        credit: 0,
        narration: `Payment received via ${split.mode}${refSuffix}`,
      });
    });
  } else {
    const singleMode = params.paymentMode || params.mode || 'CASH';
    totalCashBankPaise = toPaise(Number(params.amount || 0));
    const { accountId, accountName } = resolveAccountForSplit({
      mode: singleMode,
      accountId: params.bankAccountId,
      accountName: params.bankAccountName,
    });

    const resolvedBankName =
      accountId !== 'ACC_CASH' && params.bankAccountName && params.bankAccountName !== 'Cash-in-hand'
        ? params.bankAccountName
        : undefined;
    entries.push({
      accountId,
      accountName,
      debit: fromPaise(totalCashBankPaise),
      credit: 0,
      narration: `Payment received via ${singleMode}${resolvedBankName ? ` (${resolvedBankName})` : ''}`,
    });
  }

  if (discountPaise > 0) {
    entries.push({
      accountId: 'ACC_EXPENSE_DISCOUNT',
      accountName: 'Discount Allowed',
      debit: discount,
      credit: 0,
      narration: `Cash discount allowed on receipt #${receiptNum}`,
    });
  }

  const effectiveCreditPaise = totalCashBankPaise + discountPaise;
  const effectiveCredit = fromPaise(effectiveCreditPaise);
  entries.push({
    accountId: params.customerId,
    accountName: params.customerName,
    debit: 0,
    credit: effectiveCredit,
    narration: params.narration || `Receipt against dues #${receiptNum}`,
  });

  return {
    id: params.voucherId || `VCH-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
    voucherNumber: `VCH-RCPT-${receiptNum}`,
    voucherType: 'RECEIPT',
    date: params.date,
    referenceNo: params.referenceNo || receiptNum,
    entries,
    narration: params.narration || `Payment received from ${params.customerName} via ${params.paymentMode || params.mode || 'SPLIT'}${discountPaise > 0 ? ` (Discount: ₹${discount.toFixed(2)})` : ''}`,
    totalAmount: effectiveCredit,
    createdAt: new Date().toISOString(),
  };
}

/**
 * Generates automated Double-Entry Journal Voucher for Payment Made (Payment Out).
 * Debit: Supplier Ledger Account
 * Credit: Cash/Bank Account
 */
export function createPaymentOutVoucher(params: {
  voucherId?: string;
  voucherNumber?: string;
  receiptNumber?: string;
  date: string;
  supplierName: string;
  supplierId: string;
  amount?: number;
  discount?: number;
  paymentMode?: string;
  bankAccountId?: string;
  bankAccountName?: string;
  mode?: string;
  referenceNo?: string;
  narration?: string;
  paymentSplits?: PaymentSplitTender[];
}): Voucher {
  const vouchNum = params.voucherNumber || params.receiptNumber || `PYMT-${Date.now().toString().slice(-6)}`;
  const activeSplits = (params.paymentSplits || []).filter((s) => (s.mode || '').toUpperCase() !== 'CREDIT' && Number(s.amount) > 0);
  const entries: JournalEntryLine[] = [];
  const discountPaise = toPaise(params.discount || 0);
  const discount = fromPaise(discountPaise);

  let totalCashBankPaise = 0;
  const splitEntries: JournalEntryLine[] = [];

  if (activeSplits.length > 0) {
    activeSplits.forEach((split) => {
      const splitAmtPaise = toPaise(Number(split.amount));
      totalCashBankPaise += splitAmtPaise;
      const { accountId, accountName } = resolveAccountForSplit(split, params.bankAccountId, params.bankAccountName);
      const splitRef = split.reference || split.referenceNo;
      const refSuffix = splitRef ? ` (Ref: ${splitRef})` : '';

      splitEntries.push({
        accountId,
        accountName,
        debit: 0,
        credit: fromPaise(splitAmtPaise),
        narration: `Paid via ${split.mode}${refSuffix}`,
      });
    });
  } else {
    const singleMode = params.paymentMode || params.mode || 'CASH';
    totalCashBankPaise = toPaise(Number(params.amount || 0));
    const { accountId, accountName } = resolveAccountForSplit({
      mode: singleMode,
      accountId: params.bankAccountId,
      accountName: params.bankAccountName,
    });

    const resolvedBankName =
      accountId !== 'ACC_CASH' && params.bankAccountName && params.bankAccountName !== 'Cash-in-hand'
        ? params.bankAccountName
        : undefined;
    splitEntries.push({
      accountId,
      accountName,
      debit: 0,
      credit: fromPaise(totalCashBankPaise),
      narration: `Paid via ${singleMode}${resolvedBankName ? ` (${resolvedBankName})` : ''}`,
    });
  }

  const effectiveDebitPaise = totalCashBankPaise + discountPaise;
  const effectiveDebit = fromPaise(effectiveDebitPaise);
  entries.push({
    accountId: params.supplierId,
    accountName: params.supplierName,
    debit: effectiveDebit,
    credit: 0,
    narration: params.narration || `Payment made towards dues #${vouchNum}`,
  });
  entries.push(...splitEntries);

  if (discountPaise > 0) {
    entries.push({
      accountId: 'ACC_INCOME_DISCOUNT',
      accountName: 'Discount Received',
      debit: 0,
      credit: discount,
      narration: `Cash discount received on payment #${vouchNum}`,
    });
  }

  return {
    id: params.voucherId || `VCH-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
    voucherNumber: `VCH-PYMT-${vouchNum}`,
    voucherType: 'PAYMENT',
    date: params.date,
    referenceNo: params.referenceNo || vouchNum,
    entries,
    narration: params.narration || `Payment disbursed to ${params.supplierName} via ${params.paymentMode || params.mode || 'SPLIT'}${discountPaise > 0 ? ` (Discount: ₹${discount.toFixed(2)})` : ''}`,
    totalAmount: effectiveDebit,
    createdAt: new Date().toISOString(),
  };
}

/**
 * Generates automated Double-Entry Journal Voucher for Reverse Charge Mechanism (RCM) liability and ITC.
 * Under Section 9(3)/9(4) CGST Act:
 * Debit: Input Tax Credit (RCM) Asset Accounts (CGST/SGST/IGST/Cess)
 * Credit: Output GST Payable under Reverse Charge Accounts (CGST/SGST/IGST/Cess)
 */
export function createRcmJournalVoucher(params: {
  id?: string;
  billId?: string;
  billNumber: string;
  date: string;
  supplierName: string;
  supplierId: string;
  cgstAmount?: number;
  sgstAmount?: number;
  igstAmount?: number;
  cessAmount?: number;
  totalTax: number;
}): Voucher {
  const entries: JournalEntryLine[] = [];
  const cgst = params.cgstAmount || 0;
  const sgst = params.sgstAmount || 0;
  const igst = params.igstAmount || 0;
  const cess = params.cessAmount || 0;

  // 1. Debits: Input Tax Credit (RCM) Asset Claim
  if (cgst > 0) {
    entries.push({
      accountId: 'ACC_INPUT_CGST_RCM',
      accountName: 'Input CGST (RCM) Account',
      debit: cgst,
      credit: 0,
      narration: `ITC under RCM against bill #${params.billNumber}`,
    });
  }
  if (sgst > 0) {
    entries.push({
      accountId: 'ACC_INPUT_SGST_RCM',
      accountName: 'Input SGST (RCM) Account',
      debit: sgst,
      credit: 0,
      narration: `ITC under RCM against bill #${params.billNumber}`,
    });
  }
  if (igst > 0) {
    entries.push({
      accountId: 'ACC_INPUT_IGST_RCM',
      accountName: 'Input IGST (RCM) Account',
      debit: igst,
      credit: 0,
      narration: `ITC under RCM against bill #${params.billNumber}`,
    });
  }
  if (cess > 0) {
    entries.push({
      accountId: 'ACC_INPUT_CESS_RCM',
      accountName: 'Input Cess (RCM) Account',
      debit: cess,
      credit: 0,
      narration: `ITC Cess under RCM against bill #${params.billNumber}`,
    });
  }

  // 2. Credits: GST Output Tax Payable (RCM) Liability
  if (cgst > 0) {
    entries.push({
      accountId: 'ACC_OUTPUT_CGST_RCM',
      accountName: 'Output CGST Payable (RCM) Account',
      debit: 0,
      credit: cgst,
      narration: `RCM tax payable against bill #${params.billNumber}`,
    });
  }
  if (sgst > 0) {
    entries.push({
      accountId: 'ACC_OUTPUT_SGST_RCM',
      accountName: 'Output SGST Payable (RCM) Account',
      debit: 0,
      credit: sgst,
      narration: `RCM tax payable against bill #${params.billNumber}`,
    });
  }
  if (igst > 0) {
    entries.push({
      accountId: 'ACC_OUTPUT_IGST_RCM',
      accountName: 'Output IGST Payable (RCM) Account',
      debit: 0,
      credit: igst,
      narration: `RCM tax payable against bill #${params.billNumber}`,
    });
  }
  if (cess > 0) {
    entries.push({
      accountId: 'ACC_OUTPUT_CESS_RCM',
      accountName: 'Output Cess Payable (RCM) Account',
      debit: 0,
      credit: cess,
      narration: `RCM Cess payable against bill #${params.billNumber}`,
    });
  }

  return {
    id: params.id || (params.billId ? `VCH-RCM-${params.billId}` : `VCH-RCM-${Date.now()}`),
    voucherNumber: `VCH-RCM-${params.billNumber}`,
    voucherType: 'JOURNAL',
    date: params.date,
    referenceNo: params.billNumber,
    entries,
    narration: `Automated RCM liability & ITC journal entry for Purchase Bill #${params.billNumber} from ${params.supplierName}`,
    totalAmount: params.totalTax,
    createdAt: new Date().toISOString(),
  };
}

/**
 * Generates an automated Contra/Reversal Journal Voucher that swaps all debits and credits of a voucher,
 * maintaining statutory audit trail integrity without hard-deleting posted vouchers.
 */
export function createReversalVoucher(params: {
  originalVoucher: Voucher;
  reason?: string;
  date?: string;
  id?: string;
}): Voucher {
  const orig = params.originalVoucher;
  const date = params.date || todayLocalISODate();

  const reversedEntries: JournalEntryLine[] = orig.entries.map((entry) => ({
    accountId: entry.accountId,
    accountName: entry.accountName,
    debit: entry.credit,
    credit: entry.debit,
    narration: `Reversal: ${entry.narration || ''}`.trim(),
  }));

  const prefix = orig.voucherNumber.startsWith('VCH-')
    ? orig.voucherNumber.replace(/^VCH-/, 'VCH-REV-')
    : `VCH-REV-${orig.voucherNumber}`;

  return {
    id: params.id || `VCH-REV-${orig.id}-${Date.now().toString(36)}`,
    voucherNumber: prefix,
    voucherType: 'JOURNAL',
    date,
    referenceNo: orig.referenceNo || orig.voucherNumber,
    entries: reversedEntries,
    narration: params.reason || `Reversal of voucher #${orig.voucherNumber}`,
    totalAmount: orig.totalAmount,
    createdAt: new Date().toISOString(),
    isReversed: false,
    reversalOfVoucherId: orig.id,
  };
}

