import { InventoryItem } from '../../models/item.ts';
import { PurchaseBill } from '../../models/purchase.ts';
import { round2 } from '../gst/pricing.ts';

export interface PurchaseRateEntry {
  purchaseId: string;
  billNumber: string;
  date: string;
  supplierId?: string;
  supplierName?: string;
  quantity: number;
  unit: string;
  unitPrice: number;
  normalizedRate: number;
  totalAmount: number;
}

export interface PurchaseRateSummary {
  count: number;
  lastRate?: number;
  lastDate?: string;
  lastSupplierName?: string;
  minRate?: number;
  maxRate?: number;
  avgRate?: number;
}

export interface SupplierRateComparison {
  supplierId?: string;
  supplierName: string;
  lastRate: number;
  minRate: number;
  count: number;
  lastDate: string;
}

function isActiveInwardBill(purchase: PurchaseBill): boolean {
  if (!purchase) return false;
  if (purchase.purchaseType !== 'BILL' && purchase.purchaseType !== 'CHALLAN') return false;
  if (purchase.isCancelled) return false;
  if (purchase.purchaseType === 'CHALLAN' && purchase.challanStatus === 'CANCELLED') return false;
  return true;
}

function normalizeRateToPrimaryUnit(
  unitPrice: number,
  lineUnit: string | undefined,
  item: Pick<InventoryItem, 'unit' | 'subUnit' | 'subUnitFactor'>
): number {
  const factor = item.subUnitFactor;
  const hasSubUnit = Boolean(item.subUnit) && typeof factor === 'number' && factor > 0;
  const cleanLineUnit = String(lineUnit || '').trim().toUpperCase();
  const cleanSubUnit = String(item.subUnit || '').trim().toUpperCase();
  if (hasSubUnit && cleanLineUnit === cleanSubUnit) {
    return round2(unitPrice * (factor as number));
  }
  return round2(unitPrice);
}

/**
 * Builds newest-first purchase rate history and summary metrics for an inventory item.
 * - Includes only active (non-cancelled) BILL and CHALLAN lines with unitPrice > 0.
 * - Matches by item.id, falling back to exact trimmed case-insensitive name only when line.itemId is absent.
 * - Normalizes sub-unit rates to the item's primary unit.
 * - avgRate is the simple arithmetic mean of normalizedRate rounded to 2 decimal places.
 */
export function buildPurchaseRateHistory(
  item: InventoryItem,
  purchases: PurchaseBill[]
): { entries: PurchaseRateEntry[]; summary: PurchaseRateSummary } {
  const normItemName = (item.name || '').trim().toLowerCase();

  const matched: Array<{ entry: PurchaseRateEntry; createdAt: string }> = [];

  for (const purchase of purchases || []) {
    if (!isActiveInwardBill(purchase)) continue;

    for (const line of purchase.items || []) {
      if (!line) continue;
      const lineIdMatches = Boolean(line.itemId && line.itemId === item.id);
      const lineNameMatches =
        !line.itemId &&
        Boolean(normItemName) &&
        (line.name || '').trim().toLowerCase() === normItemName;
      if (!lineIdMatches && !lineNameMatches) continue;

      if (typeof line.unitPrice !== 'number' || !Number.isFinite(line.unitPrice) || line.unitPrice <= 0) {
        continue;
      }

      const normalizedRate = normalizeRateToPrimaryUnit(line.unitPrice, line.unit, item);
      matched.push({
        createdAt: purchase.createdAt || '',
        entry: {
          purchaseId: purchase.id,
          billNumber: purchase.billNumber,
          date: purchase.date,
          supplierId: purchase.supplierId || undefined,
          supplierName: purchase.supplierName || undefined,
          quantity: line.quantity,
          unit: line.unit || item.unit,
          unitPrice: line.unitPrice,
          normalizedRate,
          totalAmount: line.totalAmount,
        },
      });
    }
  }

  matched.sort((a, b) => {
    const dateDiff = (b.entry.date || '').localeCompare(a.entry.date || '');
    if (dateDiff !== 0) return dateDiff;
    return (b.createdAt || '').localeCompare(a.createdAt || '');
  });

  const entries = matched.map((m) => m.entry);
  if (entries.length === 0) {
    return { entries, summary: { count: 0 } };
  }

  let minRate = entries[0].normalizedRate;
  let maxRate = entries[0].normalizedRate;
  let sum = 0;

  for (const entry of entries) {
    if (entry.normalizedRate < minRate) minRate = entry.normalizedRate;
    if (entry.normalizedRate > maxRate) maxRate = entry.normalizedRate;
    sum += entry.normalizedRate;
  }

  return {
    entries,
    summary: {
      count: entries.length,
      lastRate: entries[0].normalizedRate,
      lastDate: entries[0].date,
      lastSupplierName: entries[0].supplierName,
      minRate,
      maxRate,
      avgRate: round2(sum / entries.length),
    },
  };
}

/**
 * Aggregates purchase rate entries by supplier, tracking each supplier's newest rate
 * and lowest historical rate, sorted ascending by lastRate.
 */
export function compareRatesBySupplier(entries: PurchaseRateEntry[]): SupplierRateComparison[] {
  const bySupplier = new Map<string, SupplierRateComparison>();

  for (const entry of entries || []) {
    const supplierName = (entry.supplierName || '').trim() || 'Unknown Supplier';
    const key = entry.supplierId || supplierName.toLowerCase();

    const existing = bySupplier.get(key);
    if (!existing) {
      bySupplier.set(key, {
        supplierId: entry.supplierId,
        supplierName,
        lastRate: entry.normalizedRate,
        minRate: entry.normalizedRate,
        count: 1,
        lastDate: entry.date,
      });
      continue;
    }

    existing.count += 1;
    if (entry.normalizedRate < existing.minRate) {
      existing.minRate = entry.normalizedRate;
    }
    if ((entry.date || '').localeCompare(existing.lastDate || '') > 0) {
      existing.lastDate = entry.date;
      existing.lastRate = entry.normalizedRate;
    }
  }

  return Array.from(bySupplier.values()).sort((a, b) => {
    if (a.lastRate !== b.lastRate) return a.lastRate - b.lastRate;
    return a.supplierName.localeCompare(b.supplierName);
  });
}
