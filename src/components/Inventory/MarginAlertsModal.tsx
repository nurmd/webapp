import React, { useEffect, useState } from 'react';
import { InventoryItem } from '../../models/item.ts';
import {
  DEFAULT_MARGIN_ALERT_THRESHOLD_PERCENT,
  DEFAULT_TARGET_MARGIN_PERCENT,
  MarginAlert,
} from '../../core/inventory/marginAlerts.ts';
import { round2 } from '../../core/gst/pricing.ts';
import { formatINR } from '../../core/utils/formatters.ts';
import { useBackNavigation } from '../../core/utils/backNavigation.ts';

export interface MarginAlertsModalProps {
  isOpen: boolean;
  alerts: MarginAlert[];
  thresholdPercent?: number;
  onApply: (item: InventoryItem, suggestedSalePrice: number) => void;
  onIgnore?: (item: InventoryItem) => void;
  onClose: () => void;
}

export const MarginAlertsModal: React.FC<MarginAlertsModalProps> = ({
  isOpen,
  alerts,
  thresholdPercent = DEFAULT_MARGIN_ALERT_THRESHOLD_PERCENT,
  onApply,
  onIgnore,
  onClose,
}) => {
  const [editedPrices, setEditedPrices] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!isOpen) {
      setEditedPrices({});
      return;
    }
    setEditedPrices((prev) => {
      const next: Record<string, string> = {};
      for (const alert of alerts) {
        next[alert.item.id] =
          prev[alert.item.id] !== undefined
            ? prev[alert.item.id]
            : String(alert.suggestedSalePrice);
      }
      return next;
    });
  }, [isOpen, alerts]);
  useBackNavigation(
    () => {
      onClose();
      return true;
    },
    isOpen,
    20
  );

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-on-surface/40 backdrop-blur-sm flex items-center justify-center p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Low Margin Alerts"
        className="bg-surface-container-lowest rounded-2xl p-5 w-full max-w-lg max-h-[85vh] shadow-xl border border-outline-variant/30 flex flex-col gap-3.5"
      >
        <div className="flex items-start justify-between gap-3 pb-2 border-b border-outline-variant/20">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center flex-shrink-0">
              <span className="material-symbols-outlined text-[18px]">trending_down</span>
            </div>
            <div className="min-w-0">
              <h3 className="font-headline-sm text-sm sm:text-base font-bold text-on-surface">
                Low Margin Alerts
              </h3>
              <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-snug">
                Items below {thresholdPercent}% GST-exclusive margin (suggested price targets{' '}
                {DEFAULT_TARGET_MARGIN_PERCENT}% margin).
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 rounded-full flex items-center justify-center text-outline hover:text-on-surface cursor-pointer flex-shrink-0"
            title="Close"
            aria-label="Close margin alerts"
          >
            <span className="material-symbols-outlined text-[18px]">close</span>
          </button>
        </div>

        <div className="overflow-y-auto flex-1 flex flex-col gap-2.5 pr-0.5">
          {alerts.length === 0 ? (
            <div className="py-10 text-center text-slate-600 dark:text-slate-300">
              <span className="material-symbols-outlined text-[32px] text-emerald-500 mb-1.5 block">
                check_circle
              </span>
              <p className="text-sm font-semibold text-on-surface">
                No items below the margin threshold
              </p>
            </div>
          ) : (
            alerts.map(({ item, marginPercent, suggestedSalePrice, oldPurchasePrice }) => {
              const isNegative = marginPercent < 0;
              const rawPrice = editedPrices[item.id] ?? String(suggestedSalePrice);
              const parsedPrice = Number(rawPrice);
              const isValidPrice =
                rawPrice.trim() !== '' && Number.isFinite(parsedPrice) && parsedPrice > 0;
              return (
                <div
                  key={item.id}
                  data-testid={`margin-alert-row-${item.id}`}
                  className="p-3 rounded-xl border border-outline-variant/30 bg-surface-container-low/50 flex flex-col gap-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs sm:text-sm font-bold text-on-surface truncate">
                        {item.name}
                      </p>
                      <p className="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5">
                        Purchase:{' '}
                        {oldPurchasePrice !== undefined && oldPurchasePrice !== item.purchasePrice ? (
                          <span>
                            <span className="line-through text-slate-400">
                              {formatINR(oldPurchasePrice)}
                            </span>{' '}
                            →{' '}
                          </span>
                        ) : null}
                        <span className="font-semibold text-on-surface">
                          {formatINR(item.purchasePrice)}
                        </span>
                        {' · '}Sale:{' '}
                        <span className="font-semibold text-on-surface">
                          {formatINR(item.salePrice)}
                        </span>
                      </p>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[11px] font-bold whitespace-nowrap flex-shrink-0 ${
                        isNegative
                          ? 'bg-error/15 text-error'
                          : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                      }`}
                    >
                      {marginPercent.toFixed(1)}%
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-outline-variant/15">
                    <label className="flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-300 min-w-0">
                      <span className="whitespace-nowrap">Suggested: ₹</span>
                      <input
                        type="number"
                        inputMode="decimal"
                        min="0"
                        step="0.01"
                        aria-label={`Suggested sale price for ${item.name}`}
                        data-testid={`margin-alert-price-input-${item.id}`}
                        value={rawPrice}
                        onChange={(e) => {
                          const val = e.target.value;
                          setEditedPrices((prev) => ({ ...prev, [item.id]: val }));
                        }}
                        className="w-24 px-2 py-1 rounded-lg border border-outline-variant/40 bg-surface-container-lowest text-xs font-bold text-emerald-700 dark:text-emerald-400 focus:outline-none focus:border-secondary"
                      />
                      {item.unit ? (
                        <span className="whitespace-nowrap">/ {item.unit}</span>
                      ) : null}
                    </label>
                    <div className="flex items-center gap-1.5 flex-shrink-0">
                      <button
                        type="button"
                        data-testid={`margin-alert-ignore-${item.id}`}
                        aria-label={`Ignore margin warning for ${item.name}`}
                        onClick={() => onIgnore?.(item)}
                        className="px-2.5 py-1.5 rounded-lg border border-outline-variant/40 bg-surface-container-lowest hover:bg-surface-container text-slate-700 dark:text-slate-200 text-[11px] font-semibold cursor-pointer active:scale-95 transition-all whitespace-nowrap"
                      >
                        Ignore
                      </button>
                      <button
                        type="button"
                        disabled={!isValidPrice}
                        onClick={() => {
                          if (isValidPrice) {
                            onApply(item, round2(parsedPrice));
                          }
                        }}
                        className="px-3 py-1.5 rounded-lg bg-secondary hover:opacity-95 disabled:opacity-50 disabled:cursor-not-allowed text-on-secondary text-[11px] font-bold cursor-pointer active:scale-95 transition-all whitespace-nowrap"
                      >
                        Set sale price
                      </button>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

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
