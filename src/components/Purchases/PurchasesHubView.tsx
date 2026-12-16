import React, { useState, useMemo } from 'react';
import { PurchaseBill } from '../../models/purchase.ts';
import { Party } from '../../models/party.ts';
import { CompanyProfile } from '../../models/company.ts';
import { InventoryItem } from '../../models/item.ts';
import { formatINR, formatDate } from '../../core/utils/formatters.ts';
import { todayLocalISODate } from '../../core/utils/localDate.ts';
import { BillIntakeView } from './BillIntakeView.tsx';
import {
  DatePreset,
  getDateFilterBounds,
  isDateInRange,
  LedgerSortOption,
  LEDGER_SORT_LABELS,
} from '../../core/utils/dateFilters.ts';
import { DateFilterModal } from '../Common/DateFilterModal.tsx';
import { useBulkSelection } from '../../core/utils/useBulkSelection.ts';
import { BulkActionToolbar } from '../Common/BulkActionToolbar.tsx';
import { ConfirmDeleteModal } from '../Common/ConfirmDeleteModal.tsx';
import { showAppToast } from '../../services/toast.ts';
import { useBackNavigation } from '../../core/utils/backNavigation.ts';
import { useProgressiveWindow } from '../../core/utils/useProgressiveWindow.ts';
import {
  useModalPreloadOnMount,
  preloadSimplifiedPurchaseModal,
  preloadTableGridPurchaseModal,
  preloadBulkPrintModal,
} from '../../core/utils/modalPreload.ts';

const TableGridPurchaseModal = React.lazy(() =>
  import('./TableGridPurchaseModal.tsx').then((m) => ({ default: m.TableGridPurchaseModal }))
);
const SimplifiedPurchaseModal = React.lazy(() =>
  import('./SimplifiedPurchaseModal.tsx').then((m) => ({ default: m.SimplifiedPurchaseModal }))
);
import { usePurchases } from '../../core/store/useDataStore.ts';

const BulkPrintModal = React.lazy(() =>
  import('../Printing/BulkPrintModal.tsx').then((m) => ({ default: m.BulkPrintModal }))
);

interface PurchasesHubViewProps {
  purchases?: PurchaseBill[];
  parties: Party[];
  company: CompanyProfile;
  itemsCatalog: InventoryItem[];
  onSavePurchase: (bill: PurchaseBill) => void;
  onDeletePurchase: (id: string) => void;
  onEditPurchase?: (bill: PurchaseBill) => void;
  onAddNewParty?: () => void;
}

