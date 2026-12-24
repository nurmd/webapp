import React, { useState, useMemo, useEffect } from 'react';
import { InventoryItem, StockAdjustment, isItemDisabled } from '../../models/item.ts';
import { Invoice } from '../../models/invoice.ts';
import { PurchaseBill } from '../../models/purchase.ts';
import { db } from '../../services/db.ts';
import {
  useCompany,
  useInvoices,
  usePurchases,
  useStockAdjustments,
  useItemCategories,
} from '../../core/store/useDataStore.ts';
import { formatINR } from '../../core/utils/formatters.ts';
import { useBackNavigation } from '../../core/utils/backNavigation.ts';
import { countLowStockItems, isItemNeedingRestock } from '../../core/utils/itemStatus.ts';
import { useProgressiveWindow } from '../../core/utils/useProgressiveWindow.ts';
import { convertQuantityFromBase, convertQuantityToBase, getLineBaseQuantity } from '../../core/inventory/stockEngine.ts';
import { computeCanonicalStockValuation } from '../../core/inventory/stockValuation.ts';
import {
  DEFAULT_MARGIN_ALERT_THRESHOLD_PERCENT,
  getMarginAlerts,
} from '../../core/inventory/marginAlerts.ts';
import { inclusiveFromExclusive } from '../../core/gst/pricing.ts';
import { InventoryItemCard } from './InventoryItemCard.tsx';
import { StockAdjustmentModal } from './StockAdjustmentModal.tsx';
import { InventoryFilterSheet } from './InventoryFilterSheet.tsx';
import { ItemFormModal } from './ItemFormModal.tsx';
import { ItemDetailSheet, ItemTransactionRecord, ItemTransactionType } from './ItemDetailSheet.tsx';
import { ConfirmDeleteModal } from '../Common/ConfirmDeleteModal.tsx';
import { BarcodeLabelModal } from './BarcodeLabelModal.tsx';
import { MarginAlertsModal } from './MarginAlertsModal.tsx';
import { ReorderModal } from './ReorderModal.tsx';

const SimplifiedInvoiceModal = React.lazy(() =>
  import('../Invoicing/SimplifiedInvoiceModal.tsx').then((m) => ({ default: m.SimplifiedInvoiceModal }))
);
const SimplifiedPurchaseModal = React.lazy(() =>
  import('../Purchases/SimplifiedPurchaseModal.tsx').then((m) => ({ default: m.SimplifiedPurchaseModal }))
);

export type { ItemTransactionType, ItemTransactionRecord };

interface InventoryViewProps {
  items: InventoryItem[];
  invoices?: Invoice[];
  purchases?: PurchaseBill[];
  adjustments?: StockAdjustment[];
  onSaveItem: (item: InventoryItem) => void;
  onDeleteItem: (id: string) => void;
  onSaveAdjustment: (adj: StockAdjustment) => void;
  onScanBarcodeClick?: () => void;
  onOpenSettings?: (tab?: 'profile' | 'items' | 'general' | 'print' | 'audit') => void;
  onViewInvoice?: (invoice: Invoice) => void;
  previewInvoice?: (invoice: Invoice) => void;
  onViewPurchase?: (bill: PurchaseBill) => void;
  previewPurchase?: (bill: PurchaseBill) => void;
}

