import { useMemo, useState } from 'react';
import { Party } from '../../models/party.ts';
import { Invoice } from '../../models/invoice.ts';
import { PurchaseBill } from '../../models/purchase.ts';
import { CompanyProfile } from '../../models/company.ts';
import { Voucher } from '../../core/accounting/voucherTypes.ts';
import { toLocalISODate } from '../../core/utils/localDate.ts';
import { formatINR } from '../../core/utils/formatters.ts';
import { printPartyLedgerStatement } from '../../core/utils/ledgerStatementPrinter.ts';
import { safeOpenExternalUrl } from '../../core/utils/upiAndShare.ts';
import { toPaise, fromPaise } from '../../core/money.ts';
import {
  PassbookEntry,
  comparePassbookEntries,
  buildPassbookDocAnchors,
  buildPartyPassbook,
  computePartyLiveBalance,
} from './partyPassbook.ts';

export type { PassbookEntry };
export { comparePassbookEntries };

export type TxnFilterType = 'ALL' | 'BILLS' | 'PAYMENTS';
export type DateFilterType = 'ALL' | 'THIS_MONTH' | 'LAST_30_DAYS';
export type TxnSortOrderType = 'NEWEST' | 'OLDEST';

export interface UsePartyPassbookParams {
  party: Party;
  company: CompanyProfile;
  invoices?: Invoice[];
  purchases?: PurchaseBill[];
  vouchers?: Voucher[];
}

