import { InventoryItem } from '../../models/item.ts';
import { PurchaseBill } from '../../models/purchase.ts';
import { isItemNeedingRestock } from '../utils/itemStatus.ts';
import { round2 } from '../gst/pricing.ts';

export interface ReorderSuggestion {
  item: InventoryItem;
  supplierId?: string;
  supplierName?: string;
  lastRate: number;
  lastUnit?: string;
  lastPurchaseDate?: string;
  suggestedQty: number;
}

export interface ReorderSupplierGroup {
  supplierId: string;
  supplierName: string;
  lines: ReorderSuggestion[];
}

export interface BuildReorderSuggestionsOptions {
  targetStockMultiplier?: number;
}

const DEFAULT_MIN_STOCK_ALERT = 5;
const DEFAULT_TARGET_STOCK_MULTIPLIER = 2;

export const UNASSIGNED_SUPPLIER_NAME = 'No supplier history';

function isActiveInwardPurchase(purchase: PurchaseBill): boolean {
  if (!purchase) return false;
  if (purchase.isCancelled) return false;
  const rawType = (purchase.purchaseType as string | undefined)?.toUpperCase();
  if (rawType === 'PO' || rawType === 'PURCHASE_ORDER') return false;
  if (rawType === 'RETURN' || rawType === 'PURCHASE_RETURN') return false;
  if ((purchase as { noteType?: string }).noteType === 'D') return false;
  if (rawType === 'CHALLAN' && purchase.challanStatus === 'CANCELLED') return false;
  // Missing/undefined purchaseType is treated as an active inward BILL
  return !rawType || rawType === 'BILL' || rawType === 'CHALLAN';
}

function comparePurchasesNewestFirst(a: PurchaseBill, b: PurchaseBill): number {
  const dateDiff = (b.date || '').localeCompare(a.date || '');
  if (dateDiff !== 0) return dateDiff;
  return (b.createdAt || '').localeCompare(a.createdAt || '');
}

/**
 * Builds reorder suggestions for active low/out-of-stock items.
 * Scans active inward purchases ('BILL'/'CHALLAN') newest first (by date then createdAt)
 * and uses the first line matching itemId for supplier and primary-unit normalized rate.
 */
export function buildReorderSuggestions(
  items: InventoryItem[],
  purchases: PurchaseBill[],
  options?: BuildReorderSuggestionsOptions
): ReorderSuggestion[] {
  const multiplier = options?.targetStockMultiplier ?? DEFAULT_TARGET_STOCK_MULTIPLIER;
  const activeInward = (purchases || [])
    .filter(isActiveInwardPurchase)
    .slice()
    .sort(comparePurchasesNewestFirst);

  const suggestions: ReorderSuggestion[] = [];

  for (const item of items || []) {
    if (!item || !isItemNeedingRestock(item)) continue;

    let supplierId: string | undefined;
    let supplierName: string | undefined;
    let lastRate = item.purchasePrice || 0;
    let lastUnit: string | undefined;
    let lastPurchaseDate: string | undefined;

    const normItemName = (item.name || '').trim().toLowerCase();

    for (const purchase of activeInward) {
      const line = (purchase.items || []).find((entry) => {
        if (!entry) return false;
        if (entry.itemId) return entry.itemId === item.id;
        return Boolean(normItemName) && (entry.name || '').trim().toLowerCase() === normItemName;
      });
      if (!line) continue;

      supplierId = purchase.supplierId || undefined;
      supplierName = purchase.supplierName || undefined;
      lastPurchaseDate = purchase.date || undefined;

      const rawRate =
        typeof line.unitPrice === 'number' && Number.isFinite(line.unitPrice) ? line.unitPrice : 0;
      if (rawRate > 0) {
        const factor = item.subUnitFactor;
        const hasSubUnit = Boolean(item.subUnit) && typeof factor === 'number' && factor > 0;
        const cleanLineUnit = String(line.unit || '').trim().toUpperCase();
        const cleanSubUnit = String(item.subUnit || '').trim().toUpperCase();
        if (hasSubUnit && cleanLineUnit === cleanSubUnit) {
          lastRate = round2(rawRate * (factor as number));
          lastUnit = item.unit;
        } else {
          lastRate = round2(rawRate);
          lastUnit = line.unit || item.unit;
        }
      } else {
        lastRate = item.purchasePrice || 0;
        lastUnit = item.unit;
      }
      break;
    }

    const baseMin = item.minStockAlert || DEFAULT_MIN_STOCK_ALERT;
    const suggestedQty = Math.max(1, Math.ceil(baseMin * multiplier - (item.currentStock ?? 0)));

    suggestions.push({
      item,
      supplierId,
      supplierName,
      lastRate,
      lastUnit,
      lastPurchaseDate,
      suggestedQty,
    });
  }

  suggestions.sort((a, b) => {
    const aHasSupplier = Boolean(a.supplierId);
    const bHasSupplier = Boolean(b.supplierId);
    if (aHasSupplier !== bHasSupplier) return aHasSupplier ? -1 : 1;

    const supDiff = (a.supplierName || '').localeCompare(b.supplierName || '');
    if (supDiff !== 0) return supDiff;

    return (a.item.name || '').localeCompare(b.item.name || '');
  });

  return suggestions;
}

/**
 * Groups reorder suggestions by supplierId.
 * Items without supplierId are placed in a single group with supplierId '' and
 * supplierName 'No supplier history'.
 */
export function groupReorderSuggestionsBySupplier(
  suggestions: ReorderSuggestion[]
): ReorderSupplierGroup[] {
  const groups = new Map<string, ReorderSupplierGroup>();

  for (const suggestion of suggestions || []) {
    const key = suggestion.supplierId || '';
    const groupName = suggestion.supplierId
      ? suggestion.supplierName || 'Unknown Supplier'
      : UNASSIGNED_SUPPLIER_NAME;

    let group = groups.get(key);
    if (!group) {
      group = {
        supplierId: key,
        supplierName: groupName,
        lines: [],
      };
      groups.set(key, group);
    }
    group.lines.push(suggestion);
  }

  return Array.from(groups.values()).sort((a, b) => {
    const aAssigned = Boolean(a.supplierId);
    const bAssigned = Boolean(b.supplierId);
    if (aAssigned !== bAssigned) return aAssigned ? -1 : 1;
    return a.supplierName.localeCompare(b.supplierName);
  });
}
