import type { BankAccount, CashBankTransaction } from '../../models/bankAccount.ts';
import type { Invoice } from '../../models/invoice.ts';
import type { PurchaseBill } from '../../models/purchase.ts';
import type { Expense } from '../../models/expense.ts';
import type { Voucher } from './voucherTypes.ts';
import type { LoanTransaction } from '../../models/loan.ts';
import { addPaise, fromPaise, subPaise, toPaise } from '../money.ts';
import { readPaiseOr, readRupeeOr } from './paisePersistence.ts';

export interface CashFlowLineItem {
  id: string;
  date: string;
  title: string;
  category: 'OPERATING' | 'FINANCING' | 'INVESTING';
  flow: 'INFLOW' | 'OUTFLOW';
  amount: number;
  mode: string;
  referenceNo?: string;
  counterparty?: string;
}

export interface CashFlowSection {
  title: string;
  totalInflow: number;
  totalOutflow: number;
  netCashFlow: number;
  items: CashFlowLineItem[];
}

export interface CashFlowStatementResult {
  openingLiquidBalance: number;
  operatingActivities: CashFlowSection;
  financingActivities: CashFlowSection;
  investingActivities: CashFlowSection;
  totalInflows: number;
  totalOutflows: number;
  netCashFlow: number;
  closingLiquidBalance: number;
}