export function usePartyPassbook({
  party,
  company,
  invoices = [],
  purchases = [],
  vouchers = [],
}: UsePartyPassbookParams) {
  const [txnFilter, setTxnFilter] = useState<TxnFilterType>('ALL');
  const [dateFilter, setDateFilter] = useState<DateFilterType>('ALL');
  const [txnSortOrder, setTxnSortOrder] = useState<TxnSortOrderType>('NEWEST');
  const [searchTxn, setSearchTxn] = useState('');

  const isCustomer = party.type === 'CUSTOMER';

  const isOrderCancelled = (order: PurchaseBill): boolean => {
    return (
      order.isCancelled === true ||
      order.orderStatus === 'CANCELLED' ||
      order.challanStatus === 'CANCELLED'
    );
  };

  // Filter party's sales and purchases (exclude non-sale quotations, delivery challans, sales orders, and cancelled docs)
  const partyInvoices = useMemo(() => {
    return invoices.filter(
      (inv) =>
        !inv.isCancelled &&
        inv.invoiceType !== 'ESTIMATE' &&
        inv.invoiceType !== 'SALES_ORDER' &&
        inv.invoiceType !== 'DELIVERY_CHALLAN' &&
        (inv.partyId === party.id || inv.partyName.toLowerCase() === party.name.toLowerCase())
    );
  }, [invoices, party]);

  const partyPurchases = useMemo(() => {
    return purchases.filter(
      (pur) =>
        !pur.isCancelled &&
        (pur.purchaseType === undefined || pur.purchaseType === 'BILL' || pur.purchaseType === 'RETURN') &&
        (pur.supplierId === party.id || (pur.supplierName && pur.supplierName.toLowerCase() === party.name.toLowerCase()))
    );
  }, [purchases, party]);

  const partyOrders = useMemo(() => {
    return purchases
      .filter(
        (pur) =>
          (pur.purchaseType === 'PO' || pur.purchaseType === 'CHALLAN') &&
          (pur.supplierId === party.id ||
            (pur.supplierName && pur.supplierName.toLowerCase() === party.name.toLowerCase()))
      )
      .sort((a, b) => {
        const dateA = a.date ? new Date(a.date).getTime() : 0;
        const dateB = b.date ? new Date(b.date).getTime() : 0;
        if (dateB !== dateA) return dateB - dateA;
        const createdA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
        const createdB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
        return createdB - createdA;
      });
  }, [purchases, party]);

  const purchaseOrderTotal = useMemo(() => {
    return partyOrders
      .filter((pur) => pur.purchaseType === 'PO' && !isOrderCancelled(pur))
      .reduce((sum, pur) => sum + (pur.grandTotal || 0), 0);
  }, [partyOrders]);

  const grnTotal = useMemo(() => {
    return partyOrders
      .filter((pur) => pur.purchaseType === 'CHALLAN' && !isOrderCancelled(pur))
      .reduce((sum, pur) => sum + (pur.grandTotal || 0), 0);
  }, [partyOrders]);

  const ordersTotal = useMemo(() => {
    return purchaseOrderTotal + grnTotal;
  }, [purchaseOrderTotal, grnTotal]);

  const unbilledOrdersTotal = useMemo(() => {
    return partyOrders
      .filter((pur) => !isOrderCancelled(pur) && !pur.isConverted)
      .reduce((sum, pur) => sum + (pur.grandTotal || 0), 0);
  }, [partyOrders]);

  // Aggregate totals
  const totalBilled = useMemo(() => {
    return isCustomer
      ? partyInvoices.reduce((s, inv) => s + (inv.invoiceType === 'CREDIT_NOTE' ? -inv.grandTotal : inv.grandTotal), 0)
      : partyPurchases.reduce((s, pur) => s + (pur.purchaseType === 'RETURN' || pur.noteType === 'D' ? -pur.grandTotal : pur.grandTotal), 0);
  }, [isCustomer, partyInvoices, partyPurchases]);

  // Build Chronological Passbook with Running Balance
  const passbook: PassbookEntry[] = useMemo(() => {
    return buildPartyPassbook({ party, company, invoices, purchases, vouchers });
  }, [party, company, invoices, purchases, vouchers]);

  // Derived total paid from passbook payment entries (customers: PAYMENT_IN credit, suppliers: PAYMENT_OUT debit)
  const totalPaid = useMemo(() => {
    let totalPaise = 0;
    for (const entry of passbook) {
      if (isCustomer && entry.type === 'PAYMENT_IN') {
        totalPaise += toPaise(entry.credit);
      } else if (!isCustomer && entry.type === 'PAYMENT_OUT') {
        totalPaise += toPaise(entry.debit);
      }
    }
    return fromPaise(totalPaise);
  }, [passbook, isCustomer]);

  // Derived current net balance directly from passbook running balance
  const liveNetBalance = useMemo(() => {
    return computePartyLiveBalance(party, company, invoices, purchases, vouchers);
  }, [party, company, invoices, purchases, vouchers]);

  const isReceivable = liveNetBalance > 0;
  const isPayable = liveNetBalance < 0;

  // Filtered passbook list
  const filteredPassbook = useMemo(() => {
    const now = new Date();
    const currentMonthPrefix = toLocalISODate(now).slice(0, 7);
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

    const matches = passbook.filter((entry) => {
      if (txnFilter === 'BILLS' && entry.type !== 'SALE' && entry.type !== 'PURCHASE') return false;
      if (txnFilter === 'PAYMENTS' && entry.type !== 'PAYMENT_IN' && entry.type !== 'PAYMENT_OUT') return false;

      if (dateFilter === 'THIS_MONTH') {
        if (!entry.date.startsWith(currentMonthPrefix)) return false;
      } else if (dateFilter === 'LAST_30_DAYS') {
        if (new Date(entry.date) < thirtyDaysAgo) return false;
      }

      if (searchTxn.trim()) {
        const q = searchTxn.toLowerCase();
        let matchVoucherDoc = false;
        if (entry.rawVoucher) {
          if (entry.rawVoucher.paymentAllocations?.some((a) => a.documentNumber.toLowerCase().includes(q))) {
            matchVoucherDoc = true;
          }
          if (entry.rawVoucher.sourceDocumentNumber?.toLowerCase().includes(q)) {
            matchVoucherDoc = true;
          }
        }
        const m =
          matchVoucherDoc ||
          entry.docNumber.toLowerCase().includes(q) ||
          entry.description.toLowerCase().includes(q) ||
          (entry.paymentMode && entry.paymentMode.toLowerCase().includes(q)) ||
          entry.debit.toString().includes(q) ||
          entry.credit.toString().includes(q);
        if (!m) return false;
      }

      return true;
    });

    if (txnSortOrder === 'NEWEST') {
      const docAnchors = buildPassbookDocAnchors(passbook);
      return [...matches].sort((a, b) => comparePassbookEntries(a, b, true, docAnchors));
    }
    return matches;
  }, [passbook, txnFilter, dateFilter, searchTxn, txnSortOrder]);

  const handlePrintStatement = () => {
    const printable = filteredPassbook.map((e) => ({
      date: e.date,
      docNumber: e.docNumber,
      type: e.type,
      description: e.description,
      debit: e.debit,
      credit: e.credit,
      runningBalance: e.runningBalance,
    }));
    const periodLabel =
      dateFilter === 'THIS_MONTH'
        ? 'Current Month'
        : dateFilter === 'LAST_30_DAYS'
        ? 'Last 30 Days'
        : 'All Time Passbook';
    printPartyLedgerStatement(party, company, printable, periodLabel);
  };

  const handleWhatsAppReminder = () => {
    const bizName = company.tradeName || company.businessName || 'Vyapar Books';
    const upiLink = company.upiId
      ? `upi://pay?pa=${encodeURIComponent(company.upiId)}&pn=${encodeURIComponent(bizName)}&am=${Math.abs(
          liveNetBalance
        )}&cu=INR`
      : '';

    const text =
      `*LEDGER STATEMENT - ${bizName}*\n` +
      `Party: *${party.name}*\n` +
      `Date: ${new Date().toLocaleDateString('en-IN')}\n\n` +
      `Total Bills: ${formatINR(totalBilled)}\n` +
      `Total Paid: ${formatINR(totalPaid)}\n` +
      `*Net Balance Due: ${formatINR(Math.abs(liveNetBalance))} ${
        isReceivable ? '(To Collect)' : isPayable ? '(To Pay)' : '(Settled)'
      }*\n\n` +
      (upiLink ? `*Instant UPI Payment Link:*\n${upiLink}\n\n` : '') +
      `Thank you for doing business with us!`;

    const clean = party.phone.replace(/\D/g, '');
    const phone = clean.length === 10 ? `91${clean}` : clean;
    safeOpenExternalUrl(`https://wa.me/${phone}?text=${encodeURIComponent(text)}`);
  };

  return {
    isCustomer,
    partyInvoices,
    partyPurchases,
    partyOrders,
    purchaseOrderTotal,
    grnTotal,
    ordersTotal,
    unbilledOrdersTotal,
    totalBilled,
    totalPaid,
    passbook,
    liveNetBalance,
    isReceivable,
    isPayable,
    txnFilter,
    setTxnFilter,
    dateFilter,
    setDateFilter,
    txnSortOrder,
    setTxnSortOrder,
    searchTxn,
    setSearchTxn,
    filteredPassbook,
    handlePrintStatement,
    handleWhatsAppReminder,
  };
}