const PurchasesHubViewComponent: React.FC<PurchasesHubViewProps> = ({
  purchases: propPurchases,
  parties,
  company,
  itemsCatalog,
  onSavePurchase,
  onDeletePurchase,
  onEditPurchase,
  onAddNewParty,
}) => {
  const storePurchases = usePurchases();
  const purchases = propPurchases !== undefined ? propPurchases : storePurchases;
  useModalPreloadOnMount([
    preloadSimplifiedPurchaseModal,
    preloadTableGridPurchaseModal,
    preloadBulkPrintModal,
  ]);

  const [filterStatus, setFilterStatus] = useState<'ALL' | 'UNPAID' | 'DUE' | 'PAID'>('ALL');
  const [search, setSearch] = useState('');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isIntakeOpen, setIsIntakeOpen] = useState(false);
  const [editingBill, setEditingBill] = useState<PurchaseBill | null>(null);
  const [selectedBillForPreview, setSelectedBillForPreview] = useState<PurchaseBill | null>(null);

  // Sorting state - Defaults to NEWEST first as requested
  const [sortBy, setSortBy] = useState<LedgerSortOption>('NEWEST');
  const [isSortDropdownOpen, setIsSortDropdownOpen] = useState(false);

  useBackNavigation(() => {
    setIsSortDropdownOpen(false);
    return true;
  }, isSortDropdownOpen, 20);

  // Date Range Filter state - Interactive selectable date picker
  const [datePreset, setDatePreset] = useState<DatePreset>('ALL_TIME');
  const [customStart, setCustomStart] = useState<string>('');
  const [customEnd, setCustomEnd] = useState<string>('');
  const [isDateModalOpen, setIsDateModalOpen] = useState(false);

  // Active Date Bounds
  const dateRange = useMemo(() => {
    return getDateFilterBounds(datePreset, customStart, customEnd);
  }, [datePreset, customStart, customEnd]);

  // 1. Date Filter
  const isGstActive = company.isGstEnabled !== false;
  const dateFilteredPurchases = useMemo(() => {
    if (!dateRange.start && !dateRange.end) return purchases;
    return purchases.filter((p) => isDateInRange(p.date, dateRange.start, dateRange.end));
  }, [purchases, dateRange]);

  // Financial Metrics dynamically calculated on active date period
  const totalPurchases = dateFilteredPurchases.reduce((s, p) => s + p.grandTotal, 0);
  const unpaidPurchases = dateFilteredPurchases.filter((p) => p.paymentStatus !== 'PAID');
  const totalToPay = unpaidPurchases.reduce((s, p) => s + (p.balanceAmount || p.grandTotal), 0);
  const totalItcClaimable = dateFilteredPurchases
    .filter((p) => p.itcEligibility !== 'INELIGIBLE_17_5' && p.itcEligibility !== 'INELIGIBLE_OTHERS')
    .reduce((s, p) => s + p.totalTax, 0);

  // 2. Search & Status Filter
  const statusFiltered = useMemo(() => {
    return dateFilteredPurchases.filter((p) => {
      const q = search.trim().toLowerCase();
      const matchesSearch = !q ||
        p.billNumber.toLowerCase().includes(q) ||
        p.supplierName.toLowerCase().includes(q) ||
        (p.supplierGstin && p.supplierGstin.toLowerCase().includes(q));

      if (!matchesSearch) return false;

      if (filterStatus === 'UNPAID') return p.paymentStatus === 'UNPAID';
      if (filterStatus === 'DUE') return p.paymentStatus === 'PARTIAL' || (p.paymentStatus === 'UNPAID' && (p.balanceAmount || 0) > 0);
      if (filterStatus === 'PAID') return p.paymentStatus === 'PAID';
      return true;
    });
  }, [dateFilteredPurchases, search, filterStatus]);

  // 3. Sort - Defaults to NEWEST first
  const sortedPurchases = useMemo(() => {
    return [...statusFiltered].sort((a, b) => {
      switch (sortBy) {
        case 'NEWEST': {
          const tA = new Date(a.date).getTime() || 0;
          const tB = new Date(b.date).getTime() || 0;
          if (tB !== tA) return tB - tA;
          return (b.id || '').localeCompare(a.id || '');
        }
        case 'OLDEST': {
          const tA = new Date(a.date).getTime() || 0;
          const tB = new Date(b.date).getTime() || 0;
          if (tA !== tB) return tA - tB;
          return (a.id || '').localeCompare(b.id || '');
        }
        case 'AMOUNT_HIGH':
          return b.grandTotal - a.grandTotal;
        case 'AMOUNT_LOW':
          return a.grandTotal - b.grandTotal;
        case 'NAME_AZ':
          return (a.supplierName || '').localeCompare(b.supplierName || '');
        case 'NAME_ZA':
          return (b.supplierName || '').localeCompare(a.supplierName || '');
        case 'DOC_NUM':
          return (b.billNumber || '').localeCompare(a.billNumber || '', undefined, { numeric: true });
        default:
          return 0;
      }
    });
  }, [statusFiltered, sortBy]);

  const purchaseWindow = useProgressiveWindow(sortedPurchases.length);

  // Bulk selection and batch operations
  const {
    selectedIds,
    selectedCount,
    isSelected,
    toggleSelect,
    selectAll,
    clearSelection,
    isAllSelected,
    isIndeterminate,
  } = useBulkSelection();

  const [isBulkPrintOpen, setIsBulkPrintOpen] = useState(false);
  const [isBulkDeleteModalOpen, setIsBulkDeleteModalOpen] = useState(false);

  const selectedPurchases = useMemo(() => {
    return purchases.filter((p) => selectedIds.has(p.id));
  }, [purchases, selectedIds]);

  const handleBulkExport = () => {
    if (selectedPurchases.length === 0) return;
    const headers = [
      'Bill Number',
      'Date',
      'Due Date',
      'Supplier Name',
      'Supplier GSTIN',
      'Taxable Amount',
      'CGST',
      'SGST',
      'IGST',
      'Grand Total',
      'Paid Amount',
      'Balance Due',
      'Payment Status',
    ];
    const rows = selectedPurchases.map((b) => [
      `"${b.billNumber || ''}"`,
      `"${b.date || ''}"`,
      `"${b.dueDate || ''}"`,
      `"${(b.supplierName || 'Unknown').replace(/"/g, '""')}"`,
      `"${b.supplierGstin || ''}"`,
      (b.totalTaxableAmount || 0).toFixed(2),
      (b.totalCgst || 0).toFixed(2),
      (b.totalSgst || 0).toFixed(2),
      (b.totalIgst || 0).toFixed(2),
      (b.grandTotal || 0).toFixed(2),
      (b.paidAmount || 0).toFixed(2),
      (b.balanceAmount || 0).toFixed(2),
      `"${b.paymentStatus || 'UNPAID'}"`,
    ]);
    const csvContent = [headers.join(','), ...rows.map((r) => r.join(','))].join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `Purchase_Bills_Export_${todayLocalISODate()}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    showAppToast(`Exported ${selectedPurchases.length} purchase bills to CSV.`);
  };

  const handleBulkMarkPaid = () => {
    const unpaid = selectedPurchases.filter((b) => b.balanceAmount > 0);
    if (unpaid.length === 0) {
      showAppToast('All selected purchase bills are already fully settled.');
      return;
    }
    for (const b of unpaid) {
      const unpaidBal = b.balanceAmount;
      const updated: PurchaseBill = {
        ...b,
        paidAmount: b.grandTotal,
        balanceAmount: 0,
        paymentStatus: 'PAID',
        updatedAt: new Date().toISOString(),
      };
      onSavePurchase(updated);
    }
    clearSelection();
    showAppToast(`Marked ${unpaid.length} purchase bills as settled.`);
  };

  const handleConfirmBulkDelete = () => {
    for (const b of selectedPurchases) {
      onDeletePurchase(b.id);
    }
    clearSelection();
    setIsBulkDeleteModalOpen(false);
    showAppToast(`Deleted ${selectedPurchases.length} purchase bills.`);
  };



  const handleQuickPay = (bill: PurchaseBill) => {
    const updated: PurchaseBill = {
      ...bill,
      paidAmount: bill.grandTotal,
      balanceAmount: 0,
      paymentStatus: 'PAID',
      updatedAt: new Date().toISOString(),
    };
    onSavePurchase(updated);
  };

  return (
    <div className="flex flex-col w-full pb-28 max-w-7xl mx-auto px-margin-mobile md:px-6 py-3 gap-space-sm">
      {/* Header, Metrics & Controls Strip */}
      <div className="pt-1.5 pb-1 flex flex-col gap-2">
        {/* Row 1: Title + Date Range Selector Pill */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-orange-500 animate-pulse" />
            <span className="text-sm font-bold text-slate-900 dark:text-on-surface">Purchase Ledger</span>
          </div>

          {/* Date Range Selector Pill */}
          <button
            type="button"
            onClick={() => setIsDateModalOpen(true)}
            className={`min-h-[36px] sm:min-h-[40px] h-9 sm:h-10 flex items-center gap-1.5 px-3 rounded-xl shadow-sm text-xs font-bold cursor-pointer border transition-all shrink-0 active:scale-95 ${
              datePreset !== 'ALL_TIME'
                ? 'bg-orange-500/15 text-orange-600 dark:text-orange-400 border-orange-500/30'
                : 'bg-surface-container-lowest text-slate-700 dark:text-on-surface-variant border-outline-variant/30 hover:bg-surface-container-low'
            }`}
            title="Filter by date range"
            aria-label="Filter by date range"
          >
            <span className="material-symbols-outlined text-[15px] text-orange-600 dark:text-orange-400">calendar_month</span>
            <span className="truncate max-w-[100px] sm:max-w-[150px]">{dateRange.label}</span>
            {datePreset !== 'ALL_TIME' ? (
              <span
                onClick={(e) => {
                  e.stopPropagation();
                  setDatePreset('ALL_TIME');
                  setCustomStart('');
                  setCustomEnd('');
                }}
                className="material-symbols-outlined text-[13px] hover:text-error ml-0.5"
                title="Reset to All Time"
                aria-label="Reset date filter"
              >
                close
              </span>
            ) : (
              <span className="material-symbols-outlined text-[13px] text-slate-500">arrow_drop_down</span>
            )}
          </button>
        </div>

        {/* Row 2: 2-Card Summary Grid for Total & Due */}
        <div className="grid grid-cols-2 gap-2">
          {/* Purchase Total Card */}
          <div className="bg-surface-container-lowest rounded-xl p-2.5 sm:p-3 border border-outline-variant/30 shadow-sm flex flex-col justify-between">
            <div className="flex items-center justify-between text-slate-600 dark:text-slate-400 text-[11px] font-bold">
              <span className="uppercase tracking-wider">Purchase Total</span>
              <span className="text-[10px] bg-surface-container-low px-1.5 py-0.2 rounded font-semibold text-slate-700 dark:text-slate-300">
                {dateFilteredPurchases.length}
              </span>
            </div>
            <div className="mt-1 text-base sm:text-lg font-black text-slate-900 dark:text-on-surface tabular-nums tracking-tight">
              {formatINR(totalPurchases)}
            </div>
          </div>

          {/* Total to Pay Card */}
          <div className="bg-surface-container-lowest rounded-xl p-2.5 sm:p-3 border border-outline-variant/30 shadow-sm flex flex-col justify-between">
            <div className="flex items-center justify-between text-rose-700 text-[11px] font-bold">
              <span className="uppercase tracking-wider">Total to Pay</span>
              {unpaidPurchases.length > 0 ? (
                <span className="text-[10px] bg-rose-50 text-rose-700 border border-rose-200 px-1.5 py-0.2 rounded font-bold">
                  {unpaidPurchases.length} due
                </span>
              ) : (
                <span className="text-[10px] bg-emerald-50 text-emerald-700 border border-emerald-200 px-1.5 py-0.2 rounded font-bold">
                  Settled
                </span>
              )}
            </div>
            <div className={`mt-1 text-base sm:text-lg font-black tabular-nums tracking-tight ${totalToPay > 0 ? 'text-rose-700' : 'text-slate-900 dark:text-on-surface'}`}>
              {formatINR(totalToPay)}
            </div>
          </div>
        </div>

        {/* Row 3: Search + Sort Selector */}
        <div className="flex items-center gap-1.5">
          <div className="relative flex-1 min-w-[120px]">
            <span className="material-symbols-outlined absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500 text-[16px]">
              search
            </span>
            <input
              className="w-full min-h-[38px] sm:min-h-[40px] h-9 sm:h-10 pl-8 pr-7 bg-surface-container-lowest text-slate-900 dark:text-on-surface text-xs sm:text-sm rounded-xl shadow-sm border border-outline-variant/30 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-orange-500/40"
              placeholder="Search bill, supplier..."
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {search && (
              <button
                onClick={() => setSearch('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-900 cursor-pointer"
                type="button"
                title="Clear search"
                aria-label="Clear search"
              >
                <span className="material-symbols-outlined text-[15px]">close</span>
              </button>
            )}
          </div>

          {/* Sort Selector Dropdown Button */}
          <div className="relative shrink-0">
            <button
              type="button"
              onClick={() => setIsSortDropdownOpen(!isSortDropdownOpen)}
              className="min-h-[38px] sm:min-h-[40px] h-9 sm:h-10 flex items-center gap-1 px-2.5 rounded-xl text-xs font-bold bg-surface-container-lowest text-slate-700 dark:text-on-surface-variant border border-outline-variant/30 hover:bg-surface-container-low cursor-pointer transition-all shadow-sm active:scale-95"
              title={`Sort: ${LEDGER_SORT_LABELS[sortBy]}`}
              aria-label="Sort purchases ledger"
            >
              <span className="material-symbols-outlined text-[15px] text-orange-600 dark:text-orange-400">sort</span>
              <span className="material-symbols-outlined text-[13px] text-slate-500">arrow_drop_down</span>
            </button>

            {isSortDropdownOpen && (
              <>
                <button
                  type="button"
                  aria-label="Close sort menu"
                  className="fixed inset-0 z-40 cursor-default"
                  onClick={() => setIsSortDropdownOpen(false)}
                />
                <div className="absolute right-0 top-full mt-1 z-50 w-52 bg-surface-container-lowest rounded-xl shadow-xl border border-outline-variant/30 py-1 overflow-hidden animate-fade-in">
                  <div className="px-3 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-400 border-b border-outline-variant/20">
                    Sort Purchase Ledger
                  </div>
                  {(Object.keys(LEDGER_SORT_LABELS) as LedgerSortOption[]).map((key) => {
                    const isSelected = sortBy === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => {
                          setSortBy(key);
                          setIsSortDropdownOpen(false);
                        }}
                        className={`w-full px-3 py-1.5 text-left text-xs font-semibold flex items-center justify-between hover:bg-surface-container-low cursor-pointer transition-colors ${
                          isSelected ? 'text-orange-600 dark:text-orange-400 font-bold bg-orange-500/5' : 'text-slate-900 dark:text-on-surface'
                        }`}
                      >
                        <span>{LEDGER_SORT_LABELS[key]}</span>
                        {isSelected && (
                          <span className="material-symbols-outlined text-[15px] text-orange-600 dark:text-orange-400">
                            check
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        </div>

        {/* Row 4: Status Filter Pills (Harmonized to min-h-[36px]) */}
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-1">
          <button
            onClick={() => setFilterStatus('ALL')}
            className={`min-h-[36px] sm:min-h-[38px] px-3.5 sm:px-4 py-1.5 rounded-full text-xs font-bold transition-all cursor-pointer whitespace-nowrap flex items-center gap-1.5 active:scale-95 ${
              filterStatus === 'ALL'
                ? 'bg-orange-600 text-white shadow-sm'
                : 'bg-surface-container-lowest text-slate-700 hover:text-slate-900 border border-outline-variant/30'
            }`}
            type="button"
          >
            <span>All</span>
            <span className="text-[10px] text-slate-500 font-medium">({dateFilteredPurchases.length})</span>
          </button>

          <button
            onClick={() => setFilterStatus('UNPAID')}
            className={`min-h-[36px] sm:min-h-[38px] px-3.5 sm:px-4 py-1.5 rounded-full text-xs font-bold transition-all cursor-pointer whitespace-nowrap flex items-center gap-1.5 active:scale-95 ${
              filterStatus === 'UNPAID'
                ? 'bg-error text-on-error shadow-sm'
                : 'bg-surface-container-lowest text-rose-700 border border-outline-variant/30 hover:bg-surface-container-low'
            }`}
            type="button"
          >
            <span className="w-1.5 h-1.5 rounded-full bg-error" />
            <span>Due</span>
            <span className="text-[10px] font-bold">({unpaidPurchases.length})</span>
          </button>

          <button
            onClick={() => setFilterStatus('PAID')}
            className={`min-h-[36px] sm:min-h-[38px] px-3.5 sm:px-4 py-1.5 rounded-full text-xs font-bold transition-all cursor-pointer whitespace-nowrap flex items-center gap-1.5 active:scale-95 ${
              filterStatus === 'PAID'
                ? 'bg-orange-600 text-white shadow-sm'
                : 'bg-surface-container-lowest text-slate-700 hover:text-slate-900 border border-outline-variant/30'
            }`}
            type="button"
          >
            <span className="w-1.5 h-1.5 rounded-full bg-orange-500" />
            <span>Settled</span>
            <span className="text-[10px] text-slate-500 font-medium">({dateFilteredPurchases.filter((p) => p.paymentStatus === 'PAID').length})</span>
          </button>
        </div>
      </div>

      {/* Select All & Multi-Selection Bar */}
      {sortedPurchases.length > 0 && (
        <div className="flex items-center justify-between py-1 text-xs text-slate-700 dark:text-slate-300">
          <label className="flex items-center gap-2 cursor-pointer select-none font-semibold">
            <input
              type="checkbox"
              checked={isAllSelected(sortedPurchases.map((p) => p.id))}
              ref={(el) => {
                if (el) el.indeterminate = isIndeterminate(sortedPurchases.map((p) => p.id));
              }}
              onChange={() => selectAll(sortedPurchases.map((p) => p.id))}
              className="w-4 h-4 rounded text-orange-600 accent-orange-600 cursor-pointer"
            />
            <span>Select All ({sortedPurchases.length})</span>
          </label>
          {selectedCount > 0 && (
            <button
              type="button"
              onClick={clearSelection}
              className="text-[11px] font-bold text-orange-600 hover:underline cursor-pointer"
            >
              Clear selection ({selectedCount})
            </button>
          )}
        </div>
      )}

      {/* 4. Purchase Bills List Stream (Slim Passbook Cards) */}
      <section className="grid grid-cols-1 md:grid-cols-2 gap-2 mt-1">
        {sortedPurchases.length === 0 ? (
          <div className="md:col-span-2 bg-surface-container-lowest rounded-2xl p-8 text-center text-slate-600 dark:text-slate-400 border border-outline-variant/30 shadow-sm">
            No purchase records found.
          </div>
        ) : (
          <>
            {sortedPurchases.slice(0, purchaseWindow.visibleCount).map((bill) => {
            const isUnpaid = bill.paymentStatus === 'UNPAID';
            const isPartial = bill.paymentStatus === 'PARTIAL';
            const isPaid = bill.paymentStatus === 'PAID';
            const dueAmt = bill.balanceAmount || (isUnpaid ? bill.grandTotal : 0);

            return (
              <div
                key={bill.id}
                onClick={() => setSelectedBillForPreview(bill)}
                onMouseEnter={preloadSimplifiedPurchaseModal}
                onFocus={preloadSimplifiedPurchaseModal}
                className={`bg-surface-container-lowest rounded-xl p-2.5 sm:p-3 shadow-sm border flex flex-col gap-1.5 active:scale-[0.99] transition-all cursor-pointer ${
                  isSelected(bill.id)
                    ? 'border-orange-500 ring-1 ring-orange-500/30 bg-orange-500/5'
                    : 'border-outline-variant/30 hover:border-orange-500/40'
                }`}
              >
                {/* Line 1: Checkbox + Supplier Name (left) | Grand Total (right) */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    <div
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleSelect(bill.id);
                      }}
                      className="w-5 h-5 flex items-center justify-center shrink-0 cursor-pointer"
                      title="Select purchase bill"
                    >
                      <input
                        type="checkbox"
                        checked={isSelected(bill.id)}
                        onChange={() => {}}
                        className="w-3.5 h-3.5 rounded text-orange-600 accent-orange-600 cursor-pointer"
                      />
                    </div>
                    <span className="font-bold text-xs sm:text-sm text-slate-900 dark:text-on-surface truncate">
                      {bill.supplierName}
                    </span>
                  </div>
                  <span className="font-extrabold text-xs sm:text-sm text-slate-900 dark:text-on-surface whitespace-nowrap tabular-nums shrink-0">
                    {formatINR(bill.grandTotal)}
                  </span>
                </div>

                {/* Line 2 (Middle): Bill # */}
                <div className="flex items-center gap-1.5 -mt-0.5">
                  <span className="text-[10px] font-semibold text-orange-700 dark:text-orange-300 shrink-0 bg-orange-50 dark:bg-orange-950/40 border border-orange-200 dark:border-orange-800 px-1.5 py-0.2 rounded font-mono">
                    #{bill.billNumber}
                  </span>
                </div>

                {/* Line 3: Date (left) | Due amount + Quick Pay button on a single line (right) */}
                <div className="flex items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-400">
                  <div className="flex items-center gap-1.5 min-w-0 truncate text-[11px]">
                    <span className="text-slate-500 font-medium">{formatDate(bill.date)}</span>
                    {isGstActive && bill.totalTax > 0 && (
                      <>
                        <span className="text-slate-400">•</span>
                        <span className="font-semibold text-orange-700 dark:text-orange-300">+{formatINR(bill.totalTax)} ITC</span>
                      </>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {(isUnpaid || isPartial) ? (
                      <>
                        <span className="text-[11px] font-bold text-rose-700 whitespace-nowrap tabular-nums">
                          Due {formatINR(dueAmt)}
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleQuickPay(bill);
                          }}
                          className="h-6 px-2 rounded-md bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-bold text-[10px] cursor-pointer active:scale-95 transition-all flex items-center gap-0.5"
                        >
                          <span className="material-symbols-outlined text-[12px]">payments</span>
                          <span>Pay</span>
                        </button>
                      </>
                    ) : (
                      <span className="text-[10px] font-bold text-emerald-700 flex items-center gap-0.5">
                        <span className="material-symbols-outlined text-[13px]">check_circle</span>
                        <span>Settled</span>
                      </span>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
          {purchaseWindow.enabled && (
            <div className="md:col-span-2 pt-2 pb-4 flex flex-col items-center gap-2">
              <div ref={purchaseWindow.sentinelRef} className="h-1 w-full" />
              {purchaseWindow.hasMore && (
                <button
                  type="button"
                  data-testid="purchases-show-more"
                  onClick={purchaseWindow.loadMore}
                  className="w-full py-2.5 px-4 rounded-xl border border-secondary/30 bg-secondary/5 hover:bg-secondary/10 text-secondary font-semibold text-xs transition-colors cursor-pointer"
                >
                  Show more ({purchaseWindow.remaining} remaining)
                </button>
              )}
              <p
                data-testid="purchases-window-status"
                className="text-[11px] text-slate-500 dark:text-slate-400 font-medium"
              >
                Showing {purchaseWindow.visibleCount} of {sortedPurchases.length} purchases
              </p>
            </div>
          )}
        </>
        )}
      </section>

      {/* Floating Action Buttons: AI intake + New Purchase */}
      <div className="fixed bottom-20 right-4 sm:bottom-6 sm:right-6 z-40 flex flex-col items-end gap-2">
        <button
          onClick={() => setIsIntakeOpen(true)}
          className="h-10 px-3.5 rounded-full bg-primary text-on-primary font-bold text-[11px] shadow-lg flex items-center gap-1.5 active:scale-95 transition-transform cursor-pointer border border-white/10"
          type="button"
          title="Scan invoices or import GSTR-2B"
        >
          <span className="material-symbols-outlined text-[17px]">document_scanner</span>
          <span>AI Intake</span>
        </button>
        <button
          onClick={() => {
            setEditingBill(null);
            setIsModalOpen(true);
          }}
          onMouseEnter={preloadTableGridPurchaseModal}
          onFocus={preloadTableGridPurchaseModal}
          className="h-11 px-4 rounded-full bg-orange-600 hover:bg-orange-700 text-white font-bold text-xs shadow-lg flex items-center gap-1.5 active:scale-95 transition-transform cursor-pointer border border-white/10"
          type="button"
          title="Create New Purchase Bill"
        >
          <span className="material-symbols-outlined text-[18px]">add</span>
          <span>+ Purchase</span>
        </button>
      </div>

      {/* AI Bill Intake */}
      {isIntakeOpen && (
        <BillIntakeView
          company={company}
          parties={parties}
          itemsCatalog={itemsCatalog}
          onClose={() => setIsIntakeOpen(false)}
        />
      )}

      {/* Table Grid Purchase Workstation Modal */}
      {(isModalOpen || editingBill) && (
        <React.Suspense fallback={null}>
          <TableGridPurchaseModal
            company={company}
            parties={parties}
            itemsCatalog={itemsCatalog}
            initialBill={editingBill}
            onClose={() => {
              setIsModalOpen(false);
              setEditingBill(null);
            }}
            onSave={(newBill) => {
              onSavePurchase(newBill);
              setIsModalOpen(false);
              setEditingBill(null);
            }}
            onAddNewParty={() => {
              if (onAddNewParty) onAddNewParty();
            }}
          />
        </React.Suspense>
      )}

      {/* Simplified Mobile Purchase Bill Preview Modal */}
      {selectedBillForPreview && (
        <React.Suspense fallback={null}>
          <SimplifiedPurchaseModal
            bill={selectedBillForPreview}
            company={company}
            onClose={() => setSelectedBillForPreview(null)}
            onEditPurchase={(bill) => {
              setSelectedBillForPreview(null);
              if (onEditPurchase) {
                onEditPurchase(bill);
              } else {
                setEditingBill(bill);
              }
            }}
            onDeletePurchase={(id) => {
              setSelectedBillForPreview(null);
              onDeletePurchase(id);
            }}
          />
        </React.Suspense>
      )}

      {/* Date Filter Modal */}
      <DateFilterModal
        isOpen={isDateModalOpen}
        activePreset={datePreset}
        customStartDate={customStart}
        customEndDate={customEnd}
        onClose={() => setIsDateModalOpen(false)}
        onSelectRange={(preset, start, end) => {
          setDatePreset(preset);
          setCustomStart(start || '');
          setCustomEnd(end || '');
        }}
        accentColor="orange-500"
      />

      {/* Floating Bulk Action Toolbar */}
      <BulkActionToolbar
        selectedCount={selectedCount}
        onClearSelection={clearSelection}
        onBulkPrint={() => setIsBulkPrintOpen(true)}
        onBulkExport={handleBulkExport}
        onBulkMarkPaid={handleBulkMarkPaid}
        onBulkDelete={() => setIsBulkDeleteModalOpen(true)}
        markPaidLabel="Settle Bills"
      />

      {/* Bulk Print Preview Modal */}
      {isBulkPrintOpen && (
        <React.Suspense fallback={null}>
          <BulkPrintModal
            isOpen={isBulkPrintOpen}
            onClose={() => setIsBulkPrintOpen(false)}
            company={company}
            purchases={selectedPurchases}
            title="Bulk Purchase Bills Printing"
          />
        </React.Suspense>
      )}

      {/* Bulk Delete Confirmation Modal */}
      {isBulkDeleteModalOpen && (
        <ConfirmDeleteModal
          isOpen={isBulkDeleteModalOpen}
          title="Delete Selected Purchase Bills?"
          recordName={`${selectedCount} selected bills`}
          description={`Are you sure you want to permanently delete ${selectedCount} selected purchase bills? This will revert inventory stock.`}
          confirmText="Delete All Selected"
          onConfirm={handleConfirmBulkDelete}
          onClose={() => setIsBulkDeleteModalOpen(false)}
        />
      )}
    </div>
  );
};

export const PurchasesHubView = React.memo(PurchasesHubViewComponent);
