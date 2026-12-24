import React, { useState, useEffect, useMemo } from 'react';
import { Party } from '../../models/party.ts';
import { Invoice, PaymentSplit } from '../../models/invoice.ts';
import { PurchaseBill } from '../../models/purchase.ts';
import { BankAccount } from '../../models/bankAccount.ts';
import { Voucher, PaymentAllocation } from '../../core/accounting/voucherTypes.ts';
import { todayLocalISODate } from '../../core/utils/localDate.ts';
import { formatINR } from '../../core/utils/formatters.ts';
import { computePartyDues } from '../../core/accounting/partyDues.ts';
import { getPaymentReminderWhatsAppUrl, getPartyTotalBalanceDue } from '../../core/utils/upiAndShare.ts';
import { db } from '../../services/db.ts';
import { notifyDocumentSaved } from '../../services/saveConfirmation.ts';
import {
  useCompany,
  usePartyGroups,
  usePartyCategories,
  useVouchers,
  useInvoices,
  usePurchases,
} from '../../core/store/useDataStore.ts';
import { PartyDetailPage } from './PartyDetailPage.tsx';
import { AddEditPartyModal } from './AddEditPartyModal.tsx';
import { PartyGroupsCategoriesModal } from './modals/PartyGroupsCategoriesModal.tsx';
import { CollectionsModal } from './CollectionsModal.tsx';
import { buildCollectionsQueue } from '../../core/accounting/collectionsQueue.ts';
import { useBackNavigation } from '../../core/utils/backNavigation.ts';
import { getStateList } from '../../core/gst/stateCodes.ts';
import { isValidGstin, extractStateCodeFromGstin, extractPanFromGstin } from '../../core/gst/gstinUtils.ts';
import { WhatsAppShareModal } from '../Common/WhatsAppShareModal.tsx';
import { isSystemParty } from '../../core/utils/systemParties.ts';
import { createPaymentReceiptVoucher, createPaymentOutVoucher } from '../../core/accounting/ledger.ts';
import { getDocumentSeriesConfig, formatDocumentNumberPreview } from '../../core/utils/invoiceNumber.ts';
import { getOutstandingDocuments, allocateOldestFirst } from '../../core/accounting/paymentAllocation.ts';
import { resolveBankAttribution } from '../../core/accounting/paymentSplitUtils.ts';
import { useProgressiveWindow } from '../../core/utils/useProgressiveWindow.ts';
import { computePartyLiveBalance } from './partyPassbook.ts';

interface PartiesViewProps {
  parties: Party[];
  invoices?: Invoice[];
  purchases?: PurchaseBill[];
  vouchers?: Voucher[];
  bankAccounts?: BankAccount[];
  initialSegment?: 'CUSTOMERS' | 'SUPPLIERS';
  initialStatusFilter?: 'ALL' | 'OVERDUE' | 'SETTLED' | 'CREDITS';
  onSaveParty: (party: Party) => void;
  onDeleteParty: (id: string) => void;
  onRecordPartyPayment?: (
    party: Party,
    amount: number,
    paymentMode: string,
    notes: string,
    paymentType?: 'IN' | 'OUT',
    paymentSplits?: PaymentSplit[],
    discount?: number,
    bankAccountId?: string,
    allocations?: PaymentAllocation[],
    allocationMode?: 'MANUAL' | 'AUTO_FIFO' | 'UNALLOCATED' | 'SOURCE_DOCUMENT',
    paymentDate?: string
  ) => boolean | void;
  onViewInvoice?: (invoice: Invoice) => void;
  onEditInvoice?: (invoice: Invoice) => void;
  onEditPurchase?: (bill: PurchaseBill) => void;
  onCreateInvoice?: (party: Party) => void;
  onCreatePurchase?: (party: Party) => void;
  onCreateGRN?: (party: Party) => void;
  onRefresh?: () => void;
}

