import type { InventoryItem, ItemPriceMode } from '../../models/item.ts';
import { exclusiveFromInclusive, inclusiveFromExclusive, round4 } from '../gst/pricing.ts';

export type PricingTier = 'RETAIL' | 'SEMI_WHOLESALE' | 'WHOLESALE';

/**
 * Returns true if `selectedUnit` matches the item's configured `subUnit`
 * (trimmed, case-insensitive) and `subUnitFactor` is a finite number > 0.
 */
export function isSubUnitSelected(
  selectedUnit: string | undefined,
  item: Pick<InventoryItem, 'subUnit' | 'subUnitFactor'> | null | undefined
): boolean {
  if (!item?.subUnit) return false;
  const factor = item.subUnitFactor;
  if (typeof factor !== 'number' || !Number.isFinite(factor) || factor <= 0) {
    return false;
  }
  const cleanSelected = String(selectedUnit || '').trim().toUpperCase();
  const cleanSub = String(item.subUnit).trim().toUpperCase();
  return cleanSelected.length > 0 && cleanSelected === cleanSub;
}

/**
 * Converts a primary-unit catalog price to the selected unit price.
 * Divides by `subUnitFactor` (finite > 0) when `selectedUnit` matches `item.subUnit`;
 * otherwise returns the primary-unit price unchanged.
 */
export function convertPrimaryPriceToUnit(
  primaryPrice: number,
  selectedUnit: string | undefined,
  item: Pick<InventoryItem, 'subUnit' | 'subUnitFactor'> | null | undefined
): number {
  const price = typeof primaryPrice === 'number' && Number.isFinite(primaryPrice) ? primaryPrice : 0;
  if (!isSubUnitSelected(selectedUnit, item)) {
    return price;
  }
  const factor = item!.subUnitFactor as number;
  return round4(price / factor);
}

/**
 * Returns the primary-unit catalog price and its configured GST price mode
 * for a given tier (`RETAIL`, `SEMI_WHOLESALE`, `WHOLESALE`) and mode (`sale` | `purchase`).
 */
export function getItemTierPrimaryPrice(
  item: InventoryItem,
  tier: PricingTier = 'RETAIL',
  mode: 'sale' | 'purchase' = 'sale'
): { primaryPrice: number; itemPriceMode: ItemPriceMode } {
  if (mode === 'purchase') {
    const itemPriceMode: ItemPriceMode = item.purchasePriceMode ?? 'EXCLUSIVE';
    const primaryPrice =
      itemPriceMode === 'INCLUSIVE' && item.purchasePriceInclusive !== undefined
        ? item.purchasePriceInclusive
        : item.purchasePrice || item.salePrice || 0;
    return { primaryPrice, itemPriceMode };
  }

  let tierPrice = item.salePrice || 0;
  if (tier === 'SEMI_WHOLESALE' && item.semiWholesalePrice && item.semiWholesalePrice > 0) {
    tierPrice = item.semiWholesalePrice;
  } else if (tier === 'WHOLESALE' && item.wholesalePrice && item.wholesalePrice > 0) {
    tierPrice = item.wholesalePrice;
  }

  const itemPriceMode: ItemPriceMode = item.salePriceMode ?? 'EXCLUSIVE';
  const primaryPrice =
    itemPriceMode === 'INCLUSIVE' && tier === 'RETAIL' && item.salePriceInclusive !== undefined
      ? item.salePriceInclusive
      : tierPrice;

  return { primaryPrice, itemPriceMode };
}

export interface ResolveUnitLinePricingParams {
  item: InventoryItem;
  selectedUnit: string | undefined;
  tier?: PricingTier;
  mode?: 'sale' | 'purchase';
  currentGstRate?: number;
  currentPriceMode?: ItemPriceMode;
  isGstActive?: boolean;
}

export interface ResolvedUnitLinePricing {
  unitPrice: number;
  unitPriceInclusive: number;
  priceMode: ItemPriceMode;
  mrp: number;
  catalogSalePrice: number;
}

/**
 * Resolves exclusive/inclusive unit prices, MRP, and reference catalog sale price
 * for a given item, selected unit, price tier, and GST mode.
 *
 * Reuses `exclusiveFromInclusive` / `inclusiveFromExclusive` from `src/core/gst/pricing.ts`.
 */
export function resolveUnitLinePricing(params: ResolveUnitLinePricingParams): ResolvedUnitLinePricing {
  const {
    item,
    selectedUnit,
    tier = item.defaultPriceTier || 'RETAIL',
    mode = 'sale',
    currentGstRate,
    currentPriceMode,
    isGstActive = true,
  } = params;

  const gst = currentGstRate !== undefined ? currentGstRate : (item.gstRate ?? 18);
  const { primaryPrice, itemPriceMode } = getItemTierPrimaryPrice(item, tier, mode);

  const catalogSaleMode = item.salePriceMode ?? 'EXCLUSIVE';
  const rawCatalogSale =
    catalogSaleMode === 'INCLUSIVE' && item.salePriceInclusive !== undefined
      ? item.salePriceInclusive
      : item.salePrice || 0;
  const catalogSalePrice = convertPrimaryPriceToUnit(rawCatalogSale, selectedUnit, item);

  const baseMrp = item.mrp || item.salePrice || 0;
  const mrp = convertPrimaryPriceToUnit(baseMrp, selectedUnit, item);

  if (!isGstActive) {
    const flatRate = convertPrimaryPriceToUnit(primaryPrice, selectedUnit, item);
    return {
      unitPrice: flatRate,
      unitPriceInclusive: flatRate,
      priceMode: 'EXCLUSIVE',
      mrp,
      catalogSalePrice,
    };
  }

  let unitPrice = 0;
  let unitPriceInclusive = 0;

  if (itemPriceMode === 'INCLUSIVE') {
    unitPriceInclusive = convertPrimaryPriceToUnit(primaryPrice, selectedUnit, item);
    unitPrice = exclusiveFromInclusive(unitPriceInclusive, gst);
  } else {
    unitPrice = convertPrimaryPriceToUnit(primaryPrice, selectedUnit, item);
    unitPriceInclusive = inclusiveFromExclusive(unitPrice, gst);
  }

  return {
    unitPrice,
    unitPriceInclusive,
    priceMode: currentPriceMode ?? itemPriceMode,
    mrp,
    catalogSalePrice,
  };
}
