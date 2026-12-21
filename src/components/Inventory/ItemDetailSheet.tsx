import React, { useState, useMemo } from 'react';
import { InventoryItem, StockAdjustment, isItemDisabled } from '../../models/item.ts';
import { Invoice } from '../../models/invoice.ts';
import { PurchaseBill } from '../../models/purchase.ts';
import { ConfirmDeleteModal } from '../Common/ConfirmDeleteModal.tsx';
import { formatINR, formatQuantity } from '../../core/utils/formatters.ts';
import { isItemInBills } from '../../core/utils/itemStatus.ts';
import { convertQuantityFromBase, convertQuantityToBase, getLineBaseQuantity } from '../../core/inventory/stockEngine.ts';
import { buildPurchaseRateHistory } from '../../core/inventory/purchaseRateHistory.ts';
import { PurchaseRateHistoryModal } from './PurchaseRateHistoryModal.tsx';
import {
  useCompany,
  useInvoices,
  usePurchases,
  useStockAdjustments,
} from '../../core/store/useDataStore.ts';
import { db } from '../../services/db.ts';

const SimplifiedInvoiceModal = React.lazy(() =>
  import('../Invoicing/SimplifiedInvoiceModal.tsx').then((m) => ({ default: m.SimplifiedInvoiceModal }))
);
const SimplifiedPurchaseModal = React.lazy(() =>
  import('../Purchases/SimplifiedPurchaseModal.tsx').then((m) => ({ default: m.SimplifiedPurchaseModal }))
);

export type ItemTransactionType = 'SALE' | 'PURCHASE' | 'STOCK_IN' | 'STOCK_OUT' | 'WASTAGE' | 'CORRECTION';

export interface ItemTransactionRecord {
  id: string;
  type: ItemTransactionType;
  date: string;
  referenceNo: string;
  partyName?: string;
  quantity: number;
  subUnitQuantity?: number;
  unit: string;
  unitPrice?: number;
  totalAmount?: number;
  notes?: string;
  isInward: boolean;
  invoiceId?: string;
  purchaseId?: string;
}

export interface ItemDetailSheetProps {
  item: InventoryItem | null;
  onClose: () => void;
  isGstActive: boolean;
  allInvoices?: Invoice[];
  allPurchases?: PurchaseBill[];
  allAdjustments?: StockAdjustment[];
  isBuyPriceVisible: (itemId: string) => boolean;
  toggleBuyPrice: (itemId: string, e?: React.MouseEvent) => void;
  onOpenEdit: (item: InventoryItem) => void;
  onOpenAdjustment: (item: InventoryItem, type: 'STOCK_IN' | 'STOCK_OUT') => void;
  onToggleItemStatus: (item: InventoryItem) => void;
  onDeleteItem: (itemId: string) => void;
  onReconcileItemStock: (item: InventoryItem, targetStock: number) => void;
  onViewInvoice?: (invoice: Invoice) => void;
  previewInvoice?: (invoice: Invoice) => void;
  onViewPurchase?: (bill: PurchaseBill) => void;
  previewPurchase?: (bill: PurchaseBill) => void;
  onPrintBarcode?: (item: InventoryItem) => void;
}

