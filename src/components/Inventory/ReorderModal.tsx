import React, { useState, useEffect, useMemo } from 'react';
import { CompanyProfile } from '../../models/company.ts';
import { InventoryItem } from '../../models/item.ts';
import { PurchaseBill } from '../../models/purchase.ts';
import {
  buildReorderSuggestions,
  groupReorderSuggestionsBySupplier,
  ReorderSupplierGroup,
} from '../../core/inventory/reorderEngine.ts';
import { calculateInvoice } from '../../core/gst/calculator.ts';
import { normalizePurchaseLineItem, RawLineItem } from '../../core/invoicing/lineItemEngine.ts';
import { generateNextDocumentNumber } from '../../core/utils/invoiceNumber.ts';
import { formatINR } from '../../core/utils/formatters.ts';
import { todayLocalISODate } from '../../core/utils/localDate.ts';
import { useBackNavigation } from '../../core/utils/backNavigation.ts';
import { db } from '../../services/db.ts';
import { showAppToast } from '../../services/toast.ts';

export interface ReorderModalProps {
  isOpen: boolean;
  items: InventoryItem[];
  purchases: PurchaseBill[];
  company: CompanyProfile;
  onClose: () => void;
}

export const ReorderModal: React.FC<ReorderModalProps> = ({
  isOpen,
  items,
  purchases,
  company,
  onClose,
}) => {
  const isGstActive = company.isGstEnabled !== false;

  useBackNavigation(
    () => {
      onClose();
      return true;
    },
    isOpen,
    20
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

  const groups = useMemo(() => {
    const suggestions = buildReorderSuggestions(items, purchases);
    return groupReorderSuggestionsBySupplier(suggestions);
  }, [items, purchases]);

  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  const [qtyByItemId, setQtyByItemId] = useState<Record<string, number>>({});
  const [createdSummary, setCreatedSummary] = useState<string[]>([]);

  useEffect(() => {
    if (!isOpen) return;
    const initialSelected: Record<string, boolean> = {};
    const initialQty: Record<string, number> = {};
    for (const group of groups) {
      for (const line of group.lines) {
        initialSelected[line.item.id] = Boolean(group.supplierId);
        initialQty[line.item.id] = line.suggestedQty;
      }
    }
    setSelectedIds(initialSelected);
    setQtyByItemId(initialQty);
    setCreatedSummary([]);
  }, [isOpen, groups]);

  if (!isOpen) return null;

  const toggleItem = (itemId: string, disabled: boolean) => {
    if (disabled) return;
    setSelectedIds((prev) => ({ ...prev, [itemId]: !prev[itemId] }));
  };

  const updateQty = (itemId: string, value: string) => {
    const parsed = parseFloat(value);
    setQtyByItemId((prev) => ({
      ...prev,
      [itemId]: Number.isFinite(parsed) && parsed > 0 ? parsed : 1,
    }));
  };

  const handleCreatePoForGroup = (group: ReorderSupplierGroup) => {
    if (!group.supplierId) return;
    const chosenLines = group.lines.filter((line) => selectedIds[line.item.id]);
    if (chosenLines.length === 0) return;

    const existingPurchases = db.getPurchases();
    const supplier = db.getParties().find((p) => p.id === group.supplierId);
    const supplierStateCode = supplier?.stateCode || company.stateCode || '27';
    const placeOfSupplyStateCode = company.stateCode || supplierStateCode;
    const today = todayLocalISODate();
    const nowIso = new Date().toISOString();
    const suffix = Math.random().toString(36).slice(2, 6);
    const billNumber = generateNextDocumentNumber(
      'PURCHASE_ORDER',
      company,
      existingPurchases.map((p) => ({ invoiceNumber: p.billNumber }))
    );

    const rawLines: RawLineItem[] = chosenLines.map((line, idx) => {
      const qty = Math.max(1, Number(qtyByItemId[line.item.id] ?? line.suggestedQty) || 1);
      const gstRate = isGstActive ? line.item.gstRate || 0 : 0;
      const cessRate = isGstActive ? line.item.cessRate || 0 : 0;
      return {
        id: `po-line-${Date.now()}-${idx}`,
        itemId: line.item.id,
        name: line.item.name,
        hsnSacCode: line.item.hsnSacCode || '',
        unit: line.item.unit || 'PCS',
        subUnit: line.item.subUnit,
        subUnitQuantity:
          line.item.subUnit && line.item.subUnitFactor && line.item.subUnitFactor > 0
            ? qty * line.item.subUnitFactor
            : undefined,
        quantity: qty,
        unitPrice: line.lastRate,
        priceMode: 'EXCLUSIVE',
        gstRate,
        cessRate,
      };
    });

    const calcSummary = calculateInvoice(
      supplierStateCode,
      placeOfSupplyStateCode,
      rawLines.map((r) => ({
        quantity: Number(r.quantity) || 0,
        unitPrice: Number(r.unitPrice) || 0,
        priceMode: 'EXCLUSIVE',
        gstRate: Number(r.gstRate) || 0,
        cessRate: Number(r.cessRate) || 0,
      }))
    );

    const normalizedItems = rawLines.map((raw, idx) =>
      normalizePurchaseLineItem(
        raw,
        calcSummary.items[idx],
        { isGstActive, isComposition: Boolean(company.isCompositionScheme) },
        idx
      )
    );

    const poBill: PurchaseBill = {
      id: `PUR-${Date.now()}-${suffix}`,
      billNumber,
      date: today,
      supplierId: group.supplierId,
      supplierName: group.supplierName,
      supplierGstin: supplier?.gstin,
      supplierAddress: supplier?.billingAddress || '',
      supplierStateCode,
      placeOfSupplyStateCode,
      isIntraState: calcSummary.isIntraState,
      items: normalizedItems,
      itcEligibility: 'ELIGIBLE_INPUTS',
      isRcm: false,
      totalGrossAmount: calcSummary.totalGrossAmount,
      totalDiscount: calcSummary.totalDiscount,
      totalTaxableAmount: calcSummary.totalTaxableAmount,
      totalCgst: isGstActive ? calcSummary.totalCgst : 0,
      totalSgst: isGstActive ? calcSummary.totalSgst : 0,
      totalUtgst: isGstActive ? calcSummary.totalUtgst : 0,
      isUtgst: isGstActive ? calcSummary.isUtgst : false,
      totalIgst: isGstActive ? calcSummary.totalIgst : 0,
      totalCess: isGstActive ? calcSummary.totalCess : 0,
      totalTax: isGstActive ? calcSummary.totalTax : 0,
      roundOff: calcSummary.roundOff,
      grandTotal: isGstActive ? calcSummary.grandTotal : Math.round(calcSummary.totalTaxableAmount),
      paymentMode: 'CREDIT',
      paymentStatus: 'UNPAID',
      paidAmount: 0,
      balanceAmount: isGstActive
        ? calcSummary.grandTotal
        : Math.round(calcSummary.totalTaxableAmount),
      purchaseType: 'PO',
      orderStatus: 'PENDING',
      notes: `Auto-created from low-stock reorder (${chosenLines.length} item${chosenLines.length > 1 ? 's' : ''})`,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    db.savePurchase(poBill);

    const msg = `Created PO #${billNumber} for ${group.supplierName} (${chosenLines.length} item${chosenLines.length > 1 ? 's' : ''})`;
    setCreatedSummary((prev) => [...prev, msg]);
    showAppToast(msg);
  };

  return (
    <div className="fixed inset-0 z-50 bg-on-surface/40 backdrop-blur-sm flex items-center justify-center p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Reorder Low Stock Items"
        className="bg-surface-container-lowest rounded-2xl p-5 w-full max-w-2xl max-h-[85vh] shadow-xl border border-outline-variant/30 flex flex-col gap-3.5"
      >
        <div className="flex items-start justify-between gap-3 pb-2 border-b border-outline-variant/20">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-secondary/15 text-secondary flex items-center justify-center flex-shrink-0">
              <span className="material-symbols-outlined text-[18px]">shopping_cart_checkout</span>
            </div>
            <div className="min-w-0">
              <h3 className="font-headline-sm text-sm sm:text-base font-bold text-on-surface">
                Reorder Low Stock
              </h3>
              <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-snug">
                Low-stock items grouped by last supplier. Creating a PO draft never modifies stock.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 rounded-full flex items-center justify-center text-outline hover:text-on-surface cursor-pointer flex-shrink-0"
            title="Close"
            aria-label="Close reorder modal"
          >
            <span className="material-symbols-outlined text-[18px]">close</span>
          </button>
        </div>

        {createdSummary.length > 0 && (
          <div
            data-testid="reorder-success-summary"
            className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-800 dark:text-emerald-200 text-xs space-y-1"
          >
            {createdSummary.map((line, i) => (
              <div key={i} className="flex items-center gap-1.5 font-semibold">
                <span className="material-symbols-outlined text-[15px]">check_circle</span>
                <span>{line}</span>
              </div>
            ))}
          </div>
        )}

        <div className="overflow-y-auto flex-1 flex flex-col gap-3 pr-0.5">
          {groups.length === 0 ? (
            <div className="py-10 text-center text-slate-600 dark:text-slate-300">
              <span className="material-symbols-outlined text-[32px] text-emerald-500 mb-1.5 block">
                inventory_2
              </span>
              <p className="text-sm font-semibold text-on-surface">No low-stock items to reorder</p>
            </div>
          ) : (
            groups.map((group) => {
              const hasSupplier = Boolean(group.supplierId);
              const checkedCount = group.lines.filter((line) => selectedIds[line.item.id]).length;

              return (
                <div
                  key={group.supplierId || 'unassigned'}
                  data-testid={`reorder-group-${group.supplierId || 'unassigned'}`}
                  className="rounded-xl border border-outline-variant/30 bg-surface-container-low/40 overflow-hidden"
                >
                  <div className="px-3 py-2 bg-surface-container-low border-b border-outline-variant/20 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs sm:text-sm font-bold text-on-surface truncate">
                        {group.supplierName}
                      </p>
                      <p className="text-[11px] text-slate-500">
                        {group.lines.length} item{group.lines.length > 1 ? 's' : ''}
                      </p>
                    </div>
                    {hasSupplier && checkedCount > 0 && (
                      <button
                        type="button"
                        onClick={() => handleCreatePoForGroup(group)}
                        className="px-3 py-1.5 rounded-lg bg-secondary hover:opacity-95 text-on-secondary text-[11px] font-bold cursor-pointer active:scale-95 transition-all whitespace-nowrap flex-shrink-0"
                      >
                        Create PO ({checkedCount})
                      </button>
                    )}
                  </div>

                  <div className="divide-y divide-outline-variant/15">
                    {group.lines.map((line) => {
                      const isChecked = Boolean(selectedIds[line.item.id]);
                      const qty = qtyByItemId[line.item.id] ?? line.suggestedQty;
                      return (
                        <div
                          key={line.item.id}
                          className="px-3 py-2 flex items-center gap-2.5 text-xs"
                        >
                          <input
                            type="checkbox"
                            checked={isChecked}
                            disabled={!hasSupplier}
                            onChange={() => toggleItem(line.item.id, !hasSupplier)}
                            aria-label={`Select ${line.item.name}`}
                            className="w-4 h-4 rounded accent-secondary cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed flex-shrink-0"
                          />
                          <div className="min-w-0 flex-1">
                            <p className="font-semibold text-on-surface truncate">
                              {line.item.name}
                            </p>
                            <p className="text-[11px] text-slate-500">
                              Stock: {line.item.currentStock} · Rate: {formatINR(line.lastRate)}
                              {line.lastUnit ? `/${line.lastUnit}` : ''}
                            </p>
                          </div>
                          <label className="flex items-center gap-1 flex-shrink-0">
                            <span className="text-[10px] text-slate-500 font-semibold">Qty</span>
                            <input
                              type="number"
                              min={1}
                              step="1"
                              value={qty}
                              disabled={!hasSupplier}
                              onChange={(e) => updateQty(line.item.id, e.target.value)}
                              aria-label={`Order quantity for ${line.item.name}`}
                              className="w-16 px-1.5 py-1 rounded-lg border border-outline-variant/30 bg-surface-container-lowest text-xs font-bold text-right text-on-surface disabled:opacity-50"
                            />
                          </label>
                        </div>
                      );
                    })}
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
