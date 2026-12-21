import React, { useEffect, useMemo } from 'react';
import { InventoryItem } from '../../models/item.ts';
import {
  compareRatesBySupplier,
  PurchaseRateEntry,
  PurchaseRateSummary,
} from '../../core/inventory/purchaseRateHistory.ts';
import { formatINR, formatQuantity } from '../../core/utils/formatters.ts';
import { useBackNavigation } from '../../core/utils/backNavigation.ts';

export interface PurchaseRateHistoryModalProps {
  isOpen: boolean;
  item: InventoryItem;
  entries: PurchaseRateEntry[];
  summary: PurchaseRateSummary;
  onClose: () => void;
}

export const PurchaseRateHistoryModal: React.FC<PurchaseRateHistoryModalProps> = ({
  isOpen,
  item,
  entries,
  summary,
  onClose,
}) => {
  useBackNavigation(
    () => {
      onClose();
      return true;
    },
    isOpen,
    30
  );

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const supplierComparisons = useMemo(() => compareRatesBySupplier(entries), [entries]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[60] bg-on-surface/40 backdrop-blur-sm flex items-center justify-center p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Purchase Rate History"
        className="bg-surface-container-lowest rounded-2xl p-5 w-full max-w-lg max-h-[85vh] shadow-xl border border-outline-variant/30 flex flex-col gap-3.5"
      >
        <div className="flex items-start justify-between gap-3 pb-2 border-b border-outline-variant/20">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-secondary/15 text-secondary flex items-center justify-center flex-shrink-0">
              <span className="material-symbols-outlined text-[18px]">trending_up</span>
            </div>
            <div className="min-w-0">
              <h3 className="font-headline-sm text-sm sm:text-base font-bold text-on-surface truncate">
                Purchase Rate History
              </h3>
              <p className="text-[11px] text-slate-600 dark:text-slate-300 truncate">
                {item.name} · per {item.unit}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 rounded-full flex items-center justify-center text-outline hover:text-on-surface cursor-pointer flex-shrink-0"
            title="Close"
            aria-label="Close purchase rate history"
          >
            <span className="material-symbols-outlined text-[18px]">close</span>
          </button>
        </div>

        {entries.length === 0 ? (
          <div className="py-10 text-center text-slate-600 dark:text-slate-300">
            <span className="material-symbols-outlined text-[32px] text-slate-400 mb-1.5 block">
              history
            </span>
            <p className="text-sm font-semibold text-on-surface">No purchase history yet</p>
          </div>
        ) : (
          <div className="overflow-y-auto flex-1 flex flex-col gap-3 pr-0.5">
            {/* Summary Chips */}
            <div className="grid grid-cols-4 gap-2 text-center text-[11px]">
              <div className="p-2 rounded-xl bg-surface-container-low border border-outline-variant/20">
                <span className="block text-[10px] text-outline font-bold uppercase">Last</span>
                <span className="font-bold text-on-surface font-mono">
                  {formatINR(summary.lastRate ?? 0)}
                </span>
              </div>
              <div className="p-2 rounded-xl bg-emerald-500/10 border border-emerald-500/20">
                <span className="block text-[10px] text-emerald-700 dark:text-emerald-400 font-bold uppercase">
                  Min
                </span>
                <span className="font-bold text-emerald-700 dark:text-emerald-300 font-mono">
                  {formatINR(summary.minRate ?? 0)}
                </span>
              </div>
              <div className="p-2 rounded-xl bg-rose-500/10 border border-rose-500/20">
                <span className="block text-[10px] text-error font-bold uppercase">Max</span>
                <span className="font-bold text-error font-mono">
                  {formatINR(summary.maxRate ?? 0)}
                </span>
              </div>
              <div className="p-2 rounded-xl bg-surface-container-low border border-outline-variant/20">
                <span className="block text-[10px] text-outline font-bold uppercase">Avg</span>
                <span className="font-bold text-on-surface font-mono">
                  {formatINR(summary.avgRate ?? 0)}
                </span>
              </div>
            </div>

            {/* Per-Supplier Comparison */}
            <div className="rounded-xl border border-outline-variant/25 bg-surface-container-low/40 p-2.5">
              <p className="text-[10px] font-bold uppercase tracking-wider text-outline mb-1.5">
                Supplier Comparison (lowest last rate first)
              </p>
              <div className="divide-y divide-outline-variant/15">
                {supplierComparisons.map((sup) => (
                  <div
                    key={sup.supplierId || sup.supplierName}
                    className="py-1.5 flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-semibold text-on-surface truncate">{sup.supplierName}</p>
                      <p className="text-[10px] text-slate-500">
                        {sup.count} purchase{sup.count > 1 ? 's' : ''} · Last: {sup.lastDate}
                      </p>
                    </div>
                    <div className="text-right flex-shrink-0 font-mono">
                      <p className="font-bold text-on-surface">{formatINR(sup.lastRate)}</p>
                      <p className="text-[10px] text-emerald-700 dark:text-emerald-400">
                        Min {formatINR(sup.minRate)}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Timeline Entries */}
            <div className="space-y-1.5">
              <p className="text-[10px] font-bold uppercase tracking-wider text-outline">
                Timeline ({entries.length})
              </p>
              {entries.map((entry, idx) => (
                <div
                  key={`${entry.purchaseId}-${idx}`}
                  data-testid="rate-history-entry"
                  className="p-2.5 rounded-xl border border-outline-variant/25 bg-surface-container-low/30 flex items-center justify-between gap-2 text-xs"
                >
                  <div className="min-w-0">
                    <p className="font-semibold text-on-surface truncate">
                      {entry.supplierName || 'Unknown Supplier'}
                    </p>
                    <p className="text-[11px] text-slate-500 truncate">
                      {entry.date} · #{entry.billNumber} · {formatQuantity(entry.quantity, 4)}{' '}
                      {entry.unit}
                    </p>
                  </div>
                  <div className="text-right flex-shrink-0 font-mono">
                    <p className="font-bold text-on-surface">
                      {formatINR(entry.normalizedRate)}/{item.unit}
                    </p>
                    <p className="text-[10px] text-slate-500">
                      Total {formatINR(entry.totalAmount)}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="pt-2 border-t border-outline-variant/20 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-surface-container hover:bg-surface-container-high text-on-surface text-xs font-bold cursor-pointer transition-colors"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