export const ItemDetailSheet: React.FC<ItemDetailSheetProps> = ({
  item,
  onClose,
  isGstActive,
  allInvoices,
  allPurchases,
  allAdjustments,
  isBuyPriceVisible,
  toggleBuyPrice,
  onOpenEdit,
  onOpenAdjustment,
  onToggleItemStatus,
  onDeleteItem,
  onReconcileItemStock,
  onViewInvoice,
  previewInvoice,
  onViewPurchase,
  previewPurchase,
  onPrintBarcode,
}) => {
  const [txnFilter, setTxnFilter] = useState<'ALL' | 'SALES' | 'PURCHASES' | 'ADJUSTMENTS'>('ALL');
  const [selectedInvoiceForPreview, setSelectedInvoiceForPreview] = useState<Invoice | null>(null);
  const [selectedPurchaseForPreview, setSelectedPurchaseForPreview] = useState<PurchaseBill | null>(null);
  const [showDisablePromptModal, setShowDisablePromptModal] = useState(false);
  const [showDeleteItemModal, setShowDeleteItemModal] = useState(false);
  const [isRateHistoryOpen, setIsRateHistoryOpen] = useState(false);
  const company = useCompany();
  const storeInvoices = useInvoices();
  const storePurchases = usePurchases();
  const storeStockAdjustments = useStockAdjustments();

  const handleRowClick = (txn: ItemTransactionRecord) => {
    if (txn.type === 'SALE') {
      const invoicesList = allInvoices ?? storeInvoices;
      let inv: Invoice | undefined;
      if (txn.invoiceId) {
        inv = invoicesList.find((i) => i.id === txn.invoiceId) || storeInvoices.find((i) => i.id === txn.invoiceId);
      } else if (txn.referenceNo) {
        inv = invoicesList.find((i) => i.invoiceNumber === txn.referenceNo) || storeInvoices.find((i) => i.invoiceNumber === txn.referenceNo);
      }
      if (inv) {
        const viewInv = onViewInvoice || previewInvoice;
        if (viewInv) {
          viewInv(inv);
        } else {
          setSelectedInvoiceForPreview(inv);
        }
      }
    } else if (txn.type === 'PURCHASE') {
      const purchasesList = allPurchases ?? storePurchases;
      let bill: PurchaseBill | undefined;
      if (txn.purchaseId) {
        bill = purchasesList.find((b) => b.id === txn.purchaseId) || storePurchases.find((b) => b.id === txn.purchaseId);
      } else if (txn.referenceNo) {
        bill = purchasesList.find((b) => b.billNumber === txn.referenceNo) || storePurchases.find((b) => b.billNumber === txn.referenceNo);
      }
      if (bill) {
        const viewPur = onViewPurchase || previewPurchase;
        if (viewPur) {
          viewPur(bill);
        } else {
          setSelectedPurchaseForPreview(bill);
        }
      }
    }
  };

  const itemTransactions = useMemo(() => {
    if (!item) return [];
    const list: ItemTransactionRecord[] = [];
    const invoicesToScan = allInvoices ?? storeInvoices;
    const purchasesToScan = allPurchases ?? storePurchases;
    const adjustmentsToScan = allAdjustments ?? storeStockAdjustments;
    const normalizedItemName = (item.name || '').normalize('NFC').trim().toLowerCase();

    // 1. Sales from Invoices
    for (const inv of invoicesToScan) {
      if (!inv.items) continue;
      for (let idx = 0; idx < inv.items.length; idx++) {
        const it = inv.items[idx];
        if (!it) continue;
        const isMatch = it.itemId
          ? String(it.itemId) === String(item.id)
          : Boolean(
              normalizedItemName &&
                (it.name || '').normalize('NFC').trim().toLowerCase() === normalizedItemName
            );
        if (isMatch) {
          list.push({
            id: `inv-${inv.id}-${it.itemId || it.name || 'item'}-${idx}`,
            type: 'SALE',
            date: inv.date,
            referenceNo: inv.invoiceNumber || 'INV',
            partyName: inv.partyName || 'Cash / Retail Customer',
            quantity: it.quantity,
            subUnitQuantity: it.subUnitQuantity,
            unit: it.unit || item.unit,
            unitPrice: it.unitPrice,
            totalAmount: it.totalAmount,
            notes: inv.invoiceType === 'B2B' ? 'B2B Tax Invoice' : 'Retail Sale',
            isInward: false,
            invoiceId: inv.id,
          });
        }
      }
    }

    // 2. Purchases from Purchase Bills
    for (const bill of purchasesToScan) {
      if (!bill.items) continue;
      for (let idx = 0; idx < bill.items.length; idx++) {
        const it = bill.items[idx];
        if (!it) continue;
        const isMatch = it.itemId
          ? String(it.itemId) === String(item.id)
          : Boolean(
              normalizedItemName &&
                (it.name || '').normalize('NFC').trim().toLowerCase() === normalizedItemName
            );
        if (isMatch) {
          list.push({
            id: `pur-${bill.id}-${it.itemId || it.name || 'item'}-${idx}`,
            type: 'PURCHASE',
            date: bill.date,
            referenceNo: bill.billNumber || 'BILL',
            partyName: bill.supplierName || 'Vendor / Supplier',
            quantity: it.quantity,
            subUnitQuantity: it.subUnitQuantity,
            unit: it.unit || item.unit,
            unitPrice: it.unitPrice,
            totalAmount: it.totalAmount,
            notes: 'Inward Purchase Bill',
            isInward: true,
            purchaseId: bill.id,
          });
        }
      }
    }

    // 3. Stock Adjustments
    for (let idx = 0; idx < adjustmentsToScan.length; idx++) {
      const adj = adjustmentsToScan[idx];
      if (!adj) continue;
      const isMatch = adj.itemId
        ? String(adj.itemId) === String(item.id)
        : Boolean(
            normalizedItemName &&
              (adj.itemName || '').normalize('NFC').trim().toLowerCase() === normalizedItemName
          );
      if (isMatch) {
        const isInward = adj.type === 'STOCK_IN';
        const adjBaseQty =
          typeof adj.baseQuantity === 'number' && Number.isFinite(adj.baseQuantity)
            ? adj.baseQuantity
            : undefined;
        list.push({
          id: `adj-${adj.id}-${idx}`,
          type: adj.type,
          date: adj.date,
          referenceNo: `ADJ-${String(adj.id || '').slice(-4)}`,
          partyName: adj.adjustedBy || 'Inventory Manager',
          quantity: adj.quantity,
          subUnitQuantity: adjBaseQty,
          unit: item.unit,
          unitPrice: item.purchasePrice || 0,
          totalAmount: adj.quantity * (item.purchasePrice || 0),
          notes: adj.reason || (isInward ? 'Manual Stock In' : 'Manual Stock Out'),
          isInward,
        });
      }
    }

    // Sort chronologically (newest first)
    list.sort((a, b) => {
      const timeA = a.date ? new Date(a.date).getTime() : 0;
      const timeB = b.date ? new Date(b.date).getTime() : 0;
      const safeA = Number.isNaN(timeA) ? 0 : timeA;
      const safeB = Number.isNaN(timeB) ? 0 : timeB;
      return safeB - safeA;
    });
    return list;
  }, [item, allInvoices, allPurchases, allAdjustments, storeInvoices, storePurchases, storeStockAdjustments]);

  // Filtered transactions according to selected tab
  const filteredItemTransactions = useMemo(() => {
    if (txnFilter === 'ALL') return itemTransactions;
    if (txnFilter === 'SALES') return itemTransactions.filter((t) => t.type === 'SALE');
    if (txnFilter === 'PURCHASES') return itemTransactions.filter((t) => t.type === 'PURCHASE');
    if (txnFilter === 'ADJUSTMENTS') return itemTransactions.filter((t) => !['SALE', 'PURCHASE'].includes(t.type));
    return itemTransactions;
  }, [itemTransactions, txnFilter]);

  // Summary totals for item transactions
  const itemTxnSummary = useMemo(() => {
    let totalSoldQty = 0;
    let totalSoldAmount = 0;
    let totalPurchasedQty = 0;
    let totalPurchasedAmount = 0;
    let totalAdjustedQty = 0;

    for (const t of itemTransactions) {
      const baseQty =
        typeof t.subUnitQuantity === 'number' && Number.isFinite(t.subUnitQuantity)
          ? t.subUnitQuantity
          : getLineBaseQuantity(t, item || undefined);
      if (t.type === 'SALE') {
        totalSoldQty += baseQty;
        totalSoldAmount += t.totalAmount || 0;
      } else if (t.type === 'PURCHASE') {
        totalPurchasedQty += baseQty;
        totalPurchasedAmount += t.totalAmount || 0;
      } else if (t.isInward) {
        totalAdjustedQty += baseQty;
      } else {
        totalAdjustedQty -= baseQty;
      }
    }

    return {
      totalSoldQty,
      totalSoldAmount,
      totalPurchasedQty,
      totalPurchasedAmount,
      totalAdjustedQty,
      totalTransactions: itemTransactions.length,
    };
  }, [itemTransactions]);

  const itemInBills = useMemo(() => {
    if (!item) return false;
    return isItemInBills(
      item.id,
      allInvoices ?? storeInvoices,
      allPurchases ?? storePurchases
    );
  }, [item, allInvoices, allPurchases, storeInvoices, storePurchases]);

  const rateHistory = useMemo(() => {
    if (!item) return { entries: [], summary: { count: 0 } };
    return buildPurchaseRateHistory(item, allPurchases ?? storePurchases);
  }, [item, allPurchases, storePurchases]);

  if (!item) return null;

  const buyPriceVisible = isBuyPriceVisible(item.id);

  const allowNegative = db.getAllowNegativeStock();
  const rawTxnStock =
    itemTxnSummary.totalPurchasedQty + itemTxnSummary.totalAdjustedQty - itemTxnSummary.totalSoldQty;
  const netTxnStock = allowNegative ? rawTxnStock : Math.max(0, rawTxnStock);
  const hasTxnDiscrepancy =
    itemTxnSummary.totalPurchasedQty > 0 &&
    itemTxnSummary.totalTransactions > 0 &&
    item.currentStock > netTxnStock;

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4 animate-fade-in">
      <div className="bg-surface-container-lowest rounded-t-3xl sm:rounded-2xl p-4 sm:p-5 w-full max-w-lg max-h-[85vh] shadow-2xl border border-outline-variant/30 flex flex-col gap-3.5 overflow-hidden animate-in slide-in-from-bottom">
        {/* Header: Title + Stock Status + Close */}
        <div className="flex items-center justify-between pb-2.5 border-b border-outline-variant/20 flex-shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h3
                title={item.name}
                className="font-headline-sm text-base font-bold text-on-surface leading-tight break-words line-clamp-2"
              >
                {item.name}
              </h3>
              <span className={`px-2 py-0.5 rounded-full font-label-sm text-[10px] font-bold flex-shrink-0 ${
                item.currentStock <= 0
                  ? 'bg-error/15 text-error'
                  : item.currentStock <= item.minStockAlert
                  ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                  : 'bg-secondary-container text-on-secondary-container'
              }`}>
                {formatQuantity(convertQuantityFromBase(item.currentStock, item.unit, item), 4)} {item.unit}
                {item.subUnit && item.subUnitFactor && item.subUnitFactor > 0 ? (
                  <span className="text-[10px] opacity-75 font-normal ml-1">
                    ({formatQuantity(item.currentStock, 4)} {item.subUnit})
                  </span>
                ) : null}
              </span>
            </div>
            <p className="text-[11px] text-on-surface-variant font-mono mt-0.5">
              {item.category}
              {isGstActive && item.hsnSacCode ? ` • HSN: ${item.hsnSacCode}` : ''}
              {item.sku ? ` • SKU: ${item.sku}` : ''}
              {item.subUnit && item.subUnitFactor ? ` • 1 ${item.unit} = ${item.subUnitFactor} ${item.subUnit}` : ''}
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close item details"
            className="w-8 h-8 rounded-full flex items-center justify-center text-outline hover:text-on-surface hover:bg-surface-container-high transition-colors cursor-pointer flex-shrink-0"
          >
            <span className="material-symbols-outlined text-[20px]">close</span>
          </button>
        </div>

        {/* Disabled Item Banner */}
        {isItemDisabled(item) && (
          <div className="flex items-center justify-between p-2.5 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-800 dark:text-amber-200 text-xs flex-shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <span className="material-symbols-outlined text-amber-600 text-[18px] flex-shrink-0">block</span>
              <span className="font-semibold truncate">Item is disabled (hidden from billing)</span>
            </div>
            <button
              type="button"
              onClick={() => onToggleItemStatus(item)}
              className="px-3 py-1 rounded-lg bg-secondary text-on-secondary font-bold text-xs cursor-pointer shadow-xs active:scale-95 flex-shrink-0"
            >
              Enable
            </button>
          </div>
        )}

        {/* Historical Bills Reference Banner */}
        {itemInBills && (
          <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-surface-container-low text-[11px] text-outline flex-shrink-0">
            <span className="material-symbols-outlined text-[16px] text-secondary flex-shrink-0">verified_user</span>
            <span>Referenced in historical bills. Cannot be deleted to preserve accounting records.</span>
          </div>
        )}

        {/* Stock Discrepancy Alert & 1-Tap Reconciliation */}
        {hasTxnDiscrepancy && (
          <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-between gap-2.5 text-xs flex-shrink-0 animate-fade-in">
            <div className="flex items-center gap-2 min-w-0">
              <div className="w-8 h-8 rounded-lg bg-amber-500/20 text-amber-600 dark:text-amber-400 flex items-center justify-center flex-shrink-0">
                <span className="material-symbols-outlined text-[18px]">published_with_changes</span>
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="font-bold text-amber-900 dark:text-amber-200 truncate">
                    Stock Discrepancy
                  </span>
                  {item.currentStock === netTxnStock * 2 && (
                    <span className="text-[10px] bg-amber-500/25 text-amber-700 dark:text-amber-300 font-bold px-1.5 py-0.5 rounded">
                      Double Counted (2x)
                    </span>
                  )}
                </div>
                <span className="text-[11px] text-on-surface-variant block mt-0.5 truncate">
                  Catalog: <strong className="text-on-surface">{formatQuantity(convertQuantityFromBase(item.currentStock, item.unit, item), 4)} {item.unit}</strong> • Transactions: <strong className="text-on-surface">{formatQuantity(convertQuantityFromBase(netTxnStock, item.unit, item), 4)} {item.unit}</strong>
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => onReconcileItemStock(item, netTxnStock)}
              className="px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs flex items-center gap-1 cursor-pointer active:scale-95 shadow-xs flex-shrink-0 transition-all"
              title="Correct stock to match transaction total"
            >
              <span className="material-symbols-outlined text-[15px]">done_all</span>
              <span>Sync to {formatQuantity(convertQuantityFromBase(netTxnStock, item.unit, item), 4)} {item.unit}</span>
            </button>
          </div>
        )}

        {/* Compact Pricing Bar */}
        <div className="grid grid-cols-3 gap-2 p-2.5 rounded-xl bg-surface-container-low text-xs flex-shrink-0">
          <div>
            <span className="text-[10px] text-outline font-semibold uppercase block">Sale Price</span>
            <span className="font-bold text-on-surface text-sm">{formatINR(item.salePrice)}</span>
          </div>
          <div>
            <div className="flex items-center gap-1">
              <span className="text-[10px] text-outline font-semibold uppercase block">Buy Price</span>
              {buyPriceVisible && (
                <button
                  type="button"
                  data-testid="open-rate-history-btn"
                  onClick={() => setIsRateHistoryOpen(true)}
                  className="w-5 h-5 rounded-md flex items-center justify-center text-secondary hover:bg-secondary/10 cursor-pointer transition-colors"
                  title="Purchase rate history & supplier comparison"
                  aria-label="Open purchase rate history"
                >
                  <span className="material-symbols-outlined text-[14px]">trending_up</span>
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={(e) => toggleBuyPrice(item.id, e)}
              className="font-bold text-on-surface text-sm flex items-center gap-1 cursor-pointer hover:text-secondary transition-colors"
              title={buyPriceVisible ? 'Click to hide purchase price' : 'Click to view purchase price'}
            >
              <span className="font-mono">
                {buyPriceVisible
                  ? formatINR(item.purchasePrice)
                  : '***'}
              </span>
              <span className="material-symbols-outlined text-[13px] text-outline">
                {buyPriceVisible ? 'visibility' : 'visibility_off'}
              </span>
            </button>
          </div>
          <div>
            <span className="text-[10px] text-outline font-semibold uppercase block">Stock Value</span>
            <span className="font-bold text-on-surface text-sm">
              {buyPriceVisible
                ? formatINR(convertQuantityFromBase(item.currentStock, item.unit, item) * (item.purchasePrice || 0))
                : '***'}
            </span>
          </div>
        </div>

        {/* Last Buy Rate Hint (respects buy-price privacy toggle) */}
        {buyPriceVisible && rateHistory.summary.count > 0 && (
          <div
            data-testid="rate-history-hint"
            className="text-[11px] text-on-surface-variant px-2.5 -mt-1.5 flex-shrink-0 truncate"
          >
            Last buy: <strong className="text-on-surface">{formatINR(rateHistory.summary.lastRate ?? 0)}/{item.unit}</strong>
            {rateHistory.summary.lastSupplierName ? ` from ${rateHistory.summary.lastSupplierName}` : ''}
            {rateHistory.summary.lastDate ? ` (${rateHistory.summary.lastDate})` : ''}
            {rateHistory.summary.minRate !== undefined ? ` · Min ${formatINR(rateHistory.summary.minRate)}` : ''}
          </div>
        )}

        {/* Multi-Tier Pricing Bar (Retail / Semi-Wholesale / Wholesale) */}
        {((item.semiWholesalePrice !== undefined && item.semiWholesalePrice > 0) ||
          (item.wholesalePrice !== undefined && item.wholesalePrice > 0)) && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 rounded-xl bg-surface-container-low border border-outline-variant/20 text-xs flex-shrink-0">
            <span className="text-[10px] text-outline font-bold uppercase tracking-wider">
              Price Tiers:
            </span>
            <span className="font-mono text-on-surface">
              Retail: <strong className="text-secondary">{formatINR(item.salePrice)}</strong>
            </span>
            {item.semiWholesalePrice !== undefined && item.semiWholesalePrice > 0 && (
              <span className="font-mono text-on-surface">
                Semi-Wholesale: <strong className="text-secondary">{formatINR(item.semiWholesalePrice)}</strong>
              </span>
            )}
            {item.wholesalePrice !== undefined && item.wholesalePrice > 0 && (
              <span className="font-mono text-on-surface">
                Wholesale: <strong className="text-secondary">{formatINR(item.wholesalePrice)}</strong>
              </span>
            )}
          </div>
        )}

        {/* Filter Tabs */}
        <div className="flex items-center justify-between gap-1 flex-shrink-0">
          <span className="text-xs font-bold text-on-surface">Transactions</span>
          <div className="inline-flex rounded-lg bg-surface-container p-0.5 text-[11px] font-semibold">
            {(['ALL', 'SALES', 'PURCHASES', 'ADJUSTMENTS'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setTxnFilter(tab)}
                className={`px-2 py-0.5 rounded-md transition-all cursor-pointer capitalize ${
                  txnFilter === tab
                    ? 'bg-surface-container-lowest text-on-surface shadow-xs font-bold'
                    : 'text-on-surface-variant hover:text-on-surface'
                }`}
              >
                {tab === 'ALL' ? 'All' : tab.toLowerCase()}
              </button>
            ))}
          </div>
        </div>

        {/* Scrollable Transaction List */}
        <div className="flex-1 overflow-y-auto space-y-1.5 pr-0.5 text-xs min-h-[160px] max-h-[360px]">
          {filteredItemTransactions.length === 0 ? (
            <div className="py-8 text-center text-on-surface-variant flex flex-col items-center gap-1">
              <span className="material-symbols-outlined text-[24px] text-outline">receipt_long</span>
              <p className="text-xs">No transactions recorded</p>
            </div>
          ) : (
            filteredItemTransactions.map((txn) => {
              const isSale = txn.type === 'SALE';
              const isPurchase = txn.type === 'PURCHASE';
              const isDocument = isSale || isPurchase;

              return (
                <div
                  key={txn.id}
                  onClick={isDocument ? () => handleRowClick(txn) : undefined}
                  className={`p-2.5 rounded-xl transition-all flex items-center justify-between gap-2.5 group ${
                    isDocument
                      ? 'bg-surface-container-low/60 hover:bg-surface-container-low border border-transparent hover:border-outline-variant/30 cursor-pointer active:scale-[0.99]'
                      : 'bg-surface-container-low/30 border border-transparent'
                  }`}
                  role={isDocument ? 'button' : undefined}
                  tabIndex={isDocument ? 0 : undefined}
                  onKeyDown={
                    isDocument
                      ? (e) => {
                          if (e.target !== e.currentTarget) return;
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            handleRowClick(txn);
                          }
                        }
                      : undefined
                  }
                  title={
                    isSale
                      ? 'Click to preview sales invoice'
                      : isPurchase
                      ? 'Click to preview purchase bill'
                      : undefined
                  }
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className={`w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 ${
                      txn.isInward
                        ? 'bg-secondary/15 text-secondary'
                        : 'bg-error/15 text-error'
                    }`}>
                      <span className="material-symbols-outlined text-[18px]">
                        {txn.isInward ? 'arrow_downward' : 'arrow_upward'}
                      </span>
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
                        <span className="font-bold text-on-surface truncate text-xs whitespace-nowrap shrink-0">
                          {isSale ? 'Sale' : isPurchase ? 'Purchase' : txn.type.replace('_', ' ')}
                        </span>
                        <span className="text-[10px] text-outline font-mono truncate whitespace-nowrap shrink-0">
                          #{txn.referenceNo}
                        </span>
                        {isSale && (
                          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wider bg-primary/10 text-primary whitespace-nowrap shrink-0">
                            <span className="material-symbols-outlined text-[11px]">receipt</span>
                            <span>Invoice</span>
                          </span>
                        )}
                        {isPurchase && (
                          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wider bg-orange-500/10 text-orange-600 dark:text-orange-400 whitespace-nowrap shrink-0">
                            <span className="material-symbols-outlined text-[11px]">shopping_bag</span>
                            <span>Bill</span>
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-on-surface-variant truncate">
                        {txn.partyName || txn.notes} • <span className="text-[10px] text-outline">{txn.date}</span>
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 flex-shrink-0">
                    <div className="text-right">
                      <span className={`text-xs font-bold font-tabular-data block ${
                        txn.isInward ? 'text-secondary' : 'text-error'
                      }`}>
                        {txn.isInward ? '+' : '-'}{formatQuantity(txn.quantity, 4)} {txn.unit}
                      </span>
                      {txn.totalAmount !== undefined && (
                        <span className="text-[11px] text-on-surface-variant font-medium font-tabular-data block">
                          {formatINR(txn.totalAmount)}
                        </span>
                      )}
                    </div>
                    {isDocument && (
                      <span className="material-symbols-outlined text-[16px] text-outline group-hover:text-primary transition-colors">
                        visibility
                      </span>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Bottom Actions: Stock In, Stock Out, Edit, Toggle Enable/Disable, Delete */}
        <div className="pt-2 border-t border-outline-variant/20 flex items-center gap-2 flex-shrink-0">
          <button
            type="button"
            onClick={() => onOpenAdjustment(item, 'STOCK_IN')}
            className="flex-1 py-2 px-2.5 rounded-xl bg-secondary text-on-secondary font-label-md text-xs font-bold flex items-center justify-center gap-1 active:scale-95 cursor-pointer shadow-xs"
          >
            <span className="material-symbols-outlined text-[16px]">add</span>
            <span>Stock In</span>
          </button>

          <button
            type="button"
            onClick={() => onOpenAdjustment(item, 'STOCK_OUT')}
            className="flex-1 py-2 px-2.5 rounded-xl bg-surface-container text-on-surface font-label-md text-xs font-bold flex items-center justify-center gap-1 active:scale-95 cursor-pointer hover:bg-surface-container-high"
          >
            <span className="material-symbols-outlined text-[16px]">remove</span>
            <span>Stock Out</span>
          </button>

          <button
            type="button"
            onClick={() => onOpenEdit(item)}
            className="w-9 h-9 rounded-xl bg-surface-container text-on-surface flex items-center justify-center active:scale-95 cursor-pointer hover:bg-surface-container-high transition-colors"
            title="Edit Item"
            aria-label="Edit Item"
          >
            <span className="material-symbols-outlined text-[18px]">edit</span>
          </button>

          {/* Barcode & QR Label Print Button */}
          {onPrintBarcode && (
            <button
              type="button"
              onClick={() => onPrintBarcode(item)}
              className="w-9 h-9 rounded-xl bg-surface-container text-secondary flex items-center justify-center active:scale-95 cursor-pointer hover:bg-surface-container-high transition-colors"
              title="Print Barcode & QR Sticker Labels"
              aria-label="Print barcode labels for this item"
            >
              <span className="material-symbols-outlined text-[18px]">barcode_scanner</span>
            </button>
          )}

          {/* Disable / Enable Toggle Button */}
          <button
            type="button"
            onClick={() => onToggleItemStatus(item)}
            className={`h-9 px-2.5 rounded-xl font-label-md text-xs font-bold flex items-center justify-center gap-1 active:scale-95 cursor-pointer transition-colors ${
              isItemDisabled(item)
                ? 'bg-amber-600 text-white shadow-xs'
                : 'bg-surface-container text-on-surface hover:bg-surface-container-high'
            }`}
            title={isItemDisabled(item) ? 'Enable this item' : 'Disable this item'}
          >
            <span className="material-symbols-outlined text-[18px]">
              {isItemDisabled(item) ? 'check_circle' : 'block'}
            </span>
            <span className="hidden sm:inline">
              {isItemDisabled(item) ? 'Enable' : 'Disable'}
            </span>
          </button>

          {/* Delete Button with Protection for Items in Bills */}
          <button
            type="button"
            onClick={() => {
              if (itemInBills) {
                setShowDisablePromptModal(true);
                return;
              }
              setShowDeleteItemModal(true);
            }}
            className={`w-9 h-9 rounded-xl flex items-center justify-center active:scale-95 cursor-pointer transition-colors ${
              itemInBills
                ? 'bg-surface-container text-outline hover:text-error'
                : 'bg-error/10 text-error hover:bg-error/20'
            }`}
            title={
              itemInBills
                ? 'Item is in bills (Cannot delete - Click to disable)'
                : 'Delete Item'
            }
            aria-label={
              itemInBills
                ? 'Item is in bills (Cannot delete - Click to disable)'
                : 'Delete Item'
            }
          >
            <span className="material-symbols-outlined text-[18px]">
              {itemInBills ? 'lock' : 'delete'}
            </span>
          </button>
        </div>
      </div>

      {/* Sales Invoice Preview Modal */}
      {selectedInvoiceForPreview && (
        <React.Suspense fallback={null}>
          <SimplifiedInvoiceModal
            invoice={selectedInvoiceForPreview}
            company={company}
            onClose={() => setSelectedInvoiceForPreview(null)}
          />
        </React.Suspense>
      )}

      {/* Purchase Bill Preview Modal */}
      {selectedPurchaseForPreview && (
        <React.Suspense fallback={null}>
          <SimplifiedPurchaseModal
            bill={selectedPurchaseForPreview}
            company={company}
            onClose={() => setSelectedPurchaseForPreview(null)}
          />
        </React.Suspense>
      )}

      {/* Disable Item Instead Modal */}
      {showDisablePromptModal && item && (
        <ConfirmDeleteModal
          isOpen={showDisablePromptModal}
          title="Disable Item Instead?"
          recordName={item.name}
          description="This item is referenced in existing bills and cannot be deleted to preserve financial records. Would you like to disable this item instead to hide it from billing?"
          confirmText="Disable Item"
          cancelText="Cancel"
          onConfirm={() => onToggleItemStatus(item)}
          onClose={() => setShowDisablePromptModal(false)}
        />
      )}

      {/* Delete Item Confirmation Modal */}
      {showDeleteItemModal && item && (
        <ConfirmDeleteModal
          isOpen={showDeleteItemModal}
          title="Delete Inventory Item?"
          recordName={item.name}
          description={`Are you sure you want to delete item "${item.name}"? This action cannot be undone.`}
          confirmText="Delete Item"
          onConfirm={() => {
            onDeleteItem(item.id);
            onClose();
          }}
          onClose={() => setShowDeleteItemModal(false)}
        />
      )}

      {/* Purchase Rate History & Supplier Comparison Modal */}
      {buyPriceVisible && isRateHistoryOpen && (
        <PurchaseRateHistoryModal
          isOpen={isRateHistoryOpen}
          item={item}
          entries={rateHistory.entries}
          summary={rateHistory.summary}
          onClose={() => setIsRateHistoryOpen(false)}
        />
      )}
    </div>
  );
};