const PartiesViewComponent: React.FC<PartiesViewProps> = ({
  parties,
  invoices = [],
  purchases = [],
  vouchers,
  bankAccounts,
  initialSegment = 'CUSTOMERS',
  initialStatusFilter = 'ALL',
  onSaveParty,
  onDeleteParty,
  onRecordPartyPayment,
  onViewInvoice,
  onEditInvoice,
  onEditPurchase,
  onCreateInvoice,
  onCreatePurchase,
  onCreateGRN,
  onRefresh,
}) => {
  const company = useCompany();
  const isGstActive = company.isGstEnabled !== false;
  const storeVouchers = useVouchers();
  const allVouchers = vouchers ?? storeVouchers;
  const storeInvoices = useInvoices();
  const storePurchases = usePurchases();
  const allStates = getStateList();

  // Segmented switch: Customers vs Suppliers (Simplified clean layout)
  const [activeSegment, setActiveSegment] = useState<'CUSTOMERS' | 'SUPPLIERS'>(initialSegment);
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'OVERDUE' | 'SETTLED' | 'CREDITS'>(initialStatusFilter);
  // Party Sort Mode: loops RECENT -> NAME -> AMOUNT -> RECENT on repeated clicks when active
  const [sortMode, setSortMode] = useState<'RECENT' | 'NAME' | 'AMOUNT'>('RECENT');
  const [search, setSearch] = useState('');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingParty, setEditingParty] = useState<Party | null>(null);
  const [selectedPartyForLedger, setSelectedPartyForLedger] = useState<Party | null>(null);
  const [whatsappParty, setWhatsappParty] = useState<Party | null>(null);

  const partyGroups = usePartyGroups();
  const partyCategories = usePartyCategories();
  const [selectedGroupId, setSelectedGroupId] = useState<string>('ALL');
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>('ALL');
  const [isGroupsModalOpen, setIsGroupsModalOpen] = useState(false);
  const [isCollectionsModalOpen, setIsCollectionsModalOpen] = useState(false);

  const collectionsEntries = useMemo(
    () =>
      buildCollectionsQueue({
        invoices: invoices && invoices.length > 0 ? invoices : storeInvoices,
        parties,
      }),
    [invoices, storeInvoices, parties]
  );

  // Auto-reset stale filter if the selected group or category is deleted/synced away
  useEffect(() => {
    if (selectedGroupId !== 'ALL' && selectedGroupId !== 'UNASSIGNED') {
      if (!partyGroups.some((g) => g.id === selectedGroupId)) {
        setSelectedGroupId('ALL');
      }
    }
  }, [partyGroups, selectedGroupId]);

  useEffect(() => {
    if (selectedCategoryId !== 'ALL' && selectedCategoryId !== 'UNASSIGNED') {
      if (!partyCategories.some((c) => c.id === selectedCategoryId)) {
        setSelectedCategoryId('ALL');
      }
    }
  }, [partyCategories, selectedCategoryId]);

  const groupMap = useMemo(() => new Map(partyGroups.map((g) => [g.id, g])), [partyGroups]);
  const categoryMap = useMemo(() => new Map(partyCategories.map((c) => [c.id, c])), [partyCategories]);

  // Precomputed lookup map of latest transaction timestamp against each party
  const partyLatestTxMap = useMemo(() => {
    const map = new Map<string, number>();
    const invList = invoices && invoices.length > 0 ? invoices : storeInvoices;
    const purList = purchases && purchases.length > 0 ? purchases : storePurchases;
    const vchList = allVouchers;

    for (const p of parties) {
      let latest = 0;
      if (p.updatedAt) {
        const t = new Date(p.updatedAt).getTime();
        if (!isNaN(t) && t > latest) latest = t;
      }
      if (p.createdAt) {
        const t = new Date(p.createdAt).getTime();
        if (!isNaN(t) && t > latest) latest = t;
      }
      map.set(p.id, latest);
    }

    const checkAndUpdate = (pId?: string, pName?: string, dateStr?: string, createdStr?: string) => {
      const d = dateStr ? new Date(dateStr).getTime() : 0;
      const c = createdStr ? new Date(createdStr).getTime() : 0;
      const txTime = Math.max(isNaN(d) ? 0 : d, isNaN(c) ? 0 : c);
      if (txTime <= 0) return;

      if (pId && map.has(pId)) {
        if (txTime > (map.get(pId) || 0)) {
          map.set(pId, txTime);
        }
      } else if (pName) {
        const trimmed = pName.trim().toLowerCase();
        for (const p of parties) {
          if (p.name && p.name.trim().toLowerCase() === trimmed) {
            if (txTime > (map.get(p.id) || 0)) {
              map.set(p.id, txTime);
            }
          }
        }
      }
    };

    for (const inv of invList) {
      checkAndUpdate(inv.partyId, inv.partyName, inv.date, inv.createdAt);
    }
    for (const pur of purList) {
      checkAndUpdate(pur.supplierId, pur.supplierName, pur.date, (pur as any).createdAt);
    }
    for (const vch of vchList) {
      checkAndUpdate((vch as any).partyId, (vch as any).partyName, vch.date, vch.createdAt);
      for (const entry of vch.entries || []) {
        checkAndUpdate(entry.accountId, entry.accountName, vch.date, vch.createdAt);
      }
    }

    return map;
  }, [parties, invoices, purchases, allVouchers, storeInvoices, storePurchases]);

  // Click handlers for Customer & Supplier selectors with loop sorting when active
  const handleCustomersClick = () => {
    if (activeSegment !== 'CUSTOMERS') {
      // Normal behavior: switch segment & reset default sort to latest transaction
      setActiveSegment('CUSTOMERS');
      setStatusFilter('ALL');
      setSortMode('RECENT');
    } else {
      // Selector is already active: cycle sort mode in a loop: RECENT -> NAME -> AMOUNT -> RECENT
      setSortMode((prev) => {
        if (prev === 'RECENT') return 'NAME';
        if (prev === 'NAME') return 'AMOUNT';
        return 'RECENT';
      });
    }
  };

  const handleSuppliersClick = () => {
    if (activeSegment !== 'SUPPLIERS') {
      setActiveSegment('SUPPLIERS');
      setStatusFilter('ALL');
      setSortMode('RECENT');
    } else {
      setSortMode((prev) => {
        if (prev === 'RECENT') return 'NAME';
        if (prev === 'NAME') return 'AMOUNT';
        return 'RECENT';
      });
    }
  };

  // Sync segment and status filter if parent props change (e.g. from Dashboard click)
  useEffect(() => {
    if (initialSegment) {
      setActiveSegment(initialSegment);
    }
  }, [initialSegment]);

  useEffect(() => {
    if (initialStatusFilter) {
      setStatusFilter(initialStatusFilter);
    }
  }, [initialStatusFilter]);

  useEffect(() => {
    const mainEl = document.getElementById('main-content-scroll');
    if (mainEl) {
      mainEl.scrollTop = 0;
    }
  }, [selectedPartyForLedger]);

  // System back navigation handling
  useBackNavigation(() => {
    if (isModalOpen) {
      setIsModalOpen(false);
      setEditingParty(null);
      return true;
    }
    return false;
  }, isModalOpen, 20);

  const effectiveInvoices = useMemo(
    () => (invoices && invoices.length > 0 ? invoices : storeInvoices),
    [invoices, storeInvoices]
  );
  const effectivePurchases = useMemo(
    () => (purchases && purchases.length > 0 ? purchases : storePurchases),
    [purchases, storePurchases]
  );

  const liveParties = useMemo(() => {
    return parties.map((p) => ({
      ...p,
      currentBalance: computePartyLiveBalance(
        p,
        company,
        effectiveInvoices,
        effectivePurchases,
        allVouchers
      ),
    }));
  }, [parties, company, effectiveInvoices, effectivePurchases, allVouchers]);

  // Partitioned lists
  const customers = liveParties.filter((p) => p.type === 'CUSTOMER');
  const suppliers = liveParties.filter((p) => p.type === 'SUPPLIER');

  // Metrics
  const { totalReceivables, totalPayables, creditCustomers, advanceSuppliers } = useMemo(
    () =>
      computePartyDues(liveParties, {
        invoices: effectiveInvoices,
        purchases: effectivePurchases,
        vouchers: allVouchers,
      }),
    [liveParties, effectiveInvoices, effectivePurchases, allVouchers]
  );

  const overdueCustomersCount = customers.filter((p) => p.currentBalance > 0).length;
  const overdueSuppliersCount = suppliers.filter((p) => p.currentBalance < 0).length;
  const settledCustomersCount = customers.filter((p) => p.currentBalance === 0).length;
  const settledSuppliersCount = suppliers.filter((p) => p.currentBalance === 0).length;
  const creditCustomersCount = creditCustomers.length;
  const advanceSuppliersCount = advanceSuppliers.length;
  const activeCreditCount = activeSegment === 'CUSTOMERS' ? creditCustomersCount : advanceSuppliersCount;

  const activePartiesList = activeSegment === 'CUSTOMERS' ? customers : suppliers;

  const searchTokens = search.trim().toLowerCase().split(/\s+/).filter(Boolean);

  const filtered = activePartiesList.filter((p) => {
    const group = p.groupId ? groupMap.get(p.groupId) : undefined;
    const category = p.categoryId ? categoryMap.get(p.categoryId) : undefined;

    const matchesSearch =
      searchTokens.length === 0 ||
      searchTokens.every((token) => (
        p.name.toLowerCase().includes(token) ||
        (p.phone && p.phone.includes(token)) ||
        (p.gstin && p.gstin.toLowerCase().includes(token)) ||
        (p.pan && p.pan.toLowerCase().includes(token)) ||
        (p.email && p.email.toLowerCase().includes(token)) ||
        (p.billingAddress && p.billingAddress.toLowerCase().includes(token)) ||
        (p.shippingAddress && p.shippingAddress.toLowerCase().includes(token)) ||
        (group && group.name.toLowerCase().includes(token)) ||
        (category && category.name.toLowerCase().includes(token))
      ));

    if (!matchesSearch) return false;

    if (selectedGroupId !== 'ALL') {
      if (selectedGroupId === 'UNASSIGNED') {
        if (p.groupId) return false;
      } else if (p.groupId !== selectedGroupId) {
        return false;
      }
    }

    if (selectedCategoryId !== 'ALL') {
      if (selectedCategoryId === 'UNASSIGNED') {
        if (p.categoryId) return false;
      } else if (p.categoryId !== selectedCategoryId) {
        return false;
      }
    }

    if (statusFilter === 'CREDITS') {
      return activeSegment === 'CUSTOMERS' ? p.currentBalance < 0 : p.currentBalance > 0;
    }
    if (statusFilter === 'OVERDUE') {
      return activeSegment === 'CUSTOMERS' ? p.currentBalance > 0 : p.currentBalance < 0;
    }
    if (statusFilter === 'SETTLED') {
      return p.currentBalance === 0;
    }
    return true;
  });

  // Sorted parties according to active sort mode (Default: latest transaction against party; System Walk-in Customer pinned first)
  const sortedParties = useMemo(() => {
    return [...filtered].sort((a, b) => {
      if (activeSegment === 'CUSTOMERS') {
        const aSys = isSystemParty(a);
        const bSys = isSystemParty(b);
        if (aSys && !bSys) return -1;
        if (!aSys && bSys) return 1;
      }
      if (sortMode === 'NAME') {
        return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
      }
      if (sortMode === 'AMOUNT') {
        const balDiff = Math.abs(b.currentBalance) - Math.abs(a.currentBalance);
        if (balDiff !== 0) return balDiff;
        return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
      }
      // Default: RECENT (Latest transaction against the party)
      const timeA = partyLatestTxMap.get(a.id) || 0;
      const timeB = partyLatestTxMap.get(b.id) || 0;
      if (timeB !== timeA) {
        return timeB - timeA;
      }
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    });
  }, [filtered, sortMode, partyLatestTxMap, activeSegment]);

  const partyWindow = useProgressiveWindow(sortedParties.length);

  const handleOpenAddModal = () => {
    setEditingParty(null);
    setIsModalOpen(true);
  };

  const handleOpenEditModal = (party: Party) => {
    setEditingParty(party);
    setIsModalOpen(true);
  };

  const handleRecordPayment = (
    party: Party,
    amount: number,
    paymentMode: string,
    notes: string,
    paymentType?: 'IN' | 'OUT',
    paymentSplits?: PaymentSplit[],
    discount?: number,
    bankAccountId?: string,
    allocations?: PaymentAllocation[],
    allocationMode?: 'MANUAL' | 'AUTO_FIFO' | 'UNALLOCATED' | 'SOURCE_DOCUMENT',
    paymentDate?: string
  ) => {
    if (onRecordPartyPayment) {
      return onRecordPartyPayment(party, amount, paymentMode, notes, paymentType, paymentSplits, discount, bankAccountId, allocations, allocationMode, paymentDate);
    }

    try {
      const isPaymentIn = paymentType ? paymentType === 'IN' : party.type === 'CUSTOMER';
      const disc = Number((discount || 0).toFixed(2));
      const totalSettled = Number((amount + disc).toFixed(2));
      const dateStr = paymentDate || todayLocalISODate();
      const docId = Date.now().toString().slice(-6);
      const bankAttribution = resolveBankAttribution({
        accounts: db.getBankAccounts(),
        paymentMode,
        paymentSplits,
        bankAccountId,
      });

      const receiptConfig = getDocumentSeriesConfig(company, 'PAYMENT_RECEIPT');
      const paymentConfig = getDocumentSeriesConfig(company, 'PAYMENT_VOUCHER');
      const voucherDate = new Date(dateStr);
      const receiptNumber = formatDocumentNumberPreview(receiptConfig, parseInt(docId, 10) || 1, voucherDate);
      const paymentNumber = formatDocumentNumberPreview(paymentConfig, parseInt(docId, 10) || 1, voucherDate);

      let resolvedAllocations = allocations;
      let resolvedMode = allocationMode;

      if (resolvedAllocations === undefined && resolvedMode === undefined) {
        const outstanding = getOutstandingDocuments({
          partyId: party.id,
          partyName: party.name,
          documentType: isPaymentIn ? 'INVOICE' : 'PURCHASE',
          invoices: invoices && invoices.length > 0 ? invoices : db.getInvoices(),
          purchases: purchases && purchases.length > 0 ? purchases : db.getPurchases(),
          parties: db.getParties(),
          vouchers: allVouchers,
        });
        resolvedAllocations = allocateOldestFirst(outstanding, totalSettled);
        resolvedMode = resolvedAllocations.length > 0 ? 'AUTO_FIFO' : 'UNALLOCATED';
      } else if (resolvedMode === 'UNALLOCATED' || (!resolvedAllocations || resolvedAllocations.length === 0)) {
        resolvedAllocations = [];
        resolvedMode = 'UNALLOCATED';
      }

      if (isPaymentIn) {
        const voucher = createPaymentReceiptVoucher({
          receiptNumber,
          date: dateStr,
          customerName: party.name,
          customerId: party.id,
          amount,
          discount: disc,
          paymentMode,
          bankAccountId: bankAttribution.bankAccountId,
          bankAccountName: bankAttribution.bankAccountName,
          paymentSplits: bankAttribution.paymentSplits,
          narration: notes || `Payment received from ${party.name}${disc > 0 ? ` (Discount: ₹${disc.toFixed(2)})` : ''}`,
        });
        voucher.partyId = party.id;
        voucher.partyName = party.name;
        voucher.paymentAllocations = resolvedAllocations;
        voucher.allocationMode = resolvedMode;
        db.savePaymentVoucher(voucher);
        notifyDocumentSaved({ kind: 'Payment Receipt', number: receiptNumber, amount });
      } else {
        const voucher = createPaymentOutVoucher({
          voucherNumber: paymentNumber,
          date: dateStr,
          supplierName: party.name,
          supplierId: party.id,
          amount,
          discount: disc,
          paymentMode,
          bankAccountId: bankAttribution.bankAccountId,
          bankAccountName: bankAttribution.bankAccountName,
          paymentSplits: bankAttribution.paymentSplits,
          narration: notes || `Payment disbursed to ${party.name}${disc > 0 ? ` (Discount: ₹${disc.toFixed(2)})` : ''}`,
        });
        voucher.partyId = party.id;
        voucher.partyName = party.name;
        voucher.paymentAllocations = resolvedAllocations;
        voucher.allocationMode = resolvedMode;
        db.savePaymentVoucher(voucher);
        notifyDocumentSaved({ kind: 'Payment Voucher', number: paymentNumber, amount });
      }
      onRefresh?.();
      return true;
    } catch (err) {
      console.error('Cannot record payment:', err);
      return false;
    }
  };

  const activePartyLedger = selectedPartyForLedger
    ? parties.find((p) => p.id === selectedPartyForLedger.id) || selectedPartyForLedger
    : null;

  if (activePartyLedger) {
    return (
      <div className="w-full">
        <PartyDetailPage
          party={activePartyLedger}
          company={company}
          invoices={invoices}
          purchases={purchases}
          vouchers={allVouchers}
          bankAccounts={bankAccounts}
          onBack={() => setSelectedPartyForLedger(null)}
          onEditParty={(p) => {
            setEditingParty(p);
            setIsModalOpen(true);
          }}
          onDeleteParty={(id) => {
            setSelectedPartyForLedger(null);
            onDeleteParty(id);
          }}
          onRecordPayment={handleRecordPayment}
          onViewInvoice={onViewInvoice}
          onEditInvoice={onEditInvoice}
          onEditPurchase={onEditPurchase}
          onCreateInvoice={onCreateInvoice}
          onCreatePurchase={onCreatePurchase}
          onCreateGRN={onCreateGRN}
          onRefresh={onRefresh}
        />

        <AddEditPartyModal
          isOpen={isModalOpen}
          onClose={() => {
            setIsModalOpen(false);
            setEditingParty(null);
          }}
          onSave={(savedParty) => {
            onSaveParty(savedParty);
            if (selectedPartyForLedger?.id === savedParty.id) {
              setSelectedPartyForLedger(savedParty);
            }
          }}
          editingParty={editingParty}
          initialType={activeSegment === 'CUSTOMERS' ? 'CUSTOMER' : 'SUPPLIER'}
          parties={parties}
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col w-full pb-36 sm:pb-40 max-w-7xl mx-auto px-margin-mobile md:px-6 py-2 sm:py-3 gap-2 sm:gap-3">
      {/* 1. Unified 1-Glance Financial Balance Summary */}
      <section className="pt-0.5">
        <div className="bg-surface-container-lowest rounded-2xl p-3 sm:p-4 shadow-sm border border-outline-variant/20 grid grid-cols-2 divide-x divide-outline-variant/20">
          {/* You'll Get (Receivables) */}
          <div
            onClick={() => {
              setActiveSegment('CUSTOMERS');
              setStatusFilter('ALL');
            }}
            className={`pr-2.5 sm:pr-4 flex flex-col cursor-pointer transition-all ${
              activeSegment === 'CUSTOMERS' ? 'opacity-100 scale-[1.01]' : 'opacity-60 hover:opacity-85'
            }`}
          >
            <div className="flex items-center gap-1.5 text-secondary">
              <span className="material-symbols-outlined text-[16px] sm:text-[18px]">call_received</span>
              <span className="font-label-sm text-[10px] sm:text-[11px] uppercase tracking-wider font-bold">
                You'll Get
              </span>
            </div>
            <span className="font-headline-sm text-base sm:text-lg font-extrabold text-secondary mt-0.5 tracking-tight truncate">
              {formatINR(totalReceivables)}
            </span>
            <span className="text-[10px] text-on-surface-variant font-medium mt-0.5 truncate">
              {overdueCustomersCount} customers have dues
            </span>
            {collectionsEntries.length > 0 && (
              <button
                type="button"
                data-testid="open-collections-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  setIsCollectionsModalOpen(true);
                }}
                className="mt-1.5 self-start px-2.5 py-0.5 rounded-full bg-secondary/10 hover:bg-secondary/20 text-secondary text-[10px] font-bold flex items-center gap-1 cursor-pointer active:scale-95 transition-all"
              >
                <span className="material-symbols-outlined text-[12px]">notifications_active</span>
                <span>Collections ({collectionsEntries.length})</span>
              </button>
            )}
          </div>

          {/* You'll Give (Payables) */}
          <div
            onClick={() => {
              setActiveSegment('SUPPLIERS');
              setStatusFilter('ALL');
            }}
            className={`pl-2.5 sm:pl-4 flex flex-col cursor-pointer transition-all ${
              activeSegment === 'SUPPLIERS' ? 'opacity-100 scale-[1.01]' : 'opacity-60 hover:opacity-85'
            }`}
          >
            <div className="flex items-center gap-1.5 text-error">
              <span className="material-symbols-outlined text-[16px] sm:text-[18px]">call_made</span>
              <span className="font-label-sm text-[10px] sm:text-[11px] uppercase tracking-wider font-bold">
                You'll Give
              </span>
            </div>
            <span className="font-headline-sm text-base sm:text-lg font-extrabold text-error mt-0.5 tracking-tight truncate">
              {formatINR(totalPayables)}
            </span>
            <span className="text-[10px] text-on-surface-variant font-medium mt-0.5 truncate">
              {overdueSuppliersCount} suppliers to pay
            </span>
          </div>
        </div>
      </section>

      {/* 2. Clean Segment Switcher: Customers vs Suppliers */}
      <section>
        <div className="bg-surface-container/70 p-1 rounded-xl flex items-center shadow-xs">
          <button
            type="button"
            onClick={handleCustomersClick}
            className={`flex-1 min-h-[40px] py-2 px-2.5 rounded-xl flex items-center justify-center gap-1.5 whitespace-nowrap transition-all cursor-pointer text-xs font-bold active:scale-95 ${
              activeSegment === 'CUSTOMERS'
                ? 'bg-surface-container-lowest shadow-xs text-on-surface'
                : 'text-on-surface-variant hover:text-on-surface font-medium'
            }`}
            title={
              activeSegment === 'CUSTOMERS'
                ? `Active Customer Selector — Press again to cycle sort: ${sortMode === 'RECENT' ? 'Recent Tx → Name' : sortMode === 'NAME' ? 'Name → Amount' : 'Amount → Recent Tx'}`
                : 'Switch to Customers'
            }
          >
            <span className="material-symbols-outlined text-[16px] text-secondary">groups</span>
            <span>Customers</span>
            <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-secondary/10 text-secondary font-bold">
              {customers.length}
            </span>
            {activeSegment === 'CUSTOMERS' && (
              <span
                className="material-symbols-outlined text-[14px] text-secondary shrink-0"
                title={`Sort: ${sortMode === 'RECENT' ? 'Recent Tx' : sortMode === 'NAME' ? 'Name (A-Z)' : 'Amount'}`}
              >
                {sortMode === 'RECENT' ? 'schedule' : sortMode === 'NAME' ? 'sort_by_alpha' : 'payments'}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={handleSuppliersClick}
            className={`flex-1 min-h-[40px] py-2 px-2.5 rounded-xl flex items-center justify-center gap-1.5 whitespace-nowrap transition-all cursor-pointer text-xs font-bold active:scale-95 ${
              activeSegment === 'SUPPLIERS'
                ? 'bg-surface-container-lowest shadow-xs text-on-surface'
                : 'text-on-surface-variant hover:text-on-surface font-medium'
            }`}
            title={
              activeSegment === 'SUPPLIERS'
                ? `Active Supplier Selector — Press again to cycle sort: ${sortMode === 'RECENT' ? 'Recent Tx → Name' : sortMode === 'NAME' ? 'Name → Amount' : 'Amount → Recent Tx'}`
                : 'Switch to Suppliers'
            }
          >
            <span className="material-symbols-outlined text-[16px] text-primary">local_shipping</span>
            <span>Suppliers</span>
            <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-primary/10 text-primary font-bold">
              {suppliers.length}
            </span>
            {activeSegment === 'SUPPLIERS' && (
              <span
                className="material-symbols-outlined text-[14px] text-primary shrink-0"
                title={`Sort: ${sortMode === 'RECENT' ? 'Recent Tx' : sortMode === 'NAME' ? 'Name (A-Z)' : 'Amount'}`}
              >
                {sortMode === 'RECENT' ? 'schedule' : sortMode === 'NAME' ? 'sort_by_alpha' : 'payments'}
              </span>
            )}
          </button>
        </div>
      </section>

      {/* 3. Search & Quick Filter Pills */}
      <section className="flex flex-col gap-1.5">
        <div className="flex items-center gap-2">
          <div className="relative flex-1 flex items-center">
            <span className="material-symbols-outlined absolute left-3 text-on-surface-variant text-[18px]">
              search
            </span>
            <input
              type="text"
              placeholder={
                isGstActive
                  ? (activeSegment === 'CUSTOMERS'
                      ? 'Search customer by name, phone, GSTIN...'
                      : 'Search supplier by name, phone, GSTIN...')
                  : (activeSegment === 'CUSTOMERS'
                      ? 'Search customer by name, phone...'
                      : 'Search supplier by name, phone...')
              }
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full bg-surface-container-lowest pl-9 pr-8 py-2 rounded-xl text-xs text-on-surface placeholder:text-on-surface-variant/70 focus:outline-none shadow-xs border border-outline-variant/20 transition-all"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-2.5 text-on-surface-variant hover:text-on-surface cursor-pointer"
                title="Clear search"
                aria-label="Clear search"
              >
                <span className="material-symbols-outlined text-[16px]">close</span>
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => setIsGroupsModalOpen(true)}
            className="h-[34px] sm:h-[36px] px-2.5 sm:px-3 rounded-xl bg-surface-container-low hover:bg-surface-container-high border border-outline-variant/30 text-on-surface text-xs font-bold flex items-center gap-1.5 shrink-0 shadow-2xs transition-colors cursor-pointer active:scale-95"
            title="Manage Party Groups & Categories"
            aria-label="Manage Party Groups & Categories"
          >
            <span className="material-symbols-outlined text-[16px] text-secondary">folder_special</span>
            <span className="hidden sm:inline">Groups &amp; Categories</span>
          </button>
        </div>

        {/* Filter Pills */}
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar py-1">
          <button
            type="button"
            onClick={() => setStatusFilter('ALL')}
            className={`min-h-[36px] sm:min-h-[38px] px-3.5 sm:px-4 py-1.5 rounded-full text-xs font-bold shadow-xs transition-all cursor-pointer active:scale-95 ${
              statusFilter === 'ALL'
                ? 'bg-primary text-on-primary'
                : 'bg-surface-container-lowest text-on-surface-variant hover:bg-surface-container border border-outline-variant/20'
            }`}
          >
            All ({activePartiesList.length})
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter('OVERDUE')}
            className={`min-h-[36px] sm:min-h-[38px] px-3.5 sm:px-4 py-1.5 rounded-full text-xs font-bold shadow-xs transition-all flex items-center gap-1.5 cursor-pointer active:scale-95 ${
              statusFilter === 'OVERDUE'
                ? 'bg-primary text-on-primary'
                : 'bg-surface-container-lowest text-on-surface-variant hover:bg-surface-container border border-outline-variant/20'
            }`}
          >
            <span className="w-1.5 h-1.5 rounded-full bg-error" />
            <span>Pending Dues ({activeSegment === 'CUSTOMERS' ? overdueCustomersCount : overdueSuppliersCount})</span>
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter('SETTLED')}
            className={`min-h-[36px] sm:min-h-[38px] px-3.5 sm:px-4 py-1.5 rounded-full text-xs font-bold shadow-xs transition-all flex items-center gap-1.5 cursor-pointer active:scale-95 ${
              statusFilter === 'SETTLED'
                ? 'bg-primary text-on-primary'
                : 'bg-surface-container-lowest text-on-surface-variant hover:bg-surface-container border border-outline-variant/20'
            }`}
          >
            <span className="w-1.5 h-1.5 rounded-full bg-secondary" />
            <span>Settled ({activeSegment === 'CUSTOMERS' ? settledCustomersCount : settledSuppliersCount})</span>
          </button>
          {activeCreditCount > 0 && (
            <button
              type="button"
              onClick={() => setStatusFilter('CREDITS')}
              className={`min-h-[36px] sm:min-h-[38px] px-3.5 sm:px-4 py-1.5 rounded-full text-xs font-bold shadow-xs transition-all flex items-center gap-1.5 cursor-pointer active:scale-95 ${
                statusFilter === 'CREDITS'
                  ? 'bg-primary text-on-primary'
                  : 'bg-surface-container-lowest text-on-surface-variant hover:bg-surface-container border border-outline-variant/20'
              }`}
            >
              <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
              <span>
                {activeSegment === 'CUSTOMERS' ? 'Credits' : 'Advances'} ({activeCreditCount})
              </span>
            </button>
          )}

          {/* Group Filter Select */}
          {partyGroups.length > 0 && (
            <select
              value={selectedGroupId}
              onChange={(e) => setSelectedGroupId(e.target.value)}
              className={`min-h-[36px] sm:min-h-[38px] px-3 py-1.5 rounded-full text-xs font-bold shadow-xs transition-all cursor-pointer shrink-0 ${
                selectedGroupId !== 'ALL'
                  ? 'bg-secondary text-on-secondary'
                  : 'bg-surface-container-lowest text-on-surface-variant hover:bg-surface-container border border-outline-variant/20'
              }`}
              title="Filter by Group"
              aria-label="Filter by Party Group"
            >
              <option value="ALL">All Groups</option>
              <option value="UNASSIGNED">Unassigned Group</option>
              {partyGroups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          )}

          {/* Category Filter Select */}
          {partyCategories.length > 0 && (
            <select
              value={selectedCategoryId}
              onChange={(e) => setSelectedCategoryId(e.target.value)}
              className={`min-h-[36px] sm:min-h-[38px] px-3 py-1.5 rounded-full text-xs font-bold shadow-xs transition-all cursor-pointer shrink-0 ${
                selectedCategoryId !== 'ALL'
                  ? 'bg-primary text-on-primary'
                  : 'bg-surface-container-lowest text-on-surface-variant hover:bg-surface-container border border-outline-variant/20'
              }`}
              title="Filter by Category"
              aria-label="Filter by Party Category"
            >
              <option value="ALL">All Categories</option>
              <option value="UNASSIGNED">Unassigned Category</option>
              {partyCategories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          )}

          {(search || statusFilter !== 'ALL' || selectedGroupId !== 'ALL' || selectedCategoryId !== 'ALL') && (
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setStatusFilter('ALL');
                setSelectedGroupId('ALL');
                setSelectedCategoryId('ALL');
              }}
              className="min-h-[36px] sm:min-h-[38px] px-3 py-1.5 rounded-full text-xs font-semibold text-error hover:bg-error-container/20 border border-error/30 transition-colors cursor-pointer flex items-center gap-1 shrink-0"
              title="Clear all active filters"
            >
              <span className="material-symbols-outlined text-[14px]">filter_alt_off</span>
              <span>Clear Filters</span>
            </button>
          )}
        </div>
      </section>

      {/* 4. Streamlined Passbook-Style Simplified Parties Feed */}
      <section className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
        {sortedParties.length === 0 ? (
          <div className="md:col-span-2 bg-surface-container-lowest rounded-xl p-8 text-center text-on-surface-variant border border-outline-variant/20 shadow-xs">
            <span className="material-symbols-outlined text-[32px] text-outline mb-1">
              person_off
            </span>
            <p className="font-semibold text-xs text-on-surface">No {activeSegment.toLowerCase()} found</p>
            <p className="text-[11px] text-outline mt-0.5">
              {search || statusFilter !== 'ALL' || selectedGroupId !== 'ALL' || selectedCategoryId !== 'ALL'
                ? 'Try clearing your search or active filters'
                : 'Tap the button below to add your first party'}
            </p>
          </div>
        ) : (
          <>
            {sortedParties.slice(0, partyWindow.visibleCount).map((party) => {
            const isReceivable = party.currentBalance > 0;
            const isPayable = party.currentBalance < 0;
            const isSettled = party.currentBalance === 0;
            const isCustomerCredit = party.type === 'CUSTOMER' && party.currentBalance < 0;
            const isSupplierAdvance = party.type === 'SUPPLIER' && party.currentBalance > 0;

            return (
              <div
                key={party.id}
                onClick={() => setSelectedPartyForLedger(party)}
                className="w-full bg-surface-container-lowest rounded-xl p-3 shadow-xs border border-outline-variant/20 flex items-center justify-between gap-3 active:scale-[0.99] transition-all cursor-pointer hover:shadow-md hover:border-secondary/30"
              >
                {/* Left: Avatar + Details */}
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <div
                    className={`w-9 h-9 sm:w-10 sm:h-10 rounded-full flex items-center justify-center text-xs font-extrabold flex-shrink-0 ${
                      isReceivable
                        ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                        : isPayable
                        ? 'bg-rose-500/10 text-rose-700 dark:text-rose-400'
                        : 'bg-secondary/10 text-secondary'
                    }`}
                  >
                    {party.name.charAt(0).toUpperCase()}
                  </div>

                  <div className="flex flex-col min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
                      <span data-testid="party-card-name" className="font-headline-sm text-xs sm:text-sm text-on-surface font-bold truncate whitespace-nowrap shrink-0">
                        {party.name}
                      </span>
                      {isSystemParty(party) && (
                        <span
                          data-testid="system-party-badge"
                          className="px-1.5 py-0.2 rounded text-[9px] font-bold bg-secondary/15 text-secondary border border-secondary/20 flex-shrink-0 whitespace-nowrap shrink-0"
                        >
                          System
                        </span>
                      )}
                      {isGstActive && party.gstin && (
                        <span
                          className="material-symbols-outlined text-[13px] text-secondary flex-shrink-0 shrink-0"
                          title={`GSTIN: ${party.gstin}`}
                        >
                          verified
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 text-[11px] text-on-surface-variant mt-0.5 truncate">
                      <span>{!party.phone || party.phone.trim() === '' || party.phone.trim() === '00' || party.phone.trim() === '0' ? 'No phone' : party.phone}</span>
                      {party.billingAddress && party.billingAddress !== 'Local Counter' && (
                        <>
                          <span className="text-outline-variant">•</span>
                          <span className="truncate">{party.billingAddress}</span>
                        </>
                      )}
                    </div>
                    {(party.groupId || party.categoryId) && (
                      <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar mt-1 py-0.5">
                        {party.groupId && groupMap.get(party.groupId) && (
                          <span
                            className="text-[9px] px-1.5 py-0.2 rounded-md font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                            style={{
                              backgroundColor: `${groupMap.get(party.groupId)!.color || '#2563eb'}18`,
                              color: groupMap.get(party.groupId)!.color || '#2563eb',
                            }}
                          >
                            <span
                              className="w-1.5 h-1.5 rounded-full"
                              style={{ backgroundColor: groupMap.get(party.groupId)!.color || '#2563eb' }}
                            />
                            <span>{groupMap.get(party.groupId)!.name}</span>
                          </span>
                        )}
                        {party.categoryId && categoryMap.get(party.categoryId) && (
                          <span
                            className="text-[9px] px-1.5 py-0.2 rounded-md font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                            style={{
                              backgroundColor: `${categoryMap.get(party.categoryId)!.color || '#0d9488'}18`,
                              color: categoryMap.get(party.categoryId)!.color || '#0d9488',
                            }}
                          >
                            <span
                              className="w-1.5 h-1.5 rounded-full"
                              style={{ backgroundColor: categoryMap.get(party.categoryId)!.color || '#0d9488' }}
                            />
                            <span>{categoryMap.get(party.categoryId)!.name}</span>
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {/* Right: Balance + Quick WhatsApp Icon */}
                <div className="flex items-center gap-1.5 sm:gap-2 flex-shrink-0">
                  <div className="flex flex-col items-end text-right">
                    <span
                      className={`font-currency-display-mobile text-xs sm:text-sm font-extrabold tracking-tight ${
                        isReceivable
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : isPayable
                          ? 'text-rose-700 dark:text-rose-400'
                          : 'text-secondary'
                      }`}
                    >
                      {isSettled ? '₹0' : formatINR(Math.abs(party.currentBalance))}
                    </span>
                    <span
                      className={`text-[9px] sm:text-[10px] font-bold px-1.5 py-0.2 rounded-md mt-0.5 ${
                        isReceivable
                          ? 'text-emerald-700 dark:text-emerald-400 bg-emerald-500/10'
                          : isPayable
                          ? 'text-rose-700 dark:text-rose-400 bg-rose-500/10'
                          : 'text-secondary bg-secondary/10'
                      }`}
                    >
                      {isCustomerCredit
                        ? 'Credit'
                        : isSupplierAdvance
                        ? 'Advance'
                        : isReceivable
                        ? 'To Collect'
                        : isPayable
                        ? 'To Pay'
                        : 'Settled'}
                    </span>
                  </div>

                  {/* WhatsApp Reminder Shortcut (if pending balance) */}
                  {party.currentBalance !== 0 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setWhatsappParty(party);
                      }}
                      className="min-w-[36px] min-h-[36px] w-9 h-9 rounded-lg bg-surface-container-low text-secondary hover:bg-secondary/10 flex items-center justify-center active:scale-95 transition-all cursor-pointer ml-0.5"
                      title="Send WhatsApp Reminder"
                      aria-label="Send WhatsApp reminder"
                    >
                      <span className="material-symbols-outlined text-[15px] sm:text-[16px]">chat</span>
                    </button>
                  )}

                  <span className="material-symbols-outlined text-[16px] text-outline-variant">
                    chevron_right
                  </span>
                </div>
              </div>
            );
          })}
          {partyWindow.enabled && (
            <div className="pt-2 pb-4 flex flex-col items-center gap-2">
              <div ref={partyWindow.sentinelRef} className="h-1 w-full" />
              {partyWindow.hasMore && (
                <button
                  type="button"
                  data-testid="parties-show-more"
                  onClick={partyWindow.loadMore}
                  className="w-full py-2.5 px-4 rounded-xl border border-secondary/30 bg-secondary/5 hover:bg-secondary/10 text-secondary font-semibold text-xs transition-colors cursor-pointer"
                >
                  Show more ({partyWindow.remaining} remaining)
                </button>
              )}
              <p
                data-testid="parties-window-status"
                className="text-[11px] text-slate-500 dark:text-slate-400 font-medium"
              >
                Showing {partyWindow.visibleCount} of {sortedParties.length} parties
              </p>
            </div>
          )}
        </>
      )}
      </section>

      {/* 5. Minimal Bottom Floating Action Button */}
      <div className="fixed bottom-20 right-4 z-40">
        <button
          onClick={handleOpenAddModal}
          className="h-11 px-4 rounded-full bg-secondary text-on-secondary font-bold text-xs shadow-lg flex items-center gap-1.5 active:scale-95 transition-transform cursor-pointer border border-white/10"
          type="button"
        >
          <span className="material-symbols-outlined text-[18px]">person_add</span>
          <span>{activeSegment === 'CUSTOMERS' ? '+ Customer' : '+ Supplier'}</span>
        </button>
      </div>

      {/* Comprehensive Add / Edit Party Modal */}
      <AddEditPartyModal
        isOpen={isModalOpen}
        onClose={() => {
          setIsModalOpen(false);
          setEditingParty(null);
        }}
        onSave={(savedParty) => {
          onSaveParty(savedParty);
          if (selectedPartyForLedger?.id === savedParty.id) {
            setSelectedPartyForLedger(savedParty);
          }
        }}
        editingParty={editingParty}
        initialType={activeSegment === 'CUSTOMERS' ? 'CUSTOMER' : 'SUPPLIER'}
        parties={parties}
      />

      {/* Interactive WhatsApp Share & Reminder Modal */}
      {whatsappParty && (
        <WhatsAppShareModal
          isOpen={!!whatsappParty}
          onClose={() => setWhatsappParty(null)}
          company={company}
          party={whatsappParty}
          initialPartyName={whatsappParty.name}
          initialPhone={whatsappParty.phone}
          initialBalance={whatsappParty.currentBalance}
          initialTotalBalanceDue={getPartyTotalBalanceDue(whatsappParty) ?? undefined}
          initialTemplate={whatsappParty.currentBalance > 0 ? 'GENTLE_REMINDER' : 'PARTY_STATEMENT'}
        />
      )}

      {/* Party Groups & Categories Management Modal */}
      <PartyGroupsCategoriesModal
        isOpen={isGroupsModalOpen}
        onClose={() => setIsGroupsModalOpen(false)}
      />

      {/* Overdue Collections Queue Modal */}
      <CollectionsModal
        isOpen={isCollectionsModalOpen}
        entries={collectionsEntries}
        companyName={company.tradeName || company.businessName}
        onClose={() => setIsCollectionsModalOpen(false)}
      />
    </div>
  );
};

export const PartiesView = React.memo(PartiesViewComponent);
