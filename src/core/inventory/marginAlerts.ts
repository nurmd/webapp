import { InventoryItem, isItemActive } from '../../models/item.ts';
import { round2 } from '../gst/pricing.ts';

export const DEFAULT_MARGIN_ALERT_THRESHOLD_PERCENT = 5;
export const DEFAULT_TARGET_MARGIN_PERCENT = 15;

export interface MarginAlert {
  item: InventoryItem;
  marginPercent: number;
  marginAmount: number;
  suggestedSalePrice: number;
  oldPurchasePrice?: number;
}

export interface PurchasePriceChange {
  item: InventoryItem;
  oldPurchasePrice: number;
  newPurchasePrice: number;
}

/**
 * Computes GST-exclusive margin for an inventory item.
 * Returns zeros when salePrice <= 0.
 */
export function computeItemMargin(
  item: Pick<InventoryItem, 'purchasePrice' | 'salePrice'>
): { marginPercent: number; marginAmount: number } {
  const purchase = typeof item.purchasePrice === 'number' && Number.isFinite(item.purchasePrice) ? item.purchasePrice : 0;
  const sale = typeof item.salePrice === 'number' && Number.isFinite(item.salePrice) ? item.salePrice : 0;

  if (sale <= 0) {
    return { marginPercent: 0, marginAmount: 0 };
  }

  return {
    marginPercent: ((sale - purchase) / sale) * 100,
    marginAmount: round2(sale - purchase),
  };
}

/**
 * Calculates the GST-exclusive sale price needed to achieve targetPercent margin on sale.
 * Formula: round2(purchasePrice / (1 - targetPercent / 100)).
 * Returns 0 if purchasePrice <= 0 or targetPercent >= 100 (or non-finite).
 */
export function suggestSalePriceForTarget(
  purchasePrice: number,
  targetPercent: number = DEFAULT_TARGET_MARGIN_PERCENT
): number {
  if (
    typeof purchasePrice !== 'number' ||
    !Number.isFinite(purchasePrice) ||
    purchasePrice <= 0 ||
    typeof targetPercent !== 'number' ||
    !Number.isFinite(targetPercent) ||
    targetPercent >= 100
  ) {
    return 0;
  }

  return round2(purchasePrice / (1 - targetPercent / 100));
}

/**
 * Returns true when an item's margin alert was explicitly ignored for its current
 * purchasePrice and salePrice pair (within a 0.005 rounding tolerance).
 */
export function isMarginAlertIgnored(
  item: Pick<InventoryItem, 'purchasePrice' | 'salePrice' | 'marginAlertIgnoredFor'>
): boolean {
  const ignored = item.marginAlertIgnoredFor;
  if (!ignored) return false;

  const purchase =
    typeof item.purchasePrice === 'number' && Number.isFinite(item.purchasePrice)
      ? item.purchasePrice
      : 0;
  const sale =
    typeof item.salePrice === 'number' && Number.isFinite(item.salePrice)
      ? item.salePrice
      : 0;

  return (
    Math.abs(purchase - ignored.purchasePrice) < 0.005 &&
    Math.abs(sale - ignored.salePrice) < 0.005
  );
}

/**
 * Returns active items with positive purchase & sale prices whose GST-exclusive margin
 * is strictly below thresholdPercent, sorted by marginPercent ascending then item name.
 * Items ignored for their current price pair are skipped.
 */
export function getMarginAlerts(
  items: InventoryItem[],
  thresholdPercent: number = DEFAULT_MARGIN_ALERT_THRESHOLD_PERCENT
): MarginAlert[] {
  const alerts: MarginAlert[] = [];

  for (const item of items) {
    if (!isItemActive(item)) continue;
    if (!(item.purchasePrice > 0) || !(item.salePrice > 0)) continue;
    if (isMarginAlertIgnored(item)) continue;

    const { marginPercent, marginAmount } = computeItemMargin(item);
    if (marginPercent < thresholdPercent) {
      alerts.push({
        item,
        marginPercent,
        marginAmount,
        suggestedSalePrice: suggestSalePriceForTarget(item.purchasePrice),
      });
    }
  }

  alerts.sort((a, b) => {
    if (a.marginPercent !== b.marginPercent) {
      return a.marginPercent - b.marginPercent;
    }
    return (a.item.name || '').localeCompare(b.item.name || '');
  });

  return alerts;
}

/**
 * Returns items matched by id whose purchasePrice changed between snapshots.
 */
export function diffPurchasePriceChanges(
  previousItems: InventoryItem[],
  updatedItems: InventoryItem[]
): PurchasePriceChange[] {
  const previousById = new Map<string, InventoryItem>();
  for (const item of previousItems) {
    previousById.set(item.id, item);
  }

  const changes: PurchasePriceChange[] = [];
  for (const updated of updatedItems) {
    const prev = previousById.get(updated.id);
    if (prev && prev.purchasePrice !== updated.purchasePrice) {
      changes.push({
        item: updated,
        oldPurchasePrice: prev.purchasePrice,
        newPurchasePrice: updated.purchasePrice,
      });
    }
  }

  return changes;
}

/**
 * Computes margin alerts on updatedItems restricted to items whose purchasePrice changed,
 * attaching oldPurchasePrice to each returned alert.
 */
export function getMarginAlertsAfterPurchase(
  previousItems: InventoryItem[],
  updatedItems: InventoryItem[],
  thresholdPercent: number = DEFAULT_MARGIN_ALERT_THRESHOLD_PERCENT
): MarginAlert[] {
  const changes = diffPurchasePriceChanges(previousItems, updatedItems);
  if (changes.length === 0) return [];

  const oldPriceById = new Map<string, number>();
  for (const change of changes) {
    oldPriceById.set(change.item.id, change.oldPurchasePrice);
  }

  return getMarginAlerts(updatedItems, thresholdPercent)
    .filter((alert) => oldPriceById.has(alert.item.id))
    .map((alert) => ({
      ...alert,
      oldPurchasePrice: oldPriceById.get(alert.item.id),
    }));
}
