import type { Invoice, InvoiceItemEntry } from '../../models/invoice.ts';
import type { InventoryItem } from '../../models/item.ts';
import { round2 } from '../gst/pricing.ts';
import {
  convertQuantityFromBase,
  convertQuantityToBase,
  findMatchingItem,
  getLineBaseQuantity,
} from '../inventory/stockEngine.ts';

export const PROFIT_SNAPSHOT_VERSION = 1;

/**
 * Generates a stable line-item identifier for invoice lines so edits can match
 * existing lines reliably without relying on array index.
 */
export function generateInvoiceLineId(): string {
  return `LINE-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function isFiniteNumber(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val);
}

function normUnit(u: string | undefined): string {
  return String(u || '').trim().toUpperCase();
}

function getLineSignature(line: InvoiceItemEntry): string {
  return JSON.stringify([
    line.id || '',
    line.itemId || '',
    line.name || '',
    normUnit(line.unit),
    normUnit(line.subUnit),
    isFiniteNumber(line.subUnitQuantity) ? line.subUnitQuantity : null,
    isFiniteNumber(line.quantity) ? line.quantity : 0,
    isFiniteNumber(line.unitPrice) ? line.unitPrice : 0,
    isFiniteNumber(line.discountPercent) ? line.discountPercent : 0,
    isFiniteNumber(line.discountAmount) ? line.discountAmount : 0,
    isFiniteNumber(line.taxableAmount) ? line.taxableAmount : 0,
    isFiniteNumber(line.gstRate) ? line.gstRate : 0,
    isFiniteNumber(line.totalAmount) ? line.totalAmount : 0,
  ]);
}

function areLinesStructurallyEqual(
  prevLines: InvoiceItemEntry[] | undefined,
  nextLines: InvoiceItemEntry[] | undefined
): boolean {
  const a = prevLines || [];
  const b = nextLines || [];
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (getLineSignature(a[i]) !== getLineSignature(b[i])) {
      return false;
    }
  }
  return true;
}

function mergePreservedLineSnapshot(
  incoming: InvoiceItemEntry,
  prev: InvoiceItemEntry
): InvoiceItemEntry {
  return {
    ...incoming,
    ...(prev.id && !incoming.id ? { id: prev.id } : {}),
    ...(isFiniteNumber(prev.purchasePrice) ? { purchasePrice: prev.purchasePrice } : {}),
    ...(prev.purchasePriceUnit ? { purchasePriceUnit: prev.purchasePriceUnit } : {}),
    ...(isFiniteNumber(prev.unitCost) ? { unitCost: prev.unitCost } : {}),
    ...(isFiniteNumber(prev.lineCogs) ? { lineCogs: prev.lineCogs } : {}),
    ...(isFiniteNumber(prev.lineProfit) ? { lineProfit: prev.lineProfit } : {}),
  };
}

function findPreviousLineIndex(
  line: InvoiceItemEntry,
  prevLines: InvoiceItemEntry[],
  usedIndices: Set<number>
): number {
  // 1. Primary match by stable line id
  if (line.id) {
    const byId = prevLines.findIndex((p, idx) => !usedIndices.has(idx) && p.id && p.id === line.id);
    if (byId >= 0) return byId;
  }

  // 2. Fallback for legacy lines without id: match by itemId + unit
  if (line.itemId) {
    const targetUnit = normUnit(line.unit);
    const byItemAndUnit = prevLines.findIndex(
      (p, idx) => !usedIndices.has(idx) && p.itemId === line.itemId && normUnit(p.unit) === targetUnit
    );
    if (byItemAndUnit >= 0) return byItemAndUnit;

    // 3. Secondary fallback for unit change on legacy line without id (only if single unused match)
    const remainingForItem: number[] = [];
    for (let idx = 0; idx < prevLines.length; idx++) {
      if (!usedIndices.has(idx) && prevLines[idx].itemId === line.itemId) {
        remainingForItem.push(idx);
      }
    }
    if (remainingForItem.length === 1 && !line.id && !prevLines[remainingForItem[0]].id) {
      return remainingForItem[0];
    }
  }

  return -1;
}

export interface ComputedLineCostMetrics {
  baseQty: number;
  primaryQty: number;
  unitCost: number;
  lineCogs: number;
  lineProfit: number;
}

/**
 * Pure helper to compute line-level base quantity, primary quantity, unit cost
 * (per billed line unit), total line COGS, and line profit from a primary-unit cost.
 */
export function computeLineCostFromPrimaryPrice(
  line: Pick<InvoiceItemEntry, 'quantity' | 'unit' | 'subUnit' | 'subUnitQuantity' | 'taxableAmount'>,
  primaryPurchasePrice: number,
  primaryUnit: string | undefined,
  matchedItem?: InventoryItem,
  forceRecomputeBaseQty: boolean = false
): ComputedLineCostMetrics {
  const safeQty = isFiniteNumber(line.quantity) ? line.quantity : 0;
  const safeCost = isFiniteNumber(primaryPurchasePrice) ? primaryPurchasePrice : 0;

  let baseQty: number;
  if (forceRecomputeBaseQty && matchedItem) {
    baseQty = convertQuantityToBase(safeQty, line.unit, matchedItem);
  } else {
    baseQty = getLineBaseQuantity(line, matchedItem);
  }

  let primaryQty: number;
  if (matchedItem) {
    const targetUnit = primaryUnit || matchedItem.unit;
    primaryQty = convertQuantityFromBase(baseQty, targetUnit, matchedItem);
  } else {
    primaryQty = safeQty;
  }

  const lineCogs = round2(primaryQty * safeCost);
  const unitCost = safeQty > 0 ? round2(lineCogs / safeQty) : 0;
  const taxable = isFiniteNumber(line.taxableAmount) ? line.taxableAmount : 0;
  const lineProfit = round2(taxable - lineCogs);

  return {
    baseQty,
    primaryQty,
    unitCost,
    lineCogs,
    lineProfit,
  };
}

/**
 * Applies immutable cost + profit snapshots to an invoice before persistence.
 *
 * Rules:
 * - Non-line saves (payment update, EWay Bill, status change, cancellation note) preserve
 *   previous invoice and line snapshots verbatim without recalculating.
 * - Existing unchanged line preserves its stored snapshot even if catalog purchasePrice changed.
 * - Existing line whose qty/price/tax/unit changed recalculates using the locked cost snapshot
 *   (NOT current catalog purchasePrice).
 * - Existing line whose unit changed (e.g. BAG <-> KGS) converts using stored primary purchasePrice
 *   and item subUnitFactor.
 * - New line or changed itemId captures the current catalog item.purchasePrice.
 * - New credit notes inheriting cost snapshots from a source invoice line retain those snapshots.
 * - Legacy invoices without snapshots remain untouched on non-line saves; editing and saving
 *   lines freezes snapshots going forward.
 * - All stored magnitudes are positive (reports apply -1 for CREDIT_NOTE).
 */
export function applyInvoiceProfitSnapshot(
  invoice: Invoice,
  prevInvoice: Invoice | null,
  catalogItems: InventoryItem[]
): Invoice {
  const isNonLineEdit =
    prevInvoice !== null &&
    areLinesStructurallyEqual(prevInvoice.items, invoice.items) &&
    (prevInvoice.totalTaxableAmount ?? 0) === (invoice.totalTaxableAmount ?? 0) &&
    (prevInvoice.grandTotal ?? 0) === (invoice.grandTotal ?? 0);

  if (isNonLineEdit && prevInvoice) {
    const preservedItems = (invoice.items || []).map((line, idx) =>
      prevInvoice.items[idx] ? mergePreservedLineSnapshot(line, prevInvoice.items[idx]) : line
    );
    return {
      ...invoice,
      items: preservedItems,
      ...(isFiniteNumber(prevInvoice.totalCogs) ? { totalCogs: prevInvoice.totalCogs } : {}),
      ...(isFiniteNumber(prevInvoice.grossProfit) ? { grossProfit: prevInvoice.grossProfit } : {}),
      ...(isFiniteNumber(prevInvoice.profitMarginPct) ? { profitMarginPct: prevInvoice.profitMarginPct } : {}),
      ...(isFiniteNumber(prevInvoice.profitSnapshotVersion)
        ? { profitSnapshotVersion: prevInvoice.profitSnapshotVersion }
        : {}),
    };
  }

  const prevLines = prevInvoice?.items || [];
  const usedPrevIndices = new Set<number>();

  const resolvedItems: InvoiceItemEntry[] = (invoice.items || []).map((line) => {
    const matchedPrevIdx = prevInvoice ? findPreviousLineIndex(line, prevLines, usedPrevIndices) : -1;
    const prevLine = matchedPrevIdx >= 0 ? prevLines[matchedPrevIdx] : undefined;
    if (matchedPrevIdx >= 0) {
      usedPrevIndices.add(matchedPrevIdx);
    }

    const lineId = line.id || prevLine?.id || generateInvoiceLineId();
    const matchedCatalog = findMatchingItem(catalogItems, line);

    const isSameExistingItem = Boolean(prevLine && prevLine.itemId === line.itemId);

    if (isSameExistingItem && prevLine && isFiniteNumber(prevLine.purchasePrice)) {
      const lockedPurchasePrice = prevLine.purchasePrice;
      const lockedUnit = prevLine.purchasePriceUnit || matchedCatalog?.unit || line.unit;

      const unitUnchanged = normUnit(line.unit) === normUnit(prevLine.unit);
      const qtyUnchanged = (line.quantity ?? 0) === (prevLine.quantity ?? 0);
      const taxableUnchanged = (line.taxableAmount ?? 0) === (prevLine.taxableAmount ?? 0);
      const subQtyUnchanged = (line.subUnitQuantity ?? undefined) === (prevLine.subUnitQuantity ?? undefined);

      if (
        unitUnchanged &&
        qtyUnchanged &&
        taxableUnchanged &&
        subQtyUnchanged &&
        isFiniteNumber(prevLine.unitCost) &&
        isFiniteNumber(prevLine.lineCogs)
      ) {
        return {
          ...line,
          id: lineId,
          purchasePrice: lockedPurchasePrice,
          purchasePriceUnit: lockedUnit,
          unitCost: round2(prevLine.unitCost),
          lineCogs: round2(prevLine.lineCogs),
          lineProfit: isFiniteNumber(prevLine.lineProfit)
            ? round2(prevLine.lineProfit)
            : round2((line.taxableAmount || 0) - prevLine.lineCogs),
        };
      }

      const forceRecomputeBaseQty = !unitUnchanged && prevLine.subUnitQuantity !== undefined && subQtyUnchanged;
      const metrics = computeLineCostFromPrimaryPrice(
        line,
        lockedPurchasePrice,
        lockedUnit,
        matchedCatalog,
        forceRecomputeBaseQty
      );

      return {
        ...line,
        id: lineId,
        purchasePrice: lockedPurchasePrice,
        purchasePriceUnit: lockedUnit,
        unitCost: metrics.unitCost,
        lineCogs: metrics.lineCogs,
        lineProfit: metrics.lineProfit,
      };
    }

    // New document (e.g. Credit Note inheriting cost snapshot from original invoice line)
    if (!prevInvoice && isFiniteNumber(line.purchasePrice)) {
      const inheritedPrice = line.purchasePrice;
      const inheritedUnit = line.purchasePriceUnit || matchedCatalog?.unit || line.unit;
      if (isFiniteNumber(line.lineCogs) && isFiniteNumber(line.unitCost)) {
        const lineCogs = round2(line.lineCogs);
        const unitCost = round2(line.unitCost);
        const taxable = isFiniteNumber(line.taxableAmount) ? line.taxableAmount : 0;
        return {
          ...line,
          id: lineId,
          purchasePrice: inheritedPrice,
          purchasePriceUnit: inheritedUnit,
          unitCost,
          lineCogs,
          lineProfit: isFiniteNumber(line.lineProfit) ? round2(line.lineProfit) : round2(taxable - lineCogs),
        };
      }
      const metrics = computeLineCostFromPrimaryPrice(line, inheritedPrice, inheritedUnit, matchedCatalog);
      return {
        ...line,
        id: lineId,
        purchasePrice: inheritedPrice,
        purchasePriceUnit: inheritedUnit,
        unitCost: metrics.unitCost,
        lineCogs: metrics.lineCogs,
        lineProfit: metrics.lineProfit,
      };
    }

    // New line, changed itemId, or legacy line being snapshotted on edit: capture current catalog cost
    const currentPurchasePrice = isFiniteNumber(matchedCatalog?.purchasePrice)
      ? matchedCatalog!.purchasePrice
      : 0;
    const currentUnit = matchedCatalog?.unit || line.unit;
    const metrics = computeLineCostFromPrimaryPrice(line, currentPurchasePrice, currentUnit, matchedCatalog);

    return {
      ...line,
      id: lineId,
      purchasePrice: currentPurchasePrice,
      purchasePriceUnit: currentUnit,
      unitCost: metrics.unitCost,
      lineCogs: metrics.lineCogs,
      lineProfit: metrics.lineProfit,
    };
  });

  const totalCogs = round2(resolvedItems.reduce((sum, l) => sum + (l.lineCogs || 0), 0));
  const revenue = isFiniteNumber(invoice.totalTaxableAmount)
    ? invoice.totalTaxableAmount
    : round2((invoice.grandTotal || 0) - (invoice.totalTax || 0));
  const grossProfit = round2(revenue - totalCogs);
  const profitMarginPct = revenue > 0 ? round2((grossProfit / revenue) * 100) : 0;

  return {
    ...invoice,
    items: resolvedItems,
    totalCogs,
    grossProfit,
    profitMarginPct,
    profitSnapshotVersion: PROFIT_SNAPSHOT_VERSION,
  };
}
