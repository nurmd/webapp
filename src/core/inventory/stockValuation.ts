import type { InventoryItem } from '../../models/item.ts';
import { isItemActive } from '../utils/itemStatus.ts';
import { round2 } from '../gst/pricing.ts';
import { convertQuantityFromBase } from './stockEngine.ts';
import { addPaise, fromPaise, toPaise } from '../money.ts';

export interface ItemStockValuation {
  isActive: boolean;
  baseStock: number;
  primaryStock: number;
  positivePrimaryStock: number;
  purchaseValue: number;
  saleValue: number;
}

export interface CanonicalStockValuation {
  totalItems: number;
  totalQuantity: number;
  totalPurchaseValue: number;
  totalSaleValue: number;
  potentialGrossProfit: number;
  potentialMarginPct: number;
  needRestockCount: number;
  lowStockCount: number;
  outOfStockCount: number;
  negativeStockCount: number;
}

/**
 * Computes canonical stock quantity and monetary valuation for a single item.
 * - Excludes disabled/inactive items from valuation.
 * - Values only positive stock; negative/zero stock contributes ₹0.
 * - Converts base stock to primary units via `convertQuantityFromBase`.
 * - Rounds money to 2 decimals.
 */
export function computeItemStockValuation(item: InventoryItem): ItemStockValuation {
  const active = isItemActive(item);
  const baseStock = typeof item.currentStock === 'number' && Number.isFinite(item.currentStock) ? item.currentStock : 0;
  const primaryStock = convertQuantityFromBase(baseStock, item.unit, item);
  const positivePrimaryStock = active && primaryStock > 0 ? primaryStock : 0;
  const purchasePrice = typeof item.purchasePrice === 'number' && Number.isFinite(item.purchasePrice) ? item.purchasePrice : 0;
  const salePrice = typeof item.salePrice === 'number' && Number.isFinite(item.salePrice) ? item.salePrice : 0;

  return {
    isActive: active,
    baseStock,
    primaryStock,
    positivePrimaryStock,
    purchaseValue: round2(positivePrimaryStock * purchasePrice),
    saleValue: round2(positivePrimaryStock * salePrice),
  };
}

/**
 * Computes canonical stock valuation across an inventory catalog.
 * - Excludes disabled/inactive items.
 * - Values only positive stock (negative/out-of-stock count for alerts, never subtract valuation).
 * - Converts base stock to primary units using `convertQuantityFromBase`.
 * - Rounds money cleanly to 2 decimals using integer paise accumulation so row totals and
 *   summary totals never drift.
 */
export function computeCanonicalStockValuation(items: InventoryItem[]): CanonicalStockValuation {
  let totalItems = 0;
  let totalQuantity = 0;
  let totalPurchasePaise = 0;
  let totalSalePaise = 0;
  let lowStockCount = 0;
  let outOfStockCount = 0;
  let negativeStockCount = 0;

  for (const item of items) {
    const val = computeItemStockValuation(item);
    if (!val.isActive) continue;

    totalItems++;
    totalQuantity += val.primaryStock;
    totalPurchasePaise = addPaise(totalPurchasePaise, toPaise(val.purchaseValue));
    totalSalePaise = addPaise(totalSalePaise, toPaise(val.saleValue));

    const threshold = item.minStockAlert ?? 5;
    if (val.baseStock <= 0) {
      if (val.baseStock === 0) outOfStockCount++;
      else negativeStockCount++;
    } else if (val.baseStock <= threshold) {
      lowStockCount++;
    }
  }

  const totalPurchaseValue = fromPaise(totalPurchasePaise);
  const totalSaleValue = fromPaise(totalSalePaise);
  const potentialGrossProfit = round2(totalSaleValue - totalPurchaseValue);
  const potentialMarginPct = totalSaleValue > 0 ? round2((potentialGrossProfit / totalSaleValue) * 100) : 0;
  const needRestockCount = lowStockCount + outOfStockCount + negativeStockCount;

  return {
    totalItems,
    totalQuantity: Math.round(totalQuantity * 1000) / 1000,
    totalPurchaseValue,
    totalSaleValue,
    potentialGrossProfit,
    potentialMarginPct,
    needRestockCount,
    lowStockCount,
    outOfStockCount,
    negativeStockCount,
  };
}