const InventoryViewComponent: React.FC<InventoryViewProps> = ({
  items,
  invoices,
  purchases,
  adjustments,
  onSaveItem,
  onDeleteItem,
  onSaveAdjustment,
  onScanBarcodeClick,
  onOpenSettings,
  onViewInvoice,
  previewInvoice: previewInvoiceProp,
  onViewPurchase,
  previewPurchase: previewPurchaseProp,
}) => {
  const companyProfile = useCompany();
  const isGstActive = companyProfile.isGstEnabled !== false;
  const storeInvoices = useInvoices();
  const storePurchases = usePurchases();
  const storeAdjustments = useStockAdjustments();
  const itemCategories = useItemCategories();

  // Filter & Sort State (Name, Available Stock, Category, Created Date, Disabled Items)
  const [isFilterModalOpen, setIsFilterModalOpen] = useState(false);
  const [filterCategory, setFilterCategory] = useState<string>('ALL');
  const [filterStockStatus, setFilterStockStatus] = useState<'ALL' | 'IN_STOCK' | 'LOW_STOCK' | 'OUT_OF_STOCK'>('ALL');
  const [filterCreatedTimeframe, setFilterCreatedTimeframe] = useState<'ALL' | 'TODAY' | 'WEEK' | 'MONTH'>('ALL');
  const [sortOption, setSortOption] = useState<'DEFAULT' | 'NAME_ASC' | 'NAME_DESC' | 'STOCK_HIGH' | 'STOCK_LOW' | 'CREATED_DESC' | 'CREATED_ASC'>('DEFAULT');
  const [showDisabled, setShowDisabled] = useState(false);

  const [search, setSearch] = useState('');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<InventoryItem | null>(null);
  const [activeItemDetail, setActiveItemDetail] = useState<InventoryItem | null>(null);
  const [adjustmentItem, setAdjustmentItem] = useState<InventoryItem | null>(null);
  const [adjType, setAdjType] = useState<'STOCK_IN' | 'STOCK_OUT'>('STOCK_IN');
  const [previewInvoice, setPreviewInvoice] = useState<Invoice | null>(null);
  const [previewPurchase, setPreviewPurchase] = useState<PurchaseBill | null>(null);
  const [isReconcileModalOpen, setIsReconcileModalOpen] = useState(false);
  const [isBarcodeModalOpen, setIsBarcodeModalOpen] = useState(false);
  const [barcodeModalInitialItem, setBarcodeModalInitialItem] = useState<InventoryItem | undefined>(undefined);
  const [isMarginAlertsOpen, setIsMarginAlertsOpen] = useState(false);
  const [isReorderModalOpen, setIsReorderModalOpen] = useState(false);
  const [dbItems, setDbItems] = useState<InventoryItem[]>(items);
  const company = companyProfile;

  const handleViewInvoice = (inv: Invoice) => {
    const viewInv = onViewInvoice || previewInvoiceProp;
    if (viewInv) {
      viewInv(inv);
    } else {
      setPreviewInvoice(inv);
    }
  };

  const handleViewPurchase = (bill: PurchaseBill) => {
    const viewPur = onViewPurchase || previewPurchaseProp;
    if (viewPur) {
      viewPur(bill);
    } else {
      setPreviewPurchase(bill);
    }
  };

  // Priority 20: Back Navigation for dialogs and modals
  useBackNavigation(() => {
    if (previewInvoice !== null) { setPreviewInvoice(null); return true; }
    if (previewPurchase !== null) { setPreviewPurchase(null); return true; }
    if (isModalOpen) { setIsModalOpen(false); return true; }
    if (isFilterModalOpen) { setIsFilterModalOpen(false); return true; }
    if (isMarginAlertsOpen) { setIsMarginAlertsOpen(false); return true; }
    if (isReorderModalOpen) { setIsReorderModalOpen(false); return true; }
    if (adjustmentItem !== null) { setAdjustmentItem(null); return true; }
    return false;
  }, isModalOpen || isFilterModalOpen || isMarginAlertsOpen || isReorderModalOpen || adjustmentItem !== null || previewInvoice !== null || previewPurchase !== null, 20);

  // Priority 15: Sub-view sheet back navigation (Item details & transaction passbook)
  useBackNavigation(() => {
    setActiveItemDetail(null);
    return true;
  }, activeItemDetail !== null, 15);

  // Privacy toggles: Buy price visibility per item & global setting
  const [showBuyPricesGlobally, setShowBuyPricesGlobally] = useState<boolean>(() => {
    try {
      return localStorage.getItem('gst_hide_buy_prices') !== 'true';
    } catch {
      return true;
    }
  });

  const [revealedBuyPrices, setRevealedBuyPrices] = useState<Record<string, boolean>>({});

  const isBuyPriceVisible = (itemId: string): boolean => {
    if (itemId in revealedBuyPrices) {
      return revealedBuyPrices[itemId];
    }
    return showBuyPricesGlobally;
  };

  const toggleBuyPrice = (itemId: string, e?: React.MouseEvent) => {
    if (e) {
      e.stopPropagation();
    }
    const current = isBuyPriceVisible(itemId);
    setRevealedBuyPrices((prev) => ({
      ...prev,
      [itemId]: !current,
    }));
  };

  useEffect(() => {
    const handleSync = () => {
      try {
        setShowBuyPricesGlobally(db.getBuyPriceVisibility());
      } catch {}
    };

    window.addEventListener('storage', handleSync);
    window.addEventListener('gst_buy_price_visibility_change', handleSync);
    return () => {
      window.removeEventListener('storage', handleSync);
      window.removeEventListener('gst_buy_price_visibility_change', handleSync);
    };
  }, []);

  const toggleGlobalBuyPrice = () => {
    setShowBuyPricesGlobally((prev) => {
      const next = !prev;
      db.setBuyPriceVisibility(next);
      setRevealedBuyPrices({});
      return next;
    });
  };

  useEffect(() => {
    setDbItems(db.getItems());
    return db.subscribe(() => {
      setDbItems(db.getItems());
    });
  }, [items]);

  const marginAlerts = useMemo(
    () =>
      getMarginAlerts(
        dbItems.length > 0 ? dbItems : items,
        DEFAULT_MARGIN_ALERT_THRESHOLD_PERCENT
      ),
    [dbItems, items]
  );

  const handleApplyMarginSalePrice = (item: InventoryItem, suggestedSalePrice: number) => {
    const updated: InventoryItem = {
      ...item,
      salePrice: suggestedSalePrice,
      ...(isGstActive
        ? { salePriceInclusive: inclusiveFromExclusive(suggestedSalePrice, item.gstRate || 0) }
        : {}),
      marginAlertIgnoredFor: undefined,
      updatedAt: new Date().toISOString(),
    };
    db.saveItem(updated);
    setDbItems(db.getItems());
  };

  const handleIgnoreMarginAlert = (item: InventoryItem) => {
    const updated: InventoryItem = {
      ...item,
      marginAlertIgnoredFor: {
        purchasePrice: item.purchasePrice,
        salePrice: item.salePrice,
      },
      updatedAt: new Date().toISOString(),
    };
    db.saveItem(updated);
    setDbItems(db.getItems());
  };

  const disabledItemsCount = useMemo(() => items.filter(isItemDisabled).length, [items]);

  const activeFilterCount =
    (filterCategory !== 'ALL' ? 1 : 0) +
    (filterStockStatus !== 'ALL' ? 1 : 0) +
    (filterCreatedTimeframe !== 'ALL' ? 1 : 0) +
    (sortOption !== 'DEFAULT' ? 1 : 0) +
    (showDisabled ? 1 : 0);

  const resetAllFilters = () => {
    setFilterCategory('ALL');
    setFilterStockStatus('ALL');
    setFilterCreatedTimeframe('ALL');
    setSortOption('DEFAULT');
    setShowDisabled(false);
    setSearch('');
  };

  // Transactions aggregation (Sales, Purchases, Stock Adjustments)
  const allInvoices = useMemo(() => invoices ?? storeInvoices, [invoices, storeInvoices]);
  const allPurchases = useMemo(() => purchases ?? storePurchases, [purchases, storePurchases]);
  const allAdjustments = useMemo(() => adjustments ?? storeAdjustments, [adjustments, storeAdjustments]);

  // Find all items with stock discrepancies where transactions exist
  const itemsWithDiscrepancy = useMemo(() => {
    return items.filter((item) => {
      let totalSold = 0;
      let totalPurchased = 0;
      let totalAdjusted = 0;
      let txnCount = 0;
      const normName = (item?.name || '').trim().toLowerCase();

      for (const inv of allInvoices) {
        if (!inv || !inv.items) continue;
        for (const it of inv.items) {
          if (!it) continue;
          if (it.itemId === item.id || (it.name && it.name.trim().toLowerCase() === normName)) {
            totalSold += getLineBaseQuantity(it, item);
            txnCount++;
          }
        }
      }

      for (const bill of allPurchases) {
        if (!bill || !bill.items) continue;
        for (const it of bill.items) {
          if (!it) continue;
          if (it.itemId === item.id || (it.name && it.name.trim().toLowerCase() === normName)) {
            totalPurchased += getLineBaseQuantity(it, item);
            txnCount++;
          }
        }
      }

      for (const adj of allAdjustments) {
        if (!adj) continue;
        if (adj.itemId === item.id || (adj.itemName && adj.itemName.trim().toLowerCase() === normName)) {
          const adjBaseQty =
            typeof adj.baseQuantity === 'number' && Number.isFinite(adj.baseQuantity)
              ? adj.baseQuantity
              : convertQuantityToBase(adj.quantity || 0, item.unit, item);
          if (adj.type === 'STOCK_IN') totalAdjusted += adjBaseQty;
          else totalAdjusted -= adjBaseQty;
          txnCount++;
        }
      }

      if (txnCount === 0 || totalPurchased === 0) return false;
      const allowNegative = db.getAllowNegativeStock();
      const rawNet = totalPurchased + totalAdjusted - totalSold;
      const netStock = allowNegative ? rawNet : Math.max(0, rawNet);
      return item.currentStock > netStock;
    });
  }, [items, allInvoices, allPurchases, allAdjustments]);

  const executeReconcileAllDiscrepancies = () => {
    const allowNegative = db.getAllowNegativeStock();
    let count = 0;
    for (const item of itemsWithDiscrepancy) {
      let totalSold = 0;
      let totalPurchased = 0;
      let totalAdjusted = 0;
      const normName = (item?.name || '').trim().toLowerCase();

      for (const inv of allInvoices) {
        if (!inv || !inv.items) continue;
        for (const it of inv.items) {
          if (!it) continue;
          if (it.itemId === item.id || (it.name && it.name.trim().toLowerCase() === normName)) {
            totalSold += getLineBaseQuantity(it, item);
          }
        }
      }
      for (const bill of allPurchases) {
        if (!bill || !bill.items) continue;
        for (const it of bill.items) {
          if (!it) continue;
          if (it.itemId === item.id || (it.name && it.name.trim().toLowerCase() === normName)) {
            totalPurchased += getLineBaseQuantity(it, item);
          }
        }
      }
      for (const adj of allAdjustments) {
        if (!adj) continue;
        if (adj.itemId === item.id || (adj.itemName && adj.itemName.trim().toLowerCase() === normName)) {
          const adjBaseQty =
            typeof adj.baseQuantity === 'number' && Number.isFinite(adj.baseQuantity)
              ? adj.baseQuantity
              : convertQuantityToBase(adj.quantity || 0, item.unit, item);
          if (adj.type === 'STOCK_IN') totalAdjusted += adjBaseQty;
          else totalAdjusted -= adjBaseQty;
        }
      }

      const rawNet = totalPurchased + totalAdjusted - totalSold;
      const netStock = allowNegative ? rawNet : Math.max(0, rawNet);
      const updated: InventoryItem = {
        ...item,
        currentStock: netStock,
        updatedAt: new Date().toISOString(),
      };
      db.saveItem(updated);
      onSaveItem(updated);
      count++;
    }
  };

  const handleReconcileAllDiscrepancies = () => {
    if (itemsWithDiscrepancy.length === 0) return;
    setIsReconcileModalOpen(true);
  };

  const handleReconcileItemStock = (item: InventoryItem, targetStock: number) => {
    const updated: InventoryItem = {
      ...item,
      currentStock: targetStock,
      updatedAt: new Date().toISOString(),
    };
    db.saveItem(updated);
    setActiveItemDetail(updated);
    onSaveItem(updated);
  };

  // Financial Metrics (Tactile Fintech Card) — canonical stock valuation
  const totalStockValue = useMemo(
    () => computeCanonicalStockValuation(items).totalPurchaseValue,
    [items]
  );
  const lowStockCount = useMemo(() => countLowStockItems(items), [items]);
  const categories = useMemo(() => {
    const managed = itemCategories.map((c) => c.name);
    const fromItems = items.map((i) => i.category);
    return Array.from(new Set([...managed, ...fromItems])).filter(Boolean);
  }, [items, itemCategories]);

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const item of items) {
      counts[item.category] = (counts[item.category] || 0) + 1;
    }
    return counts;
  }, [items]);

  // Format Valuation for Stitch headline
  const formattedStockValueDisplay =
    totalStockValue >= 100000
      ? `₹${(totalStockValue / 100000).toFixed(2)} Lakh`
      : formatINR(totalStockValue);

  // Multi-criteria filtering & sorting (Name, Available Stock, Category, Created, Disabled)
  const filtered = useMemo(() => {
    return items
      .filter((item) => {
        // 0. Disabled Filter: Hide disabled items by default unless showDisabled is true
        if (!showDisabled && isItemDisabled(item)) {
          return false;
        }

        // 1. Search query (Matches containing text in Name, SKU, Barcode, Category, HSN)
        const s = search.toLowerCase().trim();
        const words = s ? s.split(/\s+/).filter(Boolean) : [];
        const matchesSearch =
          words.length === 0 ||
          words.every((w) =>
            item.name.toLowerCase().includes(w) ||
            (item.sku && item.sku.toLowerCase().includes(w)) ||
            (item.barcode && item.barcode.toLowerCase().includes(w)) ||
            (item.category && item.category.toLowerCase().includes(w)) ||
            item.hsnSacCode.toLowerCase().includes(w)
          );

        if (!matchesSearch) return false;

        // 2. Category filter
        if (filterCategory !== 'ALL' && item.category !== filterCategory) {
          return false;
        }

        // 3. Available Stock filter
        if (filterStockStatus === 'IN_STOCK' && item.currentStock <= 0) {
          return false;
        }
        if (filterStockStatus === 'LOW_STOCK' && !isItemNeedingRestock(item)) {
          return false;
        }
        if (filterStockStatus === 'OUT_OF_STOCK' && item.currentStock > 0) {
          return false;
        }

        // 4. Created Date timeframe filter
        if (filterCreatedTimeframe !== 'ALL') {
          const createdDate = new Date(item.createdAt || 0);
          const now = new Date();
          if (filterCreatedTimeframe === 'TODAY') {
            if (createdDate.toDateString() !== now.toDateString()) return false;
          } else if (filterCreatedTimeframe === 'WEEK') {
            const sevenDaysAgo = new Date();
            sevenDaysAgo.setDate(now.getDate() - 7);
            if (createdDate < sevenDaysAgo) return false;
          } else if (filterCreatedTimeframe === 'MONTH') {
            const thirtyDaysAgo = new Date();
            thirtyDaysAgo.setDate(now.getDate() - 30);
            if (createdDate < thirtyDaysAgo) return false;
          }
        }

        return true;
      })
      .sort((a, b) => {
        switch (sortOption) {
          case 'NAME_ASC':
            return a.name.localeCompare(b.name);
          case 'NAME_DESC':
            return b.name.localeCompare(a.name);
          case 'STOCK_HIGH':
            return b.currentStock - a.currentStock;
          case 'STOCK_LOW':
            return a.currentStock - b.currentStock;
          case 'CREATED_DESC':
            return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
          case 'CREATED_ASC':
            return new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime();
          default:
            return 0;
        }
      });
  }, [items, search, filterCategory, filterStockStatus, filterCreatedTimeframe, sortOption, showDisabled]);

  const itemWindow = useProgressiveWindow(filtered.length);

  const handleToggleItemStatus = (item: InventoryItem) => {
    const currentlyDisabled = isItemDisabled(item);
    const updated: InventoryItem = {
      ...item,
      isDisabled: !currentlyDisabled,
      isActive: currentlyDisabled,
      updatedAt: new Date().toISOString(),
    };
    onSaveItem(updated);
    if (activeItemDetail && activeItemDetail.id === item.id) {
      setActiveItemDetail(updated);
    }
  };

  const handleOpenAdd = () => {
    setEditingItem(null);
    setIsModalOpen(true);
  };

  return (
    <div className="flex flex-col w-full pb-36 sm:pb-40 bg-surface min-h-screen">
      <div className="flex flex-col w-full max-w-7xl mx-auto md:px-6">
        {/* Top Stock Value & Financial Valuation Summary (Tactile Fintech Card) */}
        <section className="px-margin-mobile pt-space-sm pb-space-xs">
          <div
            data-testid="stock-valuation-card"
            className="bg-surface-container-lowest text-on-surface rounded-xl p-space-md shadow-sm border border-outline-variant/30 relative overflow-hidden"
          >
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 sm:gap-2">
              <div className="flex flex-col min-w-0">
                <span className="font-label-sm text-label-sm text-slate-600 uppercase tracking-wider font-bold">
                  Total Stock Value
                </span>
                <div className="flex items-baseline gap-1 mt-0.5">
                  <span className="font-currency-display-mobile text-[22px] font-bold text-slate-900">
                    {formattedStockValueDisplay}
                  </span>
                </div>
              </div>
              <div
                data-testid="stock-valuation-actions"
                className="flex items-center gap-1.5 flex-nowrap sm:justify-end"
              >
                <button
                  type="button"
                  onClick={() => {
                    setFilterStockStatus(filterStockStatus === 'LOW_STOCK' ? 'ALL' : 'LOW_STOCK');
                  }}
                  className={`min-h-[36px] flex items-center gap-1.5 px-2.5 sm:px-3.5 py-1.5 rounded-full text-xs font-bold transition-all cursor-pointer active:scale-95 whitespace-nowrap ${
                    filterStockStatus === 'LOW_STOCK'
                      ? 'bg-secondary text-on-secondary shadow-sm'
                      : 'bg-amber-50 text-amber-700 border border-amber-200 hover:bg-amber-100 shadow-xs'
                  }`}
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
                  <span>{lowStockCount} Need Restock</span>
                </button>
                {lowStockCount > 0 && (
                  <button
                    type="button"
                    data-testid="reorder-button"
                    onClick={() => setIsReorderModalOpen(true)}
                    className="min-h-[36px] flex items-center gap-1 px-2.5 sm:px-3 py-1.5 rounded-full text-xs font-bold bg-secondary text-on-secondary shadow-sm cursor-pointer active:scale-95 transition-all whitespace-nowrap"
                  >
                    <span className="material-symbols-outlined text-[15px]">shopping_cart_checkout</span>
                    <span>Reorder</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* Sticky Search & Filter Input Area */}
        <section className="sticky top-0 z-20 bg-surface/95 backdrop-blur-md px-margin-mobile pt-space-sm pb-space-xs flex flex-col gap-2 border-b border-outline-variant/25 shadow-xs">
          <div className="flex items-center gap-1.5 sm:gap-2">
            <div className="relative flex-1 flex items-center bg-surface-container-lowest rounded-xl shadow-sm border border-outline-variant/30 min-w-0">
              <span className="material-symbols-outlined text-slate-500 ml-2.5 sm:ml-3 mr-1.5 sm:mr-2 text-[18px] sm:text-[20px] shrink-0">
                search
              </span>
              <input
                className="w-full min-w-0 h-10 sm:h-12 bg-transparent font-body-md text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none pr-1 sm:pr-2"
                placeholder={isGstActive ? "Search items, SKU, or HSN code..." : "Search items or SKU..."}
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setSearch('');
                  }
                }}
              />
              {search && (
                <button
                  aria-label="Clear Search"
                  title="Clear Search"
                  type="button"
                  onClick={() => setSearch('')}
                  className="w-8 h-8 sm:w-10 sm:h-10 mr-1 flex-shrink-0 flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-900 active:bg-surface-container-low transition-colors cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[16px] sm:text-[18px]">close</span>
                </button>
              )}
            </div>
            <button
              aria-label={showBuyPricesGlobally ? 'Hide Buy Prices' : 'Show Buy Prices'}
              title={showBuyPricesGlobally ? 'Hide Buy Prices (Privacy Mode)' : 'Show Buy Prices'}
              className={`w-9 h-9 sm:w-11 sm:h-11 md:w-12 md:h-12 flex items-center justify-center rounded-xl bg-surface-container-lowest shadow-sm border border-outline-variant/30 active:bg-surface-container-low transition-colors cursor-pointer shrink-0 ${
                !showBuyPricesGlobally ? 'text-slate-500' : 'text-primary'
              }`}
              type="button"
              onClick={toggleGlobalBuyPrice}
            >
              <span className="material-symbols-outlined text-[18px] sm:text-[20px]">
                {showBuyPricesGlobally ? 'visibility' : 'visibility_off'}
              </span>
            </button>
            <button
              aria-label="Filter & Sort Options"
              className={`relative w-9 h-9 sm:w-11 sm:h-11 md:w-12 md:h-12 flex items-center justify-center rounded-xl bg-surface-container-lowest text-slate-700 shadow-sm border border-outline-variant/30 active:bg-surface-container-low transition-colors cursor-pointer shrink-0 ${
                activeFilterCount > 0 ? 'border-2 border-secondary text-secondary bg-secondary/5 font-bold' : ''
              }`}
              type="button"
              onClick={() => setIsFilterModalOpen(true)}
            >
              <span className="material-symbols-outlined text-[18px] sm:text-[20px]">filter_list</span>
              {activeFilterCount > 0 && (
                <span className="absolute -top-1 -right-1 w-4 h-4 sm:w-5 sm:h-5 rounded-full bg-secondary text-on-secondary text-[9px] sm:text-[10px] font-bold flex items-center justify-center shadow">
                  {activeFilterCount}
                </span>
              )}
            </button>
            <button
              aria-label="Print Barcode & QR Sticker Labels"
              title="Print Barcode & QR Sticker Labels"
              className="w-9 h-9 sm:w-11 sm:h-11 md:w-12 md:h-12 flex items-center justify-center rounded-xl bg-surface-container-lowest text-secondary shadow-sm border border-outline-variant/30 active:bg-surface-container-low transition-colors cursor-pointer hover:bg-secondary/10 shrink-0"
              type="button"
              onClick={() => {
                setBarcodeModalInitialItem(undefined);
                setIsBarcodeModalOpen(true);
              }}
            >
              <span className="material-symbols-outlined text-[19px] sm:text-[22px]">qr_code_2</span>
            </button>
          </div>

          {/* Active Filter Chips Row (if any filter is active) */}
          {activeFilterCount > 0 && (
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-1">
              <span className="text-[11px] text-slate-600 font-bold flex-shrink-0">Active:</span>

              {filterCategory !== 'ALL' && (
                <button
                  type="button"
                  onClick={() => setFilterCategory('ALL')}
                  className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-secondary/10 text-secondary text-xs font-bold flex-shrink-0 cursor-pointer hover:bg-secondary/20 active:scale-95 border border-secondary/20"
                >
                  <span>Category: {filterCategory}</span>
                  <span className="material-symbols-outlined text-[13px]">close</span>
                </button>
              )}

              {filterStockStatus !== 'ALL' && (
                <button
                  type="button"
                  onClick={() => setFilterStockStatus('ALL')}
                  className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-secondary/10 text-secondary text-xs font-bold flex-shrink-0 cursor-pointer hover:bg-secondary/20 active:scale-95 border border-secondary/20"
                >
                  <span>
                    Stock:{' '}
                    {filterStockStatus === 'IN_STOCK'
                      ? 'In Stock'
                      : filterStockStatus === 'LOW_STOCK'
                      ? 'Need Restock'
                      : 'Out of Stock'}
                  </span>
                  <span className="material-symbols-outlined text-[13px]">close</span>
                </button>
              )}

              {filterCreatedTimeframe !== 'ALL' && (
                <button
                  type="button"
                  onClick={() => setFilterCreatedTimeframe('ALL')}
                  className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-secondary/10 text-secondary text-xs font-bold flex-shrink-0 cursor-pointer hover:bg-secondary/20 active:scale-95 border border-secondary/20"
                >
                  <span>
                    Created:{' '}
                    {filterCreatedTimeframe === 'TODAY'
                      ? 'Today'
                      : filterCreatedTimeframe === 'WEEK'
                      ? 'Last 7 Days'
                      : 'Last 30 Days'}
                  </span>
                  <span className="material-symbols-outlined text-[13px]">close</span>
                </button>
              )}

              {sortOption !== 'DEFAULT' && (
                <button
                  type="button"
                  onClick={() => setSortOption('DEFAULT')}
                  className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-secondary/10 text-secondary text-xs font-bold flex-shrink-0 cursor-pointer hover:bg-secondary/20 active:scale-95 border border-secondary/20"
                >
                  <span>
                    Sort:{' '}
                    {sortOption === 'NAME_ASC'
                      ? 'Name (A→Z)'
                      : sortOption === 'NAME_DESC'
                      ? 'Name (Z→A)'
                      : sortOption === 'STOCK_HIGH'
                      ? 'Stock (High)'
                      : sortOption === 'STOCK_LOW'
                      ? 'Stock (Low)'
                      : sortOption === 'CREATED_DESC'
                      ? 'Newest'
                      : 'Oldest'}
                  </span>
                  <span className="material-symbols-outlined text-[13px]">close</span>
                </button>
              )}

              {showDisabled && (
                <button
                  type="button"
                  onClick={() => setShowDisabled(false)}
                  className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 text-xs font-bold flex-shrink-0 cursor-pointer hover:bg-amber-500/25 active:scale-95 border border-amber-500/20"
                >
                  <span>Disabled items shown ({disabledItemsCount})</span>
                  <span className="material-symbols-outlined text-[13px]">close</span>
                </button>
              )}

              <button
                type="button"
                onClick={resetAllFilters}
                className="min-h-[36px] flex items-center px-2 text-xs text-error font-bold hover:underline cursor-pointer ml-1"
              >
                Clear All
              </button>
            </div>
          )}
        </section>

        {/* Margin Erosion Alerts Banner */}
        {marginAlerts.length > 0 && (
          <div className="px-margin-mobile pt-1 pb-1">
            <div
              data-testid="margin-alerts-banner"
              className="px-3 py-2 rounded-2xl bg-rose-500/10 border border-rose-500/25 flex items-center justify-between gap-2.5 text-xs shadow-sm"
            >
              <div className="flex items-center gap-2 min-w-0">
                <span className="material-symbols-outlined text-[18px] text-error flex-shrink-0">
                  trending_down
                </span>
                <span className="font-bold text-rose-900 dark:text-rose-200 truncate">
                  {marginAlerts.length} item{marginAlerts.length > 1 ? 's' : ''} below{' '}
                  {DEFAULT_MARGIN_ALERT_THRESHOLD_PERCENT}% margin
                </span>
              </div>
              <button
                type="button"
                onClick={() => setIsMarginAlertsOpen(true)}
                className="px-3 py-1.5 rounded-xl bg-error hover:opacity-95 text-on-error font-bold text-xs cursor-pointer active:scale-95 transition-all flex-shrink-0"
              >
                Review
              </button>
            </div>
          </div>
        )}

        {/* Stock Discrepancy Reconciliation Banner */}
        {itemsWithDiscrepancy.length > 0 && (
          <div className="px-margin-mobile pt-1 pb-1">
            <div className="p-3 rounded-2xl bg-amber-500/10 border border-amber-500/30 flex flex-wrap sm:flex-nowrap items-start sm:items-center justify-between gap-2.5 sm:gap-3 text-xs animate-fade-in shadow-sm">
              <div className="flex items-start gap-2.5 min-w-0 flex-1">
                <div className="w-8 h-8 rounded-xl bg-amber-500/20 text-amber-600 dark:text-amber-400 flex items-center justify-center flex-shrink-0">
                  <span className="material-symbols-outlined text-[18px]">published_with_changes</span>
                </div>
                <div className="min-w-0 flex-1">
                  <span className="font-bold text-amber-900 dark:text-amber-200 block leading-snug">
                    {itemsWithDiscrepancy.length} item{itemsWithDiscrepancy.length > 1 ? 's have' : ' has'} stock discrepancy
                  </span>
                  <span className="text-[11px] text-slate-600 dark:text-slate-300 block mt-0.5 leading-snug">
                    Catalog stock differs from transaction history (e.g. double counted new items)
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={handleReconcileAllDiscrepancies}
                className="px-3 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs flex items-center gap-1.5 cursor-pointer active:scale-95 shadow-sm flex-shrink-0 transition-all"
              >
                <span className="material-symbols-outlined text-[15px]">done_all</span>
                <span>Sync All ({itemsWithDiscrepancy.length})</span>
              </button>
            </div>
          </div>
        )}

        {/* Horizontal Scrollable Category Pills */}
        <section className="pt-space-xs pb-space-xs">
          <div className="flex items-center gap-space-xs overflow-x-auto px-margin-mobile no-scrollbar py-0.5">
            <button
              className={`px-3.5 py-1.5 rounded-full font-label-sm text-label-sm whitespace-nowrap shadow-sm flex items-center gap-1.5 cursor-pointer transition-colors ${
                filterCategory === 'ALL' && filterStockStatus === 'ALL' && !showDisabled
                  ? 'bg-primary text-on-primary'
                  : 'bg-surface-container-lowest text-slate-700 hover:text-slate-900 border border-outline-variant/30 active:bg-surface-container-low'
              }`}
              type="button"
              onClick={() => {
                setFilterCategory('ALL');
                setFilterStockStatus('ALL');
                setShowDisabled(false);
              }}
            >
              <span>All Items</span>
              <span className="px-1.5 py-0.2 rounded-full bg-surface-container-lowest/25 text-[10px]">
                {items.length}
              </span>
            </button>

            <button
              className={`px-3.5 py-1.5 rounded-full font-label-sm text-label-sm whitespace-nowrap shadow-sm active:bg-surface-container-low transition-colors cursor-pointer ${
                filterStockStatus === 'LOW_STOCK'
                  ? 'bg-primary text-on-primary'
                  : 'bg-surface-container-lowest text-slate-700 hover:text-slate-900 border border-outline-variant/30'
              }`}
              type="button"
              onClick={() => {
                setFilterStockStatus(filterStockStatus === 'LOW_STOCK' ? 'ALL' : 'LOW_STOCK');
              }}
            >
              Need Restock ({lowStockCount})
            </button>

            {disabledItemsCount > 0 && (
              <button
                className={`px-3.5 py-1.5 rounded-full font-label-sm text-label-sm whitespace-nowrap shadow-sm flex items-center gap-1.5 cursor-pointer transition-colors ${
                  showDisabled
                    ? 'bg-amber-600 text-white shadow-sm'
                    : 'bg-surface-container-lowest text-slate-700 hover:text-slate-900 border border-outline-variant/30 hover:bg-surface-container-low'
                }`}
                type="button"
                onClick={() => setShowDisabled(!showDisabled)}
              >
                <span className="material-symbols-outlined text-[16px]">
                  {showDisabled ? 'check_box' : 'check_box_outline_blank'}
                </span>
                <span>Disabled ({disabledItemsCount})</span>
              </button>
            )}

            {categories.map((cat) => (
              <button
                key={cat}
                className={`px-3.5 py-1.5 rounded-full font-label-sm text-label-sm whitespace-nowrap shadow-sm active:bg-surface-container-low transition-colors cursor-pointer ${
                  filterCategory === cat && !showDisabled
                    ? 'bg-primary text-on-primary'
                    : 'bg-surface-container-lowest text-slate-700 hover:text-slate-900 border border-outline-variant/30'
                }`}
                type="button"
                onClick={() => {
                  setFilterCategory(filterCategory === cat ? 'ALL' : cat);
                }}
              >
                {cat}
              </button>
            ))}
          </div>
        </section>

        {/* Inventory Line Items Feed */}
        <section className="px-margin-mobile md:px-0 grid grid-cols-1 md:grid-cols-2 gap-space-sm pb-36 sm:pb-40">
          {filtered.length === 0 ? (
            <div className="md:col-span-2 w-full bg-surface-container-lowest rounded-xl shadow-sm border border-outline-variant/30 p-8 text-center text-slate-600">
              <span className="material-symbols-outlined text-[36px] text-slate-400 mb-2">
                inventory_2
              </span>
              <p className="font-headline-sm text-sm font-bold text-slate-900">No stock items match your search.</p>
              <p className="text-body-sm text-slate-600 mt-1">Tap + Add New Item to create an inventory item.</p>
            </div>
          ) : (
            <>
              {filtered.slice(0, itemWindow.visibleCount).map((item) => (
                <InventoryItemCard
                  key={item.id}
                  item={item}
                  isBuyPriceVisible={isBuyPriceVisible(item.id)}
                  onToggleBuyPrice={(e) => toggleBuyPrice(item.id, e)}
                  onClick={() => setActiveItemDetail(item)}
                />
              ))}
              {itemWindow.enabled && (
                <div className="md:col-span-2 pt-2 pb-4 flex flex-col items-center gap-2">
                  <div ref={itemWindow.sentinelRef} className="h-1 w-full" />
                  {itemWindow.hasMore && (
                    <button
                      type="button"
                      data-testid="items-show-more"
                      onClick={itemWindow.loadMore}
                      className="w-full py-2.5 px-4 rounded-xl border border-secondary/30 bg-secondary/5 hover:bg-secondary/10 text-secondary font-semibold text-xs transition-colors cursor-pointer"
                    >
                      Show more ({itemWindow.remaining} remaining)
                    </button>
                  )}
                  <p
                    data-testid="items-window-status"
                    className="text-[11px] text-slate-500 dark:text-slate-400 font-medium"
                  >
                    Showing {itemWindow.visibleCount} of {filtered.length} items
                  </p>
                </div>
              )}
            </>
          )}
        </section>

        {/* Sticky Bottom Floating Action Center */}
        <div className="fixed bottom-20 right-4 sm:bottom-6 sm:right-6 z-40">
          <button
            onClick={handleOpenAdd}
            aria-label="Add New Item"
            className="w-14 h-14 rounded-full bg-secondary text-on-secondary shadow-xl flex items-center justify-center active:scale-95 transition-transform cursor-pointer hover:opacity-95"
            type="button"
          >
            <span className="material-symbols-outlined text-[30px]">add</span>
          </button>
        </div>
      </div>

      {/* 1. Item Details & Passbook Sheet */}
      <ItemDetailSheet
        item={activeItemDetail}
        onClose={() => setActiveItemDetail(null)}
        isGstActive={isGstActive}
        allInvoices={allInvoices}
        allPurchases={allPurchases}
        allAdjustments={allAdjustments}
        isBuyPriceVisible={isBuyPriceVisible}
        toggleBuyPrice={toggleBuyPrice}
        onOpenEdit={(item) => {
          setEditingItem(item);
          setIsModalOpen(true);
          setActiveItemDetail(null);
        }}
        onOpenAdjustment={(item, type) => {
          setAdjustmentItem(item);
          setAdjType(type);
          setActiveItemDetail(null);
        }}
        onToggleItemStatus={handleToggleItemStatus}
        onDeleteItem={onDeleteItem}
        onReconcileItemStock={handleReconcileItemStock}
        onViewInvoice={handleViewInvoice}
        previewInvoice={handleViewInvoice}
        onViewPurchase={handleViewPurchase}
        previewPurchase={handleViewPurchase}
        onPrintBarcode={(item) => {
          setBarcodeModalInitialItem(item);
          setIsBarcodeModalOpen(true);
        }}
      />

      {/* 2. Add / Edit Item Modal */}
      <ItemFormModal
        isOpen={isModalOpen}
        onClose={() => {
          setIsModalOpen(false);
          setEditingItem(null);
        }}
        editingItem={editingItem}
        onSaveItem={onSaveItem}
        isGstActive={isGstActive}
        existingItems={items}
      />

      {/* 3. Stock Adjustment Modal */}
      <StockAdjustmentModal
        isOpen={adjustmentItem !== null}
        item={adjustmentItem}
        onClose={() => setAdjustmentItem(null)}
        onSaveAdjustment={onSaveAdjustment}
        defaultType={adjType}
      />

      {/* 4. Simplified Filter & Sort Sheet */}
      <InventoryFilterSheet
        isOpen={isFilterModalOpen}
        onClose={() => setIsFilterModalOpen(false)}
        categories={categories}
        totalItemsCount={items.length}
        filteredCount={filtered.length}
        disabledItemsCount={disabledItemsCount}
        activeFilterCount={activeFilterCount}
        filterCategory={filterCategory}
        setFilterCategory={setFilterCategory}
        filterStockStatus={filterStockStatus}
        setFilterStockStatus={setFilterStockStatus}
        filterCreatedTimeframe={filterCreatedTimeframe}
        setFilterCreatedTimeframe={setFilterCreatedTimeframe}
        sortOption={sortOption}
        setSortOption={setSortOption}
        showDisabled={showDisabled}
        setShowDisabled={setShowDisabled}
        onResetFilters={resetAllFilters}
        categoryCounts={categoryCounts}
      />

      {/* 5. Simplified Invoice Preview Modal */}
      {previewInvoice && (
        <React.Suspense fallback={null}>
          <SimplifiedInvoiceModal
            invoice={previewInvoice}
            company={company}
            onClose={() => setPreviewInvoice(null)}
          />
        </React.Suspense>
      )}

      {/* 6. Simplified Purchase Bill Preview Modal */}
      {previewPurchase && (
        <React.Suspense fallback={null}>
          <SimplifiedPurchaseModal
            bill={previewPurchase}
            company={company}
            onClose={() => setPreviewPurchase(null)}
          />
        </React.Suspense>
      )}

      {/* 7. Reconcile Stock Discrepancy Confirmation Modal */}
      {isReconcileModalOpen && (
        <ConfirmDeleteModal
          isOpen={isReconcileModalOpen}
          title="Reconcile Inventory Stock?"
          recordName={`${itemsWithDiscrepancy.length} item(s) with discrepancy`}
          description="Reconcile stock for items to match exact transaction history totals? This will correct stock levels back to accurate purchase and sales records."
          confirmText="Reconcile Stock"
          cancelText="Cancel"
          onConfirm={executeReconcileAllDiscrepancies}
          onClose={() => setIsReconcileModalOpen(false)}
        />
      )}

      {/* 8. Barcode & QR Label Sticker Designer Modal */}
      {isBarcodeModalOpen && (
        <BarcodeLabelModal
          isOpen={isBarcodeModalOpen}
          onClose={() => {
            setIsBarcodeModalOpen(false);
            setBarcodeModalInitialItem(undefined);
          }}
          items={items}
          company={company}
          initialSelectedItem={barcodeModalInitialItem}
        />
      )}

      {/* 9. Margin Erosion Alerts Modal */}
      <MarginAlertsModal
        isOpen={isMarginAlertsOpen}
        alerts={marginAlerts}
        thresholdPercent={DEFAULT_MARGIN_ALERT_THRESHOLD_PERCENT}
        onApply={handleApplyMarginSalePrice}
        onIgnore={handleIgnoreMarginAlert}
        onClose={() => setIsMarginAlertsOpen(false)}
      />

      {/* 10. Low-Stock Reorder to PO Draft Modal */}
      <ReorderModal
        isOpen={isReorderModalOpen}
        items={dbItems.length > 0 ? dbItems : items}
        purchases={allPurchases}
        company={company}
        onClose={() => setIsReorderModalOpen(false)}
      />
    </div>
  );
};

export const InventoryView = React.memo(InventoryViewComponent);