export function computeCashFlowStatement(params: {
  accounts: BankAccount[];
  invoices: Invoice[];
  purchases: PurchaseBill[];
  expenses: Expense[];
  vouchers?: Voucher[];
  transactions?: CashBankTransaction[];
  loanTransactions?: LoanTransaction[];
}): CashFlowStatementResult {
  const {
    accounts = [],
    invoices = [],
    purchases = [],
    expenses = [],
    vouchers = [],
    transactions = [],
    loanTransactions = [],
  } = params;

  // 1. Opening balance from all cash and bank accounts
  const openingLiquidBalancePaise = accounts.reduce((s, a) => addPaise(s, readPaiseOr(a, 'openingBalance', 0)), 0);

  const operatingItems: CashFlowLineItem[] = [];
  const financingItems: CashFlowLineItem[] = [];
  const investingItems: CashFlowLineItem[] = [];

  // Build voucher-allocation suppression maps (matching cashBankCalculator.ts)
  const chronological = <T extends { date?: string; createdAt?: string }>(a: T, b: T): number => {
    const aKey = `${a.date || ''}|${a.createdAt || ''}`;
    const bKey = `${b.date || ''}|${b.createdAt || ''}`;
    return aKey.localeCompare(bKey);
  };

  const allocatedReceiptsByInvoice: Record<string, number> = {};
  const legacyPartyVoucherReceipts: Record<string, number> = {};
  const allocatedPaymentsByPurchase: Record<string, number> = {};
  const legacySupplierVoucherPayments: Record<string, number> = {};

  for (const v of vouchers) {
    if (!v || v.isReversed || v.isCancelled) continue;
    if (v.voucherType === 'RECEIPT') {
      if (v.paymentAllocations && v.paymentAllocations.length > 0) {
        for (const alloc of v.paymentAllocations) {
          if (alloc && alloc.documentType === 'INVOICE' && alloc.documentId) {
            allocatedReceiptsByInvoice[alloc.documentId] = addPaise(
              allocatedReceiptsByInvoice[alloc.documentId] || 0,
              toPaise(alloc.amount || 0)
            );
          }
        }
      } else if (v.sourceDocumentType === 'INVOICE' && v.sourceDocumentId) {
        allocatedReceiptsByInvoice[v.sourceDocumentId] = addPaise(
          allocatedReceiptsByInvoice[v.sourceDocumentId] || 0,
          toPaise(v.totalAmount || 0)
        );
      } else {
        const partyKeys = new Set<string>();
        if (v.partyId) partyKeys.add(v.partyId.trim().toLowerCase());
        if (v.partyName) partyKeys.add(v.partyName.trim().toLowerCase());
        (v.entries || []).forEach((e) => {
          if (!e) return;
          if (e.accountId && e.accountId !== 'ACC_CASH' && e.accountId !== 'ACC_BANK' && !e.accountId.startsWith('BANK') && !e.accountId.startsWith('ACC_BANK')) {
            partyKeys.add(e.accountId.trim().toLowerCase());
          }
          if (e.accountName) partyKeys.add(e.accountName.trim().toLowerCase());
        });
        const vTotalPaise = toPaise(v.totalAmount || 0);
        partyKeys.forEach((key) => {
          legacyPartyVoucherReceipts[key] = addPaise(legacyPartyVoucherReceipts[key] || 0, vTotalPaise);
        });
      }
    } else if (v.voucherType === 'PAYMENT') {
      if (v.paymentAllocations && v.paymentAllocations.length > 0) {
        for (const alloc of v.paymentAllocations) {
          if (alloc && alloc.documentType === 'PURCHASE' && alloc.documentId) {
            allocatedPaymentsByPurchase[alloc.documentId] = addPaise(
              allocatedPaymentsByPurchase[alloc.documentId] || 0,
              toPaise(alloc.amount || 0)
            );
          }
        }
      } else if (v.sourceDocumentType === 'PURCHASE' && v.sourceDocumentId) {
        allocatedPaymentsByPurchase[v.sourceDocumentId] = addPaise(
          allocatedPaymentsByPurchase[v.sourceDocumentId] || 0,
          toPaise(v.totalAmount || 0)
        );
      } else {
        const supKeys = new Set<string>();
        if (v.partyId) supKeys.add(v.partyId.trim().toLowerCase());
        if (v.partyName) supKeys.add(v.partyName.trim().toLowerCase());
        (v.entries || []).forEach((e) => {
          if (!e) return;
          if (e.accountId && e.accountId !== 'ACC_CASH' && e.accountId !== 'ACC_BANK' && !e.accountId.startsWith('BANK') && !e.accountId.startsWith('ACC_BANK')) {
            supKeys.add(e.accountId.trim().toLowerCase());
          }
          if (e.accountName) supKeys.add(e.accountName.trim().toLowerCase());
        });
        const vTotalPaise = toPaise(v.totalAmount || 0);
        supKeys.forEach((key) => {
          legacySupplierVoucherPayments[key] = addPaise(legacySupplierVoucherPayments[key] || 0, vTotalPaise);
        });
      }
    }
  }

  const remainingLegacyCredit = { ...legacyPartyVoucherReceipts };
  const remainingLegacyDebit = { ...legacySupplierVoucherPayments };

  // A. Operating Activities - Inflows from Sales (unvouchered upfront amounts only)
  const orderedInvoices = [...invoices].sort(chronological);
  for (const inv of orderedInvoices) {
    if (!inv || inv.isCancelled) continue;
    if (inv.invoiceType === 'ESTIMATE' || inv.invoiceType === 'SALES_ORDER' || inv.invoiceType === 'DELIVERY_CHALLAN') {
      continue;
    }
    const isCreditNote = inv.invoiceType === 'CREDIT_NOTE';
    const paidPaise = typeof inv.paidAmount === 'number'
      ? readPaiseOr(inv, 'paidAmount')
      : (inv.paymentStatus === 'PAID' ? readPaiseOr(inv, 'grandTotal', 0) : 0);

    if (paidPaise > 0 && inv.paymentMode !== 'CREDIT') {
      const directAllocPaise = allocatedReceiptsByInvoice[inv.id] || 0;
      const coveredByDirectAllocPaise = paidPaise <= directAllocPaise ? paidPaise : directAllocPaise;
      const remainingPaidToCoverPaise = subPaise(paidPaise, coveredByDirectAllocPaise);

      const partyKey = (inv.partyId || inv.partyName || '').trim().toLowerCase();
      const legacyAvailPaise = remainingLegacyCredit[partyKey] || 0;
      const coveredByLegacyPaise = remainingPaidToCoverPaise <= legacyAvailPaise ? remainingPaidToCoverPaise : legacyAvailPaise;
      if (partyKey && coveredByLegacyPaise > 0) {
        remainingLegacyCredit[partyKey] = subPaise(remainingLegacyCredit[partyKey], coveredByLegacyPaise);
      }

      const coveredByVoucherPaise = addPaise(coveredByDirectAllocPaise, coveredByLegacyPaise);
      const unvoucheredPaidPaise = subPaise(paidPaise, coveredByVoucherPaise);
      if (unvoucheredPaidPaise > 0) {
        operatingItems.push({
          id: `op-sale-${inv.id}`,
          date: inv.date,
          title: isCreditNote
            ? `Sales Return Refund (${inv.invoiceNumber})`
            : `Sales Receipt (${inv.invoiceNumber})`,
          category: 'OPERATING',
          flow: isCreditNote ? 'OUTFLOW' : 'INFLOW',
          amount: fromPaise(unvoucheredPaidPaise),
          mode: inv.paymentMode || 'CASH',
          counterparty: inv.partyName,
          referenceNo: inv.invoiceNumber,
        });
      }
    }
  }

  // A. Operating Activities - Vouchers (Customer Receipts & Supplier Payments)
  for (const v of vouchers) {
    if (v.isReversed || v.isCancelled) continue;
    if (v.voucherType === 'RECEIPT') {
      const partyEntry = v.entries.find((e) => e.accountId !== 'ACC_CASH' && e.accountId !== 'ACC_BANK');
      operatingItems.push({
        id: `op-vouch-rcpt-${v.id}`,
        date: v.date,
        title: `Customer Payment Received (${v.voucherNumber})`,
        category: 'OPERATING',
        flow: 'INFLOW',
        amount: v.totalAmount,
        mode: 'VOUCHER',
        counterparty: partyEntry?.accountName || 'Customer',
        referenceNo: v.referenceNo || v.voucherNumber,
      });
    } else if (v.voucherType === 'PAYMENT') {
      const partyEntry = v.entries.find((e) => e.accountId !== 'ACC_CASH' && e.accountId !== 'ACC_BANK');
      operatingItems.push({
        id: `op-vouch-pay-${v.id}`,
        date: v.date,
        title: `Supplier Payment Made (${v.voucherNumber})`,
        category: 'OPERATING',
        flow: 'OUTFLOW',
        amount: v.totalAmount,
        mode: 'VOUCHER',
        counterparty: partyEntry?.accountName || 'Supplier',
        referenceNo: v.referenceNo || v.voucherNumber,
      });
    }
  }

  // A. Operating Activities - Outflows from Purchases (unvouchered upfront amounts only)
  const orderedPurchases = [...purchases].sort(chronological);
  for (const pur of orderedPurchases) {
    if (!pur || pur.isCancelled) continue;
    // GRNs (purchase challans) and Purchase Orders are non-payable documents; their stored
    // payment amount must not surface as an operating cash outflow.
    const purType = (pur as unknown as { purchaseType?: string }).purchaseType;
    if (purType === 'CHALLAN' || purType === 'PO' || purType === 'PURCHASE_CHALLAN') continue;
    const isPurchaseReturn = purType === 'RETURN' || pur.noteType === 'D';
    const paidPaise = typeof pur.paidAmount === 'number'
      ? readPaiseOr(pur, 'paidAmount')
      : (pur.paymentStatus === 'PAID' ? readPaiseOr(pur, 'grandTotal', 0) : 0);

    if (paidPaise > 0 && pur.paymentMode !== 'CREDIT') {
      const directAllocPaise = allocatedPaymentsByPurchase[pur.id] || 0;
      const coveredByDirectAllocPaise = paidPaise <= directAllocPaise ? paidPaise : directAllocPaise;
      const remainingPaidToCoverPaise = subPaise(paidPaise, coveredByDirectAllocPaise);

      const supKey = (pur.supplierId || pur.supplierName || '').trim().toLowerCase();
      const legacyAvailPaise = remainingLegacyDebit[supKey] || 0;
      const coveredByLegacyPaise = remainingPaidToCoverPaise <= legacyAvailPaise ? remainingPaidToCoverPaise : legacyAvailPaise;
      if (supKey && coveredByLegacyPaise > 0) {
        remainingLegacyDebit[supKey] = subPaise(remainingLegacyDebit[supKey], coveredByLegacyPaise);
      }

      const coveredByVoucherPaise = addPaise(coveredByDirectAllocPaise, coveredByLegacyPaise);
      const unvoucheredPaidPaise = subPaise(paidPaise, coveredByVoucherPaise);
      if (unvoucheredPaidPaise > 0) {
        operatingItems.push({
          id: `op-pur-${pur.id}`,
          date: pur.date,
          title: isPurchaseReturn
            ? `Purchase Return Refund (${pur.billNumber})`
            : `Purchase Payment (${pur.billNumber})`,
          category: 'OPERATING',
          flow: isPurchaseReturn ? 'INFLOW' : 'OUTFLOW',
          amount: fromPaise(unvoucheredPaidPaise),
          mode: pur.paymentMode || 'BANK',
          counterparty: pur.supplierName,
          referenceNo: pur.billNumber,
        });
      }
    }
  }

  // A. Operating Activities - Outflows from Operating Expenses
  for (const exp of expenses) {
    operatingItems.push({
      id: `op-exp-${exp.id}`,
      date: exp.date,
      title: `Expense: ${exp.category || 'General Operational'}`,
      category: 'OPERATING',
      flow: 'OUTFLOW',
      amount: readRupeeOr(exp, 'amount', exp.amount || 0),
      mode: exp.paymentMode || 'CASH',
      counterparty: exp.vendorName || exp.title,
      referenceNo: exp.voucherNumber,
    });
  }

  // B. Financing Activities - Direct Capital, Drawings & Loans
  for (const txn of transactions) {
    if (txn.type === 'ADD_MONEY') {
      financingItems.push({
        id: `fin-in-${txn.id}`,
        date: txn.date,
        title: `Direct Capital / Inflow (${txn.description || 'Capital Addition'})`,
        category: 'FINANCING',
        flow: 'INFLOW',
        amount: readRupeeOr(txn, 'amount', txn.amount || 0),
        mode: 'TRANSFER',
        referenceNo: txn.referenceNo || txn.txnNumber,
      });
    } else if (txn.type === 'REDUCE_MONEY') {
      financingItems.push({
        id: `fin-out-${txn.id}`,
        date: txn.date,
        title: `Drawings / Direct Outflow (${txn.description || 'Drawings'})`,
        category: 'FINANCING',
        flow: 'OUTFLOW',
        amount: readRupeeOr(txn, 'amount', txn.amount || 0),
        mode: 'TRANSFER',
        referenceNo: txn.referenceNo || txn.txnNumber,
      });
    }
    // Internal contra transfers (DEPOSIT / WITHDRAWAL / TRANSFER) move funds between
    // cash and bank accounts without changing total liquid cash, so they are excluded
    // from totalInflows / totalOutflows / netCashFlow.
  }

  // B. Financing Activities - Loan Transactions
  for (const lTxn of loanTransactions) {
    if (lTxn.type === 'DISBURSEMENT') {
      financingItems.push({
        id: `fin-loan-disb-${lTxn.id}`,
        date: lTxn.date,
        title: `Loan Disbursement Borrowed`,
        category: 'FINANCING',
        flow: 'INFLOW',
        amount: readRupeeOr(lTxn, 'totalAmount', lTxn.totalAmount || 0),
        mode: lTxn.paymentMode,
        referenceNo: lTxn.referenceNo,
      });
    } else {
      financingItems.push({
        id: `fin-loan-pay-${lTxn.id}`,
        date: lTxn.date,
        title: `Loan EMI / Principal Repayment`,
        category: 'FINANCING',
        flow: 'OUTFLOW',
        amount: readRupeeOr(lTxn, 'totalAmount', lTxn.totalAmount || 0),
        mode: lTxn.paymentMode,
        referenceNo: lTxn.referenceNo,
      });
    }
  }

  // Calculate totals per section
  const buildSection = (title: string, items: CashFlowLineItem[]): CashFlowSection => {
    // Sort items by date descending
    items.sort((a, b) => b.date.localeCompare(a.date));
    let totalInflowPaise = 0;
    let totalOutflowPaise = 0;
    for (const item of items) {
      const amountPaise = toPaise(item.amount);
      if (item.flow === 'INFLOW') {
        totalInflowPaise = addPaise(totalInflowPaise, amountPaise);
      } else {
        totalOutflowPaise = addPaise(totalOutflowPaise, amountPaise);
      }
    }
    const netCashFlowPaise = subPaise(totalInflowPaise, totalOutflowPaise);
    return {
      title,
      totalInflow: fromPaise(totalInflowPaise),
      totalOutflow: fromPaise(totalOutflowPaise),
      netCashFlow: fromPaise(netCashFlowPaise),
      items,
    };
  };

  const opSection = buildSection('Cash Flow from Operating Activities', operatingItems);
  const finSection = buildSection('Cash Flow from Financing Activities', financingItems);
  const invSection = buildSection('Cash Flow from Investing / Bank Transfers', investingItems);

  const totalInflowsPaise = addPaise(
    addPaise(toPaise(opSection.totalInflow), toPaise(finSection.totalInflow)),
    toPaise(invSection.totalInflow)
  );
  const totalOutflowsPaise = addPaise(
    addPaise(toPaise(opSection.totalOutflow), toPaise(finSection.totalOutflow)),
    toPaise(invSection.totalOutflow)
  );
  const netCashFlowPaise = subPaise(totalInflowsPaise, totalOutflowsPaise);
  const closingLiquidBalancePaise = addPaise(openingLiquidBalancePaise, netCashFlowPaise);

  return {
    openingLiquidBalance: fromPaise(openingLiquidBalancePaise),
    operatingActivities: opSection,
    financingActivities: finSection,
    investingActivities: invSection,
    totalInflows: fromPaise(totalInflowsPaise),
    totalOutflows: fromPaise(totalOutflowsPaise),
    netCashFlow: fromPaise(netCashFlowPaise),
    closingLiquidBalance: fromPaise(closingLiquidBalancePaise),
  };
}
